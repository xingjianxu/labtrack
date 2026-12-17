use crate::{
    api::{ApiError, ApiResult, Params, Search},
    identity::{App, Principal},
    meetings::{EFFECTIVE_PRESENTATION, can_view_score, parse_date},
    tasks::{Access, TaskStatus, business_time_zone},
};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::AssertSqlSafe;
use uuid::Uuid;

#[derive(Deserialize)]
pub(super) struct Filter {
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    kind: String,
    id: Uuid,
    date: NaiveDate,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    task_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    occurred_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    before_status: Option<TaskStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after_status: Option<TaskStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    meeting_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    presentation_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    score: Option<i16>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    entries: Vec<Entry>,
    next_offset: Option<i64>,
}

pub(super) async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<Page>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;

    let from = filter.from.as_deref().map(parse_date).transpose()?;
    let to = filter.to.as_deref().map(parse_date).transpose()?;
    let limit = filter.limit.unwrap_or(30);
    let offset = filter.offset.unwrap_or(0);
    if from.zip(to).is_some_and(|(from, to)| from > to) || !(1..=100).contains(&limit) || offset < 0
    {
        return Err(ApiError::invalid());
    }

    let student: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM labtrack.person WHERE id = $1 AND kind = 'student')",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if !student {
        return Err(ApiError::missing());
    }

    let tasks = Access::for_principal(&principal).ok();
    let manages_tasks = tasks.is_some_and(|access| access.manager);
    let student_reader = tasks.and_then(|access| access.student_id);
    // The author / event assignee establishes whose history this is. The joined
    // task supplies current access for readers who are not task managers.
    let sql = format!(
        "WITH activity AS (
            SELECT 'task_log'::text AS kind, l.id, (l.created_at AT TIME ZONE $4)::date AS date,
                   t.title, t.id AS task_id, l.created_at AS occurred_at,
                   NULL::text AS before_status, NULL::text AS after_status,
                   NULL::uuid AS meeting_id, NULL::text AS presentation_kind, NULL::smallint AS score
            FROM labtrack.task_log l
            JOIN labtrack.task t ON t.id = l.task_id
            WHERE l.author_id = $1 AND ($5 OR (($1 = $6 OR t.topic_id IS NOT NULL)
                  AND labtrack.task_student_can_read(t.topic_id, t.assignee_id, $6)))
            UNION ALL
            SELECT 'task_status', e.id, (e.occurred_at AT TIME ZONE $4)::date,
                   t.title, t.id, e.occurred_at, e.before_status, e.after_status, NULL, NULL, NULL
            FROM labtrack.task_event e
            JOIN labtrack.task t ON t.id = e.task_id
            WHERE e.assignee_id = $1 AND e.kind = 'status_changed'
              AND ($5 OR (($1 = $6 OR t.topic_id IS NOT NULL)
                  AND labtrack.task_student_can_read(t.topic_id, t.assignee_id, $6)))
            UNION ALL
            SELECT 'presentation', pr.id, m.held_date, m.title, NULL, NULL, NULL, NULL,
                   m.id, pr.kind, CASE WHEN $7 THEN pr.score END
            FROM labtrack.presentation pr
            JOIN labtrack.meeting m ON m.id = pr.meeting_id
            WHERE pr.presenter_id = $1 AND {EFFECTIVE_PRESENTATION}
        )
        SELECT * FROM activity
        WHERE ($2::date IS NULL OR date >= $2) AND ($3::date IS NULL OR date <= $3)
        ORDER BY date DESC, occurred_at DESC NULLS LAST, kind, id
        LIMIT $8 OFFSET $9",
    );
    let mut entries: Vec<Entry> = sqlx::query_as(AssertSqlSafe(sql))
        .bind(id)
        .bind(from)
        .bind(to)
        .bind(business_time_zone())
        .bind(manages_tasks)
        .bind(student_reader)
        .bind(can_view_score(&principal, id))
        .bind(limit + 1)
        .bind(offset)
        .fetch_all(&mut *tx)
        .await?;
    let next_offset = (entries.len() > limit as usize).then(|| {
        entries.pop();
        offset + limit
    });
    Ok(Json(Page {
        entries,
        next_offset,
    }))
}
