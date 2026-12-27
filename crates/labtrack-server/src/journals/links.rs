use super::{JournalPath, Role, can_read, day::Day};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    identity::{App, Principal},
    tasks,
};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, types::Json as DbJson};
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct JournalTasks {
    task_ids: Vec<Uuid>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Replace {
    revision: i64,
    task_ids: Vec<Uuid>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct IncludeTasks {
    #[serde(default)]
    include_tasks: bool,
}

#[derive(Serialize)]
pub(super) struct Revision {
    revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    tasks: Option<Vec<TaskLabel>>,
}

#[derive(Deserialize, Serialize, sqlx::FromRow)]
pub(super) struct TaskLabel {
    id: Uuid,
    title: String,
    executable: bool,
}

pub(super) async fn labels(
    db: &mut PgConnection,
    readable: &[Uuid],
    student_id: Option<Uuid>,
) -> ApiResult<Vec<TaskLabel>> {
    if readable.is_empty() {
        return Ok(Vec::new());
    }
    Ok(sqlx::query_as(
        "SELECT id, title, COALESCE(assignee_id = $2 AND labtrack.active_task_student($2), false)
             AS executable FROM labtrack.task WHERE id = ANY($1) ORDER BY id",
    )
    .bind(readable)
    .bind(student_id)
    .fetch_all(db)
    .await?)
}

#[derive(Deserialize)]
pub(super) struct CandidateQuery {
    q: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
    selected: Option<String>,
}

#[derive(Serialize)]
pub(super) struct CandidatePage {
    items: Vec<TaskLabel>,
    total: i64,
    selected: Vec<TaskLabel>,
}

pub(super) async fn candidates(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
    Search(query): Search<CandidateQuery>,
) -> ApiResult<Json<CandidatePage>> {
    let mut day = Day::load(&app.pool, &headers, path, false, Some(Role::Student)).await?;
    day.check_editable()?;
    let q = query.q.as_deref().unwrap_or_default().trim();
    let offset = query.offset.unwrap_or(0);
    let limit = query.limit.unwrap_or(10);
    if q.chars().count() > 200 || q.contains('\0') || offset < 0 || !(1..=100).contains(&limit) {
        return Err(ApiError::invalid());
    }
    let selected = query
        .selected
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .filter(|id| !id.is_empty())
        .map(Uuid::parse_str)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| ApiError::invalid())?;
    let (total, DbJson(items), DbJson(selected)): (i64, DbJson<Vec<TaskLabel>>, DbJson<Vec<TaskLabel>>) =
        sqlx::query_as(
            "WITH eligible AS (
                SELECT id, title, updated_at, true AS executable FROM labtrack.task
                WHERE assignee_id = $1 AND labtrack.active_task_student($1)
                  AND labtrack.task_student_can_read(topic_id, assignee_id, $1)
             ), matched AS (
                SELECT * FROM eligible WHERE $2 = '' OR strpos(lower(title), lower($2)) > 0
             ), page AS (
                SELECT * FROM matched ORDER BY updated_at DESC, id OFFSET $3 LIMIT $4
             )
             SELECT (SELECT count(*) FROM matched),
                    COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY updated_at DESC, id) FROM page), '[]'),
                    COALESCE((SELECT jsonb_agg(to_jsonb(eligible) ORDER BY id) FROM eligible WHERE id = ANY($5)), '[]')",
        )
        .bind(day.student_id)
        .bind(q)
        .bind(offset)
        .bind(limit)
        .bind(selected)
        .fetch_one(&mut *day.tx)
        .await?;
    day.tx.commit().await?;
    Ok(Json(CandidatePage {
        items,
        total,
        selected,
    }))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(super) struct TaskJournalLink {
    student_id: Uuid,
    date: NaiveDate,
}

pub(super) async fn current(db: &mut PgConnection, journal_id: Uuid) -> ApiResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT task_id FROM labtrack.journal_task_link WHERE journal_id=$1 ORDER BY task_id",
    )
    .bind(journal_id)
    .fetch_all(db)
    .await?)
}

