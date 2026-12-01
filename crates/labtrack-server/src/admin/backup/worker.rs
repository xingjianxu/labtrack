use super::{Backup, Config, archive, archive_error, http, restore, sync_dir};
use crate::{
    api::{ApiError, ApiResult},
    identity::Actor,
    jobs::lease::{ClaimPolicy, Lease},
};
use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

async fn initialize(b: &Backup) -> anyhow::Result<()> {
    b.svc.store.recover(&b.svc.app.pool).await?;
    sqlx::query("SELECT now() AT TIME ZONE $1")
        .bind(&b.config.zone)
        .execute(&b.svc.app.pool)
        .await?;
    Ok(())
}

pub(super) async fn run(b: Backup) {
    while let Err(e) = initialize(&b).await {
        eprintln!("备份执行器初始化失败，稍后重试：{e}");
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
    let mut last = None;
    loop {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if last.is_none_or(|t: std::time::Instant| t.elapsed() >= Duration::from_secs(5)) {
            if let Err(e) = schedule(&b, last.is_none()).await {
                eprintln!("定时备份调度稍后重试 ({})", e.code)
            }
            last = Some(std::time::Instant::now());
        }
        if let Err(e) = step(&b).await {
            eprintln!("实例作业稍后重试 ({})", e.code)
        }
    }
}

async fn schedule(b: &Backup, startup: bool) -> ApiResult<()> {
    // Startup resolves the switch journal before starting this serial worker. No restore
    // is in flight between steps. Also settle an ambiguous claim or failure write after
    // a transient DB outage; a previously running restore must never execute again.
    sqlx::query("UPDATE labtrack.job SET status='failed',lease_token=NULL,lease_until=NULL,
            updated_at=clock_timestamp(),error=$1 WHERE kind='restore' AND status='running'
            AND ($2 OR lease_until<=clock_timestamp())")
            .bind(serde_json::json!({"code":"RESTORE_INTERRUPTED","message":"恢复中断，已保留原数据库与文件"}))
            .bind(startup).execute(&b.svc.app.pool).await?;
    let mut db = b.svc.app.pool.begin().await?;
    super::catalog_lock(&mut db).await?;
    let date:Option<String>=sqlx::query_scalar("SELECT local::date::text FROM (SELECT now() AT TIME ZONE $1 AS local) t WHERE local::time >= $2")
        .bind(&b.config.zone).bind(b.config.time).fetch_optional(&mut *db).await?;
    if let Some(slot) = date {
        let key: Uuid = sqlx::query_scalar("SELECT md5('labtrack-backup:' || $1)::uuid")
            .bind(&slot)
            .fetch_one(&mut *db)
            .await?;
        http::enqueue(
            &mut db,
            "backup",
            key,
            None,
            json!({"source":"scheduled","slot":slot}),
        )
        .await?;
    }
    // Keep the published target pinned from acceptance until restore reaches a terminal state.
    sqlx::query("UPDATE labtrack.backup_archive SET removed=true WHERE NOT removed AND kind='scheduled'
       AND snapshot_at < now()-make_interval(days=>$1) AND id <> (SELECT id FROM labtrack.backup_archive
       WHERE kind='scheduled' AND NOT removed ORDER BY snapshot_at DESC,id LIMIT 1)
       AND id NOT IN (SELECT (input->'restore'->>'targetBackupId')::uuid FROM labtrack.job WHERE kind='restore' AND status IN ('queued','running'))")
        .bind(b.config.retention).execute(&mut *db).await?;
    db.commit().await?;
    let mut db = b.svc.app.pool.acquire().await?;
    for id in sqlx::query_scalar::<_, Uuid>("SELECT id FROM labtrack.backup_archive WHERE removed")
        .fetch_all(&mut *db)
        .await?
    {
        match fs::remove_file(b.config.package(id)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(ApiError::internal()),
        }
        sync_dir(&b.config.dir).map_err(|_| ApiError::internal())?;
        sqlx::query("DELETE FROM labtrack.backup_archive WHERE id=$1 AND removed")
            .bind(id)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}

async fn step(b: &Backup) -> ApiResult<()> {
    if let Some(lease) = Lease::claim(&b.svc, "backup", ClaimPolicy::RetryExpired).await? {
        if let Err(e) = backup(b, &lease).await {
            lease.fail(&b.svc, e).await?
        }
    } else if let Some(lease) = Lease::claim(&b.svc, "restore", ClaimPolicy::QueuedOnly).await?
        && let Err(e) = restore::execute(b, &lease).await
    {
        lease.fail(&b.svc, e).await?
    }
    Ok(())
}

pub(super) async fn authorize(pool: &PgPool, lease: &Lease) -> ApiResult<()> {
    if let Some(id) = lease.job.requester_id {
        let mut tx = pool.begin().await?;
        let ok = Actor::for_job(&mut tx, id)
            .await?
            .is_some_and(|a| a.access() == "full" && a.roles.iter().any(|r| r == "admin"));
        if !ok {
            return Err(ApiError::forbidden());
        }
    }
    Ok(())
}

pub(super) struct Staged(pub(super) PathBuf);
impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub(super) async fn stage(config: &Config, id: Uuid) -> ApiResult<(Staged, DateTime<Utc>)> {
    let stage = Staged(config.dir.join(format!("{id}.{}.tmp", Uuid::new_v4())));
    let meta = archive::create_archive(&config.source, &config.uploads, &stage.0, id)
        .await
        .map_err(archive_error)?;
    Ok((stage, meta.snapshot_at))
}

pub(super) async fn publish(
    db: &mut PgConnection,
    config: &Config,
    stage: &Path,
    id: Uuid,
    kind: &str,
    at: DateTime<Utc>,
) -> ApiResult<()> {
    let path = config.package(id);
    fs::rename(stage, &path).map_err(|_| ApiError::internal())?;
    sync_dir(&config.dir).map_err(|_| ApiError::internal())?;
    let size = i64::try_from(fs::metadata(path).map_err(|_| ApiError::internal())?.len())
        .map_err(|_| ApiError::internal())?;
    sqlx::query(
        "INSERT INTO labtrack.backup_archive(id,kind,snapshot_at,size_bytes) VALUES($1,$2,$3,$4)",
    )
    .bind(id)
    .bind(kind)
    .bind(at)
    .bind(size)
    .execute(db)
    .await?;
    Ok(())
}

async fn backup(b: &Backup, lease: &Lease) -> ApiResult<()> {
    let kind = lease.job.input["source"]
        .as_str()
        .ok_or_else(ApiError::internal)?;
    authorize(&b.svc.app.pool, lease).await?;
    let id = lease.job.id;
    let Some((stage, at)) = lease.work(&b.svc, stage(&b.config, id)).await? else {
        return Ok(());
    };
    let Some(mut tx) = lease.publication(&b.svc).await? else {
        return Ok(());
    };
    publish(&mut tx, &b.config, &stage.0, id, kind, at).await?;
    lease.succeed(tx, None).await
}
