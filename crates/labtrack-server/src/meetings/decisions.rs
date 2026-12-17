use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::get,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, PgConnection, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    api::{ApiError, ApiResult, Body, Params, present},
    audit,
    identity::{App, Principal},
    journals,
    notifications::{Delivery, dispatch},
    tasks::{self, Access, ConfirmationDecision, CreateTask, Priority, TaskStatus},
};

use super::{EFFECTIVE_PRESENTATION, parse_date, review};

pub(super) fn routes() -> Router<App> {
    Router::new().route(
        "/presentations/{presentationId}/decisions",
        get(list).post(record),
    )
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum Action {
    Assign,
    Link,
    Confirm,
    ConfirmAndAccept,
    Accept,
    Return,
    AdjustDueDate,
    FollowUp,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    request_id: Uuid,
    decision: Action,
    #[serde(default, deserialize_with = "present")]
    task_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    new_task: Option<NewTask>,
    #[serde(default, deserialize_with = "present")]
    version: Option<i64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    due_date: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    note: Option<String>,
    #[serde(default, deserialize_with = "present")]
    review_on: Option<String>,
    #[serde(default, deserialize_with = "present")]
    guidance_id: Option<Uuid>,
}

impl Input {
    fn validation(&self) -> ApiResult<(Option<&str>, Option<NaiveDate>)> {
        let assignment = self.decision == Action::Assign;
        let changes_task = !matches!(
            self.decision,
            Action::Assign | Action::Link | Action::FollowUp
        );
        let note = self
            .note
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty());
        let review_on = self.review_on.as_deref().map(parse_date).transpose()?;
        if self.task_id.is_some() == assignment
            || self.new_task.is_some() != assignment
            || (assignment && self.version.is_some())
            || (changes_task && self.version.is_none())
            || self.version.is_some_and(|version| version < 1)
            || (self.decision == Action::AdjustDueDate) != self.due_date.is_some()
            || note.is_some_and(|text| text.contains('\0') || text.chars().count() > 4000)
            || (self.decision == Action::FollowUp
                && note.is_none()
                && review_on.is_none()
                && self.guidance_id.is_none())
        {
            return Err(ApiError::invalid());
        }
        Ok((note, review_on))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewTask {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    expected_outcome: String,
    #[serde(default)]
    priority: Priority,
    due_date: Option<String>,
    topic_id: Option<Uuid>,
}

impl NewTask {
    fn for_student(&self, student: Uuid) -> CreateTask {
        CreateTask {
            title: self.title.clone(),
            description: self.description.clone(),
            expected_outcome: self.expected_outcome.clone(),
            priority: self.priority,
            due_date: self.due_date.clone(),
            assignee_id: Some(student),
            topic_id: self.topic_id,
        }
    }
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(super) struct MeetingDecision {
    id: Uuid,
    task_id: Uuid,
    recorded_at: DateTime<Utc>,
    decision: Action,
    note: Option<String>,
    review_on: Option<NaiveDate>,
    guidance_id: Option<Uuid>,
    #[sqlx(rename = "snapshot")]
    then: Value,
    current: Value,
}

// The same task visibility predicate applies to both the present state and original evidence.
pub(super) async fn list_for(
    db: &mut PgConnection,
    principal: &Principal,
    presentation: Uuid,
) -> ApiResult<Vec<MeetingDecision>> {
    decision_query(db, principal, presentation, None).await
}

async fn decision_query(
    db: &mut PgConnection,
    principal: &Principal,
    presentation: Uuid,
    id: Option<Uuid>,
) -> ApiResult<Vec<MeetingDecision>> {
    Ok(sqlx::query_as(
        "SELECT d.id, d.task_id, d.recorded_at, d.decision, d.note, d.review_on, d.snapshot,
                g.id AS guidance_id,
                jsonb_build_object(
                    'title', t.title, 'description', t.description, 'expectedOutcome', t.expected_outcome,
                    'assignee', jsonb_build_object('id', p.id, 'name', p.name), 'dueDate', t.due_date,
                    'status', t.status, 'confirmation', t.confirmation, 'disposition', t.disposition_state
                ) AS current
         FROM labtrack.meeting_decision d
         JOIN labtrack.presentation pr ON pr.id = d.presentation_id
         JOIN labtrack.task t ON t.id = d.task_id
         JOIN labtrack.person p ON p.id = t.assignee_id
         LEFT JOIN labtrack.guidance g ON g.id = d.guidance_id AND g.student_id = pr.presenter_id
         WHERE d.presentation_id = $1 AND pr.kind = 'work'
           AND ($4::uuid IS NULL OR d.id = $4)
           AND ($2 OR (pr.presenter_id = $3 AND labtrack.task_student_can_read(t.topic_id, t.assignee_id, $3)))
         ORDER BY d.recorded_at, d.id",
    )
    .bind(presentation)
    .bind(review::is_in_group_advisor(principal))
    .bind(principal.effective.person_id)
    .bind(id)
    .fetch_all(db)
    .await?)
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation): Params<Uuid>,
) -> ApiResult<Json<Vec<MeetingDecision>>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    let student: Uuid = sqlx::query_scalar(
        "SELECT presenter_id FROM labtrack.presentation WHERE id = $1 AND kind = 'work'",
    )
    .bind(presentation)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    if !journals::can_read(&principal, student) {
        return Err(ApiError::forbidden());
    }
    Ok(Json(list_for(&mut tx, &principal, presentation).await?))
}

async fn lock_presentation(db: &mut PgConnection, id: Uuid) -> ApiResult<(Uuid, bool)> {
    // Follow the same lock order as meeting and presentation edits and deletes.
    let meeting: Option<Uuid> = sqlx::query_scalar(
        "SELECT m.id FROM labtrack.meeting m
         JOIN labtrack.presentation pr ON pr.meeting_id = m.id
         WHERE pr.id = $1 FOR SHARE OF m",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?;
    let meeting = meeting.ok_or_else(ApiError::missing)?;
    let student = sqlx::query_scalar(
        "SELECT presenter_id FROM labtrack.presentation
         WHERE id = $1 AND meeting_id = $2 AND kind = 'work' FOR UPDATE",
    )
    .bind(id)
    .bind(meeting)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;
    let eligible = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT m.held_date <= (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date
                AND (m.held_at IS NULL OR m.held_at <= clock_timestamp())
                AND {EFFECTIVE_PRESENTATION}
         FROM labtrack.presentation pr JOIN labtrack.meeting m ON m.id = pr.meeting_id
         WHERE pr.id = $1"
    )))
    .bind(id)
    .fetch_one(db)
    .await?;
    Ok((student, eligible))
}

