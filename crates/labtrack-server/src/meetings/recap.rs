use std::{
    collections::{HashMap, HashSet, hash_map::Entry},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Extension, Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, PgConnection};
use uuid::Uuid;

use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    identity::{App, Principal},
    journals,
    planning::week_start,
    reports::progress,
};

use super::{
    EFFECTIVE_PRESENTATION, blocks, decisions, load_presentation_detail, parse_date,
    write_presentation_body,
};

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/presentations/{presentationId}/research-recap", get(read))
        .route(
            "/presentations/{presentationId}/research-recap/excerpts",
            post(share_excerpts),
        )
        .layer(Extension(Previews::default()))
}

#[derive(sqlx::FromRow)]
struct Target {
    student: Uuid,
    version: i64,
    meeting_version: i64,
    held_date: NaiveDate,
    held_at: Option<DateTime<Utc>>,
    today: NaiveDate,
    now: DateTime<Utc>,
}

async fn target(
    db: &mut PgConnection,
    principal: &Principal,
    id: Uuid,
    publishing: bool,
) -> ApiResult<Target> {
    if publishing {
        principal.own_student()?;
        if principal.real.account_id != principal.effective.account_id {
            return Err(ApiError::forbidden());
        }
        // Meeting updates and deletion lock the meeting before touching presentations.
        let meeting: Option<Uuid> = sqlx::query_scalar(
            "SELECT m.id FROM labtrack.meeting m
             JOIN labtrack.presentation pr ON pr.meeting_id = m.id
             WHERE pr.id = $1 FOR SHARE OF m",
        )
        .bind(id)
        .fetch_optional(&mut *db)
        .await?;
        if meeting.is_none() {
            return Err(ApiError::missing());
        }
    }
    let lock = if publishing { " FOR UPDATE OF pr" } else { "" };
    let target: Target = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT pr.presenter_id AS student, pr.version, m.version AS meeting_version,
                m.held_date, m.held_at, transaction_timestamp() AS now,
                (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AS today
         FROM labtrack.presentation pr JOIN labtrack.meeting m ON m.id = pr.meeting_id
         JOIN labtrack.person student ON student.id = pr.presenter_id
         WHERE pr.id = $1 AND pr.kind = 'work' AND student.kind = 'student'{lock}"
    )))
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)?;
    if !journals::can_read(principal, target.student) {
        return Err(ApiError::forbidden());
    }
    Ok(target)
}

#[derive(sqlx::FromRow)]
struct PreviousWork {
    id: Uuid,
    held_date: NaiveDate,
    held_at: Option<DateTime<Utc>>,
}

async fn previous_work(db: &mut PgConnection, target: &Target) -> ApiResult<Option<PreviousWork>> {
    let query = format!(
        "SELECT pr.id, m.held_date, m.held_at
         FROM labtrack.presentation pr JOIN labtrack.meeting m ON m.id = pr.meeting_id
         WHERE pr.presenter_id = $1 AND pr.kind = 'work' AND {EFFECTIVE_PRESENTATION}
           AND m.held_date <= $2 AND (m.held_at IS NULL OR m.held_at <= $3)
           AND (m.held_date < $4 OR (m.held_date = $4 AND m.held_at < $5))
         ORDER BY m.held_date DESC, m.held_at DESC NULLS LAST, m.created_at DESC, pr.id
         LIMIT 1"
    );
    Ok(sqlx::query_as(AssertSqlSafe(query))
        .bind(target.student)
        .bind(target.today)
        .bind(target.now)
        .bind(target.held_date)
        .bind(target.held_at)
        .fetch_optional(db)
        .await?)
}

