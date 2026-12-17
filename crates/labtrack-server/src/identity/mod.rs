mod accounts;
mod audit_log;
mod credentials;
mod onboarding;
mod passwords;
mod security;
mod sessions;

pub use accounts::bootstrap_admin;
pub(crate) use credentials::{digest, token};

use crate::{
    api::{ApiError, ApiResult},
    audit::Actors,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Router,
    extract::{MatchedPath, Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use serde::Serialize;
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use std::{cell::Cell, env, sync::Arc};
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
pub struct Settings {
    base: Url,
    origin: String,
    setup_seconds: i32,
    reset_seconds: i32,
    session_seconds: i32,
}

impl Settings {
    pub(crate) fn base_url(&self) -> &Url {
        &self.base
    }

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
            reset_seconds: ttl("LABTRACK_RESET_TTL_SECONDS", 3600)?,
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

/// Keep membership and identity assignments stable while authorizing a transaction.
pub(crate) async fn lock_authorization(db: &mut PgConnection) -> ApiResult<()> {
    sqlx::query("SELECT pg_advisory_xact_lock_shared($1)")
        .bind(AUTH_LOCK)
        .execute(db)
        .await?;
    Ok(())
}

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
    #[serde(skip)]
    must_change_password: bool,
}

impl Actor {
    pub(crate) fn access(&self) -> &'static str {
        if self.must_change_password {
            "change_password"
        } else {
            self.business_access()
        }
    }

    /// Access scope from membership and profile completeness, ignoring the owner's password-change gate.
    pub(crate) fn business_access(&self) -> &'static str {
        if !self.in_group {
            "departed_read_only"
        } else if self.kind == "student" && !self.complete {
            "complete_profile"
        } else {
            "full"
        }
    }

    fn require_password_changed(&self) -> ApiResult<()> {
        if self.must_change_password {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "PASSWORD_CHANGE_REQUIRED",
                "请先修改初始密码",
            ));
        }
        Ok(())
    }

    /// Recheck the enabled account and current business roles of a durable job owner.
    /// Callers enforcing the owner's own password-change gate check `Actor::access()`;
    /// evidence jobs may be queued via admin impersonation and check `Actor::business_access()`.
    pub(crate) async fn for_job(
        db: &mut Transaction<'_, Postgres>,
        id: Uuid,
    ) -> ApiResult<Option<Self>> {
        lock_authorization(db).await?;
        load_actor(db, id).await
    }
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
        let principal = Self::load_for_session(tx, headers).await?;
        principal.real.require_password_changed()?;
        Ok(principal)
    }

    /// Session inspection and the account's own password change can use a restricted session.
    async fn load_for_session(
        tx: &mut Transaction<'_, Postgres>,
        headers: &HeaderMap,
    ) -> ApiResult<Self> {
        let (principal, target, invalid) = Self::bound_session(tx, headers).await?;
        // A restricted real account cannot assume another identity.
        let Some(id) = target.filter(|_| !principal.real.must_change_password) else {
            return Ok(principal);
        };
        if invalid || !principal.is_admin() {
            return Err(invalid_switch());
        }
        let effective = load_actor(tx, id)
            .await?
            .filter(|a| !a.roles.iter().any(|r| r == "admin"))
            .ok_or_else(invalid_switch)?;
        Ok(Self {
            effective,
            ..principal
        })
    }

    /// Load the real account for an operation that checks the unresolved switch explicitly.
    async fn bound_session(
        tx: &mut Transaction<'_, Postgres>,
        headers: &HeaderMap,
    ) -> ApiResult<(Self, Option<Uuid>, bool)> {
        lock_authorization(tx).await?;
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
        let (id, target, invalid): (Uuid, Option<Uuid>, bool) = sqlx::query_as(
            "SELECT account_id,target_account_id,switch_invalid
            FROM labtrack.identity_session WHERE token_hash=$1 AND expires_at>clock_timestamp()",
        )
        .bind(&digest)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(unauthorized)?;
        let actor = load_actor(tx, id).await?.ok_or_else(unauthorized)?;
        // Capture the server-resolved actors while their authorization lock is held.
        let _ = REQUEST_ACTORS.try_with(|slot| {
            slot.set(Some(Actors {
                real: id,
                effective: target.unwrap_or(id),
            }))
        });
        Ok((
            Self {
                real: actor.clone(),
                effective: actor,
                digest,
            },
            target,
            invalid,
        ))
    }

    pub fn actors(&self) -> Actors {
        Actors {
            real: self.real.account_id,
            effective: self.effective.account_id,
        }
    }

    pub(crate) fn session_digest(&self) -> &[u8] {
        &self.digest
    }

    pub fn access(&self) -> &'static str {
        if self.real.account_id != self.effective.account_id {
            self.effective.business_access()
        } else {
            self.effective.access()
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

fn invalid_switch() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "IMPERSONATION_INVALID",
        "当前代办身份已失效，请退出切换",
    )
}

async fn load_actor(db: &mut PgConnection, account: Uuid) -> ApiResult<Option<Actor>> {
    Ok(sqlx::query_as("SELECT a.id AS account_id,p.id AS person_id,p.name,p.kind,p.in_group,
        ARRAY(SELECT role FROM labtrack.account_role WHERE account_id=a.id ORDER BY role) AS roles,
        p.profile_complete AS complete,a.must_change_password
        FROM labtrack.account a JOIN labtrack.person p ON p.id=a.person_id WHERE a.id=$1 AND a.enabled")
        .bind(account).fetch_optional(db).await?)
}

tokio::task_local! {
    static REQUEST_ACTORS: Cell<Option<Actors>>;
}

async fn run_with_denial_audit(app: &App, req: Request, next: Next) -> ApiResult<Response> {
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|path| format!("{} {}", req.method(), path.as_str()));
    let target = req
        .uri()
        .path()
        .split('/')
        .rev()
        .find_map(|part| Uuid::parse_str(part).ok());
    REQUEST_ACTORS
        .scope(Cell::new(None), async {
            let response = next.run(req).await;
            if response.status().is_client_error()
                && let (Some(actors), Some(route)) = (REQUEST_ACTORS.with(Cell::get), route)
            {
                crate::audit::record(
                    &mut *app.pool.acquire().await?,
                    Some(actors),
                    &route,
                    target,
                    "denied",
                    serde_json::json!({}),
                )
                .await?;
            }
            Ok(response)
        })
        .await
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
        run_with_denial_audit(&app, req, next)
            .await
            .unwrap_or_else(IntoResponse::into_response)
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
        .route("/admin/accounts/{accountId}/status", put(security::status))
        .route(
            "/admin/accounts/{accountId}/sessions",
            axum::routing::delete(security::revoke),
        )
        .route(
            "/admin/accounts/{accountId}/password-resets",
            post(passwords::issue),
        )
        .route("/password-resets", post(passwords::reset))
        .route("/me/password", put(passwords::change))
        .route(
            "/session/impersonation",
            post(security::start).delete(security::end),
        )
        .route("/admin/audit", get(audit_log::list))
        .route("/password-setup", post(accounts::set_password))
        .merge(onboarding::routes())
        .merge(crate::people::routes())
        .with_state(app.clone());
    protected(routes, app)
}
