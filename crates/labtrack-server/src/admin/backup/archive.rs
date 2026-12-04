//! The source transaction owns the PostgreSQL snapshot. The shared filesystem lock outlives
//! it, so objects referenced by that snapshot remain readable until the package is complete.
use chrono::{DateTime, Utc};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{
    AssertSqlSafe, Connection, PgConnection,
    postgres::{PgConnectOptions, PgSslMode},
};
use std::{
    collections::BTreeMap,
    env, fmt,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::Path,
    process::{Command, Stdio},
};
use tempfile::NamedTempFile;
use url::Url;
use uuid::Uuid;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const FORMAT: u32 = 1;
const MANIFEST: &str = "manifest.json";
const DUMP: &str = "database.dump";
static MIGRATIONS: sqlx::migrate::Migrator = sqlx::migrate!("../../migrations");

#[derive(Debug)]
pub(super) enum ArchiveError {
    Unsupported,
    Integrity,
    Mismatch,
    Io,
}

impl ArchiveError {
    pub(super) fn code(&self) -> &'static str {
        match self {
            Self::Unsupported => "BACKUP_FORMAT_UNSUPPORTED",
            Self::Integrity => "BACKUP_INTEGRITY_FAILED",
            Self::Mismatch => "RESTORE_TARGET_MISMATCH",
            Self::Io => "BACKUP_IO_FAILED",
        }
    }
}

