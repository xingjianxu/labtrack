use super::{PresentationDetail, load_presentation_detail, parse_date};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    identity::{App, Principal},
};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{AssertSqlSafe, PgConnection};
use std::collections::BTreeMap;
use uuid::Uuid;

pub fn is_in_group_advisor(p: &Principal) -> bool {
    p.access() == "full" && p.effective.kind == "advisor"
}

pub(crate) fn can_view_score(p: &Principal, presenter_id: Uuid) -> bool {
    p.advisor_or_admin().is_ok() || (p.access() == "full" && p.effective.person_id == presenter_id)
}

// Stats and activity both use pr as the presentation alias.
pub(crate) const EFFECTIVE_PRESENTATION: &str = "(pr.has_effective_body OR EXISTS (
    SELECT 1 FROM labtrack.presentation_file pf
    WHERE pf.presentation_id = pr.id AND pf.purpose = 'slides'
))";

fn require_in_group_advisor(p: &Principal) -> ApiResult<()> {
    p.full()?;
    is_in_group_advisor(p)
        .then_some(())
        .ok_or_else(ApiError::forbidden)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateScore {
    score_version: i64,
    score: i16,
}

pub async fn update_score(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation_id): Params<Uuid>,
    Body(input): Body<UpdateScore>,
) -> ApiResult<Json<PresentationDetail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    if input.score_version < 1 || !(1..=5).contains(&input.score) {
        return Err(ApiError::invalid());
    }

    super::lock_presentation_meeting(&mut tx, presentation_id).await?;
    let current_version: Option<i64> = sqlx::query_scalar(
        "SELECT score_version FROM labtrack.presentation WHERE id = $1 FOR UPDATE",
    )
    .bind(presentation_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(current_version) = current_version else {
        return Err(ApiError::missing());
    };
    if current_version != input.score_version {
        return Err(ApiError::stale());
    }

    sqlx::query(
        "UPDATE labtrack.presentation
         SET score = $1,
             score_version = score_version + 1,
             score_updated_by = $2,
             score_updated_at = clock_timestamp()
         WHERE id = $3",
    )
    .bind(input.score)
    .bind(p.effective.account_id)
    .bind(presentation_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "update_presentation_score",
        Some(presentation_id),
        "success",
        json!({"score": input.score, "scoreVersion": current_version + 1}),
    )
    .await?;

    let detail = load_presentation_detail(&mut tx, &p, presentation_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

#[derive(sqlx::FromRow)]
struct AdvisorNoteRow {
    author_account_id: Uuid,
    author_name: String,
    content: String,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvisorNote {
    author_account_id: Uuid,
    author_name: String,
    content: String,
    updated_at: DateTime<Utc>,
    is_own: bool,
}

async fn load_notes(
    db: &mut PgConnection,
    p: &Principal,
    presentation_id: Uuid,
) -> ApiResult<Vec<AdvisorNote>> {
    let rows: Vec<AdvisorNoteRow> = sqlx::query_as(
        "SELECT n.author_account_id, pe.name AS author_name, n.content, n.updated_at
         FROM labtrack.advisor_note n
         JOIN labtrack.account a ON a.id = n.author_account_id
         JOIN labtrack.person pe ON pe.id = a.person_id
         WHERE n.presentation_id = $1
         ORDER BY n.updated_at DESC, n.author_account_id ASC",
    )
    .bind(presentation_id)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| AdvisorNote {
            is_own: row.author_account_id == p.effective.account_id,
            author_account_id: row.author_account_id,
            author_name: row.author_name,
            content: row.content,
            updated_at: row.updated_at,
        })
        .collect())
}

pub async fn list_advisor_notes(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation_id): Params<Uuid>,
) -> ApiResult<Json<Vec<AdvisorNote>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    require_in_group_advisor(&p)?;

    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM labtrack.presentation WHERE id = $1)")
            .bind(presentation_id)
            .fetch_one(&mut *tx)
            .await?;
    if !exists {
        return Err(ApiError::missing());
    }
    let notes = load_notes(&mut tx, &p, presentation_id).await?;
    Ok(Json(notes))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveMyNote {
    content: String,
}

