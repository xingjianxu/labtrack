mod aggregate;
pub(crate) mod progress;
mod review;

use std::collections::{BTreeMap, BTreeSet};

use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::{DateTime, Datelike, Days, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction, types::Json as SqlJson};
use uuid::Uuid;

use crate::{
    api::{ApiError, ApiResult, Body, Params, Search, present},
    audit,
    identity::{App, Principal, protected},
    planning::{self, PlanInput, week_start},
    research::alerts,
    tasks,
};

use aggregate::{Aggregate, Visible};

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/reports", get(list))
            .route("/reports/{studentId}/{weekStart}", get(detail).put(save))
            .route("/reports/{studentId}/{weekStart}/submit", post(submit))
            .route("/reports/{studentId}/{weekStart}/revisions", post(revise))
            .merge(review::routes())
            .with_state(app.clone()),
        app,
    )
}

type Tx = Transaction<'static, Postgres>;

async fn actor(app: &App, headers: &HeaderMap) -> ApiResult<(Tx, Principal)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    principal.full()?;
    if !matches!(principal.effective.kind.as_str(), "advisor" | "student") {
        return Err(ApiError::forbidden());
    }
    Ok((tx, principal))
}

fn student_scope(principal: &Principal, requested: Option<Uuid>) -> ApiResult<Option<Uuid>> {
    if principal.effective.kind == "advisor" {
        return Ok(requested);
    }
    let id = principal.effective.person_id;
    if requested.is_some_and(|student| student != id) {
        return Err(ApiError::missing());
    }
    Ok(Some(id))
}

pub(crate) fn date(input: &str) -> ApiResult<NaiveDate> {
    let date: NaiveDate = input.parse().map_err(|_| ApiError::invalid())?;
    if input.len() != 10 || date.year() < 1 || date.to_string() != input {
        return Err(ApiError::invalid());
    }
    Ok(date)
}

fn monday(input: &str) -> ApiResult<NaiveDate> {
    let date = date(input)?;
    if week_start(date) != date {
        return Err(ApiError::invalid());
    }
    Ok(date)
}

#[derive(Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum ReportState {
    Draft,
    Submitted,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    student_id: Uuid,
    student_name: String,
    week_start: NaiveDate,
    version: i64,
    state: ReportState,
    required: bool,
    missing: bool,
    can_edit: bool,
    read_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Calendar {
    current_week: NaiveDate,
    enabled_week: NaiveDate,
}

async fn calendar(db: &mut PgConnection) -> ApiResult<Calendar> {
    Ok(sqlx::query_as(
        "SELECT date_trunc('week', transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AS current_week,
                date_trunc('week', enabled_at AT TIME ZONE 'Asia/Shanghai')::date AS enabled_week
         FROM labtrack.weekly_report_settings",
    )
    .fetch_one(db)
    .await?)
}

