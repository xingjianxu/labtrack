use super::{TopicState, Viewer, require_readable, scope};
use crate::{
    api::{ApiError, ApiResult, Body, Params},
    audit,
    identity::{App, Principal, digest, token},
    tasks,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/topics/{topicId}/members", get(list).post(change))
        .route("/topics/{topicId}/members/management", get(management))
        .route("/topics/{topicId}/members/preview", post(preview))
}

pub(crate) async fn has_membership(
    db: &mut PgConnection,
    topic: Uuid,
    student: Uuid,
) -> ApiResult<bool> {
    Ok(
        sqlx::query_scalar("SELECT labtrack.topic_has_membership($1, $2)")
            .bind(topic)
            .bind(student)
            .fetch_one(db)
            .await?,
    )
}

pub(crate) async fn has_member(
    db: &mut PgConnection,
    topic: Uuid,
    student: Uuid,
) -> ApiResult<bool> {
    Ok(
        sqlx::query_scalar("SELECT labtrack.topic_has_member($1, $2)")
            .bind(topic)
            .bind(student)
            .fetch_one(db)
            .await?,
    )
}

pub(crate) async fn is_collaborative(db: &mut PgConnection, topic: Uuid) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM labtrack.topic_membership WHERE topic_id = $1)",
    )
    .bind(topic)
    .fetch_one(db)
    .await?)
}

pub(crate) async fn has_open_collaborators(db: &mut PgConnection, topic: Uuid) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM labtrack.topic_membership WHERE topic_id = $1 AND ended_at IS NULL
         )",
    )
    .bind(topic)
    .fetch_one(db)
    .await?)
}

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct Member {
    pub id: Uuid,
    pub name: String,
}

pub(super) async fn roster(
    db: &mut PgConnection,
    topic: Uuid,
    eligible: bool,
) -> ApiResult<Vec<Member>> {
    Ok(sqlx::query_as(
        "WITH members AS (
            SELECT owner_id AS id FROM labtrack.research_topic WHERE id = $1
            UNION ALL
            SELECT student_id FROM labtrack.topic_membership WHERE topic_id = $1 AND ended_at IS NULL
         )
         SELECT p.id, p.name FROM members m JOIN labtrack.person p ON p.id = m.id
         WHERE labtrack.active_task_student(p.id) = $2 ORDER BY p.id",
    )
    .bind(topic)
    .bind(eligible)
    .fetch_all(db)
    .await?)
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Params(topic): Params<Uuid>,
) -> ApiResult<Json<Vec<Member>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    require_readable(&mut tx, &p, topic).await?;
    Ok(Json(roster(&mut tx, topic, true).await?))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Management {
    members: Vec<Member>,
    inactive_members: Vec<Member>,
    collaborative: bool,
}

async fn management(
    State(app): State<App>,
    headers: HeaderMap,
    Params(topic): Params<Uuid>,
) -> ApiResult<Json<Management>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    require_advisor(&p)?;
    require_readable(&mut tx, &p, topic).await?;
    Ok(Json(Management {
        members: roster(&mut tx, topic, true).await?,
        inactive_members: roster(&mut tx, topic, false).await?,
        collaborative: is_collaborative(&mut tx, topic).await?,
    }))
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Action {
    Add,
    Remove,
}

impl Action {
    fn as_str(self) -> &'static str {
        match self {
            Self::Add => "add",
            Self::Remove => "remove",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviewRequest {
    action: Action,
    student_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangeRequest {
    action: Action,
    student_id: Uuid,
    scope_version: String,
    handoffs: Vec<Handoff>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Handoff {
    task_id: Uuid,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    assignee_id: Option<Uuid>,
}

async fn lock_topic(db: &mut PgConnection, topic: Uuid) -> ApiResult<(Uuid, TopicState, i64)> {
    sqlx::query_as(
        "SELECT owner_id, state, version FROM labtrack.research_topic WHERE id = $1 FOR NO KEY UPDATE",
    )
    .bind(topic)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)
}

fn require_advisor(p: &Principal) -> ApiResult<()> {
    if !matches!(Viewer::load(p)?, Viewer::Advisor) {
        return Err(ApiError::forbidden());
    }
    Ok(())
}

fn invalid_membership() -> ApiError {
    ApiError::conflict("TOPIC_INVALID_MEMBERSHIP", "当前课题成员无法执行该操作")
}

async fn validate_action(
    db: &mut PgConnection,
    topic: Uuid,
    owner: Uuid,
    state: TopicState,
    action: Action,
    student: Uuid,
) -> ApiResult<()> {
    let in_scope = has_membership(db, topic, student).await?;
    if student == owner
        || in_scope != (action == Action::Remove)
        || (action == Action::Add
            && matches!(
                state,
                TopicState::Proposed | TopicState::Revision | TopicState::Rejected
            ))
    {
        return Err(invalid_membership());
    }
    if action == Action::Add {
        let eligible: bool = sqlx::query_scalar("SELECT labtrack.active_task_student($1)")
            .bind(student)
            .fetch_one(db)
            .await?;
        if !eligible {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "ASSIGNEE_INELIGIBLE",
                "请选择已开户且账号启用的在组学生",
            ));
        }
    }
    Ok(())
}

async fn preview(
    State(app): State<App>,
    headers: HeaderMap,
    Params(topic): Params<Uuid>,
    Body(input): Body<PreviewRequest>,
) -> ApiResult<Json<scope::Preview>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    require_advisor(&p)?;
    let (owner, state, version) = lock_topic(&mut tx, topic).await?;
    validate_action(&mut tx, topic, owner, state, input.action, input.student_id).await?;
    let token = token()?;
    let snapshot = scope::load(&mut tx, topic, version, input.action, input.student_id).await?;
    sqlx::query(
        "DELETE FROM labtrack.topic_membership_preview
                  WHERE topic_id = $1 AND expires_at <= clock_timestamp()",
    )
    .bind(topic)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO labtrack.topic_membership_preview
            (topic_id, student_id, real_account_id, effective_account_id, action, token_hash, fingerprint, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp() + interval '10 minutes')
         ON CONFLICT (topic_id, student_id, real_account_id, effective_account_id, action)
         DO UPDATE SET token_hash = EXCLUDED.token_hash, fingerprint = EXCLUDED.fingerprint,
                       expires_at = EXCLUDED.expires_at",
    )
    .bind(topic)
    .bind(input.student_id)
    .bind(p.real.account_id)
    .bind(p.effective.account_id)
    .bind(input.action.as_str())
    .bind(digest(&token))
    .bind(&snapshot.fingerprint)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(snapshot.preview(token)))
}