impl fmt::Display for ArchiveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}
impl std::error::Error for ArchiveError {}
impl From<io::Error> for ArchiveError {
    fn from(_: io::Error) -> Self {
        Self::Io
    }
}
impl From<sqlx::Error> for ArchiveError {
    fn from(_: sqlx::Error) -> Self {
        Self::Io
    }
}
impl From<zip::result::ZipError> for ArchiveError {
    fn from(_: zip::result::ZipError) -> Self {
        Self::Integrity
    }
}
impl From<tokio::task::JoinError> for ArchiveError {
    fn from(_: tokio::task::JoinError) -> Self {
        Self::Io
    }
}
type Result<T> = std::result::Result<T, ArchiveError>;

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fingerprint {
    byte_length: u64,
    sha256: String,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Binding {
    database_id: Uuid,
    root_id: Uuid,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    migration_versions: Vec<i64>,
    table_counts: BTreeMap<String, i64>,
    database_id: Uuid,
    root_id: Uuid,
    files: BTreeMap<Uuid, Fingerprint>,
}

impl Snapshot {
    fn binding(&self) -> Binding {
        Binding {
            database_id: self.database_id,
            root_id: self.root_id,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Manifest {
    format_version: u32,
    pub(super) backup_id: Uuid,
    pub(super) snapshot_at: DateTime<Utc>,
    dump: Fingerprint,
    #[serde(flatten)]
    snapshot: Snapshot,
}

fn regular(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("expected regular file"));
    }
    Ok(file)
}

fn shared_guard(root: &Path) -> Result<File> {
    let lock = regular(&root.join(".files.lock"))?;
    lock.lock_shared()?;
    Ok(lock)
}

fn read_binding(root: &Path) -> Result<Binding> {
    let file = regular(&root.join(".files-identity")).map_err(|_| ArchiveError::Mismatch)?;
    if file.metadata()?.len() > 256 {
        return Err(ArchiveError::Mismatch);
    }
    serde_json::from_reader(file).map_err(|_| ArchiveError::Mismatch)
}

fn versions() -> Vec<i64> {
    MIGRATIONS.iter().map(|m| m.version).collect()
}

async fn inventory(db: &mut PgConnection) -> Result<Snapshot> {
    let migrated: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL")
            .fetch_one(&mut *db)
            .await?;
    if !migrated {
        return Err(ArchiveError::Unsupported);
    }
    let migrations: Vec<(i64, bool, Vec<u8>)> = sqlx::query_as(
        "SELECT version,success,checksum FROM public._sqlx_migrations ORDER BY version",
    )
    .fetch_all(&mut *db)
    .await?;
    if !migrations
        .iter()
        .map(|(v, ok, hash)| (*v, *ok, hash.as_slice()))
        .eq(MIGRATIONS
            .iter()
            .map(|m| (m.version, true, m.checksum.as_ref())))
    {
        return Err(ArchiveError::Unsupported);
    }
    // Have PostgreSQL quote both identifiers; e.g. a table whose name contains a dot.
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT format('%I.%I',n.nspname,c.relname) FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p')
         AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' ORDER BY 1",
    )
    .fetch_all(&mut *db)
    .await?;
    let mut table_counts = BTreeMap::new();
    for table in tables {
        let count = sqlx::query_scalar(AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
            .fetch_one(&mut *db)
            .await?;
        table_counts.insert(table, count);
    }
    let (database_id, root_id): (Uuid, Option<Uuid>) =
        sqlx::query_as("SELECT database_id,root_id FROM labtrack.file_store WHERE singleton")
            .fetch_one(&mut *db)
            .await?;
    let rows: Vec<(Uuid, i64, String)> =
        sqlx::query_as("SELECT storage_key,byte_length,sha256 FROM labtrack.file")
            .fetch_all(&mut *db)
            .await?;
    let mut files = BTreeMap::new();
    for (key, len, sha256) in rows {
        let byte_length = len.try_into().map_err(|_| ArchiveError::Integrity)?;
        files.insert(
            key,
            Fingerprint {
                byte_length,
                sha256,
            },
        );
    }
    Ok(Snapshot {
        migration_versions: versions(),
        table_counts,
        database_id,
        root_id: root_id.ok_or(ArchiveError::Mismatch)?,
        files,
    })
}

/// Use only the libpq connection fields supported by the host tools. Never include a
/// connection string or child stderr (which can contain row data) in errors or argv.
fn postgres(program: &str, connection_url: &str) -> Result<(PgConnectOptions, Command)> {
    let url = Url::parse(connection_url).map_err(|_| ArchiveError::Io)?;
    if !matches!(url.scheme(), "postgres" | "postgresql")
        || url.path().trim_start_matches('/').is_empty()
        || url.fragment().is_some()
    {
        return Err(ArchiveError::Io);
    }
    let mut query = BTreeMap::new();
    for (key, value) in url.query_pairs() {
        if !matches!(key.as_ref(), "host" | "port" | "sslmode" | "sslrootcert")
            || value.is_empty()
            || query.insert(key, value).is_some()
        {
            return Err(ArchiveError::Io);
        }
    }
    // SQLx silently substitutes 5432 for an invalid inherited port. A service name or
    // a libpq host list also cannot identify one SQLx endpoint. Fail before connecting.
    if url.port().is_none()
        && !query.contains_key("port")
        && let Some(port) = env::var_os("PGPORT")
        && port.to_str().and_then(|s| s.parse::<u16>().ok()).is_none()
    {
        return Err(ArchiveError::Io);
    }
    if env::var_os("PGSERVICE").is_some_and(|s| !s.is_empty())
        || env::var_os("PGTARGETSESSIONATTRS").is_some_and(|s| !s.is_empty() && s != "any")
        || env::var_os("PGLOADBALANCEHOSTS").is_some_and(|s| !s.is_empty() && s != "disable")
    {
        return Err(ArchiveError::Io);
    }
    let mut opts: PgConnectOptions = connection_url.parse()?;
    if opts.get_socket().is_some() && query.get("host").is_some_and(|s| !s.starts_with('/')) {
        return Err(ArchiveError::Io);
    }
    let host = match opts.get_socket() {
        Some(socket) => socket.to_str().ok_or(ArchiveError::Io)?,
        None => opts.get_host(),
    }
    .to_owned();
    let host = if let Some(ipv6) = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        ipv6.parse::<std::net::Ipv6Addr>()
            .map_err(|_| ArchiveError::Io)?
            .to_string()
    } else {
        host
    };
    let db = opts.get_database().ok_or(ArchiveError::Io)?;
    if opts.get_port() == 0
        || db.contains('=')
        || db.starts_with("postgres://")
        || db.starts_with("postgresql://")
        || host.contains(',')
        || host.starts_with('@')
        || [&host, opts.get_username(), db]
            .iter()
            .any(|s| s.is_empty() || s.contains('\0'))
    {
        return Err(ArchiveError::Io);
    }

    let mut cmd = Command::new(program);
    for (key, _) in env::vars_os() {
        if key.as_encoded_bytes().starts_with(b"PG")
            || key.as_encoded_bytes().starts_with(b"LABTRACK_")
        {
            cmd.env_remove(key);
        }
    }
    // Explicitly pin every endpoint field; both clients use this exact resolved socket
    // or host, port, database, and login even when inherited from the server environment.
    cmd.env("PGHOST", &host)
        .env("PGPORT", opts.get_port().to_string())
        .env("PGDATABASE", db)
        .env("PGUSER", opts.get_username())
        .env(
            "PGSSLMODE",
            match opts.get_ssl_mode() {
                PgSslMode::Allow => "allow",
                PgSslMode::Disable => "disable",
                PgSslMode::Prefer => "prefer",
                PgSslMode::Require => "require",
                PgSslMode::VerifyCa => "verify-ca",
                PgSslMode::VerifyFull => "verify-full",
            },
        );
    for key in [
        "PGPASSWORD",
        "PGPASSFILE",
        "PGSSLROOTCERT",
        "PGSSLCERT",
        "PGSSLKEY",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    if let Some(password) = url.password() {
        cmd.env(
            "PGPASSWORD",
            percent_decode_str(password)
                .decode_utf8()
                .map_err(|_| ArchiveError::Io)?
                .as_ref(),
        );
    }
    if let Some(cert) = query.get("sslrootcert") {
        cmd.env("PGSSLROOTCERT", cert.as_ref());
    }
    if let Some(options) = opts.get_options() {
        cmd.env("PGOPTIONS", options);
    }
    cmd.env("PGCONNECT_TIMEOUT", "5")
        .env("PGCLIENTENCODING", "UTF8")
        .arg("--no-password")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    opts = opts.host(&host);
    Ok((opts, cmd))
}

fn transfer(mut src: impl Read, mut dst: impl Write) -> Result<Fingerprint> {
    let mut hash = Sha256::new();
    let mut byte_length = 0u64;
    let mut buf = [0; 65536];
    loop {
        let n = src.read(&mut buf).map_err(|_| ArchiveError::Integrity)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        dst.write_all(&buf[..n])?;
        byte_length += n as u64;
    }
    Ok(Fingerprint {
        byte_length,
        sha256: hex::encode(hash.finalize()),
    })
}

fn zip_options() -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .unix_permissions(0o600)
        .large_file(true)
}

pub(super) async fn create_archive(
    source_url: &str,
    source_uploads: &Path,
    new_temp_archive: &Path,
    backup_id: Uuid,
) -> Result<Manifest> {
    let root = source_uploads.canonicalize()?;
    let parent = new_temp_archive
        .parent()
        .ok_or(ArchiveError::Io)?
        .canonicalize()?;
    if parent.starts_with(&root) {
        return Err(ArchiveError::Mismatch);
    }
    let target = new_temp_archive.to_owned();
    let lock_root = root.clone();
    let guard = tokio::task::spawn_blocking(move || shared_guard(&lock_root)).await??;
    let (options, mut pg_dump) = postgres("pg_dump", source_url)?;
    let mut db = PgConnection::connect_with(&options).await?;
    let mut tx = db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (exported, snapshot_at): (String, DateTime<Utc>) =
        sqlx::query_as("SELECT pg_export_snapshot(),statement_timestamp()")
            .fetch_one(&mut *tx)
            .await?;
    let snapshot = inventory(&mut tx).await?;
    if read_binding(&root)? != snapshot.binding() {
        return Err(ArchiveError::Mismatch);
    }
    let mut dump = tempfile::tempfile_in(&parent)?;
    pg_dump
        .args([
            "--format=custom",
            "--no-owner",
            "--no-acl",
            "--snapshot",
            &exported,
        ])
        .stdout(dump.try_clone()?);
    let status = tokio::task::spawn_blocking(move || pg_dump.status()).await??;
    if !status.success() {
        return Err(ArchiveError::Io);
    }
    tx.commit().await?;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        if !fs::symlink_metadata(root.join("objects"))?.is_dir() {
            return Err(ArchiveError::Mismatch);
        }
        let mut output = NamedTempFile::new_in(&parent)?;
        let mut zip = ZipWriter::new(output.as_file_mut());
        zip.start_file(DUMP, zip_options())?;
        dump.rewind()?;
        let dump = transfer(dump, &mut zip)?;
        for (key, expected) in &snapshot.files {
            let file = regular(&root.join("objects").join(key.to_string()))
                .map_err(|_| ArchiveError::Integrity)?;
            if file.metadata()?.len() != expected.byte_length {
                return Err(ArchiveError::Integrity);
            }
            zip.start_file(format!("files/{key}"), zip_options())?;
            if transfer(file, &mut zip)? != *expected {
                return Err(ArchiveError::Integrity);
            }
        }
        let manifest = Manifest {
            format_version: FORMAT,
            backup_id,
            snapshot_at,
            dump,
            snapshot,
        };
        zip.start_file(MANIFEST, zip_options())?;
        serde_json::to_writer(&mut zip, &manifest).map_err(|_| ArchiveError::Io)?;
        zip.finish()?.sync_all()?;
        verify_archive(output.path())?;
        output
            .persist_noclobber(target)
            .map_err(|_| ArchiveError::Io)?;
        File::open(parent)?.sync_all()?;
        Ok(manifest)
    })
    .await?
}