async fn first_day(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
    to: NaiveDate,
) -> ApiResult<NaiveDate> {
    Ok(sqlx::query_scalar(
        "SELECT COALESCE(
             CASE WHEN (p.joined_at AT TIME ZONE 'Asia/Shanghai')::date <= $2
                  THEN (p.joined_at AT TIME ZONE 'Asia/Shanghai')::date END,
             (SELECT min((m.started_at AT TIME ZONE 'Asia/Shanghai')::date)
              FROM labtrack.weekly_report_membership m CROSS JOIN labtrack.weekly_report_settings s
              WHERE m.student_id = p.id AND m.started_at > s.enabled_at
                AND (m.started_at AT TIME ZONE 'Asia/Shanghai')::date <= $2),
             (SELECT MIN(record_day) FROM (
                SELECT j.journal_date AS record_day FROM labtrack.journal j
                WHERE j.student_id = p.id AND j.filled
                UNION ALL
                SELECT r.week_start FROM labtrack.weekly_report r WHERE r.student_id = p.id
                UNION ALL
                SELECT w.week_start FROM labtrack.weekly_item w WHERE w.student_id = p.id
                UNION ALL
                SELECT (g.created_at AT TIME ZONE 'Asia/Shanghai')::date
                FROM labtrack.guidance g WHERE g.student_id = p.id
                UNION ALL
                SELECT (e.occurred_at AT TIME ZONE 'Asia/Shanghai')::date
                FROM labtrack.task_event e JOIN labtrack.task t ON t.id = e.task_id
                WHERE e.assignee_id = p.id
                  AND ($3 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, p.id))
             ) records WHERE record_day <= $2),
             $2)
         FROM labtrack.person p WHERE p.id = $1",
    )
    .bind(student)
    .bind(to)
    .bind(principal.effective.kind == "advisor")
    .fetch_one(db)
    .await?)
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Period {
    from: NaiveDate,
    to: NaiveDate,
    meeting_day: NaiveDate,
    after: Option<DateTime<Utc>>,
    before: Option<DateTime<Utc>>,
}

