use crate::api::{ApiError, ApiResult};
use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio::sync::{OnceCell, Semaphore};

// Used only for verification when no eligible account has a password. Matches the creation cost.
pub const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$bGFidHJhY2stZHVtbXktMA$HvucYYLEIdvKux+WUI9rjJodgjBm/Z8L35QiIfWMXfQ";

// Bound the memory consumed by simultaneous Argon2 jobs independently of the DB pool.
static HASH_JOBS: OnceCell<Arc<Semaphore>> = OnceCell::const_new();

async fn work<T: Send + 'static>(
    job: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    let permit = HASH_JOBS
        .get_or_init(|| async { Arc::new(Semaphore::new(4)) })
        .await
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| ApiError::internal())?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        job()
    })
    .await
    .map_err(|_| ApiError::internal())?
}

pub fn digest(value: &str) -> Vec<u8> {
    Sha256::digest(value.as_bytes()).to_vec()
}

pub fn token() -> ApiResult<String> {
    let mut bytes = [0; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| ApiError::internal())?;
    Ok(hex::encode(bytes))
}

pub fn email(value: &str) -> ApiResult<String> {
    let normalized = value.trim().to_lowercase();
    let (local, domain) = normalized.split_once('@').ok_or_else(ApiError::invalid)?;
    if normalized.len() > 254
        || local.is_empty()
        || local.len() > 64
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
        || !local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".!#$%&'*+-/=?^_`{|}~".contains(&b))
        || domain.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err(ApiError::invalid());
    }
    Ok(normalized)
}

pub async fn hash(password: String) -> ApiResult<String> {
    if !(8..=128).contains(&password.chars().count()) {
        return Err(ApiError::invalid());
    }
    work(move || {
        let mut bytes = [0; 16];
        getrandom::getrandom(&mut bytes).map_err(|_| ApiError::internal())?;
        let salt = SaltString::encode_b64(&bytes).map_err(|_| ApiError::internal())?;
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|hash| hash.to_string())
            .map_err(|_| ApiError::internal())
    })
    .await
}

pub async fn verify(password: String, encoded: String) -> ApiResult<bool> {
    work(move || {
        let hash = PasswordHash::new(&encoded).map_err(|_| ApiError::internal())?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &hash)
            .is_ok())
    })
    .await
}
