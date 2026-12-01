use super::{NameFilter, Version, text};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    identity::{App, Principal},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/directions", get(list).post(create))
        .route(
            "/directions/{directionId}",
            get(detail).patch(update).delete(remove),
        )
}

#[derive(sqlx::FromRow, Serialize)]
struct Direction {
    id: Uuid,
    name: String,
    version: i64,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Student {
    id: Uuid,
    name: String,
    in_group: bool,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    direction: Direction,
    students: Vec<Student>,
}

async fn find(db: &mut PgConnection, id: Uuid) -> ApiResult<Direction> {
    sqlx::query_as("SELECT id,name,version FROM labtrack.direction WHERE id=$1")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<NameFilter>,
) -> ApiResult<Json<Vec<Direction>>> {
    let mut tx = app.pool.begin().await?;
    Principal::load(&mut tx, &headers).await?.full()?;
    let rows = sqlx::query_as(
        "SELECT id,name,version FROM labtrack.direction
        WHERE ($1::text IS NULL OR strpos(name,$1)>0) ORDER BY name,id",
    )
    .bind(filter.name)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

async fn detail(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Detail>> {
    let mut tx = app.pool.begin().await?;
    Principal::load(&mut tx, &headers).await?.full()?;
    let direction = find(&mut tx, id).await?;
    let students = sqlx::query_as(
        "SELECT id,name,in_group FROM labtrack.person
        WHERE direction_id=$1 AND kind='student' ORDER BY name,id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(Detail {
        direction,
        students,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    name: String,
}

fn direction_write_error(error: sqlx::Error) -> ApiError {
    if error
        .as_database_error()
        .and_then(|error| error.constraint())
        == Some("direction_name_key")
    {
        ApiError::conflict("DIRECTION_NAME_EXISTS", "研究方向名称已存在")
    } else {
        error.into()
    }
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Create>,
) -> ApiResult<(StatusCode, Json<Direction>)> {
    let mut tx = app.write().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.advisor_or_admin()?;
    let direction: Direction = sqlx::query_as(
        "INSERT INTO labtrack.direction(name) VALUES($1)
        RETURNING id,name,version",
    )
    .bind(text(&input.name)?)
    .fetch_one(&mut *tx)
    .await
    .map_err(direction_write_error)?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "create_direction",
        Some(direction.id),
        "success",
        json!({"version":direction.version}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(direction)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    version: i64,
    name: String,
}

async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Update>,
) -> ApiResult<Json<Direction>> {
    let mut tx = app.write().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.advisor_or_admin()?;
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let Some(direction) = sqlx::query_as::<_, Direction>(
        "UPDATE labtrack.direction SET name=$1,version=version+1
        WHERE id=$2 AND version=$3 RETURNING id,name,version",
    )
    .bind(text(&input.name)?)
    .bind(id)
    .bind(input.version)
    .fetch_optional(&mut *tx)
    .await
    .map_err(direction_write_error)?
    else {
        find(&mut tx, id).await?;
        return Err(ApiError::stale());
    };
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "update_direction",
        Some(id),
        "success",
        json!({"version":direction.version}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(direction))
}

async fn remove(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Search(input): Search<Version>,
) -> ApiResult<StatusCode> {
    let mut tx = app.write().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.advisor_or_admin()?;
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let result = sqlx::query("DELETE FROM labtrack.direction WHERE id=$1 AND version=$2")
        .bind(id)
        .bind(input.version)
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            if error
                .as_database_error()
                .is_some_and(|error| error.is_foreign_key_violation())
            {
                ApiError::conflict("DIRECTION_REFERENCED", "研究方向仍有学生归属，不可删除")
            } else {
                error.into()
            }
        })?;
    if result.rows_affected() == 0 {
        find(&mut tx, id).await?;
        return Err(ApiError::stale());
    }
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "delete_direction",
        Some(id),
        "success",
        json!({"version":input.version}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
