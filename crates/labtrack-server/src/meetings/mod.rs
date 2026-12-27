pub(crate) mod blocks;
mod decisions;
mod files;
mod recap;
mod review;

pub use files::register as register_files;
pub(crate) use review::{EFFECTIVE_PRESENTATION, can_view_score};

use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    identity::{App, Principal, protected},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{delete, get, patch, post, put},
};
use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction, types::Json as DbJson};
use std::collections::HashSet;
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    let routes = Router::new()
        .route("/meetings", get(list_meetings).post(create_meeting))
        .route(
            "/meetings/{meetingId}",
            get(get_meeting)
                .patch(update_meeting)
                .delete(delete_meeting),
        )
        .route("/meetings/{meetingId}/minutes", put(save_meeting_minutes))
        .route("/meetings/{meetingId}/attendees", put(set_attendees))
        .route(
            "/meetings/{meetingId}/presentations",
            post(add_presentation),
        )
        .route(
            "/meetings/{meetingId}/presentations/{presentationId}",
            delete(delete_presentation),
        )
        .route(
            "/meetings/{meetingId}/presentations/{presentationId}/move",
            post(move_presentation),
        )
        .route("/presentations/{presentationId}", get(get_presentation))
        .route(
            "/presentations/{presentationId}/body",
            put(save_presentation_body),
        )
        .route(
            "/presentations/{presentationId}/qa",
            post(add_presentation_qa),
        )
        .route(
            "/presentations/{presentationId}/qa/{qaId}",
            patch(update_presentation_qa).delete(delete_presentation_qa),
        )
        .route(
            "/presentations/{presentationId}/score",
            put(review::update_score),
        )
        .route(
            "/presentations/{presentationId}/advisor-notes",
            get(review::list_advisor_notes),
        )
        .route(
            "/presentations/{presentationId}/advisor-notes/me",
            put(review::save_my_advisor_note).delete(review::clear_my_advisor_note),
        )
        .route("/meeting-stats", get(review::get_meeting_stats))
        .merge(recap::routes())
        .merge(decisions::routes())
        .with_state(app.clone());
    protected(routes, app)
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct MeetingSummary {
    id: Uuid,
    version: i64,
    held_date: String,
    held_at: Option<DateTime<Utc>>,
    title: String,
    attendee_count: i64,
    presentation_count: i64,
    presenter_ids: Vec<Uuid>,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct MeetingAttendee {
    person_id: Uuid,
    name: String,
    kind: String,
    has_presentation: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentationScore {
    value: i16,
    version: i64,
    updated_by_name: Option<String>,
    updated_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct PresentationRow {
    id: Uuid,
    version: i64,
    presenter_id: Uuid,
    presenter_name: String,
    kind: String,
    position: i32,
    has_effective_body: bool,
    slide_count: i64,
    qa_count: i64,
    has_decisions: bool,
    score: i16,
    score_version: i64,
    score_updated_by: Option<Uuid>,
    score_updated_by_name: Option<String>,
    score_updated_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PresentationItem {
    id: Uuid,
    version: i64,
    presenter_id: Uuid,
    presenter_name: String,
    kind: String,
    position: i32,
    has_effective_body: bool,
    slide_count: i64,
    has_effective_material: bool,
    qa_count: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    score: Option<PresentationScore>,
    actions: Vec<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MeetingDetail {
    id: Uuid,
    version: i64,
    held_date: String,
    held_at: Option<DateTime<Utc>>,
    location: Option<String>,
    title: String,
    minutes_version: i64,
    minutes_blocks: Value,
    minutes_updated_by_name: Option<String>,
    minutes_updated_at: Option<DateTime<Utc>>,
    attendees: Vec<MeetingAttendee>,
    presentations: Vec<PresentationItem>,
    actions: Vec<&'static str>,
}

#[derive(sqlx::FromRow)]
struct MeetingHeader {
    id: Uuid,
    version: i64,
    held_date: String,
    held_at: Option<DateTime<Utc>>,
    location: Option<String>,
    title: String,
    minutes_version: i64,
    minutes_blocks: DbJson<Value>,
    has_effective_minutes: bool,
    minutes_updated_by_name: Option<String>,
    minutes_updated_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct PresentationSlide {
    id: Uuid,
    filename: String,
    media_type: String,
    byte_length: i64,
    sha256: String,
    uploader_id: Uuid,
    uploader_person_id: Uuid,
    uploader_name: String,
    uploaded_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct PresentationQa {
    id: Uuid,
    question: String,
    answer: Option<String>,
    created_by_person_id: Option<Uuid>,
    created_by_name: Option<String>,
    created_at: Option<DateTime<Utc>>,
    updated_by_person_id: Option<Uuid>,
    updated_by_name: Option<String>,
    updated_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct PresentationDetailRow {
    id: Uuid,
    version: i64,
    meeting_id: Uuid,
    meeting_title: String,
    meeting_held_date: String,
    presenter_id: Uuid,
    presenter_name: String,
    kind: String,
    position: i32,
    body_blocks: DbJson<Value>,
    has_effective_body: bool,
    has_decisions: bool,
    score: i16,
    score_version: i64,
    score_updated_by: Option<Uuid>,
    score_updated_by_name: Option<String>,
    score_updated_at: Option<DateTime<Utc>>,
    material_updated_by_person_id: Option<Uuid>,
    material_updated_by_name: Option<String>,
    material_updated_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentationDetail {
    id: Uuid,
    version: i64,
    meeting_id: Uuid,
    meeting_title: String,
    meeting_held_date: String,
    presenter_id: Uuid,
    presenter_name: String,
    kind: String,
    position: i32,
    body_blocks: Value,
    has_effective_body: bool,
    has_effective_material: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    score: Option<PresentationScore>,
    slides: Vec<PresentationSlide>,
    qa_items: Vec<PresentationQa>,
    material_updated_by_person_id: Option<Uuid>,
    material_updated_by_name: Option<String>,
    material_updated_at: Option<DateTime<Utc>>,
    actions: Vec<&'static str>,
}

pub(crate) fn parse_date(raw: &str) -> ApiResult<NaiveDate> {
    if raw.len() != 10 {
        return Err(ApiError::invalid());
    }
    NaiveDate::parse_from_str(raw, "%Y-%m-%d").map_err(|_| ApiError::invalid())
}

fn parse_held_time(raw: &str) -> ApiResult<NaiveTime> {
    let time = NaiveTime::parse_from_str(raw, "%H:%M").map_err(|_| ApiError::invalid())?;
    if time.format("%H:%M").to_string() != raw {
        return Err(ApiError::invalid());
    }
    Ok(time)
}

fn trim_non_empty(raw: &str) -> ApiResult<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        Err(ApiError::invalid())
    } else {
        Ok(trimmed)
    }
}

fn parse_presentation_kind(raw: &str) -> ApiResult<&str> {
    match raw {
        "work" | "literature" => Ok(raw),
        _ => Err(ApiError::invalid()),
    }
}

fn validate_unique_ids(ids: &[Uuid]) -> ApiResult<()> {
    if ids.is_empty() {
        return Err(ApiError::invalid());
    }
    let mut seen = HashSet::with_capacity(ids.len());
    for id in ids {
        if !seen.insert(*id) {
            return Err(ApiError::invalid());
        }
    }
    Ok(())
}

async fn validate_in_group_attendees(db: &mut PgConnection, ids: &[Uuid]) -> ApiResult<()> {
    validate_unique_ids(ids)?;
    let valid_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM labtrack.person WHERE id = ANY($1) AND in_group AND kind <> 'external'",
    )
    .bind(ids)
    .fetch_one(db)
    .await?;
    if valid_count != ids.len() as i64 {
        return Err(ApiError::invalid());
    }
    Ok(())
}

fn can_edit_presentation_material(p: &Principal, presenter_id: Uuid) -> bool {
    p.advisor_or_admin().is_ok() || (p.access() == "full" && p.effective.person_id == presenter_id)
}

async fn load_detail(
    db: &mut PgConnection,
    p: &Principal,
    meeting_id: Uuid,
) -> ApiResult<MeetingDetail> {
    let header: MeetingHeader = sqlx::query_as(
        "SELECT m.id, m.version, to_char(m.held_date, 'YYYY-MM-DD') AS held_date, m.title,
                m.held_at, m.location,
                m.minutes_version, m.minutes_blocks, m.has_effective_minutes,
                up.name AS minutes_updated_by_name, m.minutes_updated_at
         FROM labtrack.meeting m
         LEFT JOIN labtrack.account ua ON ua.id = m.minutes_updated_by
         LEFT JOIN labtrack.person up ON up.id = ua.person_id
         WHERE m.id = $1",
    )
    .bind(meeting_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;

    let attendees: Vec<MeetingAttendee> = sqlx::query_as(
        "SELECT a.person_id, p.name, p.kind,
                EXISTS(SELECT 1 FROM labtrack.presentation pr WHERE pr.meeting_id = a.meeting_id AND pr.presenter_id = a.person_id) AS has_presentation
         FROM labtrack.meeting_attendee a
         JOIN labtrack.person p ON p.id = a.person_id
         WHERE a.meeting_id = $1
         ORDER BY p.name, a.person_id",
    )
    .bind(meeting_id)
    .fetch_all(&mut *db)
    .await?;

    let rows: Vec<PresentationRow> = sqlx::query_as(
        "SELECT pr.id, pr.version, pr.presenter_id, p.name AS presenter_name, pr.kind, pr.position,
                pr.has_effective_body,
                (SELECT COUNT(*) FROM labtrack.presentation_file pf WHERE pf.presentation_id = pr.id AND pf.purpose = 'slides') AS slide_count,
                (SELECT COUNT(*) FROM labtrack.presentation_qa qa WHERE qa.presentation_id = pr.id) AS qa_count,
                EXISTS(SELECT 1 FROM labtrack.meeting_decision d WHERE d.presentation_id = pr.id) AS has_decisions,
                pr.score, pr.score_version, pr.score_updated_by,
                sp.name AS score_updated_by_name, pr.score_updated_at
         FROM labtrack.presentation pr
         JOIN labtrack.person p ON p.id = pr.presenter_id
         LEFT JOIN labtrack.account sa ON sa.id = pr.score_updated_by
         LEFT JOIN labtrack.person sp ON sp.id = sa.person_id
         WHERE pr.meeting_id = $1
         ORDER BY pr.position ASC, pr.id ASC",
    )
    .bind(meeting_id)
    .fetch_all(&mut *db)
    .await?;

    let can_manage = p.advisor_or_admin().is_ok();
    let meeting_deletable = !header.has_effective_minutes
        && rows.iter().all(|row| {
            !row.has_effective_body
                && row.slide_count == 0
                && row.score_updated_by.is_none()
                && !row.has_decisions
        });

    let presentations = rows
        .into_iter()
        .map(|row| {
            let has_effective_material = row.has_effective_body || row.slide_count > 0;
            let mut actions = Vec::new();
            if can_edit_presentation_material(p, row.presenter_id) {
                actions.push("edit_material");
            }
            if can_manage {
                actions.push("edit_score");
                actions.push("reorder_presentation");
                if !has_effective_material && row.score_updated_by.is_none() && !row.has_decisions {
                    actions.push("delete_presentation");
                }
            }
            let score = review::can_view_score(p, row.presenter_id).then_some(PresentationScore {
                value: row.score,
                version: row.score_version,
                updated_by_name: row.score_updated_by_name,
                updated_at: row.score_updated_at,
            });
            PresentationItem {
                id: row.id,
                version: row.version,
                presenter_id: row.presenter_id,
                presenter_name: row.presenter_name,
                kind: row.kind,
                position: row.position,
                has_effective_body: row.has_effective_body,
                slide_count: row.slide_count,
                has_effective_material,
                qa_count: row.qa_count,
                score,
                actions,
            }
        })
        .collect();

    let mut actions = Vec::new();
    if can_manage {
        actions.push("manage_meeting");
        if meeting_deletable {
            actions.push("delete_meeting");
        }
    }

    Ok(MeetingDetail {
        id: header.id,
        version: header.version,
        held_date: header.held_date,
        held_at: header.held_at,
        location: header.location,
        title: header.title,
        minutes_version: header.minutes_version,
        minutes_blocks: header.minutes_blocks.0,
        minutes_updated_by_name: header.minutes_updated_by_name,
        minutes_updated_at: header.minutes_updated_at,
        attendees,
        presentations,
        actions,
    })
}

pub(crate) async fn load_presentation_detail(
    db: &mut PgConnection,
    p: &Principal,
    presentation_id: Uuid,
) -> ApiResult<PresentationDetail> {
    let row: PresentationDetailRow = sqlx::query_as(
        "SELECT pr.id, pr.version, pr.meeting_id, m.title AS meeting_title,
                to_char(m.held_date, 'YYYY-MM-DD') AS meeting_held_date,
                pr.presenter_id, pres.name AS presenter_name, pr.kind, pr.position,
                pr.body_blocks, pr.has_effective_body,
                EXISTS(SELECT 1 FROM labtrack.meeting_decision d WHERE d.presentation_id = pr.id) AS has_decisions,
                pr.score, pr.score_version, pr.score_updated_by,
                sp.name AS score_updated_by_name, pr.score_updated_at,
                mp.id AS material_updated_by_person_id,
                mp.name AS material_updated_by_name, pr.material_updated_at
         FROM labtrack.presentation pr
         JOIN labtrack.meeting m ON m.id = pr.meeting_id
         JOIN labtrack.person pres ON pres.id = pr.presenter_id
         LEFT JOIN labtrack.account sa ON sa.id = pr.score_updated_by
         LEFT JOIN labtrack.person sp ON sp.id = sa.person_id
         LEFT JOIN labtrack.account ma ON ma.id = pr.material_updated_by
         LEFT JOIN labtrack.person mp ON mp.id = ma.person_id
         WHERE pr.id = $1",
    )
    .bind(presentation_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;

    let slides: Vec<PresentationSlide> = sqlx::query_as(
        "SELECT f.id, f.filename, f.media_type, f.byte_length, f.sha256,
                f.uploader_id, up.id AS uploader_person_id,
                up.name AS uploader_name, pf.attached_at AS uploaded_at
         FROM labtrack.presentation_file pf
         JOIN labtrack.file f ON f.id = pf.file_id
         JOIN labtrack.account ua ON ua.id = f.uploader_id
         JOIN labtrack.person up ON up.id = ua.person_id
         WHERE pf.presentation_id = $1 AND pf.purpose = 'slides'
         ORDER BY pf.attached_at ASC, f.id ASC",
    )
    .bind(presentation_id)
    .fetch_all(&mut *db)
    .await?;

    let qa_items: Vec<PresentationQa> = sqlx::query_as(
        "SELECT q.id, q.question, q.answer,
                cp.id AS created_by_person_id, cp.name AS created_by_name, q.created_at,
                up.id AS updated_by_person_id, up.name AS updated_by_name, q.updated_at
         FROM labtrack.presentation_qa q
         LEFT JOIN labtrack.account ca ON ca.id = q.created_by
         LEFT JOIN labtrack.person cp ON cp.id = ca.person_id
         LEFT JOIN labtrack.account ua ON ua.id = q.updated_by
         LEFT JOIN labtrack.person up ON up.id = ua.person_id
         WHERE q.presentation_id = $1
         ORDER BY q.created_at ASC NULLS FIRST, q.id ASC",
    )
    .bind(presentation_id)
    .fetch_all(&mut *db)
    .await?;

    let has_effective_material = row.has_effective_body || !slides.is_empty();
    let mut actions = Vec::new();
    if can_edit_presentation_material(p, row.presenter_id) {
        actions.push("edit_material");
    }
    if p.advisor_or_admin().is_ok() {
        actions.push("edit_score");
    }
    if review::is_in_group_advisor(p) {
        actions.push("view_advisor_notes");
    }
    if p.advisor_or_admin().is_ok()
        && !has_effective_material
        && row.score_updated_by.is_none()
        && !row.has_decisions
    {
        actions.push("delete_presentation");
    }

    let score = review::can_view_score(p, row.presenter_id).then_some(PresentationScore {
        value: row.score,
        version: row.score_version,
        updated_by_name: row.score_updated_by_name,
        updated_at: row.score_updated_at,
    });

    Ok(PresentationDetail {
        id: row.id,
        version: row.version,
        meeting_id: row.meeting_id,
        meeting_title: row.meeting_title,
        meeting_held_date: row.meeting_held_date,
        presenter_id: row.presenter_id,
        presenter_name: row.presenter_name,
        kind: row.kind,
        position: row.position,
        body_blocks: row.body_blocks.0,
        has_effective_body: row.has_effective_body,
        has_effective_material,
        score,
        slides,
        qa_items,
        material_updated_by_person_id: row.material_updated_by_person_id,
        material_updated_by_name: row.material_updated_by_name,
        material_updated_at: row.material_updated_at,
        actions,
    })
}

async fn lock_meeting(tx: &mut Transaction<'_, Postgres>, meeting_id: Uuid) -> ApiResult<i64> {
    sqlx::query_scalar("SELECT version FROM labtrack.meeting WHERE id = $1 FOR UPDATE")
        .bind(meeting_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(ApiError::missing)
}

// Presentation writers share the parent lock. Agenda changes and deletes take it exclusively.
async fn lock_presentation_meeting(
    db: &mut PgConnection,
    presentation_id: Uuid,
) -> ApiResult<Uuid> {
    sqlx::query_scalar(
        "SELECT m.id FROM labtrack.meeting m
         JOIN labtrack.presentation pr ON pr.meeting_id = m.id
         WHERE pr.id = $1 FOR SHARE OF m",
    )
    .bind(presentation_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)
}

async fn list_meetings(
    State(app): State<App>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<MeetingSummary>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    let rows: Vec<MeetingSummary> = sqlx::query_as(
        "SELECT m.id, m.version, to_char(m.held_date, 'YYYY-MM-DD') AS held_date, m.held_at, m.title,
                (SELECT COUNT(*) FROM labtrack.meeting_attendee a WHERE a.meeting_id = m.id) AS attendee_count,
                agenda.presentation_count, agenda.presenter_ids
         FROM labtrack.meeting m
         CROSS JOIN LATERAL (
             SELECT COUNT(*) AS presentation_count,
                    COALESCE(array_agg(pr.presenter_id ORDER BY pr.position), '{}'::uuid[]) AS presenter_ids
             FROM labtrack.presentation pr
             WHERE pr.meeting_id = m.id
         ) agenda
         ORDER BY m.held_date DESC, m.created_at DESC, m.id DESC",
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateMeeting {
    held_date: String,
    held_time: Option<String>,
    title: String,
    attendee_ids: Vec<Uuid>,
}

async fn create_meeting(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<CreateMeeting>,
) -> ApiResult<(StatusCode, Json<MeetingDetail>)> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;

    let held_date = parse_date(&input.held_date)?;
    let held_time = input
        .held_time
        .as_deref()
        .map(parse_held_time)
        .transpose()?;
    let title = trim_non_empty(&input.title)?;
    validate_in_group_attendees(&mut tx, &input.attendee_ids).await?;

    let meeting_id: Uuid = sqlx::query_scalar(
        "INSERT INTO labtrack.meeting (held_date, title, created_by, held_at)
         VALUES ($1, $2, $3, ($1::date + $4::time) AT TIME ZONE 'Asia/Shanghai') RETURNING id",
    )
    .bind(held_date)
    .bind(title)
    .bind(p.effective.account_id)
    .bind(held_time)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO labtrack.meeting_attendee (meeting_id, person_id)
         SELECT $1, unnest($2::uuid[])",
    )
    .bind(meeting_id)
    .bind(&input.attendee_ids)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "create_meeting",
        Some(meeting_id),
        "success",
        json!({"heldDate": input.held_date, "heldTime": input.held_time, "attendeeCount": input.attendee_ids.len()}),
    )
    .await?;

    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

async fn get_meeting(
    State(app): State<App>,
    headers: HeaderMap,
    Params(meeting_id): Params<Uuid>,
) -> ApiResult<Json<MeetingDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateMeeting {
    version: i64,
    #[serde(default, deserialize_with = "present")]
    held_date: Option<String>,
    #[serde(default, deserialize_with = "present")]
    held_time: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    title: Option<String>,
}

fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

async fn update_meeting(
    State(app): State<App>,
    headers: HeaderMap,
    Params(meeting_id): Params<Uuid>,
    Body(input): Body<UpdateMeeting>,
) -> ApiResult<Json<MeetingDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    if input.version < 1
        || (input.held_date.is_none() && input.held_time.is_none() && input.title.is_none())
    {
        return Err(ApiError::invalid());
    }
    let current = lock_meeting(&mut tx, meeting_id).await?;
    if current != input.version {
        return Err(ApiError::stale());
    }
    let held_date = input.held_date.as_deref().map(parse_date).transpose()?;
    let held_time = input
        .held_time
        .as_ref()
        .and_then(|time| time.as_deref())
        .map(parse_held_time)
        .transpose()?;
    let title = input.title.as_deref().map(trim_non_empty).transpose()?;
    sqlx::query(
        "UPDATE labtrack.meeting
         SET held_date = COALESCE($1, held_date),
             held_at = CASE
                 WHEN $4 THEN (COALESCE($1, held_date) + $5::time) AT TIME ZONE 'Asia/Shanghai'
                 WHEN $1 IS NOT NULL AND $1 <> held_date AND held_at IS NOT NULL
                     THEN ($1::date + (held_at AT TIME ZONE 'Asia/Shanghai')::time) AT TIME ZONE 'Asia/Shanghai'
                 ELSE held_at END,
             title = COALESCE($2, title),
             version = version + 1,
             updated_at = clock_timestamp()
         WHERE id = $3",
    )
    .bind(held_date)
    .bind(title)
    .bind(meeting_id)
    .bind(input.held_time.is_some())
    .bind(held_time)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "update_meeting",
        Some(meeting_id),
        "success",
        json!({"version": current + 1}),
    )
    .await?;

    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SaveMinutes {
    minutes_version: i64,
    blocks: Value,
}

async fn save_meeting_minutes(
    State(app): State<App>,
    headers: HeaderMap,
    Params(meeting_id): Params<Uuid>,
    Body(input): Body<SaveMinutes>,
) -> ApiResult<Json<MeetingDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    if input.minutes_version < 1 {
        return Err(ApiError::invalid());
    }
    let inspection = blocks::inspect_document(&input.blocks)?;

    let current_minutes_version: i64 =
        sqlx::query_scalar("SELECT minutes_version FROM labtrack.meeting WHERE id = $1 FOR UPDATE")
            .bind(meeting_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
    if current_minutes_version != input.minutes_version {
        return Err(ApiError::stale());
    }

    let owned_files: HashSet<Uuid> = sqlx::query_scalar(
        "SELECT file_id FROM labtrack.meeting_file WHERE meeting_id = $1 AND purpose = 'media'",
    )
    .bind(meeting_id)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    if !inspection.referenced_files.is_subset(&owned_files) {
        return Err(ApiError::invalid());
    }
    let effective = inspection.is_effective(&owned_files);

    sqlx::query(
        "UPDATE labtrack.meeting
         SET minutes_blocks = $1,
             has_effective_minutes = $2,
             minutes_version = minutes_version + 1,
             minutes_updated_by = $3,
             minutes_updated_at = clock_timestamp(),
             updated_at = clock_timestamp()
         WHERE id = $4",
    )
    .bind(DbJson(&input.blocks))
    .bind(effective)
    .bind(p.effective.account_id)
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "save_meeting_minutes",
        Some(meeting_id),
        "success",
        json!({"minutesVersion": current_minutes_version + 1, "hasEffectiveMinutes": effective}),
    )
    .await?;

    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VersionQuery {
    version: i64,
}

async fn delete_meeting(
    State(app): State<App>,
    headers: HeaderMap,
    Params(meeting_id): Params<Uuid>,
    Search(query): Search<VersionQuery>,
) -> ApiResult<StatusCode> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    if query.version < 1 {
        return Err(ApiError::invalid());
    }
    let row: Option<(i64, bool)> = sqlx::query_as(
        "SELECT version, has_effective_minutes FROM labtrack.meeting WHERE id = $1 FOR UPDATE",
    )
    .bind(meeting_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((current, has_effective_minutes)) = row else {
        return Err(ApiError::missing());
    };
    if current != query.version {
        return Err(ApiError::stale());
    }
    // Use a fresh snapshot for the guards after waiting on any presentation rows.
    sqlx::query(
        "SELECT id FROM labtrack.presentation WHERE meeting_id = $1 ORDER BY id FOR UPDATE",
    )
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;
    let has_locked_presentation: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM labtrack.presentation pr
            WHERE pr.meeting_id = $1 AND (
                pr.score_updated_by IS NOT NULL
                OR pr.has_effective_body
                OR EXISTS(SELECT 1 FROM labtrack.presentation_file pf WHERE pf.presentation_id = pr.id AND pf.purpose = 'slides')
                OR EXISTS(SELECT 1 FROM labtrack.meeting_decision d WHERE d.presentation_id = pr.id)
            )
         )",
    )
    .bind(meeting_id)
    .fetch_one(&mut *tx)
    .await?;
    if has_effective_minutes || has_locked_presentation {
        return Err(ApiError::conflict(
            "MEETING_NOT_EMPTY",
            "组会已有保存记录，不可删除",
        ));
    }

    sqlx::query("DELETE FROM labtrack.meeting WHERE id = $1")
        .bind(meeting_id)
        .execute(&mut *tx)
        .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "delete_meeting",
        Some(meeting_id),
        "success",
        json!({"version": current}),
    )
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetAttendees {
    version: i64,
    attendee_ids: Vec<Uuid>,
}

async fn set_attendees(
    State(app): State<App>,
    headers: HeaderMap,
    Params(meeting_id): Params<Uuid>,
    Body(input): Body<SetAttendees>,
) -> ApiResult<Json<MeetingDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let current = lock_meeting(&mut tx, meeting_id).await?;
    if current != input.version {
        return Err(ApiError::stale());
    }
    validate_in_group_attendees(&mut tx, &input.attendee_ids).await?;

    let missing_presenter: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM labtrack.presentation
            WHERE meeting_id = $1 AND NOT (presenter_id = ANY($2))
         )",
    )
    .bind(meeting_id)
    .bind(&input.attendee_ids)
    .fetch_one(&mut *tx)
    .await?;
    if missing_presenter {
        return Err(ApiError::conflict(
            "PRESENTER_ATTENDEE_REQUIRED",
            "汇报人在汇报期间不可移出参会名册",
        ));
    }

    sqlx::query(
        "DELETE FROM labtrack.meeting_attendee WHERE meeting_id = $1 AND NOT (person_id = ANY($2))",
    )
    .bind(meeting_id)
    .bind(&input.attendee_ids)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO labtrack.meeting_attendee (meeting_id, person_id)
         SELECT $1, unnest($2::uuid[])
         ON CONFLICT (meeting_id, person_id) DO NOTHING",
    )
    .bind(meeting_id)
    .bind(&input.attendee_ids)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE labtrack.meeting SET version = version + 1, updated_at = clock_timestamp() WHERE id = $1",
    )
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "set_meeting_attendees",
        Some(meeting_id),
        "success",
        json!({"attendeeCount": input.attendee_ids.len()}),
    )
    .await?;

    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddPresentation {
    presenter_id: Uuid,
    kind: String,
}

async fn add_presentation(
    State(app): State<App>,
    headers: HeaderMap,
    Params(meeting_id): Params<Uuid>,
    Body(input): Body<AddPresentation>,
) -> ApiResult<(StatusCode, Json<MeetingDetail>)> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    let kind = parse_presentation_kind(&input.kind)?;
    let _ = lock_meeting(&mut tx, meeting_id).await?;

    let eligible: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM labtrack.person pe
            JOIN labtrack.account a ON a.person_id = pe.id
            WHERE pe.id = $1 AND pe.in_group AND pe.kind = 'student' AND a.enabled
         )",
    )
    .bind(input.presenter_id)
    .fetch_one(&mut *tx)
    .await?;
    if !eligible {
        return Err(ApiError::conflict(
            "PRESENTER_INELIGIBLE",
            "仅可安排在组在读且已开户的学生汇报",
        ));
    }

    let duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM labtrack.presentation WHERE meeting_id = $1 AND presenter_id = $2)",
    )
    .bind(meeting_id)
    .bind(input.presenter_id)
    .fetch_one(&mut *tx)
    .await?;
    if duplicate {
        return Err(ApiError::conflict(
            "DUPLICATE_PRESENTER",
            "该学生已安排在本场组会中",
        ));
    }

    let next_pos: i32 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(position), 0) + 1 FROM labtrack.presentation WHERE meeting_id = $1",
    )
    .bind(meeting_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO labtrack.meeting_attendee (meeting_id, person_id)
         VALUES ($1, $2) ON CONFLICT (meeting_id, person_id) DO NOTHING",
    )
    .bind(meeting_id)
    .bind(input.presenter_id)
    .execute(&mut *tx)
    .await?;

    let presentation_id: Uuid = sqlx::query_scalar(
        "INSERT INTO labtrack.presentation (meeting_id, presenter_id, kind, position, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(meeting_id)
    .bind(input.presenter_id)
    .bind(kind)
    .bind(next_pos)
    .bind(p.effective.account_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE labtrack.meeting SET version = version + 1, updated_at = clock_timestamp() WHERE id = $1",
    )
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "add_presentation",
        Some(presentation_id),
        "success",
        json!({"meetingId": meeting_id, "presenterId": input.presenter_id, "kind": kind, "position": next_pos}),
    )
    .await?;

    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MovePresentation {
    direction: String,
}

