use super::{
    super::{Access as TaskAccess, PersonRef, TaskRow, can_access_task, lock_task},
    MaterialPermissions, is_advisor, record_change, require_student_edit, require_writable,
};
use crate::{
    api::{ApiError, ApiResult},
    files::{Access, FileDomain, Metadata, Owner, Registry},
    identity::Principal,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::json;
use sqlx::PgConnection;
use std::sync::Arc;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq, sqlx::Type, Serialize)]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
enum Purpose {
    StudentMaterial,
    AdvisorReference,
}

impl Purpose {
    fn key(self) -> &'static str {
        match self {
            Self::StudentMaterial => "student_material",
            Self::AdvisorReference => "advisor_reference",
        }
    }

    fn from_owner(owner: &Owner) -> ApiResult<Self> {
        match owner.purpose.as_str() {
            "student_material" => Ok(Self::StudentMaterial),
            "advisor_reference" => Ok(Self::AdvisorReference),
            _ => Err(ApiError::missing()),
        }
    }

    fn require_write(self, actor: &Principal, task: &TaskRow) -> ApiResult<()> {
        match self {
            Self::StudentMaterial => require_student_edit(actor, task),
            Self::AdvisorReference if is_advisor(actor) => require_writable(task),
            Self::AdvisorReference => Err(ApiError::forbidden()),
        }
    }
}

pub fn register(registry: Registry) -> Registry {
    let domain = Arc::new(TaskFiles);
    registry
        .with("task", Purpose::StudentMaterial.key(), domain.clone())
        .with("task", Purpose::AdvisorReference.key(), domain)
}

#[derive(sqlx::FromRow)]
struct AttachmentRow {
    id: Uuid,
    purpose: Purpose,
    filename: String,
    media_type: String,
    byte_length: i64,
    sha256: String,
    uploader_id: Uuid,
    person_id: Uuid,
    person_name: String,
    attached_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Attachment {
    file: Metadata,
    uploaded_by: PersonRef,
    uploaded_at: DateTime<Utc>,
    manage: bool,
}

pub(super) async fn list(
    db: &mut PgConnection,
    actor: &Principal,
    task: &TaskRow,
    permissions: &MaterialPermissions,
) -> ApiResult<Vec<Attachment>> {
    let rows = sqlx::query_as::<_, AttachmentRow>(
        "SELECT f.id, f.purpose, f.filename, f.media_type, f.byte_length, f.sha256, f.uploader_id,
                p.id AS person_id, p.name AS person_name, a.attached_at
         FROM labtrack.task_attachment a
         JOIN labtrack.file f ON f.id = a.file_id
         JOIN labtrack.account u ON u.id = f.uploader_id
         JOIN labtrack.person p ON p.id = u.person_id
         WHERE a.task_id = $1 ORDER BY a.attached_at DESC, a.file_id",
    )
    .bind(task.id)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| Attachment {
            file: Metadata {
                id: row.id,
                owner: Owner {
                    domain: "task".into(),
                    id: task.id,
                    purpose: row.purpose.key().into(),
                },
                filename: row.filename,
                media_type: row.media_type,
                byte_length: row.byte_length,
                sha256: row.sha256,
                uploader_id: row.uploader_id,
            },
            uploaded_by: PersonRef {
                id: row.person_id,
                name: row.person_name,
            },
            uploaded_at: row.attached_at,
            manage: row.uploader_id == actor.effective.account_id
                && match row.purpose {
                    Purpose::StudentMaterial => permissions.write_student_materials,
                    Purpose::AdvisorReference => permissions.add_advisor_reference,
                },
        })
        .collect())
}

struct TaskFiles;

async fn readable_file(db: &mut PgConnection, task_id: Uuid, file_id: Uuid) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM labtrack.task_attachment WHERE task_id = $1 AND file_id = $2
            UNION ALL
            SELECT 1 FROM labtrack.task_log_file r JOIN labtrack.task_log l ON l.id = r.log_id
             WHERE l.task_id = $1 AND r.file_id = $2
            UNION ALL
            SELECT 1 FROM labtrack.task_log_version_file r JOIN labtrack.task_log l ON l.id = r.log_id
             WHERE l.task_id = $1 AND r.file_id = $2
         )",
    )
    .bind(task_id)
    .bind(file_id)
    .fetch_one(db)
    .await?)
}

fn reference_conflict() -> ApiError {
    ApiError::conflict("FILE_REFERENCE_CONFLICT", "文件引用已改变，请刷新")
}

#[async_trait]
impl FileDomain for TaskFiles {
    async fn authorize(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool> {
        let Ok(access) = TaskAccess::for_principal(actor) else {
            return Ok(false);
        };
        if let Access::Read(file_id) = action {
            if !can_access_task(db, actor, owner.id).await? {
                return Err(ApiError::missing());
            }
            return readable_file(db, owner.id, file_id).await;
        }

        let task = lock_task(db, owner.id, access).await?;
        Purpose::from_owner(owner)?.require_write(actor, &task)?;
        if let Access::Replace(file_id) | Access::Unlink(file_id) = action {
            let (uploader, current): (Uuid, bool) = sqlx::query_as(
                "SELECT f.uploader_id, EXISTS (
                    SELECT 1 FROM labtrack.task_attachment WHERE task_id = $1 AND file_id = f.id
                 ) FROM labtrack.file f WHERE f.id = $2",
            )
            .bind(owner.id)
            .bind(file_id)
            .fetch_optional(db)
            .await?
            .ok_or_else(ApiError::missing)?;
            if uploader != actor.effective.account_id {
                return Err(ApiError::forbidden());
            }
            if !current {
                return Err(reference_conflict());
            }
        }
        Ok(true)
    }

    async fn change(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        previous: Option<Uuid>,
        next: Option<Uuid>,
    ) -> ApiResult<()> {
        let task = lock_task(db, owner.id, TaskAccess::for_principal(actor)?).await?;
        let purpose = Purpose::from_owner(owner)?;
        // authorize holds the task lock for this transaction, including reference replacement.
        let (kind, message, rows) = match (previous, next) {
            (None, Some(file)) => (
                "attachment_added",
                "已添加任务附件",
                sqlx::query("INSERT INTO labtrack.task_attachment (task_id, file_id) VALUES ($1, $2)")
                    .bind(task.id)
                    .bind(file)
                    .execute(&mut *db)
                    .await?,
            ),
            (Some(old), Some(file)) => (
                "attachment_replaced",
                "已替换任务附件",
                sqlx::query(
                    "UPDATE labtrack.task_attachment SET file_id = $3, attached_at = clock_timestamp()
                     WHERE task_id = $1 AND file_id = $2",
                )
                .bind(task.id)
                .bind(old)
                .bind(file)
                .execute(&mut *db)
                .await?,
            ),
            (Some(old), None) => (
                "attachment_unlinked",
                "已解除任务附件引用",
                sqlx::query("DELETE FROM labtrack.task_attachment WHERE task_id = $1 AND file_id = $2")
                    .bind(task.id)
                    .bind(old)
                    .execute(&mut *db)
                    .await?,
            ),
            (None, None) => return Err(ApiError::internal()),
        };
        if rows.rows_affected() != 1 {
            return Err(reference_conflict());
        }
        record_change(
            db,
            actor,
            &task,
            kind,
            message,
            json!({"purpose": purpose, "fileId": next, "previousFileId": previous}),
            purpose == Purpose::AdvisorReference,
        )
        .await
    }
}
