use super::{
    Service,
    lease::{ClaimPolicy, Lease},
};
use crate::{
    api::{ApiError, ApiResult},
    results::evidence,
};
use std::{
    fs::{self, File, OpenOptions},
    io,
    os::unix::fs::OpenOptionsExt,
    path::Path,
    time::Duration,
};
use uuid::Uuid;

pub(super) async fn run(svc: Service) {
    let collector = svc.clone();
    tokio::spawn(async move {
        loop {
            if let Ok(_running) = collector.maintenance.try_read()
                && collect(&collector).await.is_err()
            {
                eprintln!("作业产物回收稍后重试");
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    loop {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Ok(_running) = svc.maintenance.try_read()
            && let Err(e) = step(&svc).await
        {
            eprintln!("作业执行器稍后重试 ({})", e.code);
        }
    }
}

async fn step(svc: &Service) -> ApiResult<()> {
    let Some(lease) = Lease::claim(svc, "evidence", ClaimPolicy::RetryExpired).await? else {
        return Ok(());
    };
    if let Err(error) = execute(svc, &lease).await {
        lease.fail(svc, error).await?;
    }
    Ok(())
}

async fn execute(svc: &Service, lease: &Lease) -> ApiResult<()> {
    let dir = svc.directory(&mut *svc.app.pool.acquire().await?).await?;
    let stage = dir.join(format!("{}.{}.tmp", lease.job.id, lease.token));
    let file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .read(true)
        .mode(0o600)
        .open(&stage)
        .map_err(|_| ApiError::internal())?;
    let result = render_and_publish(svc, lease, file, &stage).await;
    remove(&stage)?;
    result
}

async fn render_and_publish(
    svc: &Service,
    lease: &Lease,
    file: File,
    stage: &Path,
) -> ApiResult<()> {
    let job = &lease.job;
    if lease
        .work(svc, evidence::generate(svc, job, file))
        .await?
        .is_none()
    {
        return Ok(());
    }
    let Some(mut tx) = lease.publication(svc).await? else {
        return Ok(());
    };
    evidence::verify_before_publish(svc, &mut tx, job).await?;
    let dir = stage.parent().ok_or_else(ApiError::internal)?;
    fs::rename(stage, dir.join(format!("{}.pdf", job.id))).map_err(|_| ApiError::internal())?;
    File::open(dir)
        .and_then(|f| f.sync_all())
        .map_err(|_| ApiError::internal())?;
    let expires = sqlx::query_scalar("SELECT clock_timestamp()+make_interval(secs=>$1)")
        .bind(svc.settings.result_ttl as f64)
        .fetch_one(&mut *tx)
        .await?;
    lease.succeed(tx, Some(expires)).await
}

fn remove(path: &Path) -> ApiResult<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(ApiError::internal()),
    }
}

async fn collect(svc: &Service) -> ApiResult<()> {
    let mut db = svc.app.pool.acquire().await?;
    let dir = svc.directory(&mut db).await?;
    // Retain a small replay/expiry marker. The job owns its execution snapshot after enqueue.
    sqlx::query("UPDATE labtrack.evidence_preview SET selection='null'::jsonb WHERE expires_at<=clock_timestamp() AND selection <> 'null'::jsonb").execute(&mut *db).await?;
    for entry in fs::read_dir(&dir).map_err(|_| ApiError::internal())? {
        let entry = entry.map_err(|_| ApiError::internal())?;
        let filename = entry.file_name();
        let Some(name) = filename.to_str() else {
            continue;
        };
        let parts: Vec<_> = name.split('.').collect();
        let Some(id) = parts.first().and_then(|s| Uuid::parse_str(s).ok()) else {
            continue;
        };
        let keep: bool = match parts.as_slice() {
            [_, token, "tmp"] => {
                let Ok(token) = Uuid::parse_str(token) else {
                    continue;
                };
                sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.job WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp())")
                    .bind(id).bind(token).fetch_one(&mut *db).await?
            }
            [_, "pdf"] => {
                // Look at the job after taking its publication lock. A rename can precede COMMIT.
                // Expired/failed terminal rows cannot return to a live generation under this ID.
                let keep:Option<bool>=sqlx::query_scalar("SELECT status IN ('queued','running') OR (status='succeeded' AND result_expires_at>clock_timestamp()) FROM labtrack.job WHERE id=$1 FOR SHARE")
                    .bind(id).fetch_optional(&mut *db).await?;
                keep.unwrap_or(false)
            }
            _ => continue,
        };
        if !keep {
            remove(&entry.path())?;
        }
    }
    Ok(())
}
