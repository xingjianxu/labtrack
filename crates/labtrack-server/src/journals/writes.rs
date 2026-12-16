use super::{
    JournalPath, JournalState, Role,
    day::{Day, Detail, LiveRequest},
    document, state_conflict,
};
use crate::{
    api::{ApiError, ApiResult, Body, Params, present},
    identity::App,
};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::TimeDelta;
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Save {
    revision: i64,
    blocks: Value,
}

pub(super) async fn save(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
    Body(body): Body<Save>,
) -> ApiResult<Json<Detail>> {
    let mut day = Day::load(&app.pool, &headers, path, true, Some(Role::Student)).await?;
    if !matches!(day.state(), JournalState::Open | JournalState::Editing) {
        return Err(state_conflict());
    }
    day.check_revision(body.revision)?;
    let text = document::body_text(&body.blocks, app.settings.base_url())?;
    if day.save(body.blocks, text).await? {
        day.audit("journal.save", day.id()?).await?;
    }
    day.into_response().await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    reason: String,
}

pub(super) async fn request(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
    Body(body): Body<Request>,
) -> ApiResult<Json<Detail>> {
    let mut day = Day::load(&app.pool, &headers, path, true, Some(Role::Student)).await?;
    let reason = required_text(&body.reason, 1000)?;
    if day.state() != JournalState::Locked {
        return Err(state_conflict());
    }
    let id = day.id()?;
    let request_id = sqlx::query_scalar(
        "INSERT INTO labtrack.journal_request (journal_id,reason,requested_at)
         VALUES ($1,$2,$3) RETURNING id",
    )
    .bind(id)
    .bind(reason)
    .bind(day.clock.now)
    .fetch_one(&mut *day.tx)
    .await?;
    day.active = Some(LiveRequest {
        id: request_id,
        expires_at: None,
    });
    day.audit("journal.request", request_id).await?;
    day.notify(request_id, "实验日志有待审修改申请", true, &[])
        .await?;
    day.into_response().await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Decision {
    request_id: Uuid,
    approve: bool,
}

pub(super) async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
    Body(body): Body<Decision>,
) -> ApiResult<Json<Detail>> {
    let mut day = Day::load(&app.pool, &headers, path, false, Some(Role::Advisor)).await?;
    if day.state() != JournalState::Pending
        || !day
            .active
            .is_some_and(|active| active.id == body.request_id)
    {
        return Err(state_conflict());
    }
    let id = day.id()?;
    let (status, message, action) = if body.approve {
        ("approved", "实验日志修改申请已批准", "journal.approve")
    } else {
        ("rejected", "实验日志修改申请已拒绝", "journal.reject")
    };
    let expires_at = body.approve.then(|| day.clock.now + TimeDelta::hours(24));
    let updated = sqlx::query(
        "UPDATE labtrack.journal_request SET status=$3,decided_by=$4,decided_at=$5,expires_at=$6
         WHERE journal_id=$1 AND id=$2 AND status='pending'",
    )
    .bind(id)
    .bind(body.request_id)
    .bind(status)
    .bind(day.principal.effective.person_id)
    .bind(day.clock.now)
    .bind(expires_at)
    .execute(&mut *day.tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(state_conflict());
    }
    day.active = expires_at.map(|expiry| LiveRequest {
        id: body.request_id,
        expires_at: Some(expiry),
    });
    if body.approve {
        day.advance_revision().await?;
    }
    day.audit(action, body.request_id).await?;
    day.notify(Uuid::new_v4(), message, false, &[day.student_id])
        .await?;
    day.into_response().await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Finish {
    revision: i64,
}

pub(super) async fn finish(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
    Body(body): Body<Finish>,
) -> ApiResult<Json<Detail>> {
    let mut day = Day::load(&app.pool, &headers, path, false, Some(Role::Student)).await?;
    if day.state() != JournalState::Editing {
        return Err(state_conflict());
    }
    day.check_revision(body.revision)?;
    let request = day.active.ok_or_else(state_conflict)?;
    day.end_window(day.clock.now, "early").await?;
    day.audit("journal.finish", request.id).await?;
    day.into_response().await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Comment {
    text: String,
    #[serde(default, deserialize_with = "present")]
    reply_to: Option<Uuid>,
}

pub(super) async fn comment(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
    Body(body): Body<Comment>,
) -> ApiResult<Json<Detail>> {
    let mut day = Day::load(&app.pool, &headers, path, true, None).await?;
    let text = required_text(&body.text, 4000)?;
    let id = day.id()?;
    let (recipient, message) = if day.role == Role::Student {
        let reply_to = body.reply_to.ok_or_else(ApiError::invalid)?;
        let advisor = sqlx::query_scalar(
            "SELECT c.author_id FROM labtrack.journal_comment c
             JOIN labtrack.person p ON p.id=c.author_id AND p.kind='advisor'
             WHERE c.journal_id=$1 AND c.id=$2",
        )
        .bind(id)
        .bind(reply_to)
        .fetch_optional(&mut *day.tx)
        .await?
        .ok_or_else(ApiError::invalid)?;
        (advisor, "实验日志收到新回复")
    } else {
        if let Some(reply_to) = body.reply_to {
            let reply_author: Option<Uuid> = sqlx::query_scalar(
                "SELECT author_id FROM labtrack.journal_comment WHERE journal_id=$1 AND id=$2",
            )
            .bind(id)
            .bind(reply_to)
            .fetch_optional(&mut *day.tx)
            .await?;
            if reply_author != Some(day.student_id) {
                return Err(ApiError::invalid());
            }
        }
        (day.student_id, "实验日志收到新留言")
    };
    let comment_id = sqlx::query_scalar(
        "INSERT INTO labtrack.journal_comment (journal_id,author_id,created_at,text,reply_to)
         VALUES ($1,$2,$3,$4,$5) RETURNING id",
    )
    .bind(id)
    .bind(day.principal.effective.person_id)
    .bind(day.clock.now)
    .bind(text)
    .bind(body.reply_to)
    .fetch_one(&mut *day.tx)
    .await?;
    day.audit("journal.comment", comment_id).await?;
    day.notify(comment_id, message, false, &[recipient]).await?;
    day.into_response().await
}

fn required_text(text: &str, limit: usize) -> ApiResult<&str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > limit || text.contains('\0') {
        return Err(ApiError::invalid());
    }
    Ok(text)
}
