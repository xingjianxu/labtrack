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
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, Postgres, Transaction};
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
        .route("/meetings/{meetingId}/attendees", put(set_attendees))
        .route(
            "/meetings/{meetingId}/attendees/{personId}",
            patch(set_attendance),
        )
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
        .with_state(app.clone());
    protected(routes, app)
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct MeetingSummary {
    id: Uuid,
    version: i64,
    held_date: String,
    title: String,
    attendee_count: i64,
    attended_count: i64,
    presentation_count: i64,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct MeetingAttendee {
    person_id: Uuid,
    name: String,
    kind: String,
    attended: bool,
    has_presentation: bool,
}

#[derive(sqlx::FromRow)]
struct PresentationRow {
    id: Uuid,
    version: i64,
    presenter_id: Uuid,
    presenter_name: String,
    kind: String,
    position: i32,
    score_updated_by: Option<Uuid>,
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
    actions: Vec<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MeetingDetail {
    id: Uuid,
    version: i64,
    held_date: String,
    title: String,
    attendees: Vec<MeetingAttendee>,
    presentations: Vec<PresentationItem>,
    actions: Vec<&'static str>,
}

#[derive(sqlx::FromRow)]
struct MeetingHeader {
    id: Uuid,
    version: i64,
    held_date: String,
    title: String,
}

fn parse_date(raw: &str) -> ApiResult<NaiveDate> {
    if raw.len() != 10 {
        return Err(ApiError::invalid());
    }
    NaiveDate::parse_from_str(raw, "%Y-%m-%d").map_err(|_| ApiError::invalid())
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

async fn load_detail(
    db: &mut PgConnection,
    p: &Principal,
    meeting_id: Uuid,
) -> ApiResult<MeetingDetail> {
    let header: MeetingHeader = sqlx::query_as(
        "SELECT id, version, to_char(held_date, 'YYYY-MM-DD') AS held_date, title
         FROM labtrack.meeting WHERE id = $1",
    )
    .bind(meeting_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;

    let attendees: Vec<MeetingAttendee> = sqlx::query_as(
        "SELECT a.person_id, p.name, p.kind, a.attended,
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
        "SELECT pr.id, pr.version, pr.presenter_id, p.name AS presenter_name, pr.kind, pr.position, pr.score_updated_by
         FROM labtrack.presentation pr
         JOIN labtrack.person p ON p.id = pr.presenter_id
         WHERE pr.meeting_id = $1
         ORDER BY pr.position ASC, pr.id ASC",
    )
    .bind(meeting_id)
    .fetch_all(&mut *db)
    .await?;

    let can_manage = p.advisor_or_admin().is_ok();
    let meeting_deletable = rows.iter().all(|row| row.score_updated_by.is_none());

    let presentations = rows
        .into_iter()
        .map(|row| {
            let mut actions = Vec::new();
            if can_manage {
                actions.push("reorder_presentation");
                if row.score_updated_by.is_none() {
                    actions.push("delete_presentation");
                }
            }
            PresentationItem {
                id: row.id,
                version: row.version,
                presenter_id: row.presenter_id,
                presenter_name: row.presenter_name,
                kind: row.kind,
                position: row.position,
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
        title: header.title,
        attendees,
        presentations,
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

async fn list_meetings(
    State(app): State<App>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<MeetingSummary>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    let rows: Vec<MeetingSummary> = sqlx::query_as(
        "SELECT m.id, m.version, to_char(m.held_date, 'YYYY-MM-DD') AS held_date, m.title,
                (SELECT COUNT(*) FROM labtrack.meeting_attendee a WHERE a.meeting_id = m.id) AS attendee_count,
                (SELECT COUNT(*) FROM labtrack.meeting_attendee a WHERE a.meeting_id = m.id AND a.attended) AS attended_count,
                (SELECT COUNT(*) FROM labtrack.presentation pr WHERE pr.meeting_id = m.id) AS presentation_count
         FROM labtrack.meeting m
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
    let title = trim_non_empty(&input.title)?;
    validate_in_group_attendees(&mut tx, &input.attendee_ids).await?;

    let meeting_id: Uuid = sqlx::query_scalar(
        "INSERT INTO labtrack.meeting (held_date, title, created_by) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(held_date)
    .bind(title)
    .bind(p.effective.account_id)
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
        json!({"heldDate": input.held_date, "attendeeCount": input.attendee_ids.len()}),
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
    if input.version < 1 || (input.held_date.is_none() && input.title.is_none()) {
        return Err(ApiError::invalid());
    }
    let current = lock_meeting(&mut tx, meeting_id).await?;
    if current != input.version {
        return Err(ApiError::stale());
    }
    let held_date = input.held_date.as_deref().map(parse_date).transpose()?;
    let title = input.title.as_deref().map(trim_non_empty).transpose()?;
    sqlx::query(
        "UPDATE labtrack.meeting
         SET held_date = COALESCE($1, held_date),
             title = COALESCE($2, title),
             version = version + 1,
             updated_at = clock_timestamp()
         WHERE id = $3",
    )
    .bind(held_date)
    .bind(title)
    .bind(meeting_id)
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
    let current = lock_meeting(&mut tx, meeting_id).await?;
    if current != query.version {
        return Err(ApiError::stale());
    }
    let has_locked_presentation: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM labtrack.presentation WHERE meeting_id = $1 AND score_updated_by IS NOT NULL)",
    )
    .bind(meeting_id)
    .fetch_one(&mut *tx)
    .await?;
    if has_locked_presentation {
        return Err(ApiError::conflict(
            "MEETING_NOT_EMPTY",
            "组会已有保存材料或评分记录，不可删除",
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
struct SetAttendance {
    attended: bool,
}

async fn set_attendance(
    State(app): State<App>,
    headers: HeaderMap,
    Params((meeting_id, person_id)): Params<(Uuid, Uuid)>,
    Body(input): Body<SetAttendance>,
) -> ApiResult<Json<MeetingDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    let _ = lock_meeting(&mut tx, meeting_id).await?;

    let updated = sqlx::query(
        "UPDATE labtrack.meeting_attendee SET attended = $1 WHERE meeting_id = $2 AND person_id = $3",
    )
    .bind(input.attended)
    .bind(meeting_id)
    .bind(person_id)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(ApiError::missing());
    }

    audit::record(
        &mut tx,
        Some(p.actors()),
        "set_meeting_attendance",
        Some(meeting_id),
        "success",
        json!({"personId": person_id, "attended": input.attended}),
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

    let score_updated_by: Option<Option<Uuid>> = sqlx::query_scalar(
        "SELECT score_updated_by FROM labtrack.presentation WHERE id = $1 AND meeting_id = $2",
    )
    .bind(presentation_id)
    .bind(meeting_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(score_updated_by) = score_updated_by else {
        return Err(ApiError::missing());
    };
    if score_updated_by.is_some() {
        return Err(ApiError::conflict(
            "PRESENTATION_NOT_EMPTY",
            "汇报已有保存材料或评分记录，不可删除",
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