/// Check that the archive has a single entry per name, contiguous headers, and matching
/// names in the local headers and central directory.
fn validate_layout(zip: &mut ZipArchive<File>, raw: &mut File) -> Result<()> {
    if zip.has_duplicate_names() {
        return Err(ArchiveError::Integrity);
    }
    let mut local = 0;
    let mut central = zip.central_directory_start();
    let mut central_header = [0; 46];
    let mut local_header = [0; 30];
    let word = |bytes: &[u8], at| u16::from_le_bytes([bytes[at], bytes[at + 1]]) as u64;
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i)?;
        if file.header_start() != local
            || file.central_header_start() != central
            || !file.is_file()
            || file.encrypted()
            || !matches!(
                file.unix_mode().unwrap_or_default() & libc::S_IFMT,
                0 | libc::S_IFREG
            )
            || file.compression() != CompressionMethod::Stored
            || file.size() != file.compressed_size()
            || file.name_raw() != file.name()?.as_bytes()
        {
            return Err(ArchiveError::Integrity);
        }
        raw.seek(SeekFrom::Start(central))?;
        raw.read_exact(&mut central_header)
            .map_err(|_| ArchiveError::Integrity)?;
        central +=
            46 + word(&central_header, 28) + word(&central_header, 30) + word(&central_header, 32);
        raw.seek(SeekFrom::Start(local))?;
        raw.read_exact(&mut local_header)
            .map_err(|_| ArchiveError::Integrity)?;
        let name_len = word(&local_header, 26) as usize;
        if name_len != file.name_raw().len() {
            return Err(ArchiveError::Integrity);
        }
        let mut name = vec![0; name_len];
        raw.read_exact(&mut name)
            .map_err(|_| ArchiveError::Integrity)?;
        if name != file.name_raw() {
            return Err(ArchiveError::Integrity);
        }
        local = file
            .data_start()
            .and_then(|start| start.checked_add(file.size()))
            .ok_or(ArchiveError::Integrity)?;
    }
    if local != zip.central_directory_start() {
        return Err(ArchiveError::Integrity);
    }
    raw.seek(SeekFrom::Start(central))?;
    let mut signature = [0; 4];
    raw.read_exact(&mut signature)
        .map_err(|_| ArchiveError::Integrity)?;
    if signature != *b"PK\x05\x06" && signature != *b"PK\x06\x06" {
        return Err(ArchiveError::Integrity);
    }
    Ok(())
}

