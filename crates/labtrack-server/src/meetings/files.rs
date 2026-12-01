use super::blocks;
use crate::{
    api::{ApiError, ApiResult},
    files::{Access, FileDomain, Owner, Registry},
    identity::Principal,
};
use async_trait::async_trait;
use serde_json::Value;
use sqlx::{PgConnection, types::Json as DbJson};
use std::{collections::HashSet, sync::Arc};
use uuid::Uuid;

pub fn register(registry: Registry) -> Registry {
    let presentation = Arc::new(PresentationFiles);
    let meeting = Arc::new(MeetingFiles);
    registry
        .with("presentation", "slides", presentation.clone())
        .with("presentation", "media", presentation)
        .with("meeting", "media", meeting)
}

struct PresentationFiles;

#[async_trait]
impl FileDomain for PresentationFiles {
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
        match action {
            Access::Read(file_id) => {
                let exists: bool = sqlx::query_scalar(
                    "SELECT EXISTS(
                        SELECT 1 FROM labtrack.presentation_file
                        WHERE presentation_id = $1 AND file_id = $2 AND purpose = $3
                     )",
                )
                .bind(owner.id)
                .bind(file_id)
                .bind(&owner.purpose)
                .fetch_one(db)
                .await?;
                Ok(exists)
            }
            Access::Add | Access::Replace(_) | Access::Unlink(_) => {
                let presenter_id: Option<Uuid> = sqlx::query_scalar(
                    "SELECT presenter_id FROM labtrack.presentation WHERE id = $1 FOR UPDATE",
                )
                .bind(owner.id)
                .fetch_optional(&mut *db)
                .await?;
                let Some(presenter_id) = presenter_id else {
                    return Ok(false);
                };
                let can_edit =
                    actor.advisor_or_admin().is_ok() || actor.effective.person_id == presenter_id;
                if !can_edit {
                    return Ok(false);
                }
                if let Access::Replace(old) | Access::Unlink(old) = action {
                    let linked: bool = sqlx::query_scalar(
                        "SELECT EXISTS(
                            SELECT 1 FROM labtrack.presentation_file
                            WHERE presentation_id = $1 AND file_id = $2 AND purpose = $3
                         )",
                    )
                    .bind(owner.id)
                    .bind(old)
                    .bind(&owner.purpose)
                    .fetch_one(db)
                    .await?;
                    return Ok(linked);
                }
                Ok(true)
            }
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
        match (previous, next) {
            (None, Some(file_id)) => {
                sqlx::query(
                    "INSERT INTO labtrack.presentation_file (presentation_id, file_id, purpose)
                     VALUES ($1, $2, $3)",
                )
                .bind(owner.id)
                .bind(file_id)
                .bind(&owner.purpose)
                .execute(&mut *db)
                .await?;
                sqlx::query(
                    "UPDATE labtrack.presentation
                     SET material_updated_by = (SELECT uploader_id FROM labtrack.file WHERE id = $2),
                         material_updated_at = clock_timestamp(),
                         version = version + 1
                     WHERE id = $1",
                )
                .bind(owner.id)
                .bind(file_id)
                .execute(&mut *db)
                .await?;
            }
            (Some(old), Some(file_id)) => {
                let res = sqlx::query(
                    "UPDATE labtrack.presentation_file
                     SET file_id = $4, attached_at = clock_timestamp()
                     WHERE presentation_id = $1 AND file_id = $2 AND purpose = $3",
                )
                .bind(owner.id)
                .bind(old)
                .bind(&owner.purpose)
                .bind(file_id)
                .execute(&mut *db)
                .await?;
                if res.rows_affected() != 1 {
                    return Err(ApiError::conflict(
                        "FILE_REFERENCE_CONFLICT",
                        "文件引用已改变，请刷新",
                    ));
                }
                sqlx::query(
                    "UPDATE labtrack.presentation
                     SET material_updated_by = (SELECT uploader_id FROM labtrack.file WHERE id = $2),
                         material_updated_at = clock_timestamp(),
                         version = version + 1
                     WHERE id = $1",
                )
                .bind(owner.id)
                .bind(file_id)
                .execute(&mut *db)
                .await?;
            }
            (Some(old), None) => {
                let res = sqlx::query(
                    "DELETE FROM labtrack.presentation_file
                     WHERE presentation_id = $1 AND file_id = $2 AND purpose = $3",
                )
                .bind(owner.id)
                .bind(old)
                .bind(&owner.purpose)
                .execute(&mut *db)
                .await?;
                if res.rows_affected() != 1 {
                    return Err(ApiError::conflict(
                        "FILE_REFERENCE_CONFLICT",
                        "文件引用已改变，请刷新",
                    ));
                }
                if owner.purpose == "media" {
                    let body: DbJson<Value> = sqlx::query_scalar(
                        "SELECT body_blocks FROM labtrack.presentation WHERE id = $1",
                    )
                    .bind(owner.id)
                    .fetch_one(&mut *db)
                    .await?;
                    let remaining: HashSet<Uuid> = sqlx::query_scalar(
                        "SELECT file_id FROM labtrack.presentation_file WHERE presentation_id = $1",
                    )
                    .bind(owner.id)
                    .fetch_all(&mut *db)
                    .await?
                    .into_iter()
                    .collect();
                    let effective = blocks::inspect_document(&body.0)
                        .map(|info| info.is_effective(&remaining))
                        .unwrap_or(false);
                    sqlx::query(
                        "UPDATE labtrack.presentation
                         SET has_effective_body = $2,
                             material_updated_at = clock_timestamp(),
                             version = version + 1
                         WHERE id = $1",
                    )
                    .bind(owner.id)
                    .bind(effective)
                    .execute(&mut *db)
                    .await?;
                } else {
                    sqlx::query(
                        "UPDATE labtrack.presentation
                         SET material_updated_at = clock_timestamp(),
                             version = version + 1
                         WHERE id = $1",
                    )
                    .bind(owner.id)
                    .execute(&mut *db)
                    .await?;
                }
            }
            (None, None) => {}
        }
        Ok(())
    }
}