async fn record(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation): Params<Uuid>,
    Body(input): Body<Input>,
) -> ApiResult<(StatusCode, Json<MeetingDecision>)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    if !review::is_in_group_advisor(&principal) {
        return Err(ApiError::forbidden());
    }
    let (note, review_on) = input.validation()?;
    let request_hash: [u8; 32] =
        Sha256::digest(serde_json::to_vec(&input).map_err(|_| ApiError::invalid())?).into();
    // The presentation row serializes new commands and retries for this work report.
    let (student, eligible_work) = lock_presentation(&mut tx, presentation).await?;
    let existing: Option<(Uuid, Vec<u8>)> = sqlx::query_as(
        "SELECT id, request_hash FROM labtrack.meeting_decision
         WHERE presentation_id = $1 AND recorded_by = $2 AND request_id = $3",
    )
    .bind(presentation)
    .bind(principal.effective.account_id)
    .bind(input.request_id)
    .fetch_optional(&mut *tx)
    .await?;

    let (status, id) = if let Some((id, previous_hash)) = existing {
        if previous_hash != request_hash.as_slice() {
            return Err(ApiError::conflict(
                "MEETING_DECISION_REQUEST_REUSED",
                "此请求标识已用于其他决定",
            ));
        }
        (StatusCode::OK, id)
    } else {
        if !eligible_work {
            return Err(ApiError::conflict(
                "MEETING_WORK_REQUIRED",
                "只能在已举行且有有效材料的工作汇报中记录决定",
            ));
        }
        if let Some(guidance) = input.guidance_id {
            sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM labtrack.guidance WHERE id = $1 AND student_id = $2 FOR SHARE",
            )
            .bind(guidance)
            .bind(student)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
        }
        let (task, notified) = apply_decision(&mut tx, &principal, student, &input).await?;
        let (id, at): (Uuid, DateTime<Utc>) = sqlx::query_as(
            "INSERT INTO labtrack.meeting_decision
               (presentation_id, recorded_by, request_id, request_hash, decision, note, review_on, guidance_id, task_id, snapshot)
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, t.id,
                    jsonb_build_object(
                       'title', t.title, 'description', t.description, 'expectedOutcome', t.expected_outcome,
                       'assignee', jsonb_build_object('id', p.id, 'name', p.name), 'dueDate', t.due_date
                    )
             FROM labtrack.task t JOIN labtrack.person p ON p.id = t.assignee_id
             WHERE t.id = $9
             RETURNING id, recorded_at",
        )
        .bind(presentation)
        .bind(principal.effective.account_id)
        .bind(input.request_id)
        .bind(request_hash.as_slice())
        .bind(input.decision)
        .bind(note)
        .bind(review_on)
        .bind(input.guidance_id)
        .bind(task)
        .fetch_one(&mut *tx)
        .await?;
        if !notified {
            dispatch(
                &mut tx,
                &principal,
                Delivery {
                    event_id: id,
                    source_kind: "task",
                    source_id: task,
                    message: "有新的组会安排",
                    occurred_at: at,
                    broadcast_advisors: false,
                    directed_people: &[student],
                    include_departed_direct: false,
                },
            )
            .await?;
        }
        audit::record(
            &mut tx,
            Some(principal.actors()),
            "meeting_decision.record",
            Some(id),
            "success",
            json!({"presentationId": presentation, "taskId": task, "decision": input.decision}),
        )
        .await?;
        (StatusCode::CREATED, id)
    };
    let view = decision_query(&mut tx, &principal, presentation, Some(id))
        .await?
        .pop()
        .ok_or_else(ApiError::missing)?;
    tx.commit().await?;
    Ok((status, Json(view)))
}

