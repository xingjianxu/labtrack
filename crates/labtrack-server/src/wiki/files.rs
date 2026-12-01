use crate::{
    api::ApiResult,
    files::{Access, FileDomain, Owner, Registry},
    identity::Principal,
};
use async_trait::async_trait;
use sqlx::PgConnection;
use std::sync::Arc;
use uuid::Uuid;

struct Resources;

pub fn register(registry: Registry) -> Registry {
    registry.with("wiki-page", "resource", Arc::new(Resources))
}

#[async_trait]
impl FileDomain for Resources {
    async fn authorize(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool> {
        if actor.access() != "full" {
            return Ok(false);
        }
        let editor = actor.advisor_or_admin().is_ok();
        if let Access::Read(file) = action {
            // Hold the selected page through the download authorization and open.
            let exists: Option<Uuid> =
                sqlx::query_scalar("SELECT id FROM labtrack.wiki_page WHERE id=$1 FOR SHARE")
                    .bind(owner.id)
                    .fetch_optional(&mut *db)
                    .await?;
            if exists.is_none() {
                return Ok(false);
            }
            return Ok(sqlx::query_scalar("SELECT EXISTS(
                SELECT 1 FROM labtrack.wiki_page p JOIN labtrack.wiki_resource r ON r.page_id=p.id
                WHERE p.id=$1 AND r.file_id=$2 AND (
                 ($3 AND ((r.available AND NOT p.deleted) OR EXISTS(SELECT FROM labtrack.wiki_version_file v WHERE v.file_id=r.file_id AND v.page_id=p.id)))
                 OR (NOT p.archived AND NOT p.deleted AND EXISTS(SELECT FROM labtrack.wiki_version_file v WHERE v.version_id=p.published AND v.file_id=r.file_id))
                ))")
    .bind(owner.id)
    .bind(file)
    .bind(editor)
    .fetch_one(db).await?);
        }
        if !editor {
            return Ok(false);
        }
        let open: Option<Uuid> = sqlx::query_scalar("SELECT id FROM labtrack.wiki_page WHERE id=$1 AND NOT archived AND NOT deleted FOR UPDATE")
            .bind(owner.id)
    .fetch_optional(&mut *db).await?;
        if open.is_none() {
            return Ok(false);
        }
        match action {
            Access::Add => Ok(true),
            Access::Unlink(file) | Access::Replace(file) => Ok(sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.wiki_resource WHERE page_id=$1 AND file_id=$2 AND available)")
                .bind(owner.id)
    .bind(file)
    .fetch_one(db).await?),
            Access::Read(_) => unreachable!(),
        }
    }

    async fn change(
        &self,
        db: &mut PgConnection,
        _actor: &Principal,
        owner: &Owner,
        previous: Option<Uuid>,
        next: Option<Uuid>,
    ) -> ApiResult<()> {
        if let Some(old) = previous {
            sqlx::query(
                "UPDATE labtrack.wiki_resource SET available=false WHERE page_id=$1 AND file_id=$2",
            )
            .bind(owner.id)
            .bind(old)
            .execute(&mut *db)
            .await?;
        }
        if let Some(new) = next {
            sqlx::query("INSERT INTO labtrack.wiki_resource(page_id,file_id) VALUES($1,$2)")
                .bind(owner.id)
                .bind(new)
                .execute(db)
                .await?;
        }
        Ok(())
    }
}
