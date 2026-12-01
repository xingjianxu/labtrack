pub(crate) mod lease;
mod worker;

use crate::{
    api::{ApiError, ApiResult, Params},
    files::Store,
    identity::{App, Principal, protected},
    results::evidence,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::Body,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;
use std::{
    env, fs,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

pub(crate) struct Settings {
    output: PathBuf,
    pub font: Option<PathBuf>,
    pub preview_ttl: i32,
    result_ttl: i32,
    lease_seconds: i32,
    pub source_limit: u64,
}

#[derive(Clone)]
pub(crate) struct Service {
    pub app: App,
    pub store: Store,
    pub settings: Arc<Settings>,
    pub inspections: Arc<Semaphore>,
    pub pdf_work: Arc<Semaphore>,
    pub maintenance: Arc<tokio::sync::RwLock<()>>,
}

fn positive(key: &str, default: i32) -> Result<i32> {
    let value = match env::var(key) {
        Ok(v) => v.parse::<i32>().with_context(|| format!("{key} 无效"))?,
        Err(env::VarError::NotPresent) => default,
        Err(e) => return Err(e.into()),
    };
    ensure!(value > 0, "{key} 必须为正数");
    Ok(value)
}

impl Service {
    pub fn new(app: App, store: Store, web: &Path) -> Result<Self> {
        let output = fs::canonicalize(
            env::var_os("LABTRACK_OUTPUT_DIR").context("需要配置 LABTRACK_OUTPUT_DIR")?,
        )?;
        for other in [
            web.to_owned(),
            PathBuf::from(
                env::var_os("LABTRACK_BACKUP_DIR").context("需要配置 LABTRACK_BACKUP_DIR")?,
            ),
        ] {
            let other = fs::canonicalize(other)?;
            ensure!(
                !other.starts_with(&output) && !output.starts_with(&other),
                "作业产物目录必须独立"
            );
        }
        store.check_web_root(&output)?;
        ensure!(output.is_dir(), "作业产物目录不存在");
        Ok(Self {
            app,
            store,
            inspections: Arc::new(Semaphore::new(2)),
            pdf_work: Arc::new(Semaphore::new(3)),
            maintenance: Default::default(),
            settings: Arc::new(Settings {
                output,
                font: env::var_os("LABTRACK_EVIDENCE_FONT_PATH").map(PathBuf::from),
                preview_ttl: positive("LABTRACK_EVIDENCE_PREVIEW_TTL_SECONDS", 900)?,
                result_ttl: positive("LABTRACK_EVIDENCE_RESULT_TTL_SECONDS", 86400)?,
                lease_seconds: positive("LABTRACK_JOB_LEASE_SECONDS", 30)?,
                source_limit: positive("LABTRACK_EVIDENCE_MAX_SOURCE_BYTES", 256 * 1024 * 1024)?
                    as u64,
            }),
        })
    }

    async fn directory(&self, db: &mut PgConnection) -> ApiResult<PathBuf> {
        let namespace: Uuid =
            sqlx::query_scalar("SELECT database_id FROM labtrack.file_store WHERE singleton")
                .fetch_one(db)
                .await?;
        let path = self.settings.output.join(namespace.to_string());
        match fs::DirBuilder::new().mode(0o700).create(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(ApiError::internal()),
        }
        if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()) {
            return Err(ApiError::internal());
        }
        Ok(path)
    }

    pub fn start(&self) {
        tokio::spawn(worker::run(self.clone()));
    }
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Job {
    pub id: Uuid,
    pub(crate) kind: String,
    pub subject_id: Option<Uuid>,
    status: String,
    attempts: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    result_expires_at: Option<DateTime<Utc>>,
    error: Option<Value>,
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    restore: Option<Value>,
    #[serde(skip)]
    pub requester_id: Option<Uuid>,
    #[serde(skip)]
    pub input: Value,
}

impl Job {
    pub(crate) fn details(mut self) -> Self {
        if self.kind == "restore" {
            self.restore = self.input.get("restore").cloned();
        }
        self
    }
}

pub(crate) fn routes(svc: Service) -> Router {
    protected(
        Router::new()
            .route("/jobs/{jobId}", get(get_job))
            .route("/jobs/{jobId}/download", get(download))
            .with_state(svc.clone()),
        svc.app,
    )
}

async fn authorized(db: &mut PgConnection, p: &Principal, id: Uuid) -> ApiResult<Job> {
    let job = sqlx::query_as::<_, Job>(
        "SELECT * FROM labtrack.job WHERE id=$1 AND kind='evidence' AND requester_id=$2",
    )
    .bind(id)
    .bind(p.effective.account_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;
    evidence::subject(
        db,
        &p.effective,
        job.subject_id.ok_or_else(ApiError::internal)?,
    )
    .await
    .map_err(|e| {
        if e.status == StatusCode::FORBIDDEN {
            ApiError::missing()
        } else {
            e
        }
    })?;
    Ok(job)
}

async fn get_job(
    State(svc): State<Service>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Job>> {
    let mut tx = svc.app.pool.begin().await?;
    let p = Principal::load(&mut tx, &h).await?;
    if p.admin().is_ok()
        && let Some(job) = sqlx::query_as::<_, Job>(
            "SELECT * FROM labtrack.job WHERE id=$1 AND kind IN ('backup','restore')",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
    {
        return Ok(Json(job.details()));
    }
    Ok(Json(authorized(&mut tx, &p, id).await?))
}

async fn download(
    State(svc): State<Service>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Response> {
    let mut tx = svc.app.pool.begin().await?;
    let p = Principal::load(&mut tx, &h).await?;
    let job = authorized(&mut tx, &p, id).await?;
    if job.status != "succeeded" {
        return Err(ApiError::conflict(
            "JOB_RESULT_UNAVAILABLE",
            "作业尚无可下载的结果",
        ));
    }
    let current: bool = sqlx::query_scalar(
        "SELECT result_expires_at>clock_timestamp() FROM labtrack.job WHERE id=$1 FOR SHARE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if !current {
        return Err(ApiError::new(
            StatusCode::GONE,
            "JOB_RESULT_EXPIRED",
            "结果已过期，请重新生成",
        ));
    }
    let path = svc.directory(&mut tx).await?.join(format!("{id}.pdf"));
    let file = tokio::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .await
        .map_err(|_| ApiError::internal())?;
    let meta = file.metadata().await.map_err(|_| ApiError::internal())?;
    if !meta.is_file() {
        return Err(ApiError::internal());
    }
    tx.commit().await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/pdf"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"evidence.pdf\"",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        Body::from_stream(ReaderStream::new(file)),
    )
        .into_response())
}