fn read_manifest(zip: &mut ZipArchive<File>) -> Result<Manifest> {
    #[derive(Deserialize)]
    struct Version {
        #[serde(rename = "formatVersion")]
        version: u32,
    }
    // Read the version first so a future manifest layout gets a useful diagnosis.
    let version: Version =
        serde_json::from_reader(zip.by_name(MANIFEST)?).map_err(|_| ArchiveError::Integrity)?;
    if version.version != FORMAT {
        return Err(ArchiveError::Unsupported);
    }
    let manifest: Manifest =
        serde_json::from_reader(zip.by_name(MANIFEST)?).map_err(|_| ArchiveError::Integrity)?;
    if manifest.snapshot.migration_versions != versions() {
        return Err(ArchiveError::Unsupported);
    }
    let snapshot = &manifest.snapshot;
    let file_count = snapshot.files.len() as i64;
    if zip.len() != snapshot.files.len() + 2
        || snapshot.table_counts.values().any(|&count| count < 0)
        || snapshot.table_counts.get("labtrack.file") != Some(&file_count)
        || snapshot.table_counts.get("labtrack.file_store") != Some(&1)
        || snapshot.table_counts.get("public._sqlx_migrations")
            != Some(&(snapshot.migration_versions.len() as i64))
    {
        return Err(ArchiveError::Integrity);
    }
    Ok(manifest)
}

