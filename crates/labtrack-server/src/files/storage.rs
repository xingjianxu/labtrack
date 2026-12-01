use super::{Owner, Policy, Registry, format, too_large, unsupported, valid_key};
use crate::api::{ApiError, ApiResult};
use anyhow::{Context, Result, ensure};
use axum::body::Body;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use std::io::Read;
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, File, OpenOptions},
    io,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

const GC_LOCK: i64 = 0x4c545f46494c45;

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Binding {
    database_id: Uuid,
    root_id: Uuid,
}

struct Storage {
    root: PathBuf,
    policies: HashMap<String, Policy>,
    registry: Registry,
}

#[derive(Clone)]
pub struct Store(Arc<Storage>);

impl Store {
    pub fn from_env(registry: Registry) -> Result<Self> {
        let root = env::var_os("LABTRACK_UPLOAD_DIR").context("需要配置 LABTRACK_UPLOAD_DIR")?;
        let policies = match env::var("LABTRACK_FILE_POLICIES") {
            Ok(value) => serde_json::from_str(&value).context("LABTRACK_FILE_POLICIES 格式无效")?,
            Err(env::VarError::NotPresent) => HashMap::new(),
            Err(e) => return Err(e.into()),
        };
        Self::new(Path::new(&root), registry, policies)
    }