async fn rows(
    db: &mut PgConnection,
    principal: &Principal,
    student: Option<Uuid>,
    calendar: &Calendar,
    week: NaiveDate,
    missing_for: Option<Uuid>,
) -> ApiResult<Vec<Row>> {
    if week < calendar.enabled_week || week > calendar.current_week {
        return Ok(Vec::new());
    }
    let writer = (principal.effective.kind == "student").then_some(principal.effective.person_id);
    let reader = review::advisor(principal).then_some(principal.effective.account_id);
    Ok(sqlx::query_as(
        "WITH bounds AS (
             SELECT $1::date::timestamp AT TIME ZONE 'Asia/Shanghai' AS starts,
                    ($1::date + 7)::timestamp AT TIME ZONE 'Asia/Shanghai' AS ends
         ), eligible AS (
             SELECT m.student_id,
                    bool_or(m.started_at <= b.starts AND s.enabled_at <= b.starts
                         AND (m.ended_at IS NULL OR m.ended_at >= b.ends)) AS required
             FROM labtrack.weekly_report_membership m
             CROSS JOIN labtrack.weekly_report_settings s CROSS JOIN bounds b
             WHERE ($3::uuid IS NULL OR m.student_id = $3) AND m.started_at < b.ends
               AND s.enabled_at < b.ends AND (m.ended_at IS NULL
                   OR m.ended_at > GREATEST(m.started_at, s.enabled_at, b.starts))
             GROUP BY m.student_id
         )
         SELECT p.id AS student_id, p.name AS student_name, $1::date AS week_start,
                COALESCE(r.version, 1) AS version,
                CASE WHEN r.submitted THEN 'submitted' ELSE 'draft' END AS state,
                COALESCE(e.required, false) AS required,
                COALESCE(e.required, false) AND $1::date < $2 AND NOT COALESCE(r.submitted, false) AS missing,
                COALESCE(p.id = $4 AND p.in_group AND e.student_id IS NOT NULL, false) AS can_edit,
                seen.read_at
         FROM labtrack.person p LEFT JOIN eligible e ON e.student_id = p.id
         LEFT JOIN labtrack.person advisor ON advisor.id = p.advisor_id
         LEFT JOIN labtrack.weekly_report r ON r.student_id = p.id AND r.week_start = $1
         LEFT JOIN labtrack.weekly_report_read seen
             ON seen.report_id = r.id AND seen.version = r.version AND seen.advisor_account_id = $5
         WHERE p.kind = 'student' AND ($3::uuid IS NULL OR p.id = $3)
           AND (e.student_id IS NOT NULL OR r.id IS NOT NULL)
           AND ($6::uuid IS NULL OR EXISTS (
               SELECT FROM labtrack.research_required_report required
               JOIN labtrack.research_advising current_advising ON current_advising.student_id = required.student_id
               WHERE required.student_id = p.id AND required.week_start = $1 AND $1::date < $2
                 AND NOT required.submitted
                 AND (current_advising.advisor_id IS NULL OR current_advising.advisor_id = $6)
           ))
         ORDER BY NULLIF(left(p.enrollment_month, 4), '0000')::integer DESC NULLS LAST,
                  advisor.name COLLATE pg_catalog.\"zh-x-icu\" NULLS LAST,
                  CASE p.degree WHEN 'bachelor' THEN 1 WHEN 'academic_master' THEN 2
                       WHEN 'professional_master' THEN 3 WHEN 'phd' THEN 4 ELSE 5 END,
                  p.name COLLATE pg_catalog.\"zh-x-icu\", p.id",
    )
    .bind(week)
    .bind(calendar.current_week)
    .bind(student)
    .bind(writer)
    .bind(reader)
    .bind(missing_for)
    .fetch_all(db)
    .await?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    student_id: Option<Uuid>,
    week_start: Option<String>,
    assigned_missing: Option<bool>,
}

#[derive(Serialize)]
struct List {
    #[serde(flatten)]
    calendar: Calendar,
    items: Vec<Row>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<List>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let missing_for = if filter.assigned_missing.unwrap_or(false) {
        if !review::advisor(&principal) {
            return Err(ApiError::forbidden());
        }
        Some(principal.effective.person_id)
    } else {
        None
    };
    let student = student_scope(&principal, filter.student_id)?;
    let calendar = calendar(&mut tx).await?;
    let week = filter
        .week_start
        .as_deref()
        .map(monday)
        .transpose()?
        .unwrap_or(calendar.current_week);
    if let Some(id) = filter.student_id {
        require_student(&mut tx, id).await?;
    }
    let items = rows(&mut tx, &principal, student, &calendar, week, missing_for).await?;
    Ok(Json(List { calendar, items }))
}

pub(crate) async fn require_student(db: &mut PgConnection, student: Uuid) -> ApiResult<()> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM labtrack.person WHERE id = $1 AND kind = 'student')",
    )
    .bind(student)
    .fetch_one(db)
    .await?;
    exists.then_some(()).ok_or_else(ApiError::missing)
}