async fn apply_decision(
    tx: &mut Transaction<'_, Postgres>,
    principal: &Principal,
    student: Uuid,
    input: &Input,
) -> ApiResult<(Uuid, bool)> {
    if let Some(task) = &input.new_task {
        let created = tasks::create_in_tx(tx, principal, task.for_student(student)).await?;
        return Ok((created.task.id, true));
    }

    let access = Access::for_principal(principal)?;
    let task_id = input.task_id.ok_or_else(ApiError::invalid)?;
    let mut task = tasks::lock_task(tx, task_id, access).await?;
    tasks::require_assignee(tx, student).await?;
    if !tasks::can_execute_task(tx, student, task_id).await? {
        return Err(ApiError::conflict(
            "MEETING_TASK_ASSIGNEE_MISMATCH",
            "请选择由汇报学生当前执行的任务",
        ));
    }
    let version = input.version.unwrap_or(task.version);
    if task.version != version {
        return Err(ApiError::stale());
    }
    let notified = match input.decision {
        Action::Link | Action::FollowUp => false,
        Action::Confirm | Action::ConfirmAndAccept => {
            let combined = input.decision == Action::ConfirmAndAccept;
            let decision = if combined {
                ConfirmationDecision::ConfirmAndAccept
            } else {
                ConfirmationDecision::Confirm
            };
            tasks::confirm_locked(tx, principal, &mut task, decision, version, None, !combined)
                .await?;
            true
        }
        Action::Accept | Action::Return => {
            let status = if input.decision == Action::Accept {
                TaskStatus::Completed
            } else {
                TaskStatus::Returned
            };
            tasks::review_status_locked(tx, principal, access, &mut task, version, status).await?
        }
        Action::AdjustDueDate => {
            let due_date = input.due_date.clone().ok_or_else(ApiError::invalid)?;
            tasks::edit_due_date_locked(tx, principal, access, &mut task, version, due_date).await?
        }
        Action::Assign => return Err(ApiError::invalid()),
    };
    if !notified && !matches!(input.decision, Action::Link | Action::FollowUp) {
        return Err(ApiError::conflict(
            "MEETING_DECISION_NO_CHANGE",
            "任务状态或截止日期未变化，可选择继续跟进",
        ));
    }
    Ok((task_id, notified))
}