fn member(
    zip: &mut ZipArchive<File>,
    name: &str,
    expected: &Fingerprint,
    dst: impl Write,
) -> Result<()> {
    let file = zip.by_name(name)?;
    if file.size() != expected.byte_length || transfer(file, dst)? != *expected {
        return Err(ArchiveError::Integrity);
    }
    Ok(())
}

/// Extraction paths come exclusively from parsed UUIDs. The optional directory is a newly
/// created private staging directory, never the uploads root of a running application.
fn unpack(path: &Path, stage: Option<&Path>) -> Result<Manifest> {
    let mut raw = regular(path).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            ArchiveError::Integrity
        } else {
            ArchiveError::Io
        }
    })?;
    let mut zip = ZipArchive::new(raw.try_clone()?)?;
    validate_layout(&mut zip, &mut raw)?;
    let manifest = read_manifest(&mut zip)?;
    let mut magic = [0; 5];
    zip.by_name(DUMP)?
        .read_exact(&mut magic)
        .map_err(|_| ArchiveError::Integrity)?;
    if &magic != b"PGDMP" {
        return Err(ArchiveError::Integrity);
    }
    if let Some(stage) = stage {
        for dir in ["objects", "staging"] {
            fs::DirBuilder::new().mode(0o700).create(stage.join(dir))?;
        }
    }
    let write = |zip: &mut ZipArchive<File>,
                 name: &str,
                 expected: &Fingerprint,
                 local: &Path|
     -> Result<()> {
        if let Some(stage) = stage {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(stage.join(local))?;
            member(zip, name, expected, &mut file)?;
            file.sync_all()?;
        } else {
            member(zip, name, expected, io::sink())?;
        }
        Ok(())
    };
    write(&mut zip, DUMP, &manifest.dump, Path::new(DUMP))?;
    for (key, expected) in &manifest.snapshot.files {
        write(
            &mut zip,
            &format!("files/{key}"),
            expected,
            &Path::new("objects").join(key.to_string()),
        )?;
    }
    if let Some(stage) = stage {
        OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(stage.join(".files.lock"))?
            .sync_all()?;
        let mut marker = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(stage.join(".files-identity"))?;
        serde_json::to_writer(&mut marker, &manifest.snapshot.binding())
            .map_err(|_| ArchiveError::Io)?;
        marker.sync_all()?;
        File::open(stage.join("objects"))?.sync_all()?;
    }
    Ok(manifest)
}

pub(super) fn verify_archive(archive: &Path) -> Result<Manifest> {
    unpack(archive, None)
}

async fn ensure_empty_database(db: &mut PgConnection) -> Result<()> {
    let empty: bool = sqlx::query_scalar(
        "SELECT NOT d.datistemplate AND d.datname <> 'postgres' AND pg_get_userbyid(d.datdba)=current_user
         AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema'))
         AND NOT EXISTS (SELECT FROM pg_depend WHERE refclassid='pg_namespace'::regclass
                         AND refobjid='public'::regnamespace)
         AND NOT EXISTS (SELECT FROM pg_largeobject_metadata)
         AND NOT EXISTS (SELECT FROM pg_event_trigger)
         AND NOT EXISTS (SELECT FROM pg_publication)
         AND NOT EXISTS (SELECT FROM pg_subscription WHERE subdbid=d.oid)
         AND NOT EXISTS (SELECT FROM pg_foreign_data_wrapper)
         AND NOT EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')
         FROM pg_database d WHERE d.datname=current_database()"
    ).fetch_one(db).await?;
    if !empty {
        return Err(ArchiveError::Mismatch);
    }
    Ok(())
}

