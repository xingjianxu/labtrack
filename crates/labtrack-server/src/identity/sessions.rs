use super::{Actor, App, Principal, credentials, load_actor};
use crate::{
    api::{ApiError, ApiResult, Body},
    audit::{self, Actors},
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

#[derive(Serialize)]
struct Session<'a> {
    real: &'a Actor,
    effective: &'a Actor,
    access: &'static str,
}

pub(super) fn session(p: &Principal) -> Response {
    Json(Session {
        real: &p.real,
        effective: &p.effective,
        access: p.access(),
    })
    .into_response()
}

pub async fn current(State(app): State<App>, headers: HeaderMap) -> ApiResult<Response> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load_for_session(&mut tx, &headers).await?;
    Ok(session(&p))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Login {
    email: String,
    password: String,
}

fn cookie(app: &App, token: &str, max_age: i32) -> String {
    let secure = if app.settings.base.scheme() == "https" {
        "; Secure"
    } else {
        ""
    };
    format!("labtrack_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}")
}

async fn denied(app: &App, target: Option<Uuid>) -> ApiResult<Response> {
    audit::record(
        &mut *app.pool.acquire().await?,
        None,
        "login",
        target,
        "denied",
        json!({}),
    )
    .await?;
    Err(ApiError::new(
        StatusCode::UNAUTHORIZED,
        "INVALID_CREDENTIALS",
        "邮箱或密码无效",
    ))
}

pub async fn login(State(app): State<App>, Body(input): Body<Login>) -> ApiResult<Response> {
    let normalized = credentials::email(&input.email)?;
    if input.password.is_empty() {
        return Err(ApiError::invalid());
    }
    let credential: Option<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT id,CASE WHEN enabled THEN password_hash END FROM labtrack.account
        WHERE login_email=$1",
    )
    .bind(normalized)
    .fetch_optional(&app.pool)
    .await?;
    let hash = credential
        .as_ref()
        .and_then(|(_, hash)| hash.as_deref())
        .unwrap_or(credentials::DUMMY_HASH);
    let verified = credentials::verify(input.password, hash.to_owned()).await?;
    let Some((id, encoded)) = credential else {
        return denied(&app, None).await;
    };
    let Some(encoded) = encoded.filter(|_| verified) else {
        return denied(&app, Some(id)).await;
    };
    let mut tx = app.write().await?;
    let current: Option<String> = sqlx::query_scalar("SELECT password_hash FROM labtrack.account WHERE id=$1 AND enabled AND password_hash IS NOT NULL")
        .bind(id).fetch_optional(&mut *tx).await?;
    if current.as_deref() != Some(encoded.as_str()) {
        tx.rollback().await?;
        return denied(&app, Some(id)).await;
    }
    let actor = load_actor(&mut tx, id)
        .await?
        .ok_or_else(ApiError::internal)?;
    let token = credentials::token()?;
    let digest = credentials::digest(&token);
    sqlx::query("INSERT INTO labtrack.identity_session(token_hash,account_id,expires_at) VALUES ($1,$2,clock_timestamp()+make_interval(secs => $3::int))")
        .bind(&digest).bind(id).bind(app.settings.session_seconds).execute(&mut *tx).await?;
    audit::record(
        &mut tx,
        Some(Actors {
            real: id,
            effective: id,
        }),
        "login",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    let mut resp = session(&Principal {
        real: actor.clone(),
        effective: actor,
        digest,
    });
    resp.headers_mut().insert(
        header::SET_COOKIE,
        cookie(&app, &token, app.settings.session_seconds)
            .parse()
            .map_err(|_| ApiError::internal())?,
    );
    Ok(resp)
}

pub async fn logout(State(app): State<App>, headers: HeaderMap) -> ApiResult<Response> {
    let mut tx = app.write().await?;
    let (p, target, _) = Principal::bound_session(&mut tx, &headers).await?;
    sqlx::query("DELETE FROM labtrack.identity_session WHERE token_hash=$1")
        .bind(&p.digest)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        Some(Actors {
            real: p.real.account_id,
            effective: target.unwrap_or(p.real.account_id),
        }),
        "logout",
        Some(p.real.account_id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie(&app, "", 0))],
    )
        .into_response())
}
