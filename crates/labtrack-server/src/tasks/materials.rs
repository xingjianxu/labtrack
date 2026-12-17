mod attachments;
mod logs;

use super::{EventChange, EventTarget, TaskRow, TaskStatus, record_event_with_target};
use crate::{
    api::{ApiError, ApiResult, Params},
    identity::{App, Principal},
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{delete, get, patch, post},
};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

pub use attachments::register as register_files;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/tasks/{taskId}/materials", get(get_materials))
        .route("/tasks/{taskId}/logs", post(logs::create))
        .route(
            "/tasks/{taskId}/logs/{logId}",
            patch(logs::update).delete(logs::delete_log),
        )
        .route("/tasks/{taskId}/logs/{logId}/versions", get(logs::versions))
        .route(
            "/tasks/{taskId}/logs/{logId}/versions/{version}",
            delete(logs::delete_version),
        )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Materials {
    task_version: i64,
    permissions: MaterialPermissions,
    logs: Vec<logs::Log>,
    attachments: Vec<attachments::Attachment>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MaterialPermissions {
    write_student_materials: bool,
    add_advisor_reference: bool,
}

async fn get_materials(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Materials>> {
    let (mut tx, principal, access) = super::principal_in(&app, &headers).await?;
    let task = super::read_task(&mut tx, id, access).await?;
    let permissions = MaterialPermissions {
        write_student_materials: require_student_edit(&principal, &task).is_ok(),
        add_advisor_reference: is_advisor(&principal) && task.is_active(),
    };
    let logs = logs::list(&mut tx, &principal, &task, access.manager).await?;
    let attachments = attachments::list(&mut tx, &principal, &task, &permissions).await?;
    tx.commit().await?;
    Ok(Json(Materials {
        task_version: task.version,
        permissions,
        logs,
        attachments,
    }))
}

fn is_advisor(principal: &Principal) -> bool {
    principal.effective.kind == "advisor"
}

fn require_student_edit(principal: &Principal, task: &TaskRow) -> ApiResult<()> {
    principal.own_student()?;
    if !super::Access::for_principal(principal)?.executes(task) {
        return Err(ApiError::forbidden());
    }
    require_writable(task)?;
    if task.status != TaskStatus::InProgress {
        return Err(ApiError::conflict(
            "TASK_MATERIALS_LOCKED",
            "任务处于进行中时才能修改学生材料",
        ));
    }
    Ok(())
}

fn require_writable(task: &TaskRow) -> ApiResult<()> {
    if !task.is_active() {
        return Err(ApiError::conflict(
            "TASK_MATERIALS_LOCKED",
            "当前任务处置状态不允许修改材料",
        ));
    }
    Ok(())
}

async fn record_change(
    db: &mut PgConnection,
    principal: &Principal,
    task: &TaskRow,
    kind: &str,
    message: &str,
    target: Value,
    notify_assignee: bool,
) -> ApiResult<()> {
    let occurred_at = sqlx::query_scalar(
        "UPDATE labtrack.task SET version = version + 1, updated_at = clock_timestamp()
         WHERE id = $1 RETURNING updated_at",
    )
    .bind(task.id)
    .fetch_one(&mut *db)
    .await?;
    let directed = [task.assignee_id];
    record_event_with_target(
        db,
        principal,
        task,
        EventChange {
            kind,
            before: Some(task.status),
            occurred_at,
            fields: &[],
            note: None,
            message,
            directed: if notify_assignee { &directed } else { &[] },
        },
        Some(EventTarget::Material(target)),
    )
    .await
}
