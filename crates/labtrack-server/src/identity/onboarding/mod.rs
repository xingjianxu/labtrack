mod batch;
mod csv;
mod invitations;
mod setup;

use super::{App, Principal, accounts, credentials, passwords};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit::{self, Actors},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{delete, get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route(
            "/admin/invitations",
            get(invitations::list).post(invitations::issue),
        )
        .route("/admin/invitations/{id}", delete(invitations::revoke))
        .route(
            "/admin/invitations/{id}/reissue",
            post(invitations::reissue),
        )
        .route("/invitations/accept", post(invitations::accept))
        .route(
            "/admin/accounts/{accountId}/password-setup",
            get(setup::status)
                .post(setup::reissue)
                .delete(setup::revoke),
        )
        .route("/admin/batch-accounts/template", get(batch::template))
        .route("/admin/batch-accounts/preview", post(batch::preview))
        .route("/admin/batch-accounts", post(batch::commit))
}

async fn admin<'a>(
    app: &'a App,
    h: &HeaderMap,
    write: bool,
) -> ApiResult<(Transaction<'a, Postgres>, Actors)> {
    let mut tx = if write {
        app.write().await?
    } else {
        app.pool.begin().await?
    };
    let p = Principal::load(&mut tx, h).await?;
    p.admin()?;
    Ok((tx, p.actors()))
}

async fn record(db: &mut PgConnection, actor: Actors, action: &str, target: Uuid) -> ApiResult<()> {
    audit::record(db, Some(actor), action, Some(target), "success", json!({})).await
}
