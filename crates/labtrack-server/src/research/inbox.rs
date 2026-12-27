use crate::{
    api::{ApiError, ApiResult, Body, Params, present},
    audit,
    identity::{App, Principal},
    reports::{self, progress},
};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, Postgres, Transaction};
use uuid::Uuid;

pub(super) async fn advisor(
    app: &App,
    headers: &HeaderMap,
) -> ApiResult<(Transaction<'static, Postgres>, Principal)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    principal.full()?;
    if principal.effective.kind != "advisor" {
        return Err(ApiError::forbidden());
    }
    Ok((tx, principal))
}

pub(super) const ALERT_SUMMARY: &str = r#"
    'id', a.id, 'studentId', a.student_id, 'topicId', a.topic_id, 'reason', a.reason,
    'weeks', a.weeks, 'state', a.state, 'version', a.version, 'readAt', seen.read_at,
    'reviewOn', a.review_on
"#;

pub(super) const ALERT_HISTORY: &str = r#"COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'version', f.version, 'action', f.action, 'occurredAt', f.occurred_at,
            'advisorId', f.advisor_id, 'reviewOn', f.review_on, 'note', f.note
        ) ORDER BY f.sequence)
        FROM labtrack.research_alert_followup f WHERE f.alert_id = a.id
    ), '[]'::jsonb)"#;

async fn view(
    tx: &mut Transaction<'static, Postgres>,
    principal: &Principal,
    id: Uuid,
) -> ApiResult<Json<Value>> {
    let data = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT jsonb_build_object({ALERT_SUMMARY}, 'history', {ALERT_HISTORY})
         FROM labtrack.research_inbox_alert a
         JOIN labtrack.research_advising assignment ON assignment.student_id = a.student_id
         LEFT JOIN labtrack.research_alert_read seen ON seen.alert_id = a.id AND seen.account_id = $2
         WHERE a.id = $1 AND (assignment.advisor_id IS NULL OR assignment.advisor_id = $3)",
    )))
    .bind(id)
    .bind(principal.effective.account_id)
    .bind(principal.effective.person_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    Ok(Json(data))
}

pub(super) async fn get(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Value>> {
    let (mut tx, principal) = advisor(&app, &headers).await?;
    view(&mut tx, &principal, id).await
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
enum Action {
    Snooze,
    Review,
    Resolve,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    version: i64,
    action: Action,
    #[serde(default, deserialize_with = "present")]
    review_on: Option<String>,
    #[serde(default, deserialize_with = "present")]
    note: Option<String>,
}

async fn assigned_student(
    tx: &mut Transaction<'static, Postgres>,
    principal: &Principal,
    id: Uuid,
) -> ApiResult<Uuid> {
    let student = sqlx::query_scalar(
        "SELECT a.student_id FROM labtrack.research_progress_alert a
         JOIN labtrack.research_advising assignment ON assignment.student_id = a.student_id
         WHERE a.id = $1 AND (assignment.advisor_id IS NULL OR assignment.advisor_id = $2)",
    )
    .bind(id)
    .bind(principal.effective.person_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    Ok(student)
}

pub(super) async fn follow_up(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Input>,
) -> ApiResult<Json<Value>> {
    let (mut tx, principal) = advisor(&app, &headers).await?;
    let student = assigned_student(&mut tx, &principal, id).await?;
    let review_on = input.review_on.as_deref().map(reports::date).transpose()?;
    let note = input
        .note
        .as_deref()
        .map(str::trim)
        .filter(|note| !note.is_empty());
    let today: NaiveDate =
        sqlx::query_scalar("SELECT (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date")
            .fetch_one(&mut *tx)
            .await?;
    if input.version < 1
        || input
            .note
            .as_ref()
            .is_some_and(|note| note.contains('\0') || note.chars().count() > 1000)
        || review_on.is_some_and(|date| date <= today)
        || (input.action == Action::Snooze && review_on.is_none())
        || (input.action == Action::Resolve && review_on.is_some())
    {
        return Err(ApiError::invalid());
    }
    progress::lock_student(&mut tx, student).await?;
    let (version, sequence, state): (i64, i64, String) = sqlx::query_as(
        "SELECT version, sequence, state FROM labtrack.research_inbox_alert WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if version != input.version {
        return Err(ApiError::stale());
    }
    if state == "resolved" {
        return Err(ApiError::conflict("ALERT_RESOLVED", "该提醒已结束"));
    }
    sqlx::query(
        "INSERT INTO labtrack.research_alert_followup
            (alert_id, version, sequence, action, advisor_id, review_on, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(version + 1)
    .bind(sequence + 1)
    .bind(input.action)
    .bind(principal.effective.person_id)
    .bind(review_on)
    .bind(note)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        match input.action {
            Action::Snooze => "research_alert.snooze",
            Action::Review => "research_alert.review",
            Action::Resolve => "research_alert.resolve",
        },
        Some(id),
        "success",
        json!({ "version": version + 1, "reviewOn": review_on }),
    )
    .await?;
    let result = view(&mut tx, &principal, id).await?;
    tx.commit().await?;
    Ok(result)
}

pub(super) async fn read(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Value>> {
    let (mut tx, principal) = advisor(&app, &headers).await?;
    assigned_student(&mut tx, &principal, id).await?;
    let account = principal.effective.account_id;
    let changed = sqlx::query(
        "INSERT INTO labtrack.research_alert_read (alert_id, account_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .bind(account)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() > 0 {
        audit::record(
            &mut tx,
            Some(principal.actors()),
            "research_alert.read",
            Some(id),
            "success",
            json!({}),
        )
        .await?;
    }
    let read_at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "SELECT read_at FROM labtrack.research_alert_read WHERE alert_id = $1 AND account_id = $2",
    )
    .bind(id)
    .bind(account)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": id, "readAt": read_at })))
}
