mod admin;
mod api;
mod audit;
pub mod files;
mod guidance;
mod identity;
mod jobs;
mod journals;
mod meetings;
mod notifications;
mod people;
mod planning;
mod reports;
mod research;
mod results;
mod tasks;
mod thesis;
mod topics;
mod wiki;

use std::{env, net::SocketAddr, path::PathBuf, time::Duration};

use anyhow::{Context, Result, anyhow, bail, ensure};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use axum_server::tls_rustls::RustlsConfig;
use serde::Serialize;
use sqlx::{PgPool, postgres::PgPoolOptions};
use tower_http::services::{ServeDir, ServeFile};

const BUILD_SHA: &str = env!("LABTRACK_BUILD_SHA");
const PUBLIC_URL: &str = "https://wlab.132140.xyz:15101/";
const DB_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Serialize)]
struct Version {
    sha: &'static str,
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
    sha: &'static str,
}

async fn health(State(pool): State<PgPool>) -> api::ApiResult<Json<Health>> {
    match tokio::time::timeout(DB_TIMEOUT, sqlx::query("SELECT 1").execute(&pool)).await {
        Ok(Ok(_)) => Ok(Json(Health {
            status: "ok",
            sha: BUILD_SHA,
        })),
        _ => Err(api::ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "DATABASE_UNAVAILABLE",
            "数据库暂不可用",
        )),
    }
}

fn router(
    pool: PgPool,
    web_dir: PathBuf,
    settings: identity::Settings,
    store: files::Store,
    job_routes: Router,
) -> Router {
    let identity = identity::App::new(pool.clone(), settings);
    let api = Router::new()
        .route("/health", get(health))
        .route(
            "/version",
            get(|| async { Json(Version { sha: BUILD_SHA }) }),
        )
        .with_state(pool)
        .merge(identity::routes(identity.clone()))
        .merge(meetings::routes(identity.clone()))
        .merge(wiki::routes(identity.clone()))
        .merge(tasks::routes(identity.clone()))
        .merge(journals::routes(identity.clone()))
        .merge(guidance::routes(identity.clone()))
        .merge(planning::routes(identity.clone()))
        .merge(reports::routes(identity.clone()))
        .merge(research::routes(identity.clone()))
        .merge(thesis::routes(identity.clone()))
        .merge(topics::routes(identity.clone()))
        .merge(results::routes(identity.clone()))
        .merge(notifications::routes(identity.clone()))
        .merge(files::routes(identity, store))
        .merge(job_routes)
        .fallback(|| async { StatusCode::NOT_FOUND });

    let spa = ServeDir::new(&web_dir).fallback(ServeFile::new(web_dir.join("index.html")));

    Router::new().nest("/api", api).fallback_service(spa)
}

fn required(name: &str) -> Result<String> {
    let value = env::var(name).with_context(|| format!("需要配置 {name}"))?;
    ensure!(!value.is_empty(), "{name} 不能为空");
    Ok(value)
}

fn validate_listener(bind: SocketAddr, tls: bool, public_url: &str) -> Result<()> {
    match bind.port() {
        15101 => {
            ensure!(tls, "共享开发入口需要 TLS 证书与密钥");
            ensure!(public_url == PUBLIC_URL, "共享开发地址必须为 {PUBLIC_URL}");
        }
        15102..=15109 => ensure!(bind.ip().is_loopback(), "测试服务仅可绑定回环地址"),
        _ => bail!("服务端口必须为共享端口 15101 或测试端口 15102–15109"),
    }
    Ok(())
}

async fn serve(pool: PgPool) -> Result<()> {
    let bind = required("LABTRACK_BIND")?
        .parse()
        .context("LABTRACK_BIND 无效")?;
    let tls = match (
        env::var_os("LABTRACK_TLS_CERT"),
        env::var_os("LABTRACK_TLS_KEY"),
    ) {
        (Some(cert), Some(key)) => Some((PathBuf::from(cert), PathBuf::from(key))),
        (None, None) => None,
        _ => bail!("LABTRACK_TLS_CERT 和 LABTRACK_TLS_KEY 需要同时提供"),
    };
    validate_listener(bind, tls.is_some(), &required("LABTRACK_PUBLIC_URL")?)?;
    let web_dir = PathBuf::from(required("LABTRACK_WEB_DIR")?);
    ensure!(
        web_dir.join("index.html").is_file(),
        "LABTRACK_WEB_DIR 缺少 index.html"
    );
    for setting in ["LABTRACK_UPLOAD_DIR", "LABTRACK_BACKUP_DIR"] {
        ensure!(
            PathBuf::from(required(setting)?).is_dir(),
            "{setting} 必须指向已有目录"
        );
    }
    let backups = admin::backup::Config::load()?;
    let _instance_lock = backups.instance_lock()?;
    backups.recover().await?;
    let settings = identity::Settings::new(&required("LABTRACK_PUBLIC_URL")?)?;
    let registry = meetings::register_files(files::Registry::default());
    let registry = wiki::register_files(registry);
    let registry = tasks::register_files(registry);
    let registry = results::register_files(registry);
    let registry = people::register_files(registry);
    let store = files::Store::from_env(thesis::register_files(registry))?;
    store.check_web_root(&web_dir)?;
    let jobs = jobs::Service::new(
        identity::App::new(pool.clone(), settings.clone()),
        store.clone(),
        &web_dir,
    )?;
    let maintenance = jobs.maintenance.clone();
    let job_routes = jobs::routes(jobs.clone())
        .merge(results::evidence::routes(jobs.clone()))
        .merge(backups.start(jobs.clone())?);
    jobs.start();
    research::schedule::start(pool.clone(), maintenance.clone());
    let app = router(pool, web_dir, settings, store, job_routes)
        .layer(axum::middleware::from_fn(move |req, next| {
            admin::backup::guard(maintenance.clone(), req, next)
        }))
        .into_make_service();
    if let Some((cert, key)) = tls {
        let config = RustlsConfig::from_pem_file(cert, key)
            .await
            .context("无法读取 TLS 证书或密钥")?;
        axum_server::bind_rustls(bind, config).serve(app).await?;
    } else {
        axum_server::bind(bind).serve(app).await?;
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let command = args.next().unwrap_or_else(|| "serve".to_owned());
    if command == "restore-into" {
        let archive = args
            .next()
            .context("用法：labtrack-server restore-into <归档路径>")?;
        ensure!(args.next().is_none(), "仅接受一个归档路径");
        return admin::backup::independent(std::path::Path::new(&archive)).await;
    }
    ensure!(
        command == "bootstrap-admin"
            || (matches!(command.as_str(), "serve" | "migrate") && args.next().is_none()),
        "用法：labtrack-server [serve|migrate|bootstrap-admin]"
    );
    let pool = PgPoolOptions::new()
        .max_connections(8)
        .acquire_timeout(DB_TIMEOUT)
        .connect_lazy(&required("LABTRACK_DATABASE_URL")?)
        .map_err(|_| anyhow!("LABTRACK_DATABASE_URL 无效"))?;
    if command == "bootstrap-admin" {
        let settings = identity::Settings::new(&required("LABTRACK_PUBLIC_URL")?)?;
        return identity::bootstrap_admin(identity::App::new(pool, settings), args.collect()).await;
    }
    if command == "migrate" {
        sqlx::migrate!("../../migrations")
            .run(&pool)
            .await
            .context("数据库迁移失败")?;
        Ok(())
    } else {
        serve(pool).await
    }
}

#[cfg(test)]
mod tests;