pub async fn save_my_advisor_note(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation_id): Params<Uuid>,
    Body(input): Body<SaveMyNote>,
) -> ApiResult<Json<Vec<AdvisorNote>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    require_in_group_advisor(&p)?;

    super::lock_presentation_meeting(&mut tx, presentation_id).await?;
    let exists: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM labtrack.presentation WHERE id = $1 FOR UPDATE")
            .bind(presentation_id)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(ApiError::missing());
    }

    let trimmed = input.content.trim();
    let cleared = trimmed.is_empty();
    if cleared {
        sqlx::query(
            "DELETE FROM labtrack.advisor_note WHERE presentation_id = $1 AND author_account_id = $2",
        )
        .bind(presentation_id)
        .bind(p.effective.account_id)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query(
            "INSERT INTO labtrack.advisor_note (presentation_id, author_account_id, content, updated_at)
             VALUES ($1, $2, $3, clock_timestamp())
             ON CONFLICT (presentation_id, author_account_id)
             DO UPDATE SET content = EXCLUDED.content, updated_at = clock_timestamp()",
        )
        .bind(presentation_id)
        .bind(p.effective.account_id)
        .bind(trimmed)
        .execute(&mut *tx)
        .await?;
    }

    // Never store private advisor note body in audit details.
    audit::record(
        &mut tx,
        Some(p.actors()),
        if cleared {
            "clear_advisor_note"
        } else {
            "save_advisor_note"
        },
        Some(presentation_id),
        "success",
        json!({"cleared": cleared}),
    )
    .await?;

    let notes = load_notes(&mut tx, &p, presentation_id).await?;
    tx.commit().await?;
    Ok(Json(notes))
}

pub async fn clear_my_advisor_note(
    State(app): State<App>,
    headers: HeaderMap,
    Params(presentation_id): Params<Uuid>,
) -> ApiResult<Json<Vec<AdvisorNote>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    require_in_group_advisor(&p)?;

    super::lock_presentation_meeting(&mut tx, presentation_id).await?;
    let exists: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM labtrack.presentation WHERE id = $1 FOR UPDATE")
            .bind(presentation_id)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(ApiError::missing());
    }

    sqlx::query(
        "DELETE FROM labtrack.advisor_note WHERE presentation_id = $1 AND author_account_id = $2",
    )
    .bind(presentation_id)
    .bind(p.effective.account_id)
    .execute(&mut *tx)
    .await?;

    audit::record(
        &mut tx,
        Some(p.actors()),
        "clear_advisor_note",
        Some(presentation_id),
        "success",
        json!({"cleared": true}),
    )
    .await?;

    let notes = load_notes(&mut tx, &p, presentation_id).await?;
    tx.commit().await?;
    Ok(Json(notes))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatsQuery {
    from: Option<String>,
    to: Option<String>,
}

#[derive(sqlx::FromRow)]
struct EffectivePresentationRow {
    id: Uuid,
    meeting_id: Uuid,
    meeting_title: String,
    held_date: String,
    presenter_id: Uuid,
    presenter_name: String,
    kind: String,
    score: i16,
}

