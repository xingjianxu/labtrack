use super::{Version, present, text};
use crate::{
    api::{ApiError, ApiResult, Body, Params},
    audit,
    identity::{App, Principal},
};
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/people/{personId}/departure", post(depart))
        .route("/people/{personId}/reinstatement", post(reinstate))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Departure {
    version: i64,
    kind: String,
    #[serde(default, deserialize_with = "present")]
    note: Option<String>,
}

async fn depart(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Departure>,
) -> ApiResult<StatusCode> {
    transition(&app, &headers, id, input.version, Some(input)).await
}

async fn reinstate(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Version>,
) -> ApiResult<StatusCode> {
    transition(&app, &headers, id, input.version, None).await
}

async fn transition(
    app: &App,
    headers: &HeaderMap,
    id: Uuid,
    version: i64,
    departure: Option<Departure>,
) -> ApiResult<StatusCode> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, headers).await?;
    let reinstate = departure.is_none();
    if reinstate {
        p.admin()?;
    } else {
        p.advisor_or_admin()?;
    }
    if version < 1 {
        return Err(ApiError::invalid());
    }
    let (kind, in_group, current): (String, bool, i64) =
        sqlx::query_as("SELECT kind,in_group,version FROM labtrack.person WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
    if kind == "external" {
        return Err(ApiError::invalid());
    }
    if version != current {
        return Err(ApiError::stale());
    }
    if in_group == reinstate {
        return Err(ApiError::conflict(
            "MEMBERSHIP_CONFLICT",
            "当前在组状态不允许此操作",
        ));
    }
    let action = if let Some(input) = &departure {
        if !(input.kind == "departed" || input.kind == "graduated" && kind == "student") {
            return Err(ApiError::invalid());
        }
        let note = input.note.as_deref().map(text).transpose()?;
        sqlx::query("INSERT INTO labtrack.member_departure(person_id,person_version,kind,note) VALUES ($1,$2,$3,$4)")
            .bind(id).bind(version + 1).bind(&input.kind).bind(note).execute(&mut *tx).await?;
        "person.departure"
    } else {
        "person.reinstatement"
    };
    sqlx::query("UPDATE labtrack.person SET in_group=$2,version=version+1 WHERE id=$1")
        .bind(id)
        .bind(reinstate)
        .execute(&mut *tx)
        .await?;
    if !reinstate {
        sqlx::query(
            "UPDATE labtrack.topic_membership
             SET ended_at = GREATEST(clock_timestamp(), joined_at), ended_by = $2
             WHERE student_id = $1 AND ended_at IS NULL",
        )
        .bind(id)
        .bind(p.effective.person_id)
        .execute(&mut *tx)
        .await?;
    }
    if kind == "student" {
        crate::research::alerts::refresh_student(&mut tx, id).await?;
    }
    audit::record(
        &mut tx,
        Some(p.actors()),
        action,
        Some(id),
        "success",
        json!({"before":{"inGroup":in_group,"version":current},
               "after":{"inGroup":reinstate,"version":current+1},
               "departureKind":departure.map(|d| d.kind)}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
