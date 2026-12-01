use super::super::materials::{MaterialDomain, change};
use super::Record;
use crate::{
    api::ApiResult,
    files::{Access, FileDomain, Metadata, Owner, Registry},
    identity::Principal,
};
use async_trait::async_trait;
use sqlx::PgConnection;
use std::sync::Arc;
use uuid::Uuid;

const PURPOSES: [&str; 5] = [
    "full_text",
    "front_cover",
    "back_cover",
    "copyright_page",
    "contents",
];

pub(crate) fn register(registry: Registry) -> Registry {
    let adapter = Arc::new(PublicationMaterials);
    PURPOSES.into_iter().fold(registry, |registry, purpose| {
        registry.with("publication", purpose, adapter.clone())
    })
}

pub(super) async fn current(
    db: &mut PgConnection,
    publication_id: Uuid,
) -> ApiResult<Vec<Metadata>> {
    MaterialDomain::Publication
        .current(db, publication_id)
        .await
}

struct PublicationMaterials;

#[async_trait]
impl FileDomain for PublicationMaterials {
    fn accepts_media_type(&self, media_type: &str) -> bool {
        media_type == "application/pdf"
    }

    async fn authorize(
        &self,
        db: &mut PgConnection,
        principal: &Principal,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool> {
        if principal.access() != "full" {
            return Ok(false);
        }
        let read = matches!(action, Access::Read(_));
        let record = match Record::load(db, owner.id, principal, !read).await {
            Err(e) if e.code == "NOT_FOUND" => return Ok(false),
            result => result?,
        };
        let permitted = if read {
            record.visible(principal)
        } else {
            record.editable(principal)
        };
        if !permitted {
            return Ok(false);
        }
        MaterialDomain::Publication.check(db, owner, action).await
    }

    async fn change(
        &self,
        db: &mut PgConnection,
        _actor: &Principal,
        owner: &Owner,
        previous: Option<Uuid>,
        next: Option<Uuid>,
    ) -> ApiResult<()> {
        change(MaterialDomain::Publication, db, owner, previous, next).await
    }
}
