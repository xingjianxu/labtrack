use super::Student;
use crate::{
    api::{ApiError, ApiResult},
    files::{Access, FileDomain, Owner, Registry},
    identity::Principal,
};
use async_trait::async_trait;
use sqlx::PgConnection;
use std::sync::Arc;
use uuid::Uuid;

struct Final;
pub fn register(registry: Registry) -> Registry {
    registry.with("thesis", "final", Arc::new(Final))
}

#[async_trait]
impl FileDomain for Final {
    async fn authorize(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool> {
        // Serialize first uploads even when no thesis_record has been created yet.
        let lock = match action {
            Access::Read(_) => {
                "SELECT id FROM labtrack.person WHERE id=$1 AND kind='student' FOR SHARE"
            }
            _ => "SELECT id FROM labtrack.person WHERE id=$1 AND kind='student' FOR UPDATE",
        };
        if sqlx::query_scalar::<_, Uuid>(lock)
            .bind(owner.id)
            .fetch_optional(&mut *db)
            .await?
            .is_none()
        {
            return Ok(false);
        }
        let student = Student::load(db, owner.id).await?;
        if let Access::Read(file) = action {
            return Ok(student.reads(actor) && student.final_file_id == Some(file));
        }
        if actor.access() != "full" || !(student.owns(actor) || student.manages(actor)) {
            return Ok(false);
        }
        match action {
            Access::Add if student.final_file_id.is_some() => Err(ApiError::conflict(
                "FILE_REFERENCE_CONFLICT",
                "已有定稿，请刷新后更换",
            )),
            Access::Add => Ok(true),
            Access::Replace(file) => Ok(student.final_file_id == Some(file)),
            _ => Ok(false),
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
        let changed = sqlx::query(
            "INSERT INTO labtrack.thesis_record(student_id,final_file_id) VALUES($1,$2)
            ON CONFLICT(student_id) DO UPDATE SET final_file_id=EXCLUDED.final_file_id WHERE thesis_record.final_file_id IS NOT DISTINCT FROM $3",
        )
        .bind(owner.id)
        .bind(next)
        .bind(previous)
        .execute(db)
        .await?;
        if changed.rows_affected() != 1 {
            return Err(ApiError::conflict(
                "FILE_REFERENCE_CONFLICT",
                "定稿已更新，请刷新",
            ));
        }
        Ok(())
    }
}