struct MeetingFiles;

#[async_trait]
impl FileDomain for MeetingFiles {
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
        match action {
            Access::Read(file_id) => {
                let exists: bool = sqlx::query_scalar(
                    "SELECT EXISTS(
                        SELECT 1 FROM labtrack.meeting_file
                        WHERE meeting_id = $1 AND file_id = $2 AND purpose = $3
                     )",
                )
                .bind(owner.id)
                .bind(file_id)
                .bind(&owner.purpose)
                .fetch_one(db)
                .await?;
                Ok(exists)
            }
            Access::Add | Access::Replace(_) | Access::Unlink(_) => {
                if actor.advisor_or_admin().is_err() {
                    return Ok(false);
                }
                let existing: Option<Uuid> =
                    sqlx::query_scalar("SELECT id FROM labtrack.meeting WHERE id = $1 FOR UPDATE")
                        .bind(owner.id)
                        .fetch_optional(&mut *db)
                        .await?;
                if existing.is_none() {
                    return Ok(false);
                }
                if let Access::Replace(old) | Access::Unlink(old) = action {
                    let linked: bool = sqlx::query_scalar(
                        "SELECT EXISTS(
                            SELECT 1 FROM labtrack.meeting_file
                            WHERE meeting_id = $1 AND file_id = $2 AND purpose = $3
                         )",
                    )
                    .bind(owner.id)
                    .bind(old)
                    .bind(&owner.purpose)
                    .fetch_one(db)
                    .await?;
                    return Ok(linked);
                }
                Ok(true)
            }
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
        match (previous, next) {
            (None, Some(file_id)) => {
                sqlx::query(
                    "INSERT INTO labtrack.meeting_file (meeting_id, file_id, purpose)
                     VALUES ($1, $2, $3)",
                )
                .bind(owner.id)
                .bind(file_id)
                .bind(&owner.purpose)
                .execute(db)
                .await?;
            }
            (Some(old), Some(file_id)) => {
                let res = sqlx::query(
                    "UPDATE labtrack.meeting_file
                     SET file_id = $4, attached_at = clock_timestamp()
                     WHERE meeting_id = $1 AND file_id = $2 AND purpose = $3",
                )
                .bind(owner.id)
                .bind(old)
                .bind(&owner.purpose)
                .bind(file_id)
                .execute(db)
                .await?;
                if res.rows_affected() != 1 {
                    return Err(ApiError::conflict(
                        "FILE_REFERENCE_CONFLICT",
                        "文件引用已改变，请刷新",
                    ));
                }
            }
            (Some(old), None) => {
                let res = sqlx::query(
                    "DELETE FROM labtrack.meeting_file
                     WHERE meeting_id = $1 AND file_id = $2 AND purpose = $3",
                )
                .bind(owner.id)
                .bind(old)
                .bind(&owner.purpose)
                .execute(db)
                .await?;
                if res.rows_affected() != 1 {
                    return Err(ApiError::conflict(
                        "FILE_REFERENCE_CONFLICT",
                        "文件引用已改变，请刷新",
                    ));
                }
            }
            (None, None) => {}
        }
        Ok(())
    }
}
