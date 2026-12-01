use super::{Backup, Config, archive, archive_error, sync_dir, worker};
use crate::{
    api::{ApiError, ApiResult},
    jobs::lease::Lease,
};
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Utc};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Connection, PgConnection, PgPool};
use std::{
    ffi::CString,
    fs,
    io::{self, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, symlink},
        process::CommandExt,
    },
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Journal {
    job: Uuid,
    active: String,
    old_oid: i64,
    candidate_oid: Option<i64>,
    old_root: Uuid,
    legacy: bool,
    committed: bool,
}

impl Journal {
    fn candidate(&self) -> String {
        format!("lt_restore_{}", self.job.simple())
    }
    fn prior(&self) -> String {
        format!("lt_prior_{}", self.job.simple())
    }
    fn save(&self, c: &Config) -> Result<()> {
        let mut tmp = NamedTempFile::new_in(&c.dir)?;
        serde_json::to_writer(&mut tmp, self)?;
        tmp.flush()?;
        tmp.as_file().sync_all()?;
        tmp.persist(c.dir.join("switch.json"))?;
        sync_dir(&c.dir)?;
        Ok(())
    }
}

fn roots(uploads: &Path) -> Result<PathBuf> {
    let parent = uploads.parent().context("上传目录缺少上级目录")?;
    ensure!(
        parent.canonicalize()? == parent,
        "上传路径上级目录须为实目录"
    );
    Ok(parent.join(".labtrack-uploads"))
}

pub(super) fn validate_root(uploads: &Path) -> Result<()> {
    let managed = roots(uploads)?;
    let target = uploads.canonicalize()?;
    if target != uploads {
        ensure!(
            target.parent() == Some(managed.as_path())
                && target.is_dir()
                && uuid_name(&target).is_some(),
            "上传链接超出实例受管文件根"
        );
    }
    ensure!(target.is_dir(), "上传根目录不存在");
    Ok(())
}
fn uuid_name(path: &Path) -> Option<Uuid> {
    let name = path.file_name()?.to_str()?;
    Uuid::parse_str(name)
        .ok()
        .filter(|id| id.to_string() == name)
}

fn ensure_roots(path: &Path) -> Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => sync_dir(path.parent().context("无法确定上级目录")?)?,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    ensure!(
        path.canonicalize()? == path && path.is_dir(),
        "受管根目录无效"
    );
    Ok(())
}

fn exchange(left: &Path, right: &Path) -> Result<()> {
    let a = CString::new(left.as_os_str().as_bytes())?;
    let b = CString::new(right.as_os_str().as_bytes())?;
    // Both paths reside under this instance's uploads parent on one filesystem.
    if unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    } != 0
    {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

fn set_root(c: &Config, j: &Journal, new: bool) -> Result<()> {
    let managed = roots(&c.uploads)?;
    let old = managed.join(j.old_root.to_string());
    let candidate = managed.join(j.job.to_string());
    validate_root(&c.uploads)?;
    let current = c.uploads.canonicalize()?;
    if j.legacy {
        if current == c.uploads && new {
            match fs::read_link(&old) {
                Ok(link) => ensure!(link == candidate, "旧根交换占位内容异常"),
                Err(e) if e.kind() == io::ErrorKind::NotFound => symlink(&candidate, &old)?,
                Err(e) => return Err(e.into()),
            }
            exchange(&c.uploads, &old)?;
        } else if current == candidate && !new {
            ensure!(
                old.canonicalize()? == old && old.is_dir(),
                "恢复前文件根不存在"
            );
            exchange(&c.uploads, &old)?;
        } else {
            ensure!(current == c.uploads || current == candidate, "未知文件根")
        }
    } else {
        ensure!(current == candidate || current == old, "未知文件根");
        let target = if new { &candidate } else { &old };
        if current != *target {
            let tmp = managed.join(format!(".link-{}", j.job));
            if tmp.is_symlink() {
                fs::remove_file(&tmp)?
            }
            symlink(target, &tmp)?;
            fs::rename(tmp, &c.uploads)?;
        }
    }
    sync_dir(&managed)?;
    sync_dir(c.uploads.parent().context("缺少上传父目录")?)?;
    Ok(())
}

fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}
fn db_url(source: &str, name: &str) -> Result<String> {
    let mut url = url::Url::parse(source)?;
    url.set_path(&format!("/{name}"));
    Ok(url.into())
}
async fn oid(db: &mut PgConnection, name: &str) -> Result<Option<i64>> {
    Ok(
        sqlx::query_scalar("SELECT oid::bigint FROM pg_database WHERE datname=$1")
            .bind(name)
            .fetch_optional(db)
            .await?,
    )
}