async fn require_row(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
    week: NaiveDate,
) -> ApiResult<Row> {
    student_scope(principal, Some(student))?;
    let calendar = calendar(db).await?;
    rows(db, principal, Some(student), &calendar, week, None)
        .await?
        .pop()
        .ok_or_else(ApiError::missing)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Notes {
    summary: String,
    difficulties: String,
    no_progress_reason: String,
    next_plan_reason: String,
}

#[derive(sqlx::FromRow)]
pub(crate) struct EvidenceNotes {
    week_start: NaiveDate,
    version: i64,
    pub(crate) difficulties: Option<String>,
    pub(crate) no_progress_reason: Option<String>,
}

pub(crate) async fn evidence_notes(
    db: &mut PgConnection,
    student: Uuid,
    revisions: BTreeSet<(NaiveDate, i64)>,
) -> ApiResult<BTreeMap<(NaiveDate, i64), EvidenceNotes>> {
    if revisions.is_empty() {
        return Ok(BTreeMap::new());
    }
    let (weeks, versions): (Vec<_>, Vec<_>) = revisions.into_iter().unzip();
    let notes: Vec<EvidenceNotes> = sqlx::query_as(
        "SELECT r.week_start, s.version,
                NULLIF(s.snapshot #>> '{content,difficulties}', '') AS difficulties,
                NULLIF(s.snapshot #>> '{content,noProgressReason}', '') AS no_progress_reason
         FROM unnest($2::date[], $3::bigint[]) requested(week_start, version)
         JOIN labtrack.weekly_report r ON r.student_id = $1 AND r.week_start = requested.week_start
         JOIN labtrack.weekly_report_revision s ON s.report_id = r.id AND s.version = requested.version",
    )
    .bind(student)
    .bind(weeks)
    .bind(versions)
    .fetch_all(db)
    .await?;
    Ok(notes
        .into_iter()
        .map(|note| ((note.week_start, note.version), note))
        .collect())
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Content {
    #[serde(flatten)]
    notes: Notes,
    #[serde(rename = "progressDraft")]
    progress: Vec<progress::Input>,
    next_plans: Vec<PlanInput>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Write {
    version: i64,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    summary: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    difficulties: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    no_progress_reason: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    next_plan_reason: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    progress: Option<Vec<progress::Input>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    next_plans: Option<Vec<PlanInput>>,
}

fn text(value: &str) -> ApiResult<String> {
    if value.contains('\0') || value.chars().count() > 4000 {
        return Err(ApiError::invalid());
    }
    Ok(value.trim().to_owned())
}

impl Write {
    fn apply(self, content: &mut Content) -> ApiResult<bool> {
        for (field, input) in [
            (&mut content.notes.summary, self.summary),
            (&mut content.notes.difficulties, self.difficulties),
            (
                &mut content.notes.no_progress_reason,
                self.no_progress_reason,
            ),
            (&mut content.notes.next_plan_reason, self.next_plan_reason),
        ] {
            if let Some(input) = input {
                *field = text(&input)?;
            }
        }
        let changes_progress = self.progress.is_some();
        if let Some(progress) = self.progress {
            if progress.len() > 50 {
                return Err(ApiError::invalid());
            }
            content.progress = progress;
        }
        if let Some(plans) = self.next_plans {
            if plans.len() > 50 {
                return Err(ApiError::invalid());
            }
            for plan in &plans {
                plan.validate()?;
            }
            content.next_plans = plans;
        }
        Ok(changes_progress)
    }
}

#[derive(Deserialize, Serialize)]
struct Snapshot {
    content: Content,
    aggregate: Aggregate,
    progress: Vec<Uuid>,
    #[serde(default)]
    progress_at_submission: BTreeMap<Uuid, progress::AtSubmission>,
}

#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    draft: SqlJson<Content>,
    version: i64,
    submitted: bool,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Version {
    version: i64,
    submitted_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    #[serde(flatten)]
    row: Row,
    #[serde(flatten)]
    notes: Notes,
    #[serde(flatten)]
    aggregate: Aggregate,
    progress: Vec<progress::Progress>,
    eligible_topics: Vec<progress::EligibleTopic>,
    progress_draft: Vec<progress::Draft>,
    next_plans: Vec<DraftPlan>,
    submitted_at: Option<DateTime<Utc>>,
    history: Vec<Version>,
    can_review: bool,
    can_create_task: bool,
    task_topics: Vec<progress::EligibleTopic>,
    feedback: Vec<review::Feedback>,
    follow_up_tasks: Vec<review::FollowUpTask>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum DraftPlan {
    Ready(PlanInput),
    #[serde(rename_all = "camelCase")]
    Unavailable {
        unavailable: bool,
        goal: String,
        due_date: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionFilter {
    version: Option<i64>,
}

async fn detail(
    State(app): State<App>,
    headers: HeaderMap,
    Params((student, date)): Params<(Uuid, String)>,
    Search(filter): Search<RevisionFilter>,
) -> ApiResult<Json<Report>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let week = monday(&date)?;
    let row = require_row(&mut tx, &principal, student, week).await?;
    let stored = fetch(&mut tx, student, week, false).await?;
    Ok(Json(
        view(&mut tx, &principal, row, stored, filter.version, None).await?,
    ))
}

async fn fetch(
    db: &mut PgConnection,
    student: Uuid,
    week: NaiveDate,
    lock: bool,
) -> ApiResult<Option<Stored>> {
    let sql = if lock {
        "SELECT id, draft, version, submitted FROM labtrack.weekly_report WHERE student_id = $1 AND week_start = $2 FOR UPDATE"
    } else {
        "SELECT id, draft, version, submitted FROM labtrack.weekly_report WHERE student_id = $1 AND week_start = $2"
    };
    Ok(sqlx::query_as(sql)
        .bind(student)
        .bind(week)
        .fetch_optional(db)
        .await?)
}

async fn snapshot(
    db: &mut PgConnection,
    id: Uuid,
    version: i64,
) -> ApiResult<(Snapshot, DateTime<Utc>)> {
    let (SqlJson(snapshot), time) = sqlx::query_as(
        "SELECT snapshot, submitted_at FROM labtrack.weekly_report_revision WHERE report_id = $1 AND version = $2",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)?;
    Ok((snapshot, time))
}

async fn view(
    db: &mut PgConnection,
    principal: &Principal,
    mut row: Row,
    stored: Option<Stored>,
    version: Option<i64>,
    draft_aggregate: Option<Aggregate>,
) -> ApiResult<Report> {
    if version.is_some_and(|version| version < 1) {
        return Err(ApiError::invalid());
    }
    let student = row.student_id;
    let mut history = Vec::new();
    let mut feedback = Vec::new();
    let mut follow_up_ids = Vec::new();
    let can_review = review::advisor(principal)
        && version.is_none()
        && stored.as_ref().is_some_and(|record| record.submitted);
    row.version = stored.as_ref().map_or(1, |record| record.version);
    let (mut original, submitted_at) = if let Some(record) =
        stored.as_ref().filter(|record| record.submitted)
    {
        row.version = version.unwrap_or(record.version);
        row.state = ReportState::Submitted;
        row.missing = false;
        row.can_edit &= version.is_none();
        row.read_at = review::read_at(db, principal, record.id, row.version).await?;
        let (snapshot, time) = snapshot(db, record.id, row.version).await?;
        history = sqlx::query_as(
            "SELECT version, submitted_at FROM labtrack.weekly_report_revision WHERE report_id = $1 ORDER BY version",
        )
        .bind(record.id)
        .fetch_all(&mut *db)
        .await?;
        feedback = review::feedback(db, record.id, row.version).await?;
        follow_up_ids = review::follow_up_ids(db, record.id, row.version).await?;
        (snapshot, Some(time))
    } else {
        if version.is_some() {
            return Err(ApiError::missing());
        }
        (
            Snapshot {
                content: stored.map_or_else(Content::default, |record| record.draft.0),
                aggregate: if let Some(aggregate) = draft_aggregate {
                    aggregate
                } else {
                    aggregate::load(db, student, row.week_start).await?
                },
                progress: Vec::new(),
                progress_at_submission: BTreeMap::new(),
            },
            None,
        )
    };
    let mut progress = progress::read(db, student, &original.progress).await?;
    progress::review_details(db, &mut progress, can_review.then_some(student)).await?;
    if version.is_some() {
        for item in &mut progress {
            if let Some(at_submission) = original.progress_at_submission.get(&item.id) {
                item.restore_snapshot(at_submission);
            }
        }
    }
    let mut references = References::load(
        db,
        student,
        &original.aggregate,
        &original.content,
        &progress,
    )
    .await?;
    references.tasks.extend(&follow_up_ids);
    let visible = Visible::load(
        db,
        principal,
        &references.tasks,
        &references.topics,
        &references.logs,
    )
    .await?;
    follow_up_ids.retain(|&id| visible.task(id));
    let follow_up_tasks = review::follow_up_tasks(db, &follow_up_ids).await?;
    original.aggregate.trim(&visible);
    for item in &mut progress {
        item.trim(&visible);
    }
    let progress_draft =
        progress::project_draft(db, student, original.content.progress, &visible).await?;
    let mut next_plans = Vec::new();
    for plan in original.content.next_plans {
        if let Some(task_id) = plan.task_id
            && (!visible.task(task_id)
                || !planning::can_link_existing(db, student, task_id).await?)
        {
            next_plans.push(DraftPlan::Unavailable {
                unavailable: true,
                goal: plan.goal,
                due_date: plan.due_date,
            });
        } else {
            next_plans.push(DraftPlan::Ready(plan));
        }
    }
    let eligible_topics = if row.can_edit {
        progress::eligible_topics(db, student, row.week_start, None).await?
    } else {
        Vec::new()
    };
    let can_create_task = can_review
        && sqlx::query_scalar::<_, bool>("SELECT labtrack.active_task_student($1)")
            .bind(student)
            .fetch_one(&mut *db)
            .await?;
    let task_topics = if can_create_task {
        review::task_topics(db, student).await?
    } else {
        Vec::new()
    };
    Ok(Report {
        row,
        notes: original.content.notes,
        aggregate: original.aggregate,
        progress,
        eligible_topics,
        progress_draft,
        next_plans,
        submitted_at,
        history,
        can_review,
        can_create_task,
        task_topics,
        feedback,
        follow_up_tasks,
    })
}

#[derive(Default)]
struct References {
    tasks: BTreeSet<Uuid>,
    topics: BTreeSet<Uuid>,
    logs: BTreeSet<aggregate::LogVersion>,
}

impl References {
    async fn load(
        db: &mut PgConnection,
        student: Uuid,
        aggregate: &Aggregate,
        content: &Content,
        progress: &[progress::Progress],
    ) -> ApiResult<Self> {
        let mut references = Self::default();
        let Self {
            tasks,
            topics,
            logs,
        } = &mut references;
        aggregate.references(tasks, topics, logs);
        for item in progress {
            item.references(tasks, topics, logs);
        }
        progress::draft_references(db, student, &content.progress, tasks, topics, logs).await?;
        tasks.extend(content.next_plans.iter().filter_map(|plan| plan.task_id));
        Ok(references)
    }
}

async fn lock_sources(
    db: &mut PgConnection,
    student: Uuid,
    aggregate: &Aggregate,
    content: &Content,
    progress: &[Uuid],
) -> ApiResult<()> {
    let progress = progress::read(db, student, progress).await?;
    let references = References::load(db, student, aggregate, content, &progress).await?;
    // Batch task changes lock rows by ID. Acquire all existing sources in that order before
    // progress validation or week-plan creation checks individual tasks.
    tasks::lock_tasks(db, &references.tasks.into_iter().collect::<Vec<_>>()).await
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Action {
    Save,
    Submit,
    Revise,
}

async fn save(
    State(app): State<App>,
    headers: HeaderMap,
    Params(key): Params<(Uuid, String)>,
    Body(input): Body<Write>,
) -> ApiResult<Json<Report>> {
    write(app, headers, key, input, Action::Save).await
}

async fn submit(
    State(app): State<App>,
    headers: HeaderMap,
    Params(key): Params<(Uuid, String)>,
    Body(input): Body<Write>,
) -> ApiResult<Json<Report>> {
    write(app, headers, key, input, Action::Submit).await
}

async fn revise(
    State(app): State<App>,
    headers: HeaderMap,
    Params(key): Params<(Uuid, String)>,
    Body(input): Body<Write>,
) -> ApiResult<Json<Report>> {
    write(app, headers, key, input, Action::Revise).await
}

fn json_contains_nul(value: &Value) -> bool {
    match value {
        Value::String(value) => value.contains('\0'),
        Value::Array(values) => values.iter().any(json_contains_nul),
        Value::Object(values) => values
            .iter()
            .any(|(key, value)| key.contains('\0') || json_contains_nul(value)),
        _ => false,
    }
}

async fn write(
    app: App,
    headers: HeaderMap,
    (student, date): (Uuid, String),
    input: Write,
    action: Action,
) -> ApiResult<Json<Report>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let week = monday(&date)?;
    let mut row = require_row(&mut tx, &principal, student, week).await?;
    if !row.can_edit {
        return Err(ApiError::forbidden());
    }
    let version = input
        .version
        .checked_add(1)
        .filter(|_| input.version >= 1)
        .ok_or_else(ApiError::invalid)?;
    let request = serde_json::to_value(&input).map_err(|_| ApiError::invalid())?;
    if json_contains_nul(&request) {
        return Err(ApiError::invalid());
    }
    // A student may reference the same progress from multiple reports.
    progress::lock_student(&mut tx, student).await?;
    sqlx::query(
        "INSERT INTO labtrack.weekly_report (student_id, week_start) VALUES ($1, $2)
         ON CONFLICT (student_id, week_start) DO NOTHING",
    )
    .bind(student)
    .bind(week)
    .execute(&mut *tx)
    .await?;
    let stored = fetch(&mut tx, student, week, true)
        .await?
        .ok_or_else(ApiError::missing)?;
    if action != Action::Save && input.version < stored.version {
        let retry: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM labtrack.weekly_report_revision
             WHERE report_id = $1 AND version = $2 AND is_revision = $3 AND request = $4)",
        )
        .bind(stored.id)
        .bind(version)
        .bind(action == Action::Revise)
        .bind(SqlJson(&request))
        .fetch_one(&mut *tx)
        .await?;
        if retry {
            let historical = (stored.version != version).then_some(version);
            let report = view(&mut tx, &principal, row, Some(stored), historical, None).await?;
            tx.commit().await?;
            return Ok(Json(report));
        }
    }
    if input.version != stored.version {
        return Err(ApiError::stale());
    }
    if (action == Action::Revise) != stored.submitted {
        return Err(if stored.submitted {
            ApiError::conflict("REPORT_SUBMITTED", "周报已提交，请创建修订")
        } else {
            ApiError::conflict("REPORT_DRAFT", "请先提交周报")
        });
    }

    let id = stored.id;
    let (action_name, draft_aggregate) = match action {
        Action::Save => {
            let aggregate = save_content(&mut tx, &principal, week, stored, input, version).await?;
            ("weekly_report_save", Some(aggregate))
        }
        Action::Submit | Action::Revise => {
            submit_content(&mut tx, &principal, week, stored, input, action, request).await?;
            alerts::refresh_student(&mut tx, student).await?;
            let name = if action == Action::Revise {
                "weekly_report_revise"
            } else {
                "weekly_report_submit"
            };
            (name, None)
        }
    };
    audit::record(
        &mut tx,
        Some(principal.actors()),
        action_name,
        Some(id),
        "success",
        json!({ "studentId": student, "weekStart": week, "version": version }),
    )
    .await?;
    row.version = version;
    let updated = fetch(&mut tx, student, week, false).await?;
    let report = view(&mut tx, &principal, row, updated, None, draft_aggregate).await?;
    tx.commit().await?;
    Ok(Json(report))
}

async fn save_content(
    db: &mut PgConnection,
    principal: &Principal,
    week: NaiveDate,
    stored: Stored,
    input: Write,
    version: i64,
) -> ApiResult<Aggregate> {
    let mut content = stored.draft.0;
    let changes_plans = input.next_plans.is_some();
    let changes_progress = input.apply(&mut content)?;
    let student = principal.effective.person_id;
    let aggregate = aggregate::load(db, student, week).await?;
    lock_sources(db, student, &aggregate, &content, &[]).await?;
    if changes_progress {
        progress::validate(db, principal, stored.id, week, &mut content.progress).await?;
    }
    if changes_plans {
        for task_id in content
            .next_plans
            .iter()
            .filter_map(|plan| plan.task_id)
            .collect::<BTreeSet<_>>()
        {
            if !planning::can_link_existing(db, student, task_id).await? {
                return Err(ApiError::missing());
            }
        }
    }
    sqlx::query("UPDATE labtrack.weekly_report SET version = $2, draft = $3 WHERE id = $1")
        .bind(stored.id)
        .bind(version)
        .bind(SqlJson(content))
        .execute(db)
        .await?;
    Ok(aggregate)
}

async fn submit_content(
    tx: &mut Tx,
    principal: &Principal,
    week: NaiveDate,
    stored: Stored,
    input: Write,
    action: Action,
    request: Value,
) -> ApiResult<()> {
    let student = principal.effective.person_id;
    let id = stored.id;
    let version = stored.version + 1;
    let mut report = if action == Action::Revise {
        snapshot(tx, id, stored.version).await?.0
    } else {
        Snapshot {
            content: stored.draft.0,
            aggregate: aggregate::load(tx, student, week).await?,
            progress: Vec::new(),
            progress_at_submission: BTreeMap::new(),
        }
    };
    let replaces_plans = input.next_plans.is_some();
    let replaces_progress = input.apply(&mut report.content)?;
    lock_sources(
        tx,
        student,
        &report.aggregate,
        &report.content,
        &report.progress,
    )
    .await?;
    if action == Action::Submit || replaces_progress {
        let lines = std::mem::take(&mut report.content.progress);
        report.progress = progress::publish(tx, principal, id, week, lines)
            .await
            .map_err(|error| {
                unavailable_source(
                    error,
                    replaces_progress,
                    "部分进展来源已不可用，请移除或更换后再提交",
                )
            })?;
    }
    if report.content.notes.summary.is_empty()
        || (report.progress.is_empty() && report.content.notes.no_progress_reason.is_empty())
    {
        return Err(ApiError::invalid());
    }
    let next = week + Days::new(7);
    for item in std::mem::take(&mut report.content.next_plans) {
        let item_id = planning::create_in_tx(tx, principal, student, next, item)
            .await
            .map_err(|error| {
                unavailable_source(
                    error,
                    replaces_plans,
                    "部分下周计划关联任务已不可用，请移除或更换后再提交",
                )
            })?;
        report
            .aggregate
            .next_items
            .extend(planning::snapshots(tx, student, Some(next), Some(item_id)).await?);
    }
    if report.aggregate.next_items.is_empty() && report.content.notes.next_plan_reason.is_empty() {
        return Err(ApiError::invalid());
    }
    if action == Action::Revise && replaces_progress {
        progress::withdraw(tx, id, &report.progress).await?;
    }
    report.progress_at_submission =
        progress::capture_at_submission(tx, student, &report.progress).await?;
    persist(tx, id, version, action, request, report).await
}

fn unavailable_source(error: ApiError, explicit: bool, message: &'static str) -> ApiError {
    if !explicit && error.status == StatusCode::NOT_FOUND {
        return ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "INVALID_FIELDS", message);
    }
    error
}

async fn persist(
    db: &mut PgConnection,
    id: Uuid,
    version: i64,
    action: Action,
    request: Value,
    snapshot: Snapshot,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.weekly_report_revision (report_id, version, is_revision, request, snapshot)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(id)
    .bind(version)
    .bind(action == Action::Revise)
    .bind(SqlJson(request))
    .bind(SqlJson(snapshot))
    .execute(&mut *db)
    .await?;
    sqlx::query("UPDATE labtrack.weekly_report SET submitted = true, version = $2, draft = '{}' WHERE id = $1")
        .bind(id)
        .bind(version)
        .execute(db)
        .await?;
    Ok(())
}
