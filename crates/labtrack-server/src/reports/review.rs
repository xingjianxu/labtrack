use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    api::{ApiError, ApiResult, Body, Params, Search, present},
    audit,
    identity::{App, Principal},
    notifications::{self, Delivery},
    planning::week_start,
    tasks::{self, TaskDetail},
    topics,
};

use super::{Stored, Tx, actor, date, fetch, monday, progress, require_row, text};

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/reports/{studentId}/{weekStart}/read", post(mark_read))
        .route(
            "/reports/{studentId}/{weekStart}/feedback",
            post(give_feedback),
        )
        .route("/reports/{studentId}/{weekStart}/tasks", post(create_task))
        .route("/progress/{id}/corrections", post(correct_progress))
        .route("/people/{personId}/progress", get(list_progress))
}

pub(super) fn advisor(principal: &Principal) -> bool {
    principal.effective.kind == "advisor"
}

fn require_advisor(principal: &Principal) -> ApiResult<()> {
    advisor(principal)
        .then_some(())
        .ok_or_else(ApiError::forbidden)
}

async fn lock_submitted_report(
    tx: &mut Tx,
    principal: &Principal,
    student: Uuid,
    week: &str,
    version: i64,
) -> ApiResult<Stored> {
    require_advisor(principal)?;
    if version < 1 {
        return Err(ApiError::invalid());
    }
    let week = monday(week)?;
    require_row(tx, principal, student, week).await?;
    let report = fetch(tx, student, week, true)
        .await?
        .filter(|report| report.submitted)
        .ok_or_else(|| ApiError::conflict("REPORT_DRAFT", "请先提交周报"))?;
    Ok(report)
}