async fn move_presentation(
    State(app): State<App>,
    headers: HeaderMap,
    Params((meeting_id, presentation_id)): Params<(Uuid, Uuid)>,
    Body(input): Body<MovePresentation>,
) -> ApiResult<Json<MeetingDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    let delta: isize = match input.direction.as_str() {
        "up" => -1,
        "down" => 1,
        _ => return Err(ApiError::invalid()),
    };
    let _ = lock_meeting(&mut tx, meeting_id).await?;

    let items: Vec<(Uuid, i32)> = sqlx::query_as(
        "SELECT id, position FROM labtrack.presentation WHERE meeting_id = $1 ORDER BY position ASC, id ASC",
    )
    .bind(meeting_id)
    .fetch_all(&mut *tx)
    .await?;

    let index = items
        .iter()
        .position(|(id, _)| *id == presentation_id)
        .ok_or_else(ApiError::missing)?;
    let target = index as isize + delta;
    if target >= 0 && (target as usize) < items.len() {
        let (curr_id, curr_pos) = items[index];
        let (other_id, other_pos) = items[target as usize];
        sqlx::query("SET CONSTRAINTS labtrack.presentation_meeting_position_unique DEFERRED")
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE labtrack.presentation SET position = $1 WHERE id = $2")
            .bind(other_pos)
            .bind(curr_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE labtrack.presentation SET position = $1 WHERE id = $2")
            .bind(curr_pos)
            .bind(other_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "UPDATE labtrack.meeting SET version = version + 1, updated_at = clock_timestamp() WHERE id = $1",
        )
        .bind(meeting_id)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            Some(p.actors()),
            "reorder_presentation",
            Some(presentation_id),
            "success",
            json!({"meetingId": meeting_id, "direction": input.direction, "from": curr_pos, "to": other_pos}),
        )
        .await?;
    }

    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

