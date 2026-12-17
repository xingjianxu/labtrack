use super::{
    super::{PersonRef, TaskRow, lock_task, principal_in, read_task},
    record_change, require_student_edit,
};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    identity::{App, Principal},
    meetings::blocks,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgConnection};
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct LogRow {
    id: Uuid,
    author_id: Uuid,
    author_name: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    version: i64,
    blocks: Value,
}

const LOG_COLUMNS: &str =
    "SELECT l.id, l.author_id, p.name AS author_name, l.created_at, l.updated_at, l.version, l.blocks
     FROM labtrack.task_log l JOIN labtrack.person p ON p.id = l.author_id WHERE l.task_id = $1";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Log {
    id: Uuid,
    author: PersonRef,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    version: i64,
    blocks: Value,
    permissions: LogPermissions,
}

#[derive(Serialize)]
struct LogPermissions {
    edit: bool,
    delete: bool,
}

impl LogRow {
    fn view(self, principal: &Principal, task: &TaskRow, manager: bool) -> Log {
        Log {
            id: self.id,
            author: PersonRef {
                id: self.author_id,
                name: self.author_name,
            },
            created_at: self.created_at,
            updated_at: self.updated_at,
            version: self.version,
            blocks: self.blocks,
            permissions: LogPermissions {
                edit: self.author_id == principal.effective.person_id
                    && require_student_edit(principal, task).is_ok(),
                delete: manager && task.is_active(),
            },
        }
    }
}

pub(super) async fn list(
    db: &mut PgConnection,
    principal: &Principal,
    task: &TaskRow,
    manager: bool,
) -> ApiResult<Vec<Log>> {
    let sql = format!("{LOG_COLUMNS} ORDER BY l.created_at DESC, l.id");
    let rows = sqlx::query_as::<_, LogRow>(AssertSqlSafe(sql))
        .bind(task.id)
        .fetch_all(db)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| row.view(principal, task, manager))
        .collect())
}

async fn load(db: &mut PgConnection, task_id: Uuid, log_id: Uuid) -> ApiResult<LogRow> {
    let sql = format!("{LOG_COLUMNS} AND l.id = $2");
    sqlx::query_as(AssertSqlSafe(sql))
        .bind(task_id)
        .bind(log_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
}

async fn validate_files(
    db: &mut PgConnection,
    task_id: Uuid,
    log_id: Option<Uuid>,
    document: &Value,
) -> ApiResult<Vec<Uuid>> {
    let ids: Vec<_> = blocks::inspect_task_document(document)?
        .referenced_files
        .into_iter()
        .collect();
    if !ids.is_empty() {
        let matched: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM (
                SELECT file_id FROM labtrack.task_attachment WHERE task_id = $1 AND file_id = ANY($2)
                UNION
                SELECT file_id FROM labtrack.task_log_file WHERE log_id = $3 AND file_id = ANY($2)
             ) owned",
        )
        .bind(task_id)
        .bind(&ids)
        .bind(log_id)
        .fetch_one(db)
        .await?;
        if matched != ids.len() as i64 {
            return Err(ApiError::invalid());
        }
    }
    Ok(ids)
}