async fn change(
    State(app): State<App>,
    headers: HeaderMap,
    Params(topic): Params<Uuid>,
    Body(mut input): Body<ChangeRequest>,
) -> ApiResult<Json<Vec<Member>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    require_advisor(&p)?;
    if input.scope_version.len() != 64
        || !input
            .scope_version
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(ApiError::invalid());
    }
    let (owner, state, version) = lock_topic(&mut tx, topic).await?;
    let snapshot = scope::load(&mut tx, topic, version, input.action, input.student_id).await?;
    let stored = sqlx::query(
        "DELETE FROM labtrack.topic_membership_preview
         WHERE topic_id = $1 AND student_id = $2 AND real_account_id = $3 AND effective_account_id = $4
           AND action = $5 AND token_hash = $6 AND fingerprint = $7 AND expires_at > clock_timestamp()",
    )
    .bind(topic)
    .bind(input.student_id)
    .bind(p.real.account_id)
    .bind(p.effective.account_id)
    .bind(input.action.as_str())
    .bind(digest(&input.scope_version))
    .bind(&snapshot.fingerprint)
    .execute(&mut *tx)
    .await?;
    if stored.rows_affected() != 1 {
        return Err(ApiError::stale());
    }
    validate_action(&mut tx, topic, owner, state, input.action, input.student_id).await?;

    input
        .handoffs
        .sort_unstable_by_key(|handoff| handoff.task_id);
    if input
        .handoffs
        .iter()
        .any(|handoff| handoff.assignee_id == Some(input.student_id))
        || (input.action == Action::Add && !input.handoffs.is_empty())
        || input
            .handoffs
            .windows(2)
            .any(|pair| pair[0].task_id == pair[1].task_id)
    {
        return Err(ApiError::invalid());
    }
    if !input
        .handoffs
        .iter()
        .map(|handoff| handoff.task_id)
        .eq(snapshot.handoff_task_ids())
    {
        return Err(ApiError::conflict(
            "TOPIC_HANDOFF_REQUIRED",
            "请处理该学生在课题中的全部未结任务",
        ));
    }
    for handoff in input.handoffs {
        if let Some(next) = handoff.assignee_id
            && !has_member(&mut tx, topic, next).await?
        {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "TASK_TOPIC_MEMBER_REQUIRED",
                "请选择该课题的当前成员",
            ));
        }
        tasks::apply_topic_handoff(&mut tx, &p, handoff.task_id, topic, handoff.assignee_id)
            .await?;
    }
    let sql = match input.action {
        Action::Add => {
            "INSERT INTO labtrack.topic_membership (topic_id, student_id, joined_by) VALUES ($1,$2,$3)"
        }
        Action::Remove => {
            "UPDATE labtrack.topic_membership SET ended_at = clock_timestamp(), ended_by = $3
             WHERE topic_id = $1 AND student_id = $2 AND ended_at IS NULL"
        }
    };
    sqlx::query(sql)
        .bind(topic)
        .bind(input.student_id)
        .bind(p.effective.person_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE labtrack.research_topic SET version = version + 1 WHERE id = $1")
        .bind(topic)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "topic.membership",
        Some(topic),
        "success",
        json!({"action": input.action.as_str(), "studentId": input.student_id}),
    )
    .await?;
    let roster = roster(&mut tx, topic, true).await?;
    tx.commit().await?;
    Ok(Json(roster))
}
