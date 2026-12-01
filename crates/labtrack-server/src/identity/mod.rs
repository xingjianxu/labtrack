mod accounts;
mod credentials;
mod sessions;

pub use accounts::bootstrap_admin;

use crate::{
    api::{ApiError, ApiResult},
    audit::Actors,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Router,
    extract::{Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use serde::Serialize;
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use std::{env, sync::Arc};
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
pub struct Settings {
    base: Url,
    origin: String,
    setup_seconds: i32,
    session_seconds: i32,
}

impl Settings {
    pub fn new(base: &str) -> Result<Self> {
        fn ttl(key: &str, default: i32) -> Result<i32> {
            let value = match env::var(key) {
                Ok(s) => s.parse::<i32>().with_context(|| format!("{key} 无效"))?,
                Err(env::VarError::NotPresent) => default,
                Err(e) => return Err(e.into()),
            };
            ensure!(value > 0, "{key} 必须为正数");
            Ok(value)
        }
        let base = Url::parse(base).context("对外地址无效")?;
        ensure!(
            matches!(base.scheme(), "https" | "http")
                && base.host().is_some()
                && base.username().is_empty()
                && base.password().is_none()
                && base.query().is_none()
                && base.fragment().is_none()
                && base.path() == "/",
            "对外地址必须是 HTTP(S) 根地址"
        );
        Ok(Self {
            origin: base.origin().ascii_serialization(),
            base,
            setup_seconds: ttl("LABTRACK_SETUP_TTL_SECONDS", 86400)?,
            session_seconds: ttl("LABTRACK_SESSION_TTL_SECONDS", 604800)?,
        })
    }
}

#[derive(Clone)]
pub struct App {
    pub pool: PgPool,
    pub settings: Arc<Settings>,
}

impl App {
    pub fn new(pool: PgPool, settings: Settings) -> Self {
        Self {
            pool,
            settings: Arc::new(settings),
        }
    }

    /// Identity writes serialize against permission checks spanning other domain transactions.
    pub async fn write(&self) -> ApiResult<Transaction<'_, Postgres>> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(AUTH_LOCK)
            .execute(&mut *tx)
            .await?;
        Ok(tx)
    }
}

const AUTH_LOCK: i64 = 0x4c545f41555448;

#[derive(Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Actor {
    pub account_id: Uuid,
    pub person_id: Uuid,
    pub name: String,
    pub kind: String,
    pub in_group: bool,
    pub roles: Vec<String>,
    #[serde(skip)]
    complete: bool,
}

pub struct Principal {
    pub effective: Actor,
    pub real: Actor,
    digest: Vec<u8>,
}

fn unauthorized() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "UNAUTHENTICATED", "请先登录")
}

impl Principal {
    /// Hold the caller's transaction open through the authorized operation (including file writes).
    pub async fn load(tx: &mut Transaction<'_, Postgres>, headers: &HeaderMap) -> ApiResult<Self> {
        sqlx::query("SELECT pg_advisory_xact_lock_shared($1)")
            .bind(AUTH_LOCK)
            .execute(&mut **tx)
            .await?;
        let mut cookies = headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|line| line.split(';'))
            .filter_map(|entry| entry.trim().strip_prefix("labtrack_session="));
        let token = cookies.next().ok_or_else(unauthorized)?;
        if token.len() != 64 || cookies.next().is_some() {
            return Err(unauthorized());
        }
        let digest = credentials::digest(token);
        let id: Uuid = sqlx::query_scalar("SELECT account_id FROM labtrack.identity_session WHERE token_hash=$1 AND expires_at > clock_timestamp()")
            .bind(&digest).fetch_optional(&mut **tx).await?.ok_or_else(unauthorized)?;
        let actor = load_actor(tx, id).await?.ok_or_else(unauthorized)?;
        Ok(Self {
            real: actor.clone(),
            effective: actor,
            digest,
        })
    }

    pub fn actors(&self) -> Actors {
        Actors {
            real: self.real.account_id,
            effective: self.effective.account_id,
        }
    }

    pub fn access(&self) -> &'static str {
        if !self.effective.in_group {
            "departed_read_only"
        } else if self.effective.kind == "student" && !self.effective.complete {
            "complete_profile"
        } else {
            "full"
        }
    }

    pub fn full(&self) -> ApiResult<()> {
        match self.access() {
            "full" => Ok(()),
            "complete_profile" => Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "PROFILE_REQUIRED",
                "请先补齐本人资料",
            )),
            _ => Err(ApiError::forbidden()),
        }
    }

    pub fn is_admin(&self) -> bool {
        self.access() == "full" && self.effective.roles.iter().any(|r| r == "admin")
    }

    pub fn admin(&self) -> ApiResult<()> {
        self.full()?;
        self.is_admin()
            .then_some(())
            .ok_or_else(ApiError::forbidden)
    }

    pub fn advisor_or_admin(&self) -> ApiResult<()> {
        self.full()?;
        (self.effective.kind == "advisor" || self.is_admin())
            .then_some(())
            .ok_or_else(ApiError::forbidden)
    }

    pub fn own_student(&self) -> ApiResult<()> {
        (self.effective.in_group && self.effective.kind == "student")
            .then_some(())
            .ok_or_else(ApiError::forbidden)
    }
}

async fn load_actor(db: &mut PgConnection, account: Uuid) -> ApiResult<Option<Actor>> {
    Ok(sqlx::query_as("SELECT a.id AS account_id,p.id AS person_id,p.name,p.kind,p.in_group,
        ARRAY(SELECT role FROM labtrack.account_role WHERE account_id=a.id ORDER BY role) AS roles,
        p.profile_complete AS complete
        FROM labtrack.account a JOIN labtrack.person p ON p.id=a.person_id WHERE a.id=$1 AND a.enabled")
        .bind(account).fetch_optional(db).await?)
}

async fn protect(State(app): State<App>, req: Request, next: Next) -> Response {
    let origin = req.headers().get_all(header::ORIGIN);
    let mut response = if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        && (origin.iter().count() != 1
            || origin.iter().next().and_then(|v| v.to_str().ok())
                != Some(app.settings.origin.as_str()))
    {
        ApiError::new(StatusCode::FORBIDDEN, "ORIGIN_DENIED", "请求来源无效").into_response()
    } else {
        next.run(req).await
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}

pub fn protected(routes: Router, app: App) -> Router {
    routes.layer(middleware::from_fn_with_state(app, protect))
}

pub fn routes(app: App) -> Router {
    let routes = Router::new()
        .route(
            "/session",
            get(sessions::current)
                .post(sessions::login)
                .delete(sessions::logout),
        )
        .route("/admin/accounts", post(accounts::open))
        .route(
            "/admin/accounts/{accountId}/roles/{role}",
            put(accounts::assign_role).delete(accounts::remove_role),
        )
        .route("/password-setup", post(accounts::set_password))
        .merge(crate::people::routes())
        .with_state(app.clone());
    protected(routes, app)
}