async fn lock_report(
    tx: &mut Tx,
    principal: &Principal,
    student: Uuid,
    week: &str,
    version: i64,
) -> ApiResult<Stored> {
    let report = lock_submitted_report(tx, principal, student, week, version).await?;
    if report.version != version {
        return Err(ApiError::stale());
    }
    Ok(report)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Version {
    version: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Read {
    version: i64,
    read_at: DateTime<Utc>,
}

pub(super) async fn read_at(
    db: &mut PgConnection,
    principal: &Principal,
    report: Uuid,
    version: i64,
) -> ApiResult<Option<DateTime<Utc>>> {
    if !advisor(principal) {
        return Ok(None);
    }
    Ok(sqlx::query_scalar(
        "SELECT read_at FROM labtrack.weekly_report_read
         WHERE report_id = $1 AND version = $2 AND advisor_account_id = $3",
    )
    .bind(report)
    .bind(version)
    .bind(principal.effective.account_id)
    .fetch_optional(db)
    .await?)
}

async fn mark_read(
    State(app): State<App>,
    headers: HeaderMap,
    Params((student, week)): Params<(Uuid, String)>,
    Body(input): Body<Version>,
) -> ApiResult<Json<Read>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let report = lock_report(&mut tx, &principal, student, &week, input.version).await?;
    let at = sqlx::query_scalar(
        "INSERT INTO labtrack.weekly_report_read (report_id, version, advisor_account_id)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING read_at",
    )
    .bind(report.id)
    .bind(report.version)
    .bind(principal.effective.account_id)
    .fetch_optional(&mut *tx)
    .await?;
    let read_at = if let Some(at) = at {
        audit::record(
            &mut tx,
            Some(principal.actors()),
            "weekly_report_read",
            Some(report.id),
            "success",
            json!({ "version": report.version }),
        )
        .await?;
        at
    } else {
        read_at(&mut tx, &principal, report.id, report.version)
            .await?
            .ok_or_else(ApiError::internal)?
    };
    tx.commit().await?;
    Ok(Json(Read {
        version: report.version,
        read_at,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Comment {
    version: i64,
    body: String,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(super) struct Feedback {
    id: Uuid,
    version: i64,
    body: String,
    advisor_id: Uuid,
    advisor_name: String,
    created_at: DateTime<Utc>,
}

pub(super) async fn feedback(
    db: &mut PgConnection,
    report: Uuid,
    version: i64,
) -> ApiResult<Vec<Feedback>> {
    Ok(sqlx::query_as(
        "SELECT f.*, p.name AS advisor_name FROM labtrack.weekly_report_feedback f
         JOIN labtrack.person p ON p.id = f.advisor_id
         WHERE f.report_id = $1 AND f.version <= $2 ORDER BY f.created_at, f.id",
    )
    .bind(report)
    .bind(version)
    .fetch_all(db)
    .await?)
}

fn require_text(value: &str) -> ApiResult<String> {
    let value = text(value)?;
    if value.is_empty() {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

async fn give_feedback(
    State(app): State<App>,
    headers: HeaderMap,
    Params((student, week)): Params<(Uuid, String)>,
    Body(input): Body<Comment>,
) -> ApiResult<(StatusCode, Json<Feedback>)> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let report = lock_report(&mut tx, &principal, student, &week, input.version).await?;
    let body = require_text(&input.body)?;
    let (id, created_at) = sqlx::query_as(
        "INSERT INTO labtrack.weekly_report_feedback (report_id, version, advisor_id, body)
         VALUES ($1, $2, $3, $4) RETURNING id, created_at",
    )
    .bind(report.id)
    .bind(report.version)
    .bind(principal.effective.person_id)
    .bind(&body)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "weekly_report_feedback",
        Some(report.id),
        "success",
        json!({ "feedbackId": id, "version": report.version }),
    )
    .await?;
    notify(
        &mut tx,
        &principal,
        student,
        (report.id, id, created_at),
        "周报收到导师反馈",
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(Feedback {
            id,
            version: report.version,
            body,
            advisor_id: principal.effective.person_id,
            advisor_name: principal.effective.name,
            created_at,
        }),
    ))
}

async fn notify(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
    (report, event, at): (Uuid, Uuid, DateTime<Utc>),
    message: &str,
) -> ApiResult<()> {
    notifications::dispatch(
        db,
        principal,
        Delivery {
            source_kind: "weekly_report",
            source_id: report,
            event_id: event,
            occurred_at: at,
            message,
            broadcast_advisors: false,
            directed_people: &[student],
            include_departed_direct: false,
        },
    )
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Correction {
    version: i64,
    reason: String,
    valid: bool,
    // A supplied null is a decision to record independent progress.
    #[serde(deserialize_with = "Option::deserialize")]
    topic_id: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct LockedProgress {
    origin_report_id: Uuid,
    week_start: NaiveDate,
    topic_id: Option<Uuid>,
    valid: bool,
    withdrawn: bool,
    version: i64,
}

async fn correct_progress(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Correction>,
) -> ApiResult<Json<progress::Progress>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    require_advisor(&principal)?;
    let version = input
        .version
        .checked_add(1)
        .filter(|_| input.version >= 1)
        .ok_or_else(ApiError::invalid)?;
    let reason = require_text(&input.reason)?;
    let student =
        sqlx::query_scalar("SELECT student_id FROM labtrack.weekly_report_progress WHERE id = $1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
    progress::lock_student(&mut tx, student).await?;
    let current: LockedProgress = sqlx::query_as(
        "SELECT origin_report_id, week_start, effective_topic_id AS topic_id, valid,
                (withdrawn_at IS NOT NULL) AS withdrawn, version
         FROM labtrack.weekly_report_progress WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if current.version != input.version {
        return Err(ApiError::stale());
    }
    if current.withdrawn {
        return Err(ApiError::conflict("PROGRESS_WITHDRAWN", "该进展已撤回"));
    }
    if let Some(topic) = input.topic_id.filter(|id| Some(*id) != current.topic_id) {
        let invalid_topic = || {
            ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "INVALID_FIELDS",
                "请选择学生在进展发生周参加且当前可用的课题",
            )
        };
        if let Err(error) = topics::require_readable(&mut tx, &principal, topic).await {
            return Err(if error.status == StatusCode::NOT_FOUND {
                invalid_topic()
            } else {
                error
            });
        }
        if progress::eligible_topics(&mut tx, student, current.week_start, Some(topic))
            .await?
            .is_empty()
        {
            return Err(invalid_topic());
        }
    }
    sqlx::query(
        "UPDATE labtrack.weekly_report_progress
         SET valid = $2, corrected = true, corrected_topic_id = $3, version = $4 WHERE id = $1",
    )
    .bind(id)
    .bind(input.valid)
    .bind(input.topic_id)
    .bind(version)
    .execute(&mut *tx)
    .await?;
    let (correction, at) = sqlx::query_as(
        "INSERT INTO labtrack.weekly_progress_correction
             (progress_id, version, advisor_id, reason, previous_valid, valid, previous_topic_id, topic_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at",
    )
    .bind(id)
    .bind(version)
    .bind(principal.effective.person_id)
    .bind(reason)
    .bind(current.valid)
    .bind(input.valid)
    .bind(current.topic_id)
    .bind(input.topic_id)
    .fetch_one(&mut *tx)
    .await?;
    crate::research::alerts::refresh_student(&mut tx, student).await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "weekly_progress_correct",
        Some(id),
        "success",
        json!({ "correctionId": correction, "version": version, "weekStart": current.week_start }),
    )
    .await?;
    notify(
        &mut tx,
        &principal,
        student,
        (current.origin_report_id, correction, at),
        "导师已纠正周报进展",
    )
    .await?;
    let mut items = progress::read(&mut tx, student, &[id]).await?;
    progress::review_details(&mut tx, &mut items, Some(student)).await?;
    progress::trim_progress(&mut tx, &principal, &mut items).await?;
    let item = items.pop().ok_or_else(ApiError::internal)?;
    tx.commit().await?;
    Ok(Json(item))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProgressFilter {
    #[serde(default, deserialize_with = "present")]
    from: Option<String>,
    #[serde(default, deserialize_with = "present")]
    to: Option<String>,
    #[serde(default, deserialize_with = "present")]
    topic_id: Option<Uuid>,
}

async fn list_progress(
    State(app): State<App>,
    headers: HeaderMap,
    Params(student): Params<Uuid>,
    Search(filter): Search<ProgressFilter>,
) -> ApiResult<Json<Vec<progress::Progress>>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let from = filter.from.as_deref().map(date).transpose()?;
    let to = filter.to.as_deref().map(date).transpose()?;
    if from.zip(to).is_some_and(|(from, to)| from > to) {
        return Err(ApiError::invalid());
    }
    Ok(Json(
        progress::effective(
            &mut tx,
            &principal,
            student,
            from.map(week_start),
            to.map(week_start),
            filter.topic_id,
        )
        .await?,
    ))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssignTask {
    version: i64,
    #[serde(default, deserialize_with = "present")]
    request_id: Option<Uuid>,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    expected_outcome: String,
    #[serde(default)]
    priority: tasks::Priority,
    due_date: Option<String>,
    topic_id: Option<Uuid>,
}

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct FollowUpTask {
    id: Uuid,
    title: String,
}

pub(super) async fn task_topics(
    db: &mut PgConnection,
    student: Uuid,
) -> ApiResult<Vec<progress::EligibleTopic>> {
    Ok(tasks::assignable_topics(db, student)
        .await?
        .into_iter()
        .map(|topic| progress::EligibleTopic {
            id: topic.id,
            title: topic.title,
        })
        .collect())
}

pub(super) async fn follow_up_ids(
    db: &mut PgConnection,
    report: Uuid,
    version: i64,
) -> ApiResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT task_id FROM labtrack.weekly_report_task WHERE report_id = $1 AND version <= $2
         ORDER BY created_at, task_id",
    )
    .bind(report)
    .bind(version)
    .fetch_all(db)
    .await?)
}

pub(super) async fn follow_up_tasks(
    db: &mut PgConnection,
    visible_ids: &[Uuid],
) -> ApiResult<Vec<FollowUpTask>> {
    if visible_ids.is_empty() {
        return Ok(Vec::new());
    }
    Ok(sqlx::query_as(
        "SELECT t.id, t.title FROM unnest($1::uuid[]) WITH ORDINALITY listed(id, position)
         JOIN labtrack.task t ON t.id = listed.id ORDER BY listed.position",
    )
    .bind(visible_ids)
    .fetch_all(db)
    .await?)
}

async fn create_task(
    State(app): State<App>,
    headers: HeaderMap,
    Params((student, week)): Params<(Uuid, String)>,
    Body(input): Body<AssignTask>,
) -> ApiResult<(StatusCode, Json<TaskDetail>)> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    // Lock the report before looking up the receipt. A new revision cannot invalidate
    // the result of a command that was already committed for an older revision.
    let report = lock_submitted_report(&mut tx, &principal, student, &week, input.version).await?;
    let advisor = principal.effective.person_id;
    let mut request_hash = None;
    if let Some(request_id) = input.request_id {
        let hash =
            Sha256::digest(serde_json::to_vec(&input).map_err(|_| ApiError::invalid())?).to_vec();
        let existing: Option<(Uuid, Vec<u8>)> = sqlx::query_as(
            "SELECT task_id, request_hash FROM labtrack.weekly_report_task
             WHERE report_id = $1 AND version = $2 AND advisor_id = $3 AND request_id = $4",
        )
        .bind(report.id)
        .bind(input.version)
        .bind(advisor)
        .bind(request_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((id, previous)) = existing {
            if previous != hash {
                return Err(ApiError::conflict(
                    "REPORT_TASK_REQUEST_REUSED",
                    "此请求标识已用于其他交办内容",
                ));
            }
            let access = tasks::Access::for_principal(&principal)?;
            let task = tasks::read_task(&mut tx, id, access).await?;
            return Ok((
                StatusCode::CREATED,
                Json(tasks::detail(&mut tx, task, access).await?),
            ));
        }
        request_hash = Some(hash);
    }
    if report.version != input.version {
        return Err(ApiError::stale());
    }
    let task = tasks::create_in_tx(
        &mut tx,
        &principal,
        tasks::CreateTask {
            title: input.title,
            description: input.description,
            expected_outcome: input.expected_outcome,
            priority: input.priority,
            due_date: input.due_date,
            assignee_id: Some(student),
            topic_id: input.topic_id,
        },
    )
    .await?;
    sqlx::query(
        "INSERT INTO labtrack.weekly_report_task (task_id, report_id, version, advisor_id, request_id, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(task.task.id)
    .bind(report.id)
    .bind(report.version)
    .bind(advisor)
    .bind(input.request_id)
    .bind(request_hash)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "weekly_report_create_task",
        Some(report.id),
        "success",
        json!({ "taskId": task.task.id, "version": report.version }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(task)))
}