async fn swap(db: &mut PgConnection, j: &Journal, new: bool) -> Result<()> {
    let active = oid(db, &j.active).await?.context("现用数据库不存在")?;
    if active == j.old_oid && !new {
        return Ok(());
    }
    let candidate = j.candidate_oid.context("候选数据库未就绪")?;
    if active == candidate && new {
        return Ok(());
    }
    let (other, save, expected) = if new {
        ensure!(active == j.old_oid, "活动数据库身份异常");
        (j.candidate(), j.prior(), candidate)
    } else {
        ensure!(active == candidate, "活动数据库身份异常");
        (j.prior(), j.candidate(), j.old_oid)
    };
    ensure!(
        oid(db, &other).await? == Some(expected) && oid(db, &save).await?.is_none(),
        "待交换数据库不配套"
    );
    let mut tx = db.begin().await?;
    sqlx::query(&format!(
        "ALTER DATABASE {} RENAME TO {}",
        ident(&j.active),
        ident(&save)
    ))
    .execute(&mut *tx)
    .await?;
    sqlx::query(&format!(
        "ALTER DATABASE {} RENAME TO {}",
        ident(&other),
        ident(&j.active)
    ))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub(super) async fn invalidate(pool: &PgPool) -> Result<()> {
    let mut tx = pool.begin().await?;
    for statement in "DELETE FROM labtrack.identity_session;
        UPDATE labtrack.password_setup SET revoked_at=now() WHERE consumed_at IS NULL AND revoked_at IS NULL;
        UPDATE labtrack.invitation SET revoked_at=now() WHERE consumed_at IS NULL AND revoked_at IS NULL;
        DELETE FROM labtrack.password_reset;
        DELETE FROM labtrack.evidence_preview;
        DELETE FROM labtrack.job;
        DELETE FROM labtrack.backup_archive".split(';') {
        sqlx::query(statement).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn transplant(current: &PgPool, candidate: &PgPool) -> Result<()> {
    let mut tx = candidate.begin().await?;
    let mut records = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(j) FROM labtrack.job j WHERE kind IN ('backup','restore')",
    )
    .fetch(current);
    while let Some(mut row) = records.try_next().await? {
        // The operator may only exist on the newer timeline. Preserve the UUID in input
        // when the historical database cannot resolve its account foreign key.
        let actor = row["requester_id"].clone();
        if !actor.is_null() {
            row["input"]["originalRequesterId"] = actor;
        }
        sqlx::query("INSERT INTO labtrack.job SELECT (jsonb_populate_record(NULL::labtrack.job,
            $1 || jsonb_build_object('requester_id',(SELECT id FROM labtrack.account WHERE id=($1->>'requester_id')::uuid)))).*")
            .bind(&row).execute(&mut *tx).await?;
    }
    let mut archives =
        sqlx::query_scalar::<_, Value>("SELECT to_jsonb(a) FROM labtrack.backup_archive a")
            .fetch(current);
    while let Some(row) = archives.try_next().await? {
        sqlx::query("INSERT INTO labtrack.backup_archive SELECT (jsonb_populate_record(NULL::labtrack.backup_archive,$1)).*")
            .bind(&row).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn finish(pool: &PgPool, id: Uuid, success: bool) -> Result<()> {
    let mut tx = pool.begin().await?;
    let saved=sqlx::query_scalar::<_,Value>("UPDATE labtrack.job SET status=CASE WHEN $2 THEN 'succeeded' ELSE 'failed' END,
        lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp(),error=CASE WHEN $2 THEN NULL ELSE
        '{\"code\":\"RESTORE_INTERRUPTED\",\"message\":\"恢复切换中断，已恢复原数据库与文件\"}'::jsonb END
        WHERE kind='restore' AND id=$1 AND status='running' RETURNING input")
        .bind(id).bind(success).fetch_optional(&mut *tx).await?;
    if let Some(input) = saved {
        sqlx::query("INSERT INTO labtrack.audit_event(real_account_id,effective_account_id,action,target_id,result,details)
            SELECT a.id,a.id,'restore.finish',$1,CASE WHEN $2 THEN 'success' ELSE 'denied' END,$3
            FROM (SELECT 1) x LEFT JOIN labtrack.account a ON a.id=($3->>'realActor')::uuid")
            .bind(id).bind(success).bind(input).execute(&mut *tx).await?;
    } else {
        let state: Option<String> =
            sqlx::query_scalar("SELECT status FROM labtrack.job WHERE id=$1 AND kind='restore'")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        ensure!(
            state.as_deref() == Some(if success { "succeeded" } else { "failed" }),
            "恢复作业状态缺失"
        );
    }
    tx.commit().await?;
    Ok(())
}

async fn cleanup(c: &Config, j: &Journal, admin: &mut PgConnection) -> Result<()> {
    let (db, expected) = if j.committed {
        (j.prior(), Some(j.old_oid))
    } else {
        (j.candidate(), j.candidate_oid)
    };
    if let Some(actual) = oid(admin, &db).await? {
        if expected.is_none() {
            // CREATE DATABASE cannot share a transaction with the journal. After a crash
            // in that interval, preserve an unproven scratch database for operator inspection.
            eprintln!("保留尚未登记 OID 的候选数据库 {db}，请核查归属");
        } else {
            ensure!(expected == Some(actual), "拒绝删除身份未确认的候选数据库");
            sqlx::query(&format!("DROP DATABASE {}", ident(&db)))
                .execute(&mut *admin)
                .await?;
        }
    }
    let managed = roots(&c.uploads)?;
    let stale = managed.join(if j.committed { j.old_root } else { j.job }.to_string());
    ensure!(stale != c.uploads.canonicalize()?, "拒绝删除活动文件根");
    if stale.exists() {
        fs::remove_dir_all(&stale)?
    }
    if !j.committed && j.legacy {
        let link = managed.join(j.old_root.to_string());
        if link.is_symlink() {
            fs::remove_file(link)?
        }
    }
    sync_dir(&managed)?;
    fs::remove_file(c.dir.join("switch.json"))?;
    sync_dir(&c.dir)?;
    Ok(())
}

pub(super) async fn recover(c: &Config) -> Result<()> {
    let file = match fs::File::open(c.dir.join("switch.json")) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let j: Journal = serde_json::from_reader(file)?;
    let mut admin =
        PgConnection::connect(c.admin.as_deref().context("恢复切换日志需要维护连接")?).await?;
    ensure!(
        url::Url::parse(&c.source)?.path().trim_start_matches('/') == j.active,
        "切换日志不属于当前数据库"
    );
    swap(&mut admin, &j, j.committed).await?;
    set_root(c, &j, j.committed)?;
    let pool = PgPool::connect(&c.source).await?;
    verify_binding(&pool, &c.uploads).await?;
    finish(&pool, j.job, j.committed).await?;
    pool.close().await;
    cleanup(c, &j, &mut admin).await?;
    Ok(())
}

async fn verify_binding(pool: &PgPool, root: &Path) -> Result<()> {
    let ids: (Uuid, Uuid) =
        sqlx::query_as("SELECT database_id,root_id FROM labtrack.file_store WHERE singleton")
            .fetch_one(pool)
            .await?;
    let marker: Value = serde_json::from_slice(&fs::read(root.join(".files-identity"))?)?;
    ensure!(
        marker == serde_json::json!({"database_id":ids.0,"root_id":ids.1}),
        "恢复数据库与文件标识不符"
    );
    Ok(())
}

fn interrupted() -> ApiError {
    ApiError::conflict("RESTORE_INTERRUPTED", "恢复切换中断，已恢复原数据库与文件")
}

async fn prepare(
    b: &Backup,
    lease: &Lease,
    j: &mut Journal,
    admin: &mut PgConnection,
    archive_path: &Path,
) -> ApiResult<()> {
    let c = &b.config;
    let op = async {
        let (owner, comment): (String, Option<String>) = sqlx::query_as(
            "SELECT pg_get_userbyid(datdba),shobj_description(oid,'pg_database')
            FROM pg_database WHERE oid::bigint=$1",
        )
        .bind(j.old_oid)
        .fetch_one(&mut *admin)
        .await?;
        let name = j.candidate();
        sqlx::query(&format!(
            "CREATE DATABASE {} OWNER {} TEMPLATE template0",
            ident(&name),
            ident(&owner)
        ))
        .execute(&mut *admin)
        .await?;
        j.candidate_oid = oid(admin, &name).await?;
        j.save(c)?;
        if let Some(comment) = comment {
            let sql: String = sqlx::query_scalar(
                "SELECT format('COMMENT ON DATABASE %I IS %L',$1::text,$2::text)",
            )
            .bind(&name)
            .bind(comment)
            .fetch_one(&mut *admin)
            .await?;
            sqlx::query(&sql).execute(&mut *admin).await?;
        }
        let root = roots(&c.uploads)?.join(j.job.to_string());
        fs::DirBuilder::new().mode(0o700).create(&root)?;
        sync_dir(root.parent().context("候选文件根缺失")?)?;
        Ok::<_, anyhow::Error>((db_url(&c.source, &name)?, root))
    }
    .await
    .map_err(|_| interrupted())?;
    let (url, root) = op;
    let restored = archive::restore_into(archive_path, &url, &root)
        .await
        .map_err(archive_error)?;
    if lease.job.input["restore"]["targetBackupId"] != serde_json::json!(restored.backup_id)
        || serde_json::from_value::<DateTime<Utc>>(
            lease.job.input["restore"]["targetSnapshotAt"].clone(),
        )
        .ok()
            != Some(restored.snapshot_at)
    {
        return Err(ApiError::conflict(
            "RESTORE_TARGET_MISMATCH",
            "候选内容与所选备份不符",
        ));
    }
    let candidate = PgPool::connect(&url).await?;
    let prepared = async {
        verify_binding(&candidate, &root).await?;
        invalidate(&candidate).await?;
        transplant(&b.svc.app.pool, &candidate).await?;
        Ok::<_, anyhow::Error>(())
    }
    .await;
    candidate.close().await;
    prepared.map_err(|_| interrupted())?;
    // Reconfirm lease ownership just before the journal takes over from the pool.
    if lease.publication(&b.svc).await?.is_none() {
        return Err(interrupted());
    }
    Ok(())
}

fn restart() -> ! {
    let err =
        std::env::current_exe().map(|bin| std::process::Command::new(bin).arg("serve").exec());
    eprintln!("切换后无法重新启动服务: {err:?}");
    std::process::exit(1)
}

fn checkpoint(c: &Config, j: &Journal, point: &str) {
    // Only the owner of a host test lease can arm an interruption at a durable boundary.
    if let Ok(run) = std::env::var("LABTRACK_RUN_ID")
        && j.active == format!("labtrack_test_{run}")
        && c.dir == Path::new("/data/labtrack/test").join(&run).join("backups")
        && std::env::var("LABTRACK_RESTORE_FAULT").as_deref() == Ok(point)
    {
        std::process::exit(86);
    }
}

pub(super) async fn execute(b: &Backup, lease: &Lease) -> ApiResult<()> {
    worker::authorize(&b.svc.app.pool, lease).await?;
    let c = &b.config;
    let input = &lease.job.input["restore"];
    let target: Uuid = serde_json::from_value(input["targetBackupId"].clone())
        .map_err(|_| ApiError::internal())?;
    let expected: DateTime<Utc> = serde_json::from_value(input["targetSnapshotAt"].clone())
        .map_err(|_| ApiError::internal())?;
    let archive_path = c.package(target);
    let path = archive_path.clone();
    let setup = async {
        let lock = b.svc.maintenance.clone().write_owned().await;
        worker::authorize(&b.svc.app.pool, lease).await?;
        let verified = tokio::task::spawn_blocking(move || archive::verify_archive(&path))
            .await
            .map_err(|_| ApiError::internal())?
            .map_err(archive_error)?;
        if verified.backup_id != target || verified.snapshot_at != expected {
            return Err(ApiError::conflict(
                "RESTORE_TARGET_MISMATCH",
                "归档内容与所选备份不符",
            ));
        }
        let pre = Uuid::new_v4();
        let before=async{
            let (stage,at)=worker::stage(c,pre).await?;
            let mut tx=lease.publication(&b.svc).await?.ok_or_else(interrupted)?;
            worker::publish(&mut tx,c,&stage.0,pre,"pre_restore",at).await?;
            sqlx::query("UPDATE labtrack.job SET input=jsonb_set(input,'{restore,preRestoreBackupId}',to_jsonb($2::uuid))
                WHERE id=$1").bind(lease.job.id).bind(pre).execute(&mut *tx).await?;
            tx.commit().await?;
            Ok::<_,ApiError>(())
        }.await;
        before.map_err(|_| {
            ApiError::conflict(
                "RESTORE_PREBACKUP_FAILED",
                "恢复前备份失败，已保留原数据库与文件",
            )
        })?;
        Ok(lock)
    };
    let Some(_maintenance) = lease.work(&b.svc, setup).await? else {
        return Ok(());
    };
    let mut admin = PgConnection::connect(c.admin.as_deref().ok_or_else(interrupted)?).await?;
    let (active, old_oid): (String, i64) = sqlx::query_as(
        "SELECT datname,oid::bigint FROM pg_database WHERE datname=current_database()",
    )
    .fetch_one(&b.svc.app.pool)
    .await?;
    if oid(&mut admin, &active).await.map_err(|_| interrupted())? != Some(old_oid) {
        return Err(interrupted());
    }
    let managed = roots(&c.uploads).map_err(|_| interrupted())?;
    ensure_roots(&managed).map_err(|_| interrupted())?;
    validate_root(&c.uploads).map_err(|_| interrupted())?;
    let current = c.uploads.canonicalize().map_err(|_| interrupted())?;
    let legacy = current == c.uploads;
    let old_root = if legacy {
        Uuid::new_v4()
    } else {
        uuid_name(&current).ok_or_else(interrupted)?
    };
    let mut j = Journal {
        job: lease.job.id,
        active,
        old_oid,
        candidate_oid: None,
        old_root,
        legacy,
        committed: false,
    };
    j.save(c).map_err(|_| interrupted())?;
    checkpoint(c, &j, "prepared");
    let prepared = lease
        .work(&b.svc, prepare(b, lease, &mut j, &mut admin, &archive_path))
        .await;
    if !matches!(prepared, Ok(Some(()))) {
        if cleanup(c, &j, &mut admin).await.is_err() {
            restart()
        }
        return Err(prepared.err().unwrap_or_else(interrupted));
    }
    b.svc.app.pool.close().await;
    let switched = async {
        swap(&mut admin, &j, true).await?;
        checkpoint(c, &j, "database");
        set_root(c, &j, true)?;
        checkpoint(c, &j, "uploads");
        let active = PgPool::connect(&c.source).await?;
        verify_binding(&active, &c.uploads).await?;
        active.close().await;
        j.committed = true;
        j.save(c)?;
        checkpoint(c, &j, "committed");
        Ok::<_, anyhow::Error>(())
    }
    .await;
    if let Err(e) = switched {
        eprintln!("实例切换失败，将按持久日志恢复: {e}")
    }
    // exec replaces every handler, cached file root and database pool together.
    // Startup resolves the durable version before constructing routes and workers.
    restart()
}
