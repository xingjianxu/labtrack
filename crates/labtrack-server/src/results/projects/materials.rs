use super::can_manage;
use crate::{
    api::{ApiError, ApiResult},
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
    Ok(sqlx::query_as(
        "SELECT file.id, file.domain, file.owner_id, file.purpose, file.filename,
                file.media_type, file.byte_length, file.sha256, file.uploader_id
         FROM labtrack.project_material material JOIN labtrack.file ON file.id=material.file_id
         WHERE material.project_id=$1 ORDER BY material.purpose",
    )
    .bind(project_id)
    .fetch_all(db)
    .await?)
}

fn reference_conflict() -> ApiError {
    ApiError::conflict("FILE_REFERENCE_CONFLICT", "文件引用已改变，请刷新")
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
        let current: Option<Uuid> = sqlx::query_scalar(
            "SELECT file_id FROM labtrack.project_material WHERE project_id=$1 AND purpose=$2",
        )
        .bind(owner.id)
        .bind(&owner.purpose)
        .fetch_optional(db)
        .await?;
        match action {
            Access::Read(file) => Ok(current == Some(file)),
            Access::Add if current.is_none() => Ok(true),
            Access::Replace(file) | Access::Unlink(file) if current == Some(file) => Ok(true),
            _ => Err(reference_conflict()),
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
        let result = match (previous, next) {
            (None, Some(file)) => sqlx::query(
                "INSERT INTO labtrack.project_material (project_id,purpose,file_id) VALUES ($1,$2,$3)
                 ON CONFLICT (project_id,purpose) DO NOTHING",
            )
            .bind(owner.id)
            .bind(&owner.purpose)
            .bind(file)
            .execute(db)
            .await?,
            (Some(previous), Some(next)) => sqlx::query(
                "UPDATE labtrack.project_material SET file_id=$4
                 WHERE project_id=$1 AND purpose=$2 AND file_id=$3",
            )
            .bind(owner.id)
            .bind(&owner.purpose)
            .bind(previous)
            .bind(next)
            .execute(db)
            .await?,
            (Some(previous), None) => sqlx::query(
                "DELETE FROM labtrack.project_material WHERE project_id=$1 AND purpose=$2 AND file_id=$3",
            )
            .bind(owner.id)
            .bind(&owner.purpose)
            .bind(previous)
            .execute(db)
            .await?,
            (None, None) => return Err(ApiError::internal()),
        };
        if result.rows_affected() != 1 {
            return Err(reference_conflict());
        }
        Ok(())
    }
}