pub(super) async fn retain_readable(
    db: &mut PgConnection,
    principal: &Principal,
    task_ids: &mut Vec<Uuid>,
) -> ApiResult<()> {
    let mut readable = Vec::with_capacity(task_ids.len());
    for &id in task_ids.iter() {
        if tasks::can_access_task(db, principal, id).await? {
            readable.push(id);
        }
    }
    *task_ids = readable;
    Ok(())
}

pub(super) async fn get(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
) -> ApiResult<Json<JournalTasks>> {
    let mut day = Day::load(&app.pool, &headers, path, false, None).await?;
    let mut task_ids = day.task_ids().await?;
    retain_readable(&mut day.tx, &day.principal, &mut task_ids).await?;
    day.tx.commit().await?;
    Ok(Json(JournalTasks { task_ids }))
}

pub(super) async fn put(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
    Search(options): Search<IncludeTasks>,
    Body(mut body): Body<Replace>,
) -> ApiResult<Json<Revision>> {
    let mut day = Day::load(
        &app.pool,
        &headers,
        path,
        !body.task_ids.is_empty(),
        Some(Role::Student),
    )
    .await?;
    day.check_editable()?;
    day.check_revision(body.revision)?;
    body.task_ids.sort_unstable();
    body.task_ids.dedup();

    if !body.task_ids.is_empty() {
        for &id in &body.task_ids {
            if !tasks::can_execute_task(&mut day.tx, day.student_id, id).await? {
                return Err(ApiError::invalid());
            }
        }
        day.recheck_editable().await?;
    }

    if day.task_ids().await? != body.task_ids {
        let journal_id = day.id()?;
        sqlx::query(
            "DELETE FROM labtrack.journal_task_link WHERE journal_id=$1 AND NOT task_id=ANY($2)",
        )
        .bind(journal_id)
        .bind(&body.task_ids)
        .execute(&mut *day.tx)
        .await?;
        sqlx::query(
            "INSERT INTO labtrack.journal_task_link (journal_id, task_id)
             SELECT $1, id FROM unnest($2::uuid[]) AS id ON CONFLICT DO NOTHING",
        )
        .bind(journal_id)
        .bind(&body.task_ids)
        .execute(&mut *day.tx)
        .await?;
        day.advance_revision().await?;
        day.audit("journal.set_tasks", journal_id).await?;
    }

    let revision = day.revision();
    let tasks = if options.include_tasks {
        Some(labels(&mut day.tx, &body.task_ids, Some(day.student_id)).await?)
    } else {
        None
    };
    day.tx.commit().await?;
    Ok(Json(Revision { revision, tasks }))
}

pub(super) async fn reverse(
    State(app): State<App>,
    headers: HeaderMap,
    Params(task_id): Params<Uuid>,
) -> ApiResult<Json<Vec<TaskJournalLink>>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    if !tasks::can_access_task(&mut tx, &principal, task_id).await? {
        return Err(ApiError::missing());
    }
    if !can_read(&principal, principal.effective.person_id) {
        return Ok(Json(Vec::new()));
    }
    let student_id =
        (Role::get(&principal)? == Role::Student).then_some(principal.effective.person_id);
    let mut items: Vec<TaskJournalLink> = sqlx::query_as(
        "SELECT j.student_id, j.journal_date AS date FROM labtrack.journal_task_link l
         JOIN labtrack.journal j ON j.id=l.journal_id
         JOIN labtrack.person p ON p.id=j.student_id AND p.kind='student'
         WHERE l.task_id=$1 AND ($2::uuid IS NULL OR j.student_id=$2)
         ORDER BY j.journal_date DESC, j.student_id",
    )
    .bind(task_id)
    .bind(student_id)
    .fetch_all(&mut *tx)
    .await?;
    items.retain(|item| can_read(&principal, item.student_id));
    tx.commit().await?;
    Ok(Json(items))
}
