use crate::{
    api::{ApiError, ApiResult, Params, Search},
    identity::{App, Principal},
    journals,
    meetings::{EFFECTIVE_PRESENTATION, parse_date},
    tasks::{Access, business_time_zone},
};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{AssertSqlSafe, types::Json as DbJson};
use uuid::Uuid;

#[derive(Deserialize)]
pub(super) struct Filter {
    from: Option<String>,
    to: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
}

#[derive(sqlx::FromRow, Serialize)]
struct Entry {
    kind: String,
    id: Uuid,
    date: NaiveDate,
    title: String,
    source: DbJson<Value>,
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
    if !journals::can_read(&principal, id) {
        return Err(ApiError::forbidden());
    }
    let task_access = Access::for_principal(&principal)?;

    let from = filter.from.as_deref().map(parse_date).transpose()?;
    let to = filter.to.as_deref().map(parse_date).transpose()?;
    let offset = filter.offset.unwrap_or(0);
    let limit = filter.limit.unwrap_or(30);
    if from.zip(to).is_some_and(|(from, to)| from > to) || offset < 0 || !(1..=100).contains(&limit)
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

    // Resolve current task visibility and historical attribution in the same snapshot.
    let sql = format!(
        "WITH history AS (
            SELECT 'task_event'::text AS kind, e.id, (e.occurred_at AT TIME ZONE $4)::date AS date,
                   t.title, jsonb_build_object('taskId', t.id, 'eventKind', e.kind) AS source
            FROM labtrack.task_event e
            JOIN labtrack.task t ON t.id = e.task_id
            WHERE e.assignee_id = $1 AND ($5 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, $6))
            UNION ALL
            SELECT 'task_log', l.id, (l.created_at AT TIME ZONE $4)::date,
                   t.title, jsonb_build_object('taskId', t.id)
            FROM labtrack.task_log l
            JOIN labtrack.task t ON t.id = l.task_id
            WHERE l.author_id = $1 AND ($5 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, $6))
            UNION ALL
            SELECT 'journal', j.id, j.journal_date, '实验日志', jsonb_build_object('studentId', j.student_id)
            FROM labtrack.journal j
            WHERE j.student_id = $1 AND j.filled
            UNION ALL
            SELECT 'presentation', pr.id, m.held_date, m.title,
                   jsonb_build_object('meetingId', m.id, 'presentationKind', pr.kind)
            FROM labtrack.presentation pr
            JOIN labtrack.meeting m ON m.id = pr.meeting_id
            WHERE pr.presenter_id = $1 AND {EFFECTIVE_PRESENTATION}
              AND m.held_date <= (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date
              AND (m.held_at IS NULL OR m.held_at <= transaction_timestamp())
        )
        SELECT kind, id, date, title, source FROM history
        WHERE ($2::date IS NULL OR date >= $2) AND ($3::date IS NULL OR date <= $3)
        ORDER BY date DESC, id, kind
        LIMIT $7 OFFSET $8",
    );
    let mut entries: Vec<Entry> = sqlx::query_as(AssertSqlSafe(sql))
        .bind(id)
        .bind(from)
        .bind(to)
        .bind(business_time_zone())
        .bind(task_access.manager)
        .bind(task_access.student_id)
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