async fn delete_presentation(
    State(app): State<App>,
    headers: HeaderMap,
    Params((meeting_id, presentation_id)): Params<(Uuid, Uuid)>,
) -> ApiResult<Json<MeetingDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    let _ = lock_meeting(&mut tx, meeting_id).await?;

    sqlx::query(
        "SELECT id FROM labtrack.presentation WHERE id = $1 AND meeting_id = $2 FOR UPDATE",
    )
    .bind(presentation_id)
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;

    let row: Option<(Option<Uuid>, bool, bool, i64)> = sqlx::query_as(
        "SELECT score_updated_by, has_effective_body,
                EXISTS(SELECT 1 FROM labtrack.meeting_decision d WHERE d.presentation_id = pr.id),
                (SELECT COUNT(*) FROM labtrack.presentation_file pf WHERE pf.presentation_id = pr.id AND pf.purpose = 'slides')
         FROM labtrack.presentation pr
         WHERE pr.id = $1 AND pr.meeting_id = $2",
    )
    .bind(presentation_id)
    .bind(meeting_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((score_updated_by, has_effective_body, has_decisions, slide_count)) = row else {
        return Err(ApiError::missing());
    };
    if score_updated_by.is_some() || has_effective_body || slide_count > 0 || has_decisions {
        return Err(ApiError::conflict(
            "PRESENTATION_NOT_EMPTY",
            "汇报已有保存记录，不可删除",
        ));
    }

    sqlx::query("DELETE FROM labtrack.presentation WHERE id = $1 AND meeting_id = $2")
        .bind(presentation_id)
        .bind(meeting_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query("SET CONSTRAINTS labtrack.presentation_meeting_position_unique DEFERRED")
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "WITH ordered AS (
            SELECT id, ROW_NUMBER() OVER (ORDER BY position ASC, id ASC)::integer AS new_pos
            FROM labtrack.presentation
            WHERE meeting_id = $1
         )
         UPDATE labtrack.presentation pr
         SET position = ordered.new_pos
         FROM ordered
         WHERE pr.id = ordered.id",
    )
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE labtrack.meeting SET version = version + 1, updated_at = clock_timestamp() WHERE id = $1",
    )
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "delete_presentation",
        Some(presentation_id),
        "success",
        json!({"meetingId": meeting_id}),
    )
    .await?;

    let detail = load_detail(&mut tx, &p, meeting_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

async fn get_presentation(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation_id): Params<Uuid>,
) -> ApiResult<Json<PresentationDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    let detail = load_presentation_detail(&mut tx, &p, presentation_id).await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavePresentationBody {
    version: i64,
    blocks: Value,
}