    fn new(root: &Path, registry: Registry, policies: HashMap<String, Policy>) -> Result<Self> {
        let root = fs::canonicalize(root).context("上传根目录不存在")?;
        ensure!(root.is_dir(), "上传根目录无效");
        for name in ["staging", "objects"] {
            let path = root.join(name);
            match fs::DirBuilder::new().mode(0o700).create(&path) {
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e.into()),
                _ => {}
            }
            ensure!(
                fs::symlink_metadata(path)?.is_dir(),
                "文件子目录必须是独立目录"
            );
        }
        File::open(&root)?.sync_all()?;
        for (key, policy) in &policies {
            let (domain, purpose) = key.split_once('.').context("文件用途应为 domain.purpose")?;
            ensure!(
                valid_key(domain)
                    && valid_key(purpose)
                    && policy.max_bytes > 0
                    && !policy.media_types.is_empty()
                    && policy.media_types.iter().all(|v| format::supported(v)),
                "文件用途 {key} 的类型或大小上限无效"
            );
        }
        Ok(Self(Arc::new(Storage {
            root,
            policies,
            registry,
        })))
    }

    #[cfg(test)]
    pub(crate) fn empty(root: &Path) -> Result<Self> {
        Self::new(root, Registry::default(), HashMap::new())
    }

    pub(crate) fn check_web_root(&self, web: &Path) -> Result<()> {
        let web = fs::canonicalize(web)?;
        ensure!(
            !self.0.root.starts_with(&web) && !web.starts_with(&self.0.root),
            "静态站点目录和上传目录必须相互独立"
        );
        Ok(())
    }

    pub(super) fn registry(&self) -> &Registry {
        &self.0.registry
    }

    pub(super) fn policy(&self, owner: &Owner) -> ApiResult<&Policy> {
        self.0
            .policies
            .get(&owner.policy_key())
            .ok_or_else(ApiError::missing)
    }

    /// Writers retain a shared filesystem lock while receiving bytes and publishing. This
    /// also protects files in staging before any DB transaction exists.
    async fn lock(&self, exclusive: bool) -> io::Result<File> {
        let path = self.0.root.join(".files.lock");
        tokio::task::spawn_blocking(move || {
            let lock = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .custom_flags(libc::O_NOFOLLOW)
                .mode(0o600)
                .open(path)?;
            if exclusive {
                lock.lock()?;
            } else {
                lock.lock_shared()?;
            }
            Ok(lock)
        })
        .await?
    }

    fn marker(&self) -> Result<Option<Binding>> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.0.root.join(".files-identity"))
        {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        ensure!(file.metadata()?.is_file(), "文件根目录标识无效");
        let mut data = Vec::new();
        file.take(257).read_to_end(&mut data)?;
        ensure!(data.len() <= 256, "文件根目录标识无效");
        Ok(Some(serde_json::from_slice(&data)?))
    }

    fn write_marker(&self, binding: &Binding) -> Result<()> {
        let mut temporary = NamedTempFile::new_in(&self.0.root)?;
        serde_json::to_writer(&mut temporary, binding)?;
        temporary.as_file().sync_all()?;
        temporary.persist_noclobber(self.0.root.join(".files-identity"))?;
        Ok(())
    }

    /// Caller holds the exclusive filesystem lock. Serialize root selection across all
    /// processes sharing this DB, even if a misconfigured process uses a different path.
    async fn bind(&self, db: &mut PgConnection) -> Result<()> {
        let (database_id, registered): (Uuid, Option<Uuid>) = sqlx::query_as(
            "SELECT database_id,root_id FROM labtrack.file_store WHERE singleton FOR UPDATE",
        )
        .fetch_one(&mut *db)
        .await?;
        let marker = self.marker()?;
        if let Some(root_id) = registered {
            ensure!(
                marker
                    == Some(Binding {
                        database_id,
                        root_id
                    }),
                "数据库与文件根目录不匹配"
            );
            return Ok(());
        }
        let has_files: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.file)")
            .fetch_one(&mut *db)
            .await?;
        ensure!(!has_files, "已有文件记录的数据库需要原有根目录标识");
        for dir in ["objects", "staging"] {
            ensure!(
                fs::read_dir(self.0.root.join(dir))?.next().is_none(),
                "不能登记已有文件的未知根目录"
            );
        }
        let root_id = match marker {
            // The marker was fsynced before the previous transaction could commit.
            Some(marker) => {
                ensure!(
                    marker.database_id == database_id,
                    "文件根目录属于其他数据库"
                );
                marker.root_id
            }
            None => {
                let root_id = Uuid::new_v4();
                self.write_marker(&Binding {
                    database_id,
                    root_id,
                })?;
                root_id
            }
        };
        // Also sync a marker recovered from an interrupted earlier bootstrap.
        File::open(&self.0.root)?.sync_all()?;
        sqlx::query("UPDATE labtrack.file_store SET root_id=$1 WHERE singleton")
            .bind(root_id)
            .execute(db)
            .await?;
        Ok(())
    }

    async fn matches_database(&self, db: &mut PgConnection) -> Result<bool> {
        let Some(marker) = self.marker()? else {
            return Ok(false);
        };
        Ok(sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.file_store WHERE singleton AND database_id=$1 AND root_id=$2)")
            .bind(marker.database_id).bind(marker.root_id).fetch_one(db).await?)
    }

    pub(crate) async fn verify(&self, db: &mut PgConnection) -> ApiResult<()> {
        if self
            .matches_database(db)
            .await
            .map_err(|_| ApiError::internal())?
        {
            Ok(())
        } else {
            Err(ApiError::internal())
        }
    }

    async fn upload_lock(&self, pool: &PgPool) -> Result<File> {
        let shared = self.lock(false).await?;
        if self.matches_database(&mut *pool.acquire().await?).await? {
            return Ok(shared);
        }
        drop(shared);
        {
            let _exclusive = self.lock(true).await?;
            let mut tx = pool.begin().await?;
            self.bind(&mut tx).await?;
            tx.commit().await?;
        }
        let shared = self.lock(false).await?;
        ensure!(
            self.matches_database(&mut *pool.acquire().await?).await?,
            "数据库与文件根目录不匹配"
        );
        Ok(shared)
    }

    pub(super) async fn receive(
        &self,
        pool: &PgPool,
        body: Body,
        limit: i64,
        mime: &str,
        declared: Option<u64>,
    ) -> ApiResult<Staged> {
        let lock = self
            .upload_lock(pool)
            .await
            .map_err(|_| ApiError::internal())?;
        let key = Uuid::new_v4();
        let stage = self.0.root.join("staging").join(key.to_string());
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&stage)
            .map_err(|_| ApiError::internal())?;
        let mut entry = Staged {
            key,
            stage: Some(stage.clone()),
            published: None,
            byte_length: 0,
            sha256: String::new(),
            _lock: lock,
        };
        let mut sink = tokio::fs::File::from_std(file);
        let mut chunks = body.into_data_stream();
        let mut hash = Sha256::new();
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk.map_err(|_| ApiError::invalid())?;
            let size = i64::try_from(chunk.len()).map_err(|_| too_large())?;
            entry.byte_length = entry
                .byte_length
                .checked_add(size)
                .filter(|n| *n <= limit)
                .ok_or_else(too_large)?;
            sink.write_all(&chunk)
                .await
                .map_err(|_| ApiError::internal())?;
            hash.update(&chunk);
        }
        if entry.byte_length == 0 {
            return Err(ApiError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "FILE_EMPTY",
                "文件内容为空",
            ));
        }
        if declared.is_some_and(|len| len != entry.byte_length as u64) {
            return Err(ApiError::invalid());
        }
        sink.flush().await.map_err(|_| ApiError::internal())?;
        sink.sync_all().await.map_err(|_| ApiError::internal())?;
        drop(sink);
        let mime = mime.to_owned();
        if !tokio::task::spawn_blocking(move || format::matches(&stage, &mime))
            .await
            .map_err(|_| ApiError::internal())?
            .map_err(|_| ApiError::internal())?
        {
            return Err(unsupported());
        }
        entry.sha256 = hex::encode(hash.finalize());
        Ok(entry)
    }

    pub(super) fn publish(&self, staged: &mut Staged) -> ApiResult<()> {
        let objects = self.0.root.join("objects");
        let path = objects.join(staged.key.to_string());
        let stage = staged.stage.as_ref().ok_or_else(ApiError::internal)?;
        // link(2) is atomic and never overwrites an existing immutable object.
        fs::hard_link(stage, &path).map_err(|_| ApiError::internal())?;
        staged.published = Some(path);
        File::open(objects)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| ApiError::internal())?;
        fs::remove_file(stage).map_err(|_| ApiError::internal())?;
        staged.stage = None;
        Ok(())
    }

    pub(super) async fn open(&self, key: Uuid, len: i64) -> ApiResult<tokio::fs::File> {
        let path = self.0.root.join("objects").join(key.to_string());
        let file = tokio::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
            .await
            .map_err(|_| ApiError::internal())?;
        let metadata = file.metadata().await.map_err(|_| ApiError::internal())?;
        if !metadata.is_file() || metadata.len() != len as u64 {
            return Err(ApiError::internal());
        }
        Ok(file)
    }

    /// Caller holds the current material relation, verifies the DB binding and compares the
    /// SHA-256 before parsing. This bounded read rejects non-regular objects and size changes.
    pub(crate) async fn evidence_bytes(&self, key: Uuid, len: i64) -> Option<Vec<u8>> {
        use tokio::io::AsyncReadExt;
        let mut file = self.open(key, len).await.ok()?.take(len as u64 + 1);
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).await.ok()?;
        (bytes.len() as i64 == len).then_some(bytes)
    }

    /// A disconnected COMMIT can complete after its request is dropped. Any reaper must
    /// wait for previously submitted publish transactions before deciding what is absent.
    pub(super) async fn publishing(db: &mut PgConnection) -> ApiResult<()> {
        sqlx::query("SELECT pg_advisory_xact_lock_shared($1)")
            .bind(GC_LOCK)
            .execute(db)
            .await?;
        Ok(())
    }

    pub async fn recover(&self, pool: &PgPool) -> Result<()> {
        let guard = self.lock(true).await?;
        let mut tx = pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(GC_LOCK)
            .execute(&mut *tx)
            .await?;
        self.bind(&mut tx).await?;
        let keys: Vec<Uuid> = sqlx::query_scalar("SELECT storage_key FROM labtrack.file")
            .fetch_all(&mut *tx)
            .await?;
        tx.commit().await?;
        let root = self.0.root.clone();
        tokio::task::spawn_blocking(move || -> io::Result<()> {
            let _guard = guard;
            let committed: HashSet<_> = keys.into_iter().collect();
            for folder in ["staging", "objects"] {
                for entry in fs::read_dir(root.join(folder))? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let Some(name) = name.to_str() else {
                        continue;
                    };
                    let Ok(key) = Uuid::parse_str(name) else {
                        continue;
                    };
                    if name != key.to_string() || !entry.file_type()?.is_file() {
                        continue;
                    }
                    if folder == "staging" || !committed.contains(&key) {
                        fs::remove_file(entry.path())?;
                    }
                }
            }
            Ok(())
        })
        .await??;
        Ok(())
    }
}

pub(super) struct Staged {
    pub key: Uuid,
    pub byte_length: i64,
    pub sha256: String,
    stage: Option<PathBuf>,
    published: Option<PathBuf>,
    _lock: File,
}

impl Staged {
    pub fn submitting_commit(&mut self) {
        // From this point only a later database-backed recovery can prove an object orphaned.
        self.published = None;
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        for path in [self.stage.take(), self.published.take()]
            .into_iter()
            .flatten()
        {
            let _ = fs::remove_file(path);
        }
    }
}
