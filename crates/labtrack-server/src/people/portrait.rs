use crate::{
    api::{ApiError, ApiResult},
    files::{Access, FileDomain, Owner, Registry},
    identity::Principal,
};
use async_trait::async_trait;
use sqlx::PgConnection;
use std::sync::Arc;
use uuid::Uuid;

pub fn register(registry: Registry) -> Registry {
    registry.with("person", "portrait", Arc::new(Portrait))
}

struct Portrait;

#[async_trait]
impl FileDomain for Portrait {
    async fn authorize(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool> {
        let Access::Read(file_id) = action else {
            return Ok(false);
        };
        if actor.full().is_err() {
            return Ok(false);
        }
        let person: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM labtrack.person WHERE id=$1 AND portrait_file_id=$2 FOR SHARE",
        )
        .bind(owner.id)
        .bind(file_id)
        .fetch_optional(db)
        .await?;
        Ok(person.is_some())
    }

    async fn change(
        &self,
        _db: &mut PgConnection,
        _actor: &Principal,
        _owner: &Owner,
        _previous: Option<Uuid>,
        _next: Option<Uuid>,
    ) -> ApiResult<()> {
        Err(ApiError::forbidden())
    }
}