#[derive(sqlx::FromRow)]
struct StudentMemberRow {
    id: Uuid,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsPresentation {
    id: Uuid,
    meeting_id: Uuid,
    meeting_title: String,
    held_date: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    score: Option<i16>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberMeetingStats {
    person_id: Uuid,
    name: String,
    is_self: bool,
    effective_count: usize,
    dates: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    average_score: Option<Option<f64>>,
    presentations: Vec<StatsPresentation>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingStats {
    from: Option<String>,
    to: Option<String>,
    members: Vec<MemberMeetingStats>,
}

pub async fn get_meeting_stats(
    State(app): State<App>,
    headers: HeaderMap,
    Search(query): Search<StatsQuery>,
) -> ApiResult<Json<MeetingStats>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;

    let from_date = query.from.as_deref().map(parse_date).transpose()?;
    let to_date = query.to.as_deref().map(parse_date).transpose()?;
    if let (Some(f), Some(t)) = (from_date, to_date)
        && f > t
    {
        return Err(ApiError::invalid());
    }

    let active_students: Vec<StudentMemberRow> = sqlx::query_as(
        "SELECT pe.id, pe.name
         FROM labtrack.person pe
         JOIN labtrack.account a ON a.person_id = pe.id
         WHERE pe.in_group AND pe.kind = 'student' AND a.enabled
         ORDER BY pe.name ASC, pe.id ASC",
    )
    .fetch_all(&mut *tx)
    .await?;

    let sql = format!(
        "SELECT pr.id, pr.meeting_id, m.title AS meeting_title,
                to_char(m.held_date, 'YYYY-MM-DD') AS held_date,
                pr.presenter_id, pe.name AS presenter_name,
                pr.kind, pr.score
         FROM labtrack.presentation pr
         JOIN labtrack.meeting m ON m.id = pr.meeting_id
         JOIN labtrack.person pe ON pe.id = pr.presenter_id
         WHERE ($1::date IS NULL OR m.held_date >= $1)
           AND ($2::date IS NULL OR m.held_date <= $2)
           AND {EFFECTIVE_PRESENTATION}
         ORDER BY m.held_date DESC, m.created_at DESC, pr.position ASC, pr.id ASC",
    );
    let rows: Vec<EffectivePresentationRow> = sqlx::query_as(AssertSqlSafe(sql))
        .bind(from_date)
        .bind(to_date)
        .fetch_all(&mut *tx)
        .await?;

    struct Bucket {
        person_id: Uuid,
        name: String,
        dates: Vec<String>,
        scores: Vec<i16>,
        presentations: Vec<StatsPresentation>,
    }

    let mut by_person: BTreeMap<(String, Uuid), Bucket> = BTreeMap::new();
    for stu in active_students {
        by_person.insert(
            (stu.name.clone(), stu.id),
            Bucket {
                person_id: stu.id,
                name: stu.name,
                dates: Vec::new(),
                scores: Vec::new(),
                presentations: Vec::new(),
            },
        );
    }

    for row in rows {
        let key = (row.presenter_name.clone(), row.presenter_id);
        let bucket = by_person.entry(key).or_insert_with(|| Bucket {
            person_id: row.presenter_id,
            name: row.presenter_name,
            dates: Vec::new(),
            scores: Vec::new(),
            presentations: Vec::new(),
        });
        let show_score = can_view_score(&p, bucket.person_id);
        bucket.dates.push(row.held_date.clone());
        bucket.scores.push(row.score);
        bucket.presentations.push(StatsPresentation {
            id: row.id,
            meeting_id: row.meeting_id,
            meeting_title: row.meeting_title,
            held_date: row.held_date,
            kind: row.kind,
            score: show_score.then_some(row.score),
        });
    }

    let members = by_person
        .into_values()
        .map(|bucket| {
            let is_self = bucket.person_id == p.effective.person_id;
            let show_score = can_view_score(&p, bucket.person_id);
            let effective_count = bucket.presentations.len();
            let average_score = if show_score {
                if effective_count == 0 {
                    Some(None)
                } else {
                    let sum: i64 = bucket.scores.iter().map(|&s| i64::from(s)).sum();
                    Some(Some(sum as f64 / effective_count as f64))
                }
            } else {
                None
            };
            MemberMeetingStats {
                person_id: bucket.person_id,
                name: bucket.name,
                is_self,
                effective_count,
                dates: bucket.dates,
                average_score,
                presentations: bucket.presentations,
            }
        })
        .collect();

    Ok(Json(MeetingStats {
        from: query.from,
        to: query.to,
        members,
    }))
}
