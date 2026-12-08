use super::{bounded_text, require_manager};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search, present},
    audit,
    identity::{App, Principal, protected},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use std::collections::HashSet;
use uuid::Uuid;

pub(crate) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/venues", get(list_venues).post(create_venue))
            .route(
                "/venues/{venueId}",
                get(get_venue).patch(update_venue).delete(delete_venue),
            )
            .route("/venues/{venueId}/editions", post(create_edition))
            .route(
                "/venues/{venueId}/editions/{editionId}",
                patch(update_edition).delete(delete_edition),
            )
            .with_state(app.clone()),
        app,
    )
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum VenueKind {
    Journal,
    Conference,
}

#[derive(Deserialize, Eq, Hash, PartialEq, sqlx::Type)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[sqlx(type_name = "text", rename_all = "SCREAMING_SNAKE_CASE")]
enum JournalLevel {
    CcfA,
    CcfB,
    CcfC,
    SciI,
    SciIi,
    SciIii,
    SciIv,
    CscdCore,
    CscdExtend,
    Core,
    Ei,
    Other,
}

#[derive(Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum ConferenceLevel {
    CcfA,
    CcfB,
    CcfC,
    Other,
}

#[derive(Serialize, sqlx::FromRow)]
struct Venue {
    id: Uuid,
    kind: VenueKind,
    name: String,
    version: i64,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct VenueListItem {
    #[serde(flatten)]
    #[sqlx(flatten)]
    venue: Venue,
    #[serde(skip_serializing_if = "Option::is_none")]
    journal_levels: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    conference_level: Option<ConferenceLevel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    accepted_publication_count: Option<i64>,
}

#[derive(Serialize)]
struct VenueDetail {
    #[serde(flatten)]
    venue: Venue,
    #[serde(flatten)]
    journal: Option<JournalDetail>,
    editions: Vec<Edition>,
}

#[derive(sqlx::FromRow)]
struct VenueDetailRow {
    #[sqlx(flatten)]
    venue: Venue,
    #[sqlx(flatten)]
    journal: JournalDetail,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct JournalDetail {
    abbreviation: Option<String>,
    issn: Option<String>,
    cn: Option<String>,
    publisher: Option<String>,
    journal_levels: Vec<String>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Edition {
    id: Uuid,
    conference_id: Uuid,
    name: String,
    year: i32,
    version: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VenueSearch {
    kind: Option<VenueKind>,
    q: Option<String>,
    #[serde(default)]
    include_journal_summary: bool,
    #[serde(default)]
    include_conference_summary: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateVenue {
    kind: VenueKind,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateVenue {
    name: String,
    version: i64,
    #[serde(default, deserialize_with = "present")]
    abbreviation: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    issn: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    cn: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    publisher: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    journal_levels: Option<Vec<JournalLevel>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateEdition {
    name: String,
    year: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateEdition {
    name: String,
    year: i32,
    version: i64,
}

#[derive(Deserialize)]
struct Version {
    version: i64,
}

fn name(value: &str) -> ApiResult<&str> {
    let value = bounded_text(value)?.trim();
    if value.is_empty() {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

fn journal_text(value: &Option<Option<String>>) -> ApiResult<Option<&str>> {
    let value = value.as_ref().and_then(Option::as_deref);
    let value = value.map(bounded_text).transpose()?.map(str::trim);
    Ok(value.filter(|value| !value.is_empty()))
}

fn year(value: i32) -> ApiResult<i32> {
    if !(1..=9999).contains(&value) {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

fn check_version(expected: i64, current: i64) -> ApiResult<()> {
    if expected != current {
        return Err(ApiError::stale());
    }
    Ok(())
}

fn validate_version(version: i64) -> ApiResult<()> {
    if version < 1 {
        return Err(ApiError::invalid());
    }
    Ok(())
}

fn write_error(error: sqlx::Error) -> ApiError {
    let Some(db) = error.as_database_error() else {
        return error.into();
    };
    match db.constraint() {
        Some("venue_unique_name") => ApiError::conflict("VENUE_NAME_EXISTS", "同类载体名称已存在"),
        Some("conference_edition_unique_name") => {
            ApiError::conflict("EDITION_EXISTS", "该会议届次已存在")
        }
        // PostgreSQL can report a separate restrict_violation for ON DELETE RESTRICT.
        _ if db.is_foreign_key_violation() || db.code().as_deref() == Some("23001") => {
            ApiError::conflict("VENUE_REFERENCED", "仍有届次或论文引用此记录")
        }
        _ => error.into(),
    }
}

async fn list_venues(
    State(app): State<App>,
    headers: HeaderMap,
    Search(search): Search<VenueSearch>,
) -> ApiResult<Json<Vec<VenueListItem>>> {
    let mut tx = app.pool.begin().await?;
    Principal::load(&mut tx, &headers).await?.full()?;
    let venues = sqlx::query_as(
        "SELECT v.id, v.kind, v.name, v.version,
                CASE WHEN $3 AND v.kind = 'journal' THEN ARRAY(
                    SELECT level FROM labtrack.journal_level WHERE journal_id = v.id ORDER BY level
                ) END AS journal_levels,
                CASE WHEN $4 AND v.kind = 'conference' THEN v.conference_level END AS conference_level,
                CASE WHEN $3 AND v.kind = 'journal' THEN coalesce(j.total, 0)
                     WHEN $4 AND v.kind = 'conference' THEN coalesce(c.total, 0)
                END AS accepted_publication_count
         FROM labtrack.venue v
         LEFT JOIN (
             SELECT journal_id, count(*) AS total
             FROM labtrack.publication
             WHERE $3 AND journal_id IS NOT NULL AND status IN ('accepted', 'published')
             GROUP BY journal_id
         ) j ON j.journal_id = v.id
         LEFT JOIN (
             SELECT e.conference_id, count(*) AS total
             FROM labtrack.publication p
             JOIN labtrack.conference_edition e ON e.id = p.edition_id
             WHERE $4 AND p.status IN ('accepted', 'published')
             GROUP BY e.conference_id
         ) c ON c.conference_id = v.id
         WHERE ($1::text IS NULL OR v.kind = $1)
           AND (strpos(lower(v.name), lower($2)) > 0
                OR ($3 AND v.kind = 'journal' AND strpos(lower(v.abbreviation), lower($2)) > 0))
         ORDER BY v.name, v.id",
    )
    .bind(search.kind)
    .bind(bounded_text(search.q.as_deref().unwrap_or(""))?)
    .bind(search.include_journal_summary)
    .bind(search.include_conference_summary)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(venues))
}

async fn get_venue(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<VenueDetail>> {
    let mut tx = app.pool.begin().await?;
    Principal::load(&mut tx, &headers).await?.full()?;
    let VenueDetailRow { venue, journal } = sqlx::query_as(
        "SELECT v.id,v.kind,v.name,v.version,v.abbreviation,v.issn,v.cn,v.publisher,
                ARRAY(SELECT level FROM labtrack.journal_level WHERE journal_id=v.id ORDER BY level) AS journal_levels
         FROM labtrack.venue v WHERE v.id=$1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    let editions = sqlx::query_as(
        "SELECT id,conference_id,name,year,version FROM labtrack.conference_edition
         WHERE conference_id=$1 ORDER BY year,name,id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let journal = (venue.kind == VenueKind::Journal).then_some(journal);
    Ok(Json(VenueDetail {
        venue,
        journal,
        editions,
    }))
}

async fn create_venue(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<CreateVenue>,
) -> ApiResult<(StatusCode, Json<Venue>)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    let venue: Venue = sqlx::query_as(
        "INSERT INTO labtrack.venue (kind,name) VALUES ($1,$2) RETURNING id,kind,name,version",
    )
    .bind(input.kind)
    .bind(name(&input.name)?)
    .fetch_one(&mut *tx)
    .await
    .map_err(write_error)?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "create_venue",
        Some(venue.id),
        "success",
        json!({"kind": venue.kind, "version": venue.version}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(venue)))
}

async fn lock_venue(db: &mut PgConnection, id: Uuid, version: i64) -> ApiResult<VenueKind> {
    validate_version(version)?;
    let (current, kind) =
        sqlx::query_as("SELECT version,kind FROM labtrack.venue WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(db)
            .await?
            .ok_or_else(ApiError::missing)?;
    check_version(version, current)?;
    Ok(kind)
}

async fn update_venue(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<UpdateVenue>,
) -> ApiResult<Json<Venue>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    let name = name(&input.name)?;
    let kind = lock_venue(&mut tx, id, input.version).await?;
    if kind == VenueKind::Conference
        && (input.abbreviation.is_some()
            || input.issn.is_some()
            || input.cn.is_some()
            || input.publisher.is_some()
            || input.journal_levels.is_some())
    {
        return Err(ApiError::invalid());
    }
    if let Some(levels) = &input.journal_levels
        && levels.iter().collect::<HashSet<_>>().len() != levels.len()
    {
        return Err(ApiError::invalid());
    }
    let venue: Venue = sqlx::query_as(
        "UPDATE labtrack.venue SET name=$1, version=version+1,
            abbreviation=CASE WHEN $3 THEN $4 ELSE abbreviation END,
            issn=CASE WHEN $5 THEN $6 ELSE issn END,
            cn=CASE WHEN $7 THEN $8 ELSE cn END,
            publisher=CASE WHEN $9 THEN $10 ELSE publisher END
         WHERE id=$2 RETURNING id,kind,name,version",
    )
    .bind(name)
    .bind(id)
    .bind(input.abbreviation.is_some())
    .bind(journal_text(&input.abbreviation)?)
    .bind(input.issn.is_some())
    .bind(journal_text(&input.issn)?)
    .bind(input.cn.is_some())
    .bind(journal_text(&input.cn)?)
    .bind(input.publisher.is_some())
    .bind(journal_text(&input.publisher)?)
    .fetch_one(&mut *tx)
    .await
    .map_err(write_error)?;
    if let Some(levels) = &input.journal_levels {
        sqlx::query("DELETE FROM labtrack.journal_level WHERE journal_id=$1 AND NOT (level=ANY($2::text[]))")
            .bind(id)
            .bind(levels)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO labtrack.journal_level (journal_id,level)
             SELECT $1,level FROM unnest($2::text[]) AS level
             ON CONFLICT (journal_id,level) DO NOTHING",
        )
        .bind(id)
        .bind(levels)
        .execute(&mut *tx)
        .await?;
    }
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "update_venue",
        Some(id),
        "success",
        json!({"version": venue.version}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(venue))
}

async fn delete_venue(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Search(input): Search<Version>,
) -> ApiResult<StatusCode> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    lock_venue(&mut tx, id, input.version).await?;
    sqlx::query("DELETE FROM labtrack.venue WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(write_error)?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "delete_venue",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn create_edition(
    State(app): State<App>,
    headers: HeaderMap,
    Params(conference_id): Params<Uuid>,
    Body(input): Body<CreateEdition>,
) -> ApiResult<(StatusCode, Json<Edition>)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    let kind: VenueKind =
        sqlx::query_scalar("SELECT kind FROM labtrack.venue WHERE id=$1 FOR KEY SHARE")
            .bind(conference_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
    if kind != VenueKind::Conference {
        return Err(ApiError::invalid());
    }
    let edition: Edition = sqlx::query_as(
        "INSERT INTO labtrack.conference_edition (conference_id,name,year) VALUES ($1,$2,$3)
         RETURNING id,conference_id,name,year,version",
    )
    .bind(conference_id)
    .bind(name(&input.name)?)
    .bind(year(input.year)?)
    .fetch_one(&mut *tx)
    .await
    .map_err(write_error)?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "create_conference_edition",
        Some(edition.id),
        "success",
        json!({"conferenceId": conference_id, "version": edition.version}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(edition)))
}

async fn lock_edition(
    db: &mut PgConnection,
    conference_id: Uuid,
    id: Uuid,
    version: i64,
) -> ApiResult<()> {
    validate_version(version)?;
    let current = sqlx::query_scalar(
        "SELECT version FROM labtrack.conference_edition WHERE conference_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(conference_id)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)?;
    check_version(version, current)
}

async fn update_edition(
    State(app): State<App>,
    headers: HeaderMap,
    Params((conference_id, id)): Params<(Uuid, Uuid)>,
    Body(input): Body<UpdateEdition>,
) -> ApiResult<Json<Edition>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    let name = name(&input.name)?;
    let year = year(input.year)?;
    lock_edition(&mut tx, conference_id, id, input.version).await?;
    let edition: Edition = sqlx::query_as(
        "UPDATE labtrack.conference_edition SET name=$1,year=$2,version=version+1 WHERE id=$3
         RETURNING id,conference_id,name,year,version",
    )
    .bind(name)
    .bind(year)
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(write_error)?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "update_conference_edition",
        Some(id),
        "success",
        json!({"conferenceId": conference_id, "version": edition.version}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(edition))
}

async fn delete_edition(
    State(app): State<App>,
    headers: HeaderMap,
    Params((conference_id, id)): Params<(Uuid, Uuid)>,
    Search(input): Search<Version>,
) -> ApiResult<StatusCode> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    lock_edition(&mut tx, conference_id, id, input.version).await?;
    sqlx::query("DELETE FROM labtrack.conference_edition WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(write_error)?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "delete_conference_edition",
        Some(id),
        "success",
        json!({"conferenceId": conference_id}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
