#[path = "../src/admin/backup/archive.rs"]
mod archive;

use archive::{create_archive, restore_into, verify_archive};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};
use std::{
    env,
    fs::{self, File},
    io::Write,
    path::Path,
};
use uuid::Uuid;
use zip::{ZipWriter, write::SimpleFileOptions};

#[test]
fn rejects_malformed_packages() {
    let dir = tempfile::tempdir().unwrap();
    let archive = dir.path().join("archive.zip");
    fs::write(&archive, b"corrupt").unwrap();
    assert_eq!(
        verify_archive(&archive).unwrap_err().code(),
        "BACKUP_INTEGRITY_FAILED"
    );
}

/// Run inside two tools/test-run leases. The outer lease is passed as ARCHIVE_SOURCE_*.
/// Both lease markers are checked before writing either database or directory.
#[tokio::test]
#[ignore = "needs independent source and destination PostgreSQL leases"]
async fn leased_roundtrip() -> anyhow::Result<()> {
    let source = env::var("ARCHIVE_SOURCE_URL")?;
    let dest = env::var("LABTRACK_DATABASE_URL")?;
    let first = env::var("ARCHIVE_SOURCE_ID")?;
    let second = env::var("LABTRACK_RUN_ID")?;
    assert_ne!(first, second);
    let root = Path::new("/data/labtrack/test");
    for (url, id) in [(&source, &first), (&dest, &second)] {
        let mut db = PgConnection::connect(url).await?;
        let (name, marker, owner, su): (String, String, bool, bool) = sqlx::query_as(
            "SELECT current_database(), shobj_description(d.oid,'pg_database'), d.datdba=r.oid, r.rolsuper
             FROM pg_database d, pg_roles r WHERE d.datname=current_database() AND r.rolname=current_user",
        ).fetch_one(&mut db).await?;
        assert_eq!(name, format!("labtrack_test_{id}"));
        assert_eq!(marker, format!("labtrack-test:{id}"));
        assert!(owner && !su);
        assert_eq!(root.join(id).canonicalize()?, root.join(id));
    }
    let src_files = root.join(&first).join("uploads");
    let dst_files = root.join(&second).join("uploads");
    let archive = root.join(&first).join("backups/sunday.zip");
    let mut db = PgConnection::connect(&source).await?;
    sqlx::migrate!("../../migrations").run(&mut db).await?;
    let root_id = Uuid::new_v4();
    let database_id: Uuid =
        sqlx::query_scalar("UPDATE labtrack.file_store SET root_id=$1 RETURNING database_id")
            .bind(root_id)
            .fetch_one(&mut db)
            .await?;
    fs::create_dir(src_files.join("objects"))?;
    File::create(src_files.join(".files.lock"))?;
    let marker =
        serde_json::to_vec(&serde_json::json!({"database_id": database_id, "root_id": root_id}))?;
    fs::write(src_files.join(".files-identity"), &marker)?;
    let key = Uuid::new_v4();
    let content = b"sunday";
    fs::write(src_files.join("objects").join(key.to_string()), content)?;
    fs::write(
        src_files.join("objects").join(Uuid::new_v4().to_string()),
        b"orphan",
    )?;
    sqlx::query("WITH person AS (INSERT INTO labtrack.person(name,kind,in_group) VALUES ('Sunday','staff',true) RETURNING id),
       acct AS (INSERT INTO labtrack.account(person_id,login_email) SELECT id,'sunday@example.invalid' FROM person RETURNING id)
       INSERT INTO labtrack.file(id,storage_key,domain,owner_id,purpose,filename,media_type,byte_length,sha256,uploader_id)
       SELECT gen_random_uuid(),$1,'test',gen_random_uuid(),'test','sun','text/plain',6,$2,id FROM acct")
       .bind(key).bind(hex::encode(Sha256::digest(content))).execute(&mut db).await?;
    let backup = Uuid::new_v4();
    // Hold a table lock until the backup's count is waiting on it. The write then
    // commits between export of the snapshot and the external pg_dump connection.
    let mut writer = db.begin().await?;
    sqlx::query("LOCK TABLE labtrack.person IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *writer)
        .await?;
    let writer_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *writer)
        .await?;
    let creating = tokio::spawn({
        let source = source.clone();
        let files = src_files.clone();
        let archive = archive.clone();
        async move { create_archive(&source, &files, &archive, backup).await }
    });
    let mut observer = PgConnection::connect(&source).await?;
    tokio::time::timeout(std::time::Duration::from_secs(15), async {
        loop {
            let waiting: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
                    AND $1=ANY(pg_blocking_pids(pid)))",
            )
            .bind(writer_pid)
            .fetch_one(&mut observer)
            .await?;
            if waiting {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        Ok::<(), sqlx::Error>(())
    })
    .await??;
    assert!(
        File::open(src_files.join(".files.lock"))?
            .try_lock()
            .is_err()
    );
    sqlx::query("INSERT INTO labtrack.person(name,kind,in_group) VALUES ('Monday','staff',true)")
        .execute(&mut *writer)
        .await?;
    writer.commit().await?;
    let created = creating.await??;
    let verified = verify_archive(&archive)?;
    assert_eq!(verified.backup_id, backup);
    assert_eq!(verified.snapshot_at, created.snapshot_at);
    assert_eq!(
        restore_into(&archive, &source, &dst_files)
            .await
            .unwrap_err()
            .code(),
        "RESTORE_TARGET_MISMATCH"
    );
    fs::write(dst_files.join("keep"), b"x")?;
    assert_eq!(
        restore_into(&archive, &dest, &dst_files)
            .await
            .unwrap_err()
            .code(),
        "RESTORE_TARGET_MISMATCH"
    );
    fs::remove_file(dst_files.join("keep"))?;
    let restored = restore_into(&archive, &dest, &dst_files).await?;
    assert_eq!(restored.backup_id, backup);
    assert!(dst_files.join(".files.lock").is_file());
    assert_eq!(
        fs::read(dst_files.join("objects").join(key.to_string()))?,
        content
    );
    assert_eq!(fs::read_dir(dst_files.join("objects"))?.count(), 1);
    let mut restored = PgConnection::connect(&dest).await?;
    let people = "SELECT count(*) FROM labtrack.person";
    assert_eq!(
        sqlx::query_scalar::<_, i64>(people)
            .fetch_one(&mut db)
            .await?,
        2
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(people)
            .fetch_one(&mut restored)
            .await?,
        1
    );
    let rejected = archive.with_file_name("bad.zip");
    fs::write(src_files.join("objects").join(key.to_string()), b"FRIDAY")?;
    assert_eq!(
        create_archive(&source, &src_files, &rejected, backup)
            .await
            .unwrap_err()
            .code(),
        "BACKUP_INTEGRITY_FAILED"
    );
    assert!(!rejected.exists());
    fs::write(src_files.join(".files-identity"), b"{}")?;
    assert_eq!(
        create_archive(&source, &src_files, &rejected, backup)
            .await
            .unwrap_err()
            .code(),
        "RESTORE_TARGET_MISMATCH"
    );
    Ok(())
}

fn write_package(path: &Path, change: impl FnOnce(&mut serde_json::Value), extra: Option<&str>) {
    let content = b"PGDMPtest";
    let fingerprint = serde_json::json!({"byteLength": content.len(), "sha256": hex::encode(Sha256::digest(content))});
    let versions: Vec<_> = sqlx::migrate!("../../migrations")
        .iter()
        .map(|m| m.version)
        .collect();
    let mut manifest = serde_json::json!({
        "formatVersion": 1, "backupId": Uuid::new_v4(), "snapshotAt":"2026-12-01T00:00:00Z",
        "migrationVersions": versions, "databaseId":Uuid::new_v4(), "rootId":Uuid::new_v4(),
        "dump": fingerprint, "tableCounts":{"labtrack.file_store":1,"labtrack.file":0,"public._sqlx_migrations":versions.len()}, "files":{}
    });
    change(&mut manifest);
    let mut zip = ZipWriter::new(File::create(path).unwrap());
    zip.start_file("database.dump", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(content).unwrap();
    zip.start_file("manifest.json", SimpleFileOptions::default())
        .unwrap();
    serde_json::to_writer(&mut zip, &manifest).unwrap();
    if let Some(name) = extra {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(b"extra").unwrap();
    }
    zip.finish().unwrap();
}

#[test]
fn rejects_wrong_versions_digest_members_and_local_paths() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.zip");
    write_package(&path, |_| (), None);
    verify_archive(&path).unwrap();
    write_package(&path, |m| m["formatVersion"] = 2.into(), None);
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_FORMAT_UNSUPPORTED"
    );
    write_package(
        &path,
        |m| m["migrationVersions"] = serde_json::json!([999999]),
        None,
    );
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_FORMAT_UNSUPPORTED"
    );
    write_package(&path, |m| m["dump"]["sha256"] = "f".repeat(64).into(), None);
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_INTEGRITY_FAILED"
    );
    write_package(
        &path,
        |m| m["files"][Uuid::new_v4().to_string()] = m["dump"].clone(),
        None,
    );
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_INTEGRITY_FAILED"
    );
    write_package(&path, |m| m["tableCounts"] = serde_json::json!({}), None);
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_INTEGRITY_FAILED"
    );
    write_package(&path, |_| (), Some("../escape"));
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_INTEGRITY_FAILED"
    );

    write_package(&path, |_| (), None);
    let mut bytes = fs::read(&path).unwrap();
    let index = bytes
        .windows("database.dump".len())
        .position(|window| window == "database.dump".as_bytes())
        .unwrap();
    bytes[index..index + 3].copy_from_slice(b"../");
    fs::write(&path, bytes).unwrap();
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_INTEGRITY_FAILED"
    );

    write_package(&path, |_| (), Some("manifest.copy"));
    let mut bytes = fs::read(&path).unwrap();
    while let Some(i) = bytes
        .windows(13)
        .position(|window| window == b"manifest.copy")
    {
        bytes[i..i + 13].copy_from_slice("manifest.json".as_bytes());
    }
    fs::write(&path, bytes).unwrap();
    assert_eq!(
        verify_archive(&path).unwrap_err().code(),
        "BACKUP_INTEGRITY_FAILED"
    );
}