async fn save_presentation_body(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation_id): Params<Uuid>,
    Body(input): Body<SavePresentationBody>,
) -> ApiResult<Json<PresentationDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let inspection = blocks::inspect_document(&input.blocks)?;

    lock_presentation_meeting(&mut tx, presentation_id).await?;
    let row: Option<(Uuid, i64)> = sqlx::query_as(
        "SELECT presenter_id, version FROM labtrack.presentation WHERE id = $1 FOR UPDATE",
    )
    .bind(presentation_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((presenter_id, current_version)) = row else {
        return Err(ApiError::missing());
    };
    if !can_edit_presentation_material(&p, presenter_id) {
        return Err(ApiError::forbidden());
    }
    if current_version != input.version {
        return Err(ApiError::stale());
    }

    write_presentation_body(
        &mut tx,
        &p,
        presentation_id,
        current_version,
        input.blocks,
        inspection,
    )
    .await?;
    let detail = load_presentation_detail(&mut tx, &p, presentation_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

async fn write_presentation_body(
    db: &mut PgConnection,
    principal: &Principal,
    presentation_id: Uuid,
    current_version: i64,
    body: Value,
    inspection: blocks::Inspection,
) -> ApiResult<()> {
    let owned_files: HashSet<Uuid> = sqlx::query_scalar(
        "SELECT file_id FROM labtrack.presentation_file WHERE presentation_id = $1",
    )
    .bind(presentation_id)
    .fetch_all(&mut *db)
    .await?
    .into_iter()
    .collect();
    if !inspection.referenced_files.is_subset(&owned_files) {
        return Err(ApiError::invalid());
    }
    let effective = inspection.is_effective(&owned_files);

    sqlx::query(
        "UPDATE labtrack.presentation
         SET body_blocks = $1,
             has_effective_body = $2,
             material_updated_by = $3,
             material_updated_at = clock_timestamp(),
             version = version + 1
         WHERE id = $4",
    )
    .bind(DbJson(body))
    .bind(effective)
    .bind(principal.effective.account_id)
    .bind(presentation_id)
    .execute(&mut *db)
    .await?;

    audit::record(
        db,
        Some(principal.actors()),
        "save_presentation_body",
        Some(presentation_id),
        "success",
        json!({"version": current_version + 1, "hasEffectiveBody": effective}),
    )
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddQa {
    question: String,
    #[serde(default)]
    answer: Option<String>,
}

fn normalize_optional_answer(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

async fn add_presentation_qa(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation_id): Params<Uuid>,
    Body(input): Body<AddQa>,
) -> ApiResult<(StatusCode, Json<PresentationDetail>)> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    let question = trim_non_empty(&input.question)?;
    let answer = normalize_optional_answer(input.answer.as_deref());

    lock_presentation_meeting(&mut tx, presentation_id).await?;
    let presenter_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT presenter_id FROM labtrack.presentation WHERE id = $1 FOR UPDATE",
    )
    .bind(presentation_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(presenter_id) = presenter_id else {
        return Err(ApiError::missing());
    };
    if !can_edit_presentation_material(&p, presenter_id) {
        return Err(ApiError::forbidden());
    }

    let qa_id: Uuid = sqlx::query_scalar(
        "INSERT INTO labtrack.presentation_qa (presentation_id, question, answer, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $4) RETURNING id",
    )
    .bind(presentation_id)
    .bind(question)
    .bind(&answer)
    .bind(p.effective.account_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE labtrack.presentation
         SET material_updated_by = $2, material_updated_at = clock_timestamp()
         WHERE id = $1",
    )
    .bind(presentation_id)
    .bind(p.effective.account_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "add_presentation_qa",
        Some(qa_id),
        "success",
        json!({"presentationId": presentation_id}),
    )
    .await?;

    let detail = load_presentation_detail(&mut tx, &p, presentation_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateQa {
    #[serde(default, deserialize_with = "present")]
    question: Option<String>,
    #[serde(default, deserialize_with = "present")]
    answer: Option<Option<String>>,
}

async fn update_presentation_qa(
    State(app): State<App>,
    headers: HeaderMap,
    Params((presentation_id, qa_id)): Params<(Uuid, Uuid)>,
    Body(input): Body<UpdateQa>,
) -> ApiResult<Json<PresentationDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    if input.question.is_none() && input.answer.is_none() {
        return Err(ApiError::invalid());
    }
    let question = input.question.as_deref().map(trim_non_empty).transpose()?;
    let update_answer = input.answer.is_some();
    let answer = input
        .answer
        .as_ref()
        .and_then(|opt| normalize_optional_answer(opt.as_deref()));

    lock_presentation_meeting(&mut tx, presentation_id).await?;
    let presenter_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT presenter_id FROM labtrack.presentation WHERE id = $1 FOR UPDATE",
    )
    .bind(presentation_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(presenter_id) = presenter_id else {
        return Err(ApiError::missing());
    };
    if !can_edit_presentation_material(&p, presenter_id) {
        return Err(ApiError::forbidden());
    }

    let updated = sqlx::query(
        "UPDATE labtrack.presentation_qa
         SET question = COALESCE($1, question),
             answer = CASE WHEN $2 THEN $3 ELSE answer END,
             updated_by = $4,
             updated_at = clock_timestamp()
         WHERE id = $5 AND presentation_id = $6",
    )
    .bind(question)
    .bind(update_answer)
    .bind(&answer)
    .bind(p.effective.account_id)
    .bind(qa_id)
    .bind(presentation_id)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(ApiError::missing());
    }

    sqlx::query(
        "UPDATE labtrack.presentation
         SET material_updated_by = $2, material_updated_at = clock_timestamp()
         WHERE id = $1",
    )
    .bind(presentation_id)
    .bind(p.effective.account_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "update_presentation_qa",
        Some(qa_id),
        "success",
        json!({"presentationId": presentation_id}),
    )
    .await?;

    let detail = load_presentation_detail(&mut tx, &p, presentation_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

async fn delete_presentation_qa(
    State(app): State<App>,
    headers: HeaderMap,
    Params((presentation_id, qa_id)): Params<(Uuid, Uuid)>,
) -> ApiResult<Json<PresentationDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;

    lock_presentation_meeting(&mut tx, presentation_id).await?;
    let presenter_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT presenter_id FROM labtrack.presentation WHERE id = $1 FOR UPDATE",
    )
    .bind(presentation_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(presenter_id) = presenter_id else {
        return Err(ApiError::missing());
    };
    if !can_edit_presentation_material(&p, presenter_id) {
        return Err(ApiError::forbidden());
    }

    let deleted =
        sqlx::query("DELETE FROM labtrack.presentation_qa WHERE id = $1 AND presentation_id = $2")
            .bind(qa_id)
            .bind(presentation_id)
            .execute(&mut *tx)
            .await?;
    if deleted.rows_affected() != 1 {
        return Err(ApiError::missing());
    }

    sqlx::query(
        "UPDATE labtrack.presentation
         SET material_updated_by = $2, material_updated_at = clock_timestamp()
         WHERE id = $1",
    )
    .bind(presentation_id)
    .bind(p.effective.account_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "delete_presentation_qa",
        Some(qa_id),
        "success",
        json!({"presentationId": presentation_id}),
    )
    .await?;

    let detail = load_presentation_detail(&mut tx, &p, presentation_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}
