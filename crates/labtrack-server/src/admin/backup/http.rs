use super::{ArchiveRow, Backup};
use crate::{
    api::{ApiError, ApiResult, Body, Params},
    audit,
    identity::{Principal, protected},
    jobs::Job,
};
use axum::{
    Json, Router,
    body::Body as DownloadBody,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

pub(super) fn routes(backup: Backup) -> Router {
    protected(
        Router::new()
            .route("/admin/backups", get(list).post(create))
            .route("/admin/backups/{backupId}/download", get(download))
            .route("/admin/backups/{backupId}/restore", post(restore))
            .with_state(backup.clone()),
        backup.svc.app,
    )
}

async fn admin<'a>(
    b: &'a Backup,
    h: &HeaderMap,
) -> ApiResult<(Transaction<'a, Postgres>, Principal)> {
    let mut tx = b.svc.app.pool.begin().await?;
    let p = Principal::load(&mut tx, h).await?;
    p.admin()?;
    Ok((tx, p))
}

#[derive(Serialize)]
struct Listing {
    backups: Vec<ArchiveRow>,
    jobs: Vec<Job>,
}

async fn list(State(b): State<Backup>, h: HeaderMap) -> ApiResult<Json<Listing>> {
    let (mut tx, _) = admin(&b, &h).await?;
    let backups = sqlx::query_as(
        "SELECT * FROM labtrack.backup_archive WHERE NOT removed ORDER BY snapshot_at DESC,id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let jobs=sqlx::query_as::<_,Job>("SELECT * FROM (
        (SELECT * FROM labtrack.job WHERE kind IN ('backup','restore') AND status IN ('queued','running'))
        UNION ALL (SELECT * FROM labtrack.job WHERE kind IN ('backup','restore') AND status IN ('succeeded','failed')
        ORDER BY updated_at DESC,id LIMIT 50)) j ORDER BY created_at DESC,id")
        .fetch_all(&mut *tx).await?.into_iter().map(Job::details).collect();
    Ok(Json(Listing { backups, jobs }))
}

pub(super) async fn enqueue(
    db: &mut PgConnection,
    kind: &str,
    key: Uuid,
    actor: Option<Uuid>,
    input: Value,
) -> ApiResult<Option<Job>> {
    Ok(sqlx::query_as::<_, Job>(
        "INSERT INTO labtrack.job(id,kind,request_key,requester_id,input)
        VALUES($1,$2,$1,$3,$4) ON CONFLICT DO NOTHING RETURNING *",
    )
    .bind(key)
    .bind(kind)
    .bind(actor)
    .bind(input)
    .fetch_optional(db)
    .await?
    .map(Job::details))
}

fn busy() -> ApiError {
    ApiError::conflict("BACKUP_BUSY", "已有备份或恢复作业，请稍后重试")
}

async fn create(State(b): State<Backup>, h: HeaderMap) -> ApiResult<(StatusCode, Json<Job>)> {
    let (mut tx, p) = admin(&b, &h).await?;
    let job = enqueue(
        &mut tx,
        "backup",
        Uuid::new_v4(),
        Some(p.effective.account_id),
        json!({"source":"manual"}),
    )
    .await?
    .ok_or_else(busy)?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "backup.create",
        Some(job.id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(job)))
}

async fn published(db: &mut PgConnection, id: Uuid) -> ApiResult<ArchiveRow> {
    sqlx::query_as("SELECT * FROM labtrack.backup_archive WHERE id=$1 AND NOT removed FOR SHARE")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
}

async fn download(
    State(b): State<Backup>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Response> {
    let (mut tx, _) = admin(&b, &h).await?;
    let row = published(&mut tx, id).await?;
    let file = tokio::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(b.config.package(id))
        .await
        .map_err(|_| ApiError::internal())?;
    let meta = file.metadata().await.map_err(|_| ApiError::internal())?;
    if !meta.is_file() || meta.len() != row.size_bytes as u64 {
        return Err(ApiError::internal());
    }
    tx.commit().await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_owned()),
            (header::CACHE_CONTROL, "no-store".into()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"labtrack-{id}.zip\""),
            ),
        ],
        DownloadBody::from_stream(ReaderStream::new(file)),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Confirm {
    snapshot_at: DateTime<Utc>,
    confirmed: bool,
}

async fn restore(
    State(b): State<Backup>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Body(req): Body<Confirm>,
) -> ApiResult<(StatusCode, Json<Job>)> {
    let (mut tx, p) = admin(&b, &h).await?;
    super::catalog_lock(&mut tx).await?;
    let row = published(&mut tx, id).await?;
    if !req.confirmed {
        return Err(ApiError::conflict(
            "RESTORE_CONFIRM_REQUIRED",
            "请确认将当前实例回退至所选备份",
        ));
    }
    if row.snapshot_at != req.snapshot_at {
        return Err(ApiError::conflict(
            "RESTORE_TARGET_MISMATCH",
            "目标时刻与所选备份不符，请重新选择",
        ));
    }
    if b.config.admin.is_none() {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "RESTORE_UNAVAILABLE",
            "实例恢复尚未配置",
        ));
    }
    let detail =
        json!({"targetBackupId":id,"targetSnapshotAt":req.snapshot_at,"preRestoreBackupId":null});
    let job = enqueue(
        &mut tx,
        "restore",
        Uuid::new_v4(),
        Some(p.effective.account_id),
        json!({"realActor":p.real.account_id,"restore":detail}),
    )
    .await?
    .ok_or_else(busy)?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "restore.create",
        Some(job.id),
        "success",
        detail,
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(job)))
}
