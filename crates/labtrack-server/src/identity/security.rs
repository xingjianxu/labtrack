use super::{App, Principal, accounts, sessions};
use crate::{
    api::{ApiError, ApiResult, Body, Params},
    audit::{self, Actors},
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

pub(super) async fn revoke_sessions(
    db: &mut PgConnection,
    id: Uuid,
    keep: Option<&[u8]>,
) -> ApiResult<()> {
    sqlx::query("DELETE FROM labtrack.identity_session WHERE account_id=$1 AND token_hash IS DISTINCT FROM $2")
        .bind(id).bind(keep).execute(&mut *db).await?;
    sqlx::query(
        "UPDATE labtrack.identity_session SET switch_invalid=true WHERE target_account_id=$1",
    )
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Status {
    enabled: bool,
    version: i64,
}

pub async fn status(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Status>,
) -> ApiResult<Json<accounts::Account>> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.admin()?;
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let before = accounts::account(&mut tx, id).await?;
    if before.version != input.version {
        return Err(ApiError::stale());
    }
    // The requesting full administrator is also an enabled administrator. Protecting
    // their own account therefore covers the last effective administrator.
    if !input.enabled && id == p.real.account_id {
        return Err(ApiError::conflict(
            "ACCOUNT_PROTECTED",
            "不能禁用本人或最后一位有效管理员",
        ));
    }
    if before.enabled != input.enabled {
        sqlx::query("UPDATE labtrack.account SET enabled=$2,version=version+1 WHERE id=$1")
            .bind(id)
            .bind(input.enabled)
            .execute(&mut *tx)
            .await?;
        if !input.enabled {
            revoke_sessions(&mut tx, id, None).await?;
            sqlx::query("DELETE FROM labtrack.password_reset WHERE account_id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        audit::record(
            &mut tx,
            Some(p.actors()),
            "account_status",
            Some(id),
            "success",
            json!({"before":before.enabled,"after":input.enabled}),
        )
        .await?;
    }
    let account = accounts::account(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(account))
}

pub async fn revoke(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.admin()?;
    accounts::account(&mut tx, id).await?;
    revoke_sessions(&mut tx, id, None).await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "revoke_sessions",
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
pub struct Switch {
    target_account_id: Uuid,
}

pub async fn start(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Switch>,
) -> ApiResult<Response> {
    let mut tx = app.write().await?;
    let mut p = Principal::load(&mut tx, &headers).await?;
    if p.real.account_id != p.effective.account_id {
        return Err(ApiError::forbidden());
    }
    p.admin()?;
    let id = input.target_account_id;
    let target = accounts::account(&mut tx, id).await?;
    if !target.enabled || p.real.account_id == id || target.roles.iter().any(|role| role == "admin")
    {
        return Err(ApiError::forbidden());
    }
    p.effective = super::load_actor(&mut tx, id)
        .await?
        .filter(|actor| !actor.must_change_password)
        .ok_or_else(ApiError::forbidden)?;
    sqlx::query("UPDATE labtrack.identity_session SET target_account_id=$2,switch_invalid=false WHERE token_hash=$1")
        .bind(&p.digest).bind(id).execute(&mut *tx).await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "start_impersonation",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(sessions::session(&p))
}

pub async fn end(State(app): State<App>, headers: HeaderMap) -> ApiResult<Response> {
    let mut tx = app.write().await?;
    let (p, target, _) = Principal::bound_session(&mut tx, &headers).await?;
    p.real.require_password_changed()?;
    if let Some(id) = target {
        sqlx::query("UPDATE labtrack.identity_session SET target_account_id=NULL,switch_invalid=false WHERE token_hash=$1").bind(&p.digest).execute(&mut *tx).await?;
        audit::record(
            &mut tx,
            Some(Actors {
                real: p.real.account_id,
                effective: id,
            }),
            "end_impersonation",
            Some(id),
            "success",
            json!({}),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(sessions::session(&p))
}
