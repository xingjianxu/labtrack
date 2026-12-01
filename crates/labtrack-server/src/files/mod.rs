mod format;
mod http;
mod storage;

#[cfg(test)]
mod tests;

use crate::{
    api::{ApiError, ApiResult},
    identity::Principal,
};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;

pub use http::routes;
pub use storage::Store;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Owner {
    pub domain: String,
    #[sqlx(rename = "owner_id")]
    pub id: Uuid,
    pub purpose: String,
}

#[derive(Debug, Clone, Copy)]
pub enum Access {
    Read(Uuid),
    Add,
    Replace(Uuid),
    Unlink(Uuid),
}

/// Register a domain only when its ownership relation and current authorization are implemented.
#[async_trait]
pub trait FileDomain: Send + Sync {
    /// A domain can narrow the media types configured for its purpose.
    fn accepts_media_type(&self, _media_type: &str) -> bool {
        true
    }

    /// Check the actual owner, effective actor and current reference. Lock the owner and ACL
    /// rows through the transaction so permission/ownership changes serialize with publication.
    async fn authorize(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool>;

    /// Update the domain's FK-backed reference(s). Compare the expected previous file and
    /// return FILE_REFERENCE_CONFLICT on a stale change. Called only after authorize in this tx.
    async fn change(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        previous: Option<Uuid>,
        next: Option<Uuid>,
    ) -> ApiResult<()>;
}

#[derive(Clone, Default)]
pub struct Registry(HashMap<String, Arc<dyn FileDomain>>);

impl Registry {
    pub fn with(mut self, domain: &str, purpose: &str, adapter: Arc<dyn FileDomain>) -> Self {
        assert!(
            valid_key(domain) && valid_key(purpose),
            "无效的文件归属类型或用途"
        );
        let previous = self.0.insert(format!("{domain}.{purpose}"), adapter);
        assert!(previous.is_none(), "文件归属类型及用途重复注册");
        self
    }

    fn adapter(&self, owner: &Owner) -> ApiResult<&dyn FileDomain> {
        if !valid_key(&owner.domain) || !valid_key(&owner.purpose) {
            return Err(ApiError::invalid());
        }
        self.0
            .get(&owner.policy_key())
            .map(AsRef::as_ref)
            .ok_or_else(ApiError::missing)
    }
}

impl Owner {
    fn policy_key(&self) -> String {
        format!("{}.{}", self.domain, self.purpose)
    }
}

fn valid_key(key: &str) -> bool {
    key.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && key
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'-'))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Policy {
    max_bytes: i64,
    media_types: Vec<String>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Metadata {
    pub id: Uuid,
    #[sqlx(flatten)]
    pub owner: Owner,
    pub filename: String,
    pub media_type: String,
    pub byte_length: i64,
    pub sha256: String,
    pub uploader_id: Uuid,
}

fn too_large() -> ApiError {
    ApiError::new(
        axum::http::StatusCode::PAYLOAD_TOO_LARGE,
        "FILE_TOO_LARGE",
        "文件超过此用途的大小限制",
    )
}

fn unsupported() -> ApiError {
    ApiError::new(
        axum::http::StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "FILE_TYPE_UNSUPPORTED",
        "文件类型不受支持或与内容不符",
    )
}
