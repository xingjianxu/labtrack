use super::{App, Principal, credentials, security::revoke_sessions};
use crate::{
    api::{ApiError, ApiResult, Body, Params},
    audit::{self, Actors},
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

pub(super) async fn allow_link(
    tx: &mut Transaction<'_, Postgres>,
    headers: &HeaderMap,
) -> ApiResult<()> {
    match Principal::bound_session(tx, headers).await {
        Ok((p, target, _)) => {
            p.real.require_password_changed()?;
            if target.is_some() {
                return Err(ApiError::forbidden());
            }
            Ok(())
        }
        Err(err) if err.status == StatusCode::UNAUTHORIZED => Ok(()),
        Err(err) => Err(err),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetLink {
    reset_url: String,
    expires_at: DateTime<Utc>,
}

fn unavailable() -> ApiError {
    ApiError::conflict("RESET_UNAVAILABLE", "无法使用此重置链接")
}

fn reused_initial_password() -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "INITIAL_PASSWORD_REUSED",
        "新密码须与初始密码不同",
    )
}

pub async fn issue(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<(StatusCode, Json<ResetLink>)> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.admin()?;
    let eligible: bool = sqlx::query_scalar(
        "SELECT enabled AND password_hash IS NOT NULL FROM labtrack.account WHERE id=$1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    if !eligible {
        return Err(unavailable());
    }
    let token = credentials::token()?;
    let expires_at = sqlx::query_scalar(
        "INSERT INTO labtrack.password_reset(account_id, token_hash, expires_at)
         VALUES ($1, $2, clock_timestamp() + make_interval(secs => $3::int))
         ON CONFLICT (account_id) DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at
         RETURNING expires_at",
    )
    .bind(id)
    .bind(credentials::digest(&token))
    .bind(app.settings.reset_seconds)
    .fetch_one(&mut *tx)
    .await?;
    let mut url = app
        .settings
        .base
        .join("reset-password")
        .map_err(|_| ApiError::internal())?;
    url.set_fragment(Some(&format!("token={token}")));
    audit::record(
        &mut tx,
        Some(p.actors()),
        "issue_password_reset",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(ResetLink {
            reset_url: url.to_string(),
            expires_at,
        }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reset {
    token: String,
    new_password: String,
}

pub async fn reset(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Reset>,
) -> ApiResult<StatusCode> {
    if input.token.is_empty() {
        return Err(ApiError::invalid());
    }
    let digest = credentials::digest(&input.token);
    let mut read = app.pool.begin().await?;
    allow_link(&mut read, &headers).await?;
    let initial_hash: Option<String> = sqlx::query_scalar(
        "SELECT CASE WHEN a.must_change_password THEN a.password_hash END
         FROM labtrack.password_reset r JOIN labtrack.account a ON a.id=r.account_id
         WHERE token_hash=$1 AND expires_at>clock_timestamp() AND a.enabled",
    )
    .bind(&digest)
    .fetch_optional(&mut *read)
    .await?
    .ok_or_else(unavailable)?;
    read.commit().await?;
    if let Some(encoded) = initial_hash {
        // Also check a temporary password stored in canonical lowercase.
        let lower = input.new_password.to_ascii_lowercase();
        if credentials::verify(input.new_password.clone(), encoded.clone()).await?
            || (lower != input.new_password && credentials::verify(lower, encoded).await?)
        {
            return Err(reused_initial_password());
        }
    }
    let hash = credentials::hash(input.new_password).await?;
    let mut tx = app.write().await?;
    allow_link(&mut tx, &headers).await?;
    let id: Uuid = sqlx::query_scalar(
        "DELETE FROM labtrack.password_reset r USING labtrack.account a
         WHERE r.account_id=a.id AND a.enabled AND token_hash=$1 AND expires_at>clock_timestamp()
         RETURNING r.account_id",
    )
    .bind(digest)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(unavailable)?;
    sqlx::query(
        "UPDATE labtrack.account SET password_hash=$2,must_change_password=false WHERE id=$1",
    )
    .bind(id)
    .bind(hash)
    .execute(&mut *tx)
    .await?;
    revoke_sessions(&mut tx, id, None).await?;
    audit::record(
        &mut tx,
        Some(Actors {
            real: id,
            effective: id,
        }),
        "reset_password",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    current_password: String,
    new_password: String,
}

async fn own(tx: &mut Transaction<'_, Postgres>, headers: &HeaderMap) -> ApiResult<Principal> {
    let p = Principal::load_for_session(tx, headers).await?;
    if p.real.account_id != p.effective.account_id {
        return Err(ApiError::forbidden());
    }
    if p.access() == "complete_profile" {
        p.full()?;
    }
    Ok(p)
}

pub async fn change(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Change>,
) -> ApiResult<StatusCode> {
    let mut read = app.pool.begin().await?;
    let p = own(&mut read, &headers).await?;
    if input.current_password.is_empty() {
        return Err(ApiError::invalid());
    }
    let id = p.real.account_id;
    let encoded: String =
        sqlx::query_scalar("SELECT password_hash FROM labtrack.account WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *read)
            .await?;
    read.commit().await?;
    let reuses_password = input
        .current_password
        .eq_ignore_ascii_case(&input.new_password);
    if !credentials::verify(input.current_password, encoded.clone()).await? {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "PASSWORD_MISMATCH",
            "当前密码无效",
        ));
    }
    if p.real.must_change_password && reuses_password {
        return Err(reused_initial_password());
    }
    let hash = credentials::hash(input.new_password).await?;
    let mut tx = app.write().await?;
    let p = own(&mut tx, &headers).await?;
    if p.real.must_change_password && reuses_password {
        return Err(reused_initial_password());
    }
    if sqlx::query("UPDATE labtrack.account SET password_hash=$2,must_change_password=false WHERE id=$1 AND password_hash=$3")
        .bind(id)
        .bind(hash)
        .bind(encoded)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        != 1
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "PASSWORD_MISMATCH",
            "当前密码无效",
        ));
    }
    sqlx::query("DELETE FROM labtrack.password_reset WHERE account_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    revoke_sessions(&mut tx, id, Some(&p.digest)).await?;
    if p.real.must_change_password {
        // The retained session must resume under the real account.
        sqlx::query("UPDATE labtrack.identity_session SET target_account_id=NULL,switch_invalid=false WHERE token_hash=$1 AND target_account_id IS NOT NULL")
            .bind(&p.digest).execute(&mut *tx).await?;
    }
    audit::record(
        &mut tx,
        Some(p.actors()),
        "change_password",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