pub(super) async fn restore_into(
    archive: &Path,
    isolated_empty_db_url: &str,
    isolated_empty_uploads: &Path,
) -> Result<Manifest> {
    if !fs::symlink_metadata(isolated_empty_uploads)?.is_dir() {
        return Err(ArchiveError::Mismatch);
    }
    let root = isolated_empty_uploads.canonicalize()?;
    // Serialize concurrent restore attempts to the same directory or database.
    let root_lock = File::open(&root)?;
    root_lock.try_lock().map_err(|_| ArchiveError::Mismatch)?;
    if fs::read_dir(&root)?.next().is_some() {
        return Err(ArchiveError::Mismatch);
    }
    let (options, mut restore) = postgres("pg_restore", isolated_empty_db_url)?;
    let mut db = PgConnection::connect_with(&options).await?;
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock(4915400232571)")
        .fetch_one(&mut db)
        .await?;
    if !locked {
        return Err(ArchiveError::Mismatch);
    }
    ensure_empty_database(&mut db).await?;
    let stage = tempfile::tempdir_in(&root)?;
    let archive = archive.to_owned();
    // A fixed conninfo field selects direct restore mode; libpq takes the real dbname
    // and all credentials from the same environment as pg_dump.
    restore
        .args([
            "--dbname=application_name=labtrack_restore",
            "--no-owner",
            "--no-privileges",
            "--exit-on-error",
            "--single-transaction",
        ])
        .arg(stage.path().join(DUMP));
    // The child can outlive a cancelled async waiter. Keep both destination locks with
    // the blocking operation until the child exits, including on cancellation.
    let (manifest, stage, mut db, root_lock) = tokio::task::spawn_blocking(move || {
        let manifest = unpack(&archive, Some(stage.path()))?;
        if !restore.status()?.success() {
            return Err(ArchiveError::Integrity);
        }
        Ok::<_, ArchiveError>((manifest, stage, db, root_lock))
    })
    .await??;
    let restored = inventory(&mut db).await?;
    if restored.binding() != manifest.snapshot.binding() {
        return Err(ArchiveError::Mismatch);
    }
    if restored != manifest.snapshot {
        return Err(ArchiveError::Integrity);
    }
    for name in ["objects", "staging", ".files.lock", ".files-identity"] {
        fs::rename(stage.path().join(name), root.join(name))?;
    }
    drop(stage);
    root_lock.sync_all()?;
    Ok(manifest)
}

#[cfg(test)]
mod endpoint_tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn resolves_identical_libpq_and_sqlx_endpoints() {
        // Run in a fresh process so other parallel tests never see these PG defaults.
        if env::var_os("LABTRACK_ARCHIVE_ENDPOINT_TEST").is_none() {
            let mut test = Command::new(env::current_exe().unwrap());
            for (name, _) in env::vars_os() {
                if name.as_encoded_bytes().starts_with(b"PG") {
                    test.env_remove(name);
                }
            }
            let status = test
                .arg("--exact")
                .arg(std::thread::current().name().unwrap())
                .env("LABTRACK_ARCHIVE_ENDPOINT_TEST", "1")
                .env("PGHOST", "/isolated/socket")
                .env("PGPORT", "25432")
                .env("PGUSER", "default_user")
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        for (url, expected_host, expected_port, expected_user) in [
            (
                "postgres:///leased",
                "/isolated/socket",
                "25432",
                "default_user",
            ),
            (
                "postgres://url_user@127.0.0.1:35432/leased",
                "127.0.0.1",
                "35432",
                "url_user",
            ),
            (
                "postgres://url_user@127.0.0.1/leased?host=/other/socket&port=45432",
                "/other/socket",
                "45432",
                "url_user",
            ),
        ] {
            let (opts, cmd) = postgres("pg_restore", url).unwrap();
            for (key, value) in [
                ("PGHOST", expected_host),
                ("PGPORT", expected_port),
                ("PGUSER", expected_user),
                ("PGDATABASE", "leased"),
            ] {
                let field = cmd
                    .get_envs()
                    .find(|(name, _)| *name == key)
                    .and_then(|(_, value)| value);
                assert_eq!(field, Some(OsStr::new(value)), "{key}");
            }
            let host = opts
                .get_socket()
                .map(|s| s.to_str().unwrap())
                .unwrap_or(opts.get_host());
            assert_eq!(host, expected_host);
            assert_eq!(opts.get_port().to_string(), expected_port);
            assert_eq!(opts.get_username(), expected_user);
            assert_eq!(opts.get_database(), Some("leased"));
        }
        for url in [
            "postgres:///leased?host=first,second",
            "postgres:///leased?port=32101&port=32102",
            "postgres:///leased?service=other",
            "postgres:///host%3Dother",
            "postgres://%2Fsocket/leased?host=localhost",
        ] {
            assert!(postgres("pg_restore", url).is_err());
        }
    }
}
