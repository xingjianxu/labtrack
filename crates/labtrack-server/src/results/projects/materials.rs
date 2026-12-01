use super::super::materials::{MaterialDomain, change};
use super::can_manage;
use crate::{
    api::ApiResult,
    files::{Access, FileDomain, Metadata, Owner, Registry},
    identity::Principal,
};
use async_trait::async_trait;
use sqlx::PgConnection;
use std::sync::Arc;
use uuid::Uuid;

const PURPOSES: [&str; 4] = [
    "approval_notice",
    "completion_certificate",
    "task_statement",
    "contract",
];

pub(crate) fn register(registry: Registry) -> Registry {
    let adapter = Arc::new(ProjectMaterials);
    PURPOSES.into_iter().fold(registry, |registry, purpose| {
        registry.with("project", purpose, adapter.clone())
    })
}

pub(super) async fn current(db: &mut PgConnection, project_id: Uuid) -> ApiResult<Vec<Metadata>> {
    MaterialDomain::Project.current(db, project_id).await
}

struct ProjectMaterials;

#[async_trait]
impl FileDomain for ProjectMaterials {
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
        if !can_manage(principal) {
            return Ok(false);
        }
        let lock = match action {
            Access::Read(_) => "SELECT id FROM labtrack.project WHERE id=$1 FOR SHARE",
            _ => "SELECT id FROM labtrack.project WHERE id=$1 FOR UPDATE",
        };
        let project: Option<Uuid> = sqlx::query_scalar(lock)
            .bind(owner.id)
            .fetch_optional(&mut *db)
            .await?;
        if project.is_none() {
            return Ok(false);
        }
        MaterialDomain::Project.check(db, owner, action).await
    }

    async fn change(
        &self,
        db: &mut PgConnection,
        _actor: &Principal,
        owner: &Owner,
        previous: Option<Uuid>,
        next: Option<Uuid>,
    ) -> ApiResult<()> {
        change(MaterialDomain::Project, db, owner, previous, next).await
    }
}