async fn snapshot(db: &mut PgConnection, log: &LogRow, file_ids: &[Uuid]) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.task_log_version (log_id, version, saved_at, blocks) VALUES ($1, $2, $3, $4)",
    )
    .bind(log.id)
    .bind(log.version)
    .bind(log.updated_at)
    .bind(&log.blocks)
    .execute(&mut *db)
    .await?;
    sqlx::query("DELETE FROM labtrack.task_log_file WHERE log_id = $1")
        .bind(log.id)
        .execute(&mut *db)
        .await?;
    if !file_ids.is_empty() {
        sqlx::query(
            "INSERT INTO labtrack.task_log_file (log_id, file_id) SELECT $1, file_id FROM unnest($2::uuid[]) file_id",
        )
        .bind(log.id)
        .bind(file_ids)
        .execute(&mut *db)
        .await?;
        sqlx::query(
            "INSERT INTO labtrack.task_log_version_file (log_id, version, file_id)
             SELECT $1, $2, file_id FROM unnest($3::uuid[]) file_id",
        )
        .bind(log.id)
        .bind(log.version)
        .bind(file_ids)
        .execute(db)
        .await?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateLog {
    blocks: Value,
}

pub(super) async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Params(task_id): Params<Uuid>,
    Body(input): Body<CreateLog>,
) -> ApiResult<(StatusCode, Json<Log>)> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let task = lock_task(&mut tx, task_id, access).await?;
    require_student_edit(&principal, &task)?;
    let files = validate_files(&mut tx, task_id, None, &input.blocks).await?;
    let id = sqlx::query_scalar(
        "WITH saved AS (SELECT clock_timestamp() AS at)
         INSERT INTO labtrack.task_log (task_id, author_id, created_at, updated_at, version, blocks)
         SELECT $1, $2, saved.at, saved.at, 1, $3 FROM saved RETURNING id",
    )
    .bind(task_id)
    .bind(principal.effective.person_id)
    .bind(input.blocks)
    .fetch_one(&mut *tx)
    .await?;
    let log = load(&mut tx, task_id, id).await?;
    snapshot(&mut tx, &log, &files).await?;
    record_change(
        &mut tx,
        &principal,
        &task,
        "log_created",
        "学生新增了任务日志",
        json!({"logId": id, "version": 1}),
        false,
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(log.view(&principal, &task, access.manager)),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateLog {
    version: i64,
    blocks: Value,
}

pub(super) async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params((task_id, log_id)): Params<(Uuid, Uuid)>,
    Body(input): Body<UpdateLog>,
) -> ApiResult<Json<Log>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let task = lock_task(&mut tx, task_id, access).await?;
    let mut log = load(&mut tx, task_id, log_id).await?;
    if log.author_id != principal.effective.person_id {
        return Err(ApiError::forbidden());
    }
    require_student_edit(&principal, &task)?;
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let files = validate_files(&mut tx, task_id, Some(log_id), &input.blocks).await?;
    if log.blocks != input.blocks {
        if log.version != input.version {
            return Err(ApiError::stale());
        }
        (log.version, log.updated_at) = sqlx::query_as(
            "UPDATE labtrack.task_log SET blocks = $2, version = version + 1, updated_at = clock_timestamp()
             WHERE id = $1 RETURNING version, updated_at",
        )
        .bind(log_id)
        .bind(&input.blocks)
        .fetch_one(&mut *tx)
        .await?;
        log.blocks = input.blocks;
        snapshot(&mut tx, &log, &files).await?;
        record_change(
            &mut tx,
            &principal,
            &task,
            "log_updated",
            "学生更新了任务日志",
            json!({"logId": log_id, "version": log.version}),
            false,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(log.view(&principal, &task, access.manager)))
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedVersion {
    version: i64,
    saved_at: DateTime<Utc>,
    blocks: Value,
}

#[derive(Serialize)]
pub(super) struct Version {
    #[serde(flatten)]
    saved: SavedVersion,
    author: PersonRef,
}

pub(super) async fn versions(
    State(app): State<App>,
    headers: HeaderMap,
    Params((task_id, log_id)): Params<(Uuid, Uuid)>,
) -> ApiResult<Json<Vec<Version>>> {
    let (mut tx, _, access) = principal_in(&app, &headers).await?;
    read_task(&mut tx, task_id, access).await?;
    let log = load(&mut tx, task_id, log_id).await?;
    let rows = sqlx::query_as(
        "SELECT version, saved_at, blocks FROM labtrack.task_log_version WHERE log_id = $1 ORDER BY version",
    )
    .bind(log_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        rows.into_iter()
            .map(|saved| Version {
                saved,
                author: PersonRef {
                    id: log.author_id,
                    name: log.author_name.clone(),
                },
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ExpectedVersion {
    version: i64,
}

pub(super) async fn delete_log(
    State(app): State<App>,
    headers: HeaderMap,
    Params((task_id, log_id)): Params<(Uuid, Uuid)>,
    Search(expected): Search<ExpectedVersion>,
) -> ApiResult<StatusCode> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let task = lock_task(&mut tx, task_id, access).await?;
    if !access.manager {
        return Err(ApiError::forbidden());
    }
    super::require_writable(&task)?;
    if expected.version < 1 {
        return Err(ApiError::invalid());
    }
    let log = load(&mut tx, task_id, log_id).await?;
    if expected.version != log.version {
        return Err(ApiError::stale());
    }
    sqlx::query("DELETE FROM labtrack.task_log WHERE id = $1")
        .bind(log_id)
        .execute(&mut *tx)
        .await?;
    record_change(
        &mut tx,
        &principal,
        &task,
        "log_deleted",
        "任务日志已删除",
        json!({"logId": log_id, "version": log.version}),
        true,
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn delete_version(
    State(app): State<App>,
    headers: HeaderMap,
    Params((task_id, log_id, version)): Params<(Uuid, Uuid, i64)>,
) -> ApiResult<StatusCode> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let task = lock_task(&mut tx, task_id, access).await?;
    if !access.manager {
        return Err(ApiError::forbidden());
    }
    super::require_writable(&task)?;
    if version < 1 {
        return Err(ApiError::invalid());
    }
    let deleted = sqlx::query(
        "DELETE FROM labtrack.task_log_version v USING labtrack.task_log l
         WHERE l.id = v.log_id AND l.task_id = $1 AND v.log_id = $2 AND v.version = $3",
    )
    .bind(task_id)
    .bind(log_id)
    .bind(version)
    .execute(&mut *tx)
    .await?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::missing());
    }
    record_change(
        &mut tx,
        &principal,
        &task,
        "log_version_deleted",
        "任务日志历史版本已删除",
        json!({"logId": log_id, "version": version}),
        true,
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
