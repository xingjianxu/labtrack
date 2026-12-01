use super::{
    super::materials::{MaterialDomain, change},
    can_manage,
};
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
    "cover",
    "back_cover",
    "copyright_page",
    "contents",
    "first_page",
];

pub(crate) fn register(registry: Registry) -> Registry {
    let adapter = Arc::new(BookMaterials);
    PURPOSES.into_iter().fold(registry, |registry, purpose| {
        registry.with("book", purpose, adapter.clone())
    })
}

pub(super) async fn current(db: &mut PgConnection, book_id: Uuid) -> ApiResult<Vec<Metadata>> {
    let mut current = MaterialDomain::Book.current(db, book_id).await?;
    current.sort_by_key(|file| {
        PURPOSES
            .iter()
            .position(|purpose| *purpose == file.owner.purpose)
            .unwrap_or(PURPOSES.len())
    });
    Ok(current)
}

struct BookMaterials;

#[async_trait]
impl FileDomain for BookMaterials {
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
        let may_access = match action {
            Access::Read(_) => principal.access() == "full",
            _ => can_manage(principal),
        };
        if !may_access {
            return Ok(false);
        }
        let lock = match action {
            Access::Read(_) => "SELECT id FROM labtrack.book WHERE id=$1 FOR SHARE",
            _ => "SELECT id FROM labtrack.book WHERE id=$1 FOR UPDATE",
        };
        let book: Option<Uuid> = sqlx::query_scalar(lock)
            .bind(owner.id)
            .fetch_optional(&mut *db)
            .await?;
        if book.is_none() {
            return Ok(false);
        }
        MaterialDomain::Book.check(db, owner, action).await
    }

    async fn change(
        &self,
        db: &mut PgConnection,
        _actor: &Principal,
        owner: &Owner,
        previous: Option<Uuid>,
        next: Option<Uuid>,
    ) -> ApiResult<()> {
        change(MaterialDomain::Book, db, owner, previous, next).await
    }
}
