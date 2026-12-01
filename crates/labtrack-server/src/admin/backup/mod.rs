mod archive;
mod http;
mod restore;
mod worker;

use crate::{api::ApiError, jobs::Service};
use anyhow::{Context, Result, ensure};
use axum::{
    Router, body::Body, extract::Request, http::StatusCode, middleware::Next, response::Response,
};
use chrono::{DateTime, NaiveTime, Utc};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, postgres::PgConnectOptions};
use std::{
    env, fs,
    path::{Path, PathBuf},
    str::FromStr,
    sync::Arc,
};
use tokio::sync::RwLock;
use uuid::Uuid;

#[derive(Clone)]
pub(crate) struct Backup {
    svc: Service,
    config: Arc<Config>,
}

pub(crate) struct Config {
    source: String,
    database: String,
    admin: Option<String>,
    dir: PathBuf,
    uploads: PathBuf,
    output: PathBuf,
    web: PathBuf,
    time: NaiveTime,
    zone: String,
    retention: i32,
}

#[derive(PartialEq)]
enum Transport {
    Socket(PathBuf),
    Tcp(String),
}

fn transport(options: &PgConnectOptions) -> Transport {
    // SQLx prefers its explicit socket option, then treats an absolute host as a socket directory.
    let host = options.get_host();
    let socket = options
        .get_socket()
        .map(PathBuf::as_path)
        .or_else(|| host.starts_with('/').then(|| Path::new(host)));
    match socket {
        Some(dir) => Transport::Socket(dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf())),
        None => Transport::Tcp(
            host.trim_start_matches('[')
                .trim_end_matches(']')
                .to_ascii_lowercase(),
        ),
    }
}

impl Config {
    pub(crate) fn load() -> Result<Self> {
        let source = crate::required("LABTRACK_DATABASE_URL")?;
        let admin = env::var("LABTRACK_RESTORE_ADMIN_URL").ok();
        let app = PgConnectOptions::from_str(&source)?;
        let database = app
            .get_database()
            .context("应用连接须指定数据库名")?
            .to_owned();
        if let Some(url) = &admin {
            let separate = PgConnectOptions::from_str(url)?;
            ensure!(
                transport(&app) == transport(&separate)
                    && app.get_port() == separate.get_port()
                    && separate.get_database() == Some("postgres")
                    && app.get_database() != separate.get_database(),
                "恢复管理连接须指向同集群独立的 postgres 维护库"
            );
        }
        let uploads = PathBuf::from(crate::required("LABTRACK_UPLOAD_DIR")?);
        let dir = PathBuf::from(crate::required("LABTRACK_BACKUP_DIR")?).canonicalize()?;
        let output = PathBuf::from(crate::required("LABTRACK_OUTPUT_DIR")?).canonicalize()?;
        let web = PathBuf::from(crate::required("LABTRACK_WEB_DIR")?).canonicalize()?;
        for path in [&output, &web] {
            ensure!(
                !dir.starts_with(path) && !path.starts_with(&dir),
                "备份目录须与其他运行目录独立"
            );
        }
        let retention = env::var("LABTRACK_BACKUP_RETENTION_DAYS")
            .unwrap_or_else(|_| "30".into())
            .parse()?;
        ensure!(retention > 0, "定时备份保留天数须为正整数");
        let config = Self {
            source,
            database,
            output,
            web,
            admin,
            dir,
            uploads,
            retention,
            time: NaiveTime::parse_from_str(
                &env::var("LABTRACK_BACKUP_TIME").unwrap_or_else(|_| "03:00".into()),
                "%H:%M",
            )?,
            zone: env::var("LABTRACK_BACKUP_TIME_ZONE").unwrap_or_else(|_| "Asia/Shanghai".into()),
        };
        config.validate_layout()?;
        Ok(config)
    }

    fn validate_layout(&self) -> Result<()> {
        restore::validate_layout(&self.uploads, [&self.dir, &self.output, &self.web])
    }

    pub(crate) fn instance_lock(&self) -> Result<fs::File> {
        use std::os::unix::fs::OpenOptionsExt;
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .custom_flags(libc::O_NOFOLLOW)
            .mode(0o600)
            .open(self.dir.join(".instance.lock"))?;
        lock.try_lock().context("本实例已有服务进程")?;
        Ok(lock)
    }

    fn package(&self, id: Uuid) -> PathBuf {
        self.dir.join(format!("{id}.zip"))
    }

    pub(crate) async fn recover(&self) -> Result<()> {
        restore::recover(self).await
    }

    pub(crate) fn start(self, svc: Service) -> Result<Router> {
        self.validate_layout()?;
        let this = Backup {
            svc,
            config: Arc::new(self),
        };
        tokio::spawn(worker::run(this.clone()));
        Ok(http::routes(this))
    }
}

pub(crate) async fn guard(
    lock: Arc<RwLock<()>>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let lease = lock.try_read_owned().map_err(|_| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "RESTORE_MAINTENANCE",
            "实例正在恢复，请稍后重试",
        )
    })?;
    let response = next.run(req).await;
    let (head, body) = response.into_parts();
    let stream = body.into_data_stream().map(move |chunk| {
        let _keep = &lease;
        chunk
    });
    Ok(Response::from_parts(head, Body::from_stream(stream)))
}

#[derive(sqlx::FromRow, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveRow {
    id: Uuid,
    kind: String,
    snapshot_at: DateTime<Utc>,
    size_bytes: i64,
}

fn archive_error(error: archive::ArchiveError) -> ApiError {
    let message = match error.code() {
        "BACKUP_FORMAT_UNSUPPORTED" => "备份格式或迁移版本不受支持",
        "BACKUP_INTEGRITY_FAILED" => "备份内容不完整或校验失败",
        "RESTORE_TARGET_MISMATCH" => "备份与目标不匹配",
        _ => "无法完成备份文件或数据库操作",
    };
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, error.code(), message)
}

async fn catalog_lock(db: &mut sqlx::PgConnection) -> crate::api::ApiResult<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(86123914226)")
        .execute(db)
        .await?;
    Ok(())
}

fn sync_dir(path: &Path) -> std::io::Result<()> {
    fs::File::open(path)?.sync_all()
}

pub(crate) async fn independent(archive_path: &Path) -> Result<()> {
    // Use the normal leased destination, distinct from the source service. Never overwrite data.
    let url = crate::required("LABTRACK_DATABASE_URL")?;
    let uploads = PathBuf::from(crate::required("LABTRACK_UPLOAD_DIR")?);
    archive::restore_into(archive_path, &url, &uploads)
        .await
        .context("独立恢复校验失败")?;
    let pool = PgPool::connect(&url).await?;
    restore::invalidate(&pool).await?;
    pool.close().await;
    Ok(())
}