fn period(
    from: NaiveDate,
    to: NaiveDate,
    target: &Target,
    previous: Option<&PreviousWork>,
) -> ApiResult<Period> {
    if from > to || to > target.held_date.min(target.today) {
        return Err(ApiError::invalid());
    }
    Ok(Period {
        from,
        to,
        meeting_day: target.held_date.min(target.today),
        after: previous
            .filter(|p| p.held_date == from)
            .and_then(|p| p.held_at),
        before: target.held_at,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    from: Option<String>,
    to: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct OpenTask {
    id: Uuid,
    title: String,
    status: String,
    confirmation: String,
    disposition: String,
    due_date: Option<NaiveDate>,
}

async fn open_tasks(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
    period: Period,
) -> ApiResult<Vec<OpenTask>> {
    Ok(sqlx::query_as(
        "SELECT t.id, t.title, t.status, t.confirmation, t.disposition_state AS disposition,
                t.due_date
         FROM labtrack.task t
         JOIN LATERAL (
             SELECT e.assignee_id FROM labtrack.task_event e
             WHERE e.task_id = t.id AND (e.occurred_at AT TIME ZONE 'Asia/Shanghai')::date <= $2
               AND ($3::timestamptz IS NULL OR e.occurred_at < $3)
             ORDER BY e.position DESC LIMIT 1
         ) prior ON prior.assignee_id = t.assignee_id
         WHERE t.assignee_id = $1 AND t.status <> 'completed' AND t.confirmation <> 'declined'
           AND t.disposition_state IN ('active', 'paused')
           AND ($4 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, $1))
         ORDER BY t.due_date NULLS LAST, t.updated_at DESC, t.id",
    )
    .bind(student)
    .bind(period.to)
    .bind(period.before)
    .bind(principal.effective.kind == "advisor")
    .fetch_all(db)
    .await?)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Plan {
    id: Uuid,
    week_start: NaiveDate,
    goal: String,
    due_date: Option<NaiveDate>,
    result: Option<String>,
    deferred: bool,
}

async fn plans(db: &mut PgConnection, student: Uuid, period: Period) -> ApiResult<Vec<Plan>> {
    Ok(sqlx::query_as(
        "SELECT id, week_start, goal, due_date, result, deferred
         FROM labtrack.weekly_item
         WHERE student_id = $1 AND week_start BETWEEN $2 AND $3
           AND (created_at AT TIME ZONE 'Asia/Shanghai')::date <= $4
           AND ($5::timestamptz IS NULL OR created_at < $5)
         ORDER BY week_start DESC, created_at, id",
    )
    .bind(student)
    .bind(week_start(period.from))
    .bind(week_start(period.to))
    .bind(period.meeting_day)
    .bind(period.before)
    .fetch_all(db)
    .await?)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct GuidanceRequest {
    id: Uuid,
    question: String,
    state: String,
    created_at: DateTime<Utc>,
    review_on: Option<NaiveDate>,
}

async fn requests(
    db: &mut PgConnection,
    student: Uuid,
    period: Period,
) -> ApiResult<Vec<GuidanceRequest>> {
    Ok(sqlx::query_as(
        "SELECT id, question, state, created_at, review_on
         FROM labtrack.guidance
         WHERE student_id = $1 AND state IN ('open', 'following')
           AND (created_at AT TIME ZONE 'Asia/Shanghai')::date <= $2
           AND ($3::timestamptz IS NULL OR created_at < $3)
         ORDER BY created_at DESC, id",
    )
    .bind(student)
    .bind(period.to)
    .bind(period.before)
    .fetch_all(db)
    .await?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Conclusion {
    id: Uuid,
    week_start: NaiveDate,
    report_week_start: NaiveDate,
    topic_id: Option<Uuid>,
    task_id: Option<Uuid>,
    conclusion: String,
    #[serde(skip_serializing)]
    version: i64,
}

#[derive(sqlx::FromRow)]
struct ProgressScope {
    id: Uuid,
    version: i64,
    effective_topic_id: Option<Uuid>,
}

async fn conclusions(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
    period: Period,
    selected: Option<&[Uuid]>,
) -> ApiResult<Vec<Conclusion>> {
    // Follow report writers' student lock before locking progress and its sources.
    if let Some(selected) = selected {
        progress::lock_student(db, student).await?;
        sqlx::query(
            "SELECT id FROM labtrack.weekly_report_progress
             WHERE student_id = $1 AND id = ANY($2) ORDER BY id FOR SHARE",
        )
        .bind(student)
        .bind(selected)
        .fetch_all(&mut *db)
        .await?;
        // Journal edits lock the journal before checking linked tasks. Hold the same order here
        // so a selected journal stays filled while the progress query waits for task locks.
        sqlx::query(
            "SELECT j.id FROM labtrack.journal j
             WHERE j.student_id = $1 AND j.id IN (
                 SELECT source_id FROM labtrack.weekly_report_effective_progress
                 WHERE student_id = $1 AND id = ANY($2) AND source_kind = 'journal'
             ) ORDER BY j.id FOR SHARE",
        )
        .bind(student)
        .bind(selected)
        .fetch_all(&mut *db)
        .await?;
        sqlx::query(
            "SELECT t.id FROM labtrack.research_topic t
             WHERE t.id IN (
                 SELECT effective_topic_id FROM labtrack.weekly_report_effective_progress
                 WHERE student_id = $1 AND id = ANY($2)
             ) ORDER BY t.id FOR SHARE",
        )
        .bind(student)
        .bind(selected)
        .fetch_all(&mut *db)
        .await?;
    }

    let from_week = week_start(period.from);
    let to_week = week_start(period.to);
    let range: Vec<ProgressScope> = sqlx::query_as(
        "SELECT p.id, p.version, p.effective_topic_id
         FROM labtrack.weekly_report_effective_progress p
         LEFT JOIN labtrack.journal j ON p.source_kind = 'journal' AND j.id = p.source_id AND j.filled
         LEFT JOIN labtrack.task_log_version v
            ON v.log_id = p.source_log_id AND v.version = p.source_log_version
         LEFT JOIN labtrack.task_event e ON p.source_kind = 'task_event' AND e.id = p.source_id
         CROSS JOIN LATERAL (SELECT COALESCE(v.saved_at, e.occurred_at) AS occurred_at) fact
         WHERE p.student_id = $1 AND p.week_start BETWEEN $2 AND $3
           AND ($4::uuid[] IS NULL OR p.id = ANY($4))
           AND (p.source_kind <> 'report' OR p.week_start + 7 <= $9 OR (
               (p.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $9
               AND ($8::timestamptz IS NULL OR p.created_at < $8)
           ))
           AND (p.source_kind = 'report' OR
                COALESCE(j.journal_date, (fact.occurred_at AT TIME ZONE 'Asia/Shanghai')::date)
                BETWEEN $5 AND $6)
           AND (fact.occurred_at IS NULL OR (
               ($7::timestamptz IS NULL OR fact.occurred_at >= $7)
               AND ($8::timestamptz IS NULL OR fact.occurred_at < $8)
           ))",
    )
    .bind(student)
    .bind(from_week)
    .bind(to_week)
    .bind(selected)
    .bind(period.from)
    .bind(period.to)
    .bind(period.after)
    .bind(period.before)
    .bind(period.meeting_day)
    .fetch_all(&mut *db)
    .await?;
    if range.is_empty() {
        return Ok(Vec::new());
    }
    let scope: HashMap<_, _> = range.into_iter().map(|entry| (entry.id, entry)).collect();
    let visible =
        progress::effective(db, principal, student, Some(from_week), Some(to_week), None).await?;
    Ok(visible
        .into_iter()
        .filter_map(|item| {
            let entry = scope.get(&item.id)?;
            if item.source_id.is_none() || item.topic_id != entry.effective_topic_id {
                return None;
            }
            Some(Conclusion {
                id: item.id,
                week_start: item.week_start,
                report_week_start: item.report_week_start,
                topic_id: item.topic_id,
                task_id: item.task_id,
                conclusion: item.conclusion,
                version: entry.version,
            })
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Recap {
    previous_work_id: Option<Uuid>,
    from: NaiveDate,
    to: NaiveDate,
    previous_decisions: Vec<decisions::MeetingDecision>,
    open_tasks: Vec<OpenTask>,
    progress: Vec<Conclusion>,
    plans: Vec<Plan>,
    requests: Vec<GuidanceRequest>,
}

async fn read(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<Recap>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    let target = target(&mut tx, &principal, id, false).await?;
    let previous = previous_work(&mut tx, &target).await?;
    let to = filter
        .to
        .as_deref()
        .map(parse_date)
        .transpose()?
        .unwrap_or(target.today.min(target.held_date));
    let from = match filter.from.as_deref().map(parse_date).transpose()? {
        Some(from) => from,
        None => match previous.as_ref() {
            Some(previous) => previous.held_date,
            None => first_day(&mut tx, &principal, target.student, to).await?,
        },
    };
    let period = period(from, to, &target, previous.as_ref())?;
    let student = target.student;
    let previous_work_id = previous.map(|work| work.id);
    let previous_decisions = match previous_work_id {
        Some(id) => decisions::list_for(&mut tx, &principal, id).await?,
        None => Vec::new(),
    };
    Ok(Json(Recap {
        previous_work_id,
        previous_decisions,
        from,
        to,
        open_tasks: open_tasks(&mut tx, &principal, student, period).await?,
        progress: conclusions(&mut tx, &principal, student, period, None).await?,
        plans: plans(&mut tx, student, period).await?,
        requests: requests(&mut tx, student, period).await?,
    }))
}

const MAX_EXCERPTS: usize = 20;
const MAX_PREVIEWS: usize = 128;
const PREVIEW_LIFETIME: Duration = Duration::from_secs(600);

#[derive(Clone, Default)]
struct Previews(Arc<Mutex<HashMap<Uuid, Preview>>>);

struct Preview {
    session: Vec<u8>,
    presentation: Uuid,
    version: i64,
    meeting_version: i64,
    previous_work: Option<Uuid>,
    period: Period,
    selection: Vec<Uuid>,
    fingerprint: [u8; 32],
    deadline: Instant,
}

impl Previews {
    fn store(&self, id: Uuid, preview: Preview) -> ApiResult<()> {
        let mut previews = self.0.lock().map_err(|_| ApiError::internal())?;
        let now = Instant::now();
        previews.retain(|_, item| {
            item.deadline > now
                && (item.session != preview.session || item.presentation != preview.presentation)
        });
        if previews.len() >= MAX_PREVIEWS
            && let Some(oldest) = previews
                .iter()
                .min_by_key(|(_, item)| item.deadline)
                .map(|(id, _)| *id)
        {
            previews.remove(&oldest);
        }
        previews.insert(id, preview);
        Ok(())
    }

    fn consume(&self, id: Uuid, principal: &Principal, presentation: Uuid) -> ApiResult<Preview> {
        let mut previews = self.0.lock().map_err(|_| ApiError::internal())?;
        let Entry::Occupied(entry) = previews.entry(id) else {
            return Err(stale_preview());
        };
        let preview = entry.get();
        if preview.session != principal.session_digest() || preview.presentation != presentation {
            return Err(ApiError::missing());
        }
        let preview = entry.remove();
        if preview.deadline <= Instant::now() {
            return Err(stale_preview());
        }
        Ok(preview)
    }
}

fn stale_preview() -> ApiError {
    ApiError::conflict("RECAP_PREVIEW_STALE", "摘录预览已失效，请重新预览")
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum ExcerptInput {
    Preview {
        version: i64,
        from: String,
        to: String,
        progress_ids: Vec<Uuid>,
    },
    Confirm {
        preview_id: Uuid,
    },
}

fn has_jump(text: &str) -> bool {
    let decoded = percent_decode_str(text)
        .decode_utf8_lossy()
        .to_ascii_lowercase();
    decoded.contains("://")
        || [
            "/api/",
            "/journals",
            "/reports",
            "/guidance",
            "/tasks",
            "/planning",
            "/topics",
            "/research",
            "/my-research",
            "/people/",
            "/presentations/",
            "/meetings/",
        ]
        .iter()
        .any(|path| decoded.contains(path))
}

#[derive(Serialize, sqlx::FromRow)]
struct ExcerptSource {
    progress_id: Uuid,
    source_id: Uuid,
    member_since: Option<DateTime<Utc>>,
    task_version: Option<i64>,
    task_membership: Option<Uuid>,
    progress_membership: Option<Uuid>,
    journal_revision: Option<i64>,
}

async fn excerpt_fingerprint(
    db: &mut PgConnection,
    student: Uuid,
    excerpts: &[Conclusion],
) -> ApiResult<[u8; 32]> {
    // The current projection can look identical after a task returns to its original
    // assignee or a student rejoins the group or a topic. Include the membership periods.
    let sources: Vec<ExcerptSource> = sqlx::query_as(
        "SELECT p.id AS progress_id, p.source_id, wm.started_at AS member_since,
                t.version AS task_version,
                task_member.id AS task_membership, progress_member.id AS progress_membership,
                j.revision AS journal_revision
         FROM labtrack.weekly_report_effective_progress p
         LEFT JOIN labtrack.weekly_report_membership wm
            ON wm.student_id = p.student_id AND wm.ended_at IS NULL
         LEFT JOIN labtrack.task t ON t.id = p.task_id
         LEFT JOIN labtrack.topic_membership task_member
            ON task_member.topic_id = t.topic_id AND task_member.student_id = p.student_id
           AND task_member.ended_at IS NULL
         LEFT JOIN labtrack.topic_membership progress_member
            ON progress_member.topic_id = p.effective_topic_id AND progress_member.student_id = p.student_id
           AND progress_member.ended_at IS NULL
         LEFT JOIN labtrack.journal j
            ON p.source_kind = 'journal' AND j.id = p.source_id AND j.student_id = p.student_id
         WHERE p.student_id = $1 AND p.id = ANY($2)
         ORDER BY p.id",
    )
    .bind(student)
    .bind(excerpts.iter().map(|item| item.id).collect::<Vec<_>>())
    .fetch_all(db)
    .await?;
    let versions_and_text = excerpts
        .iter()
        .map(|item| (item.version, item))
        .collect::<Vec<_>>();
    let snapshot =
        serde_json::to_vec(&(versions_and_text, sources)).map_err(|_| ApiError::internal())?;
    Ok(Sha256::digest(snapshot).into())
}

async fn selected_conclusions(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
    period: Period,
    selection: &[Uuid],
) -> ApiResult<Option<Vec<Conclusion>>> {
    let mut visible: HashMap<_, _> = conclusions(db, principal, student, period, Some(selection))
        .await?
        .into_iter()
        .map(|item| (item.id, item))
        .collect();
    Ok(selection.iter().map(|id| visible.remove(id)).collect())
}

async fn share_excerpts(
    State(app): State<App>,
    Extension(previews): Extension<Previews>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<ExcerptInput>,
) -> ApiResult<Response> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    let target = target(&mut tx, &principal, id, true).await?;
    let previous = previous_work(&mut tx, &target).await?;
    let previous_work = previous.as_ref().map(|work| work.id);
    match input {
        ExcerptInput::Preview {
            version,
            from,
            to,
            progress_ids,
        } => {
            if version < 1
                || !(1..=MAX_EXCERPTS).contains(&progress_ids.len())
                || progress_ids.iter().collect::<HashSet<_>>().len() != progress_ids.len()
            {
                return Err(ApiError::invalid());
            }
            if version != target.version {
                return Err(ApiError::stale());
            }
            let period = period(
                parse_date(&from)?,
                parse_date(&to)?,
                &target,
                previous.as_ref(),
            )?;
            let excerpts =
                selected_conclusions(&mut tx, &principal, target.student, period, &progress_ids)
                    .await?
                    .ok_or_else(ApiError::invalid)?;
            if excerpts.iter().any(|item| has_jump(&item.conclusion)) {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "INVALID_FIELDS",
                    "公开摘录只能包含纯文本，请取消选择含有链接的结论",
                ));
            }
            let preview_id = Uuid::new_v4();
            let expires_at = Utc::now() + PREVIEW_LIFETIME;
            previews.store(
                preview_id,
                Preview {
                    session: principal.session_digest().to_vec(),
                    presentation: id,
                    version,
                    meeting_version: target.meeting_version,
                    previous_work,
                    period,
                    selection: progress_ids,
                    fingerprint: excerpt_fingerprint(&mut tx, target.student, &excerpts).await?,
                    deadline: Instant::now() + PREVIEW_LIFETIME,
                },
            )?;
            Ok(Json(json!({
                "previewId": preview_id,
                "excerpts": excerpts.into_iter().map(|item| item.conclusion).collect::<Vec<_>>(),
                "expiresAt": expires_at
            }))
            .into_response())
        }
        ExcerptInput::Confirm { preview_id } => {
            let preview = previews.consume(preview_id, &principal, id)?;
            if target.version != preview.version
                || target.meeting_version != preview.meeting_version
                || previous_work != preview.previous_work
                || period(
                    preview.period.from,
                    preview.period.to,
                    &target,
                    previous.as_ref(),
                )
                .ok()
                    != Some(preview.period)
            {
                return Err(stale_preview());
            }
            let excerpts = selected_conclusions(
                &mut tx,
                &principal,
                target.student,
                preview.period,
                &preview.selection,
            )
            .await?
            .ok_or_else(stale_preview)?;
            if preview.fingerprint
                != excerpt_fingerprint(&mut tx, target.student, &excerpts).await?
                || preview.deadline <= Instant::now()
            {
                return Err(stale_preview());
            }
            let mut content: Vec<Value> = sqlx::query_scalar::<_, sqlx::types::Json<_>>(
                "SELECT body_blocks FROM labtrack.presentation WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?
            .0;
            content.extend(excerpts.into_iter().map(|item| {
                json!({
                    "type": "paragraph",
                    "content": [{"type": "text", "text": item.conclusion}]
                })
            }));
            let content = Value::Array(content);
            let inspection = blocks::inspect_document(&content)?;
            write_presentation_body(
                &mut tx,
                &principal,
                id,
                preview.version,
                content,
                inspection,
            )
            .await?;
            let detail = load_presentation_detail(&mut tx, &principal, id).await?;
            tx.commit().await?;
            Ok((StatusCode::CREATED, Json(detail)).into_response())
        }
    }
}
