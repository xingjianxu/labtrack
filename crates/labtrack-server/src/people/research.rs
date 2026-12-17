use crate::{
    api::{ApiError, ApiResult, Params, Search},
    identity::{App, Principal},
    journals,
    meetings::{EFFECTIVE_PRESENTATION, parse_date},
    tasks::business_time_zone,
};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{AssertSqlSafe, types::Json as DbJson};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Filter {
    from: Option<String>,
    to: Option<String>,
    topic_id: Option<Uuid>,
    kind: Option<HistoryKind>,
    offset: Option<i64>,
    limit: Option<i64>,
}

#[derive(Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum HistoryKind {
    TaskEvent,
    TaskLog,
    Journal,
    Presentation,
    Progress,
    Guidance,
}

#[derive(Deserialize, Serialize)]
struct Entry {
    kind: String,
    id: Uuid,
    date: NaiveDate,
    title: String,
    source: Value,
}

#[derive(sqlx::FromRow)]
struct Research {
    entries: DbJson<Vec<Entry>>,
    overview: DbJson<Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    entries: Vec<Entry>,
    next_offset: Option<i64>,
    overview: Value,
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
    let advisor = principal.effective.kind == "advisor";

    let from = filter.from.as_deref().map(parse_date).transpose()?;
    let to = filter.to.as_deref().map(parse_date).transpose()?;
    let offset = filter.offset.unwrap_or(0);
    let limit = filter.limit.unwrap_or(30);
    if from.zip(to).is_some_and(|(from, to)| from > to) || offset < 0 || !(1..=100).contains(&limit)
    {
        return Err(ApiError::invalid());
    }

    // Keep visibility, attribution and paging in the same database snapshot.
    let sql = format!(
        r#"WITH student AS (
            SELECT id FROM labtrack.person WHERE id = $1 AND kind = 'student'
        ), visible_tasks AS NOT MATERIALIZED (
            SELECT t.id, t.assignee_id, t.topic_id, t.title, t.due_date, t.status, t.confirmation, t.disposition_state
            FROM labtrack.task t
            WHERE $5 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, $6)
        ), topic_journals AS NOT MATERIALIZED (
            SELECT l.journal_id
            FROM labtrack.journal_task_link l JOIN visible_tasks t ON t.id = l.task_id
            WHERE t.topic_id = $9
        ), held_presentations AS (
            SELECT pr.id, pr.kind, m.held_date, m.title, m.id AS meeting_id, {EFFECTIVE_PRESENTATION} AS effective
            FROM labtrack.presentation pr JOIN labtrack.meeting m ON m.id = pr.meeting_id
            WHERE pr.presenter_id = $1
              AND m.held_date <= (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date
              AND (m.held_at IS NULL OR m.held_at <= transaction_timestamp())
        ), decisions AS (
            SELECT d.id, d.recorded_at, d.decision, t.id AS task_id, t.topic_id, t.title, t.due_date,
                   t.status, t.confirmation, t.disposition_state, pr.meeting_id, pr.id AS presentation_id, pr.held_date,
                   (d.snapshot ->> 'dueDate')::date AS original_due_date
            FROM held_presentations pr
            JOIN labtrack.meeting_decision d ON d.presentation_id = pr.id
            JOIN visible_tasks t ON t.id = d.task_id
            WHERE pr.kind = 'work' AND ($9::uuid IS NULL OR t.topic_id = $9)
        ), guidance AS (
            SELECT g.id, g.created_at
            FROM labtrack.guidance g
            LEFT JOIN visible_tasks t ON t.id = g.task_id
            WHERE g.student_id = $1 AND ($9 IS NULL OR t.topic_id = $9 OR EXISTS (
                SELECT 1 FROM labtrack.journal j JOIN topic_journals linked ON linked.journal_id = j.id
                WHERE j.student_id = g.student_id AND j.journal_date = g.journal_date AND j.filled
            ))
        ), progress AS (
            SELECT p.id, p.week_start, p.report_week_start, p.conclusion
            FROM labtrack.weekly_report_effective_progress p
            WHERE p.student_id = $1 AND ($9 IS NULL OR p.effective_topic_id = $9)
              AND (p.effective_topic_id IS NULL OR $5 OR labtrack.topic_has_member(p.effective_topic_id, $6))
              AND (p.task_id IS NULL OR EXISTS (SELECT 1 FROM visible_tasks t WHERE t.id = p.task_id))
              AND (p.source_log_id IS NULL OR EXISTS (
                  SELECT 1 FROM labtrack.task_log_version v
                  WHERE v.log_id = p.source_log_id AND v.version = p.source_log_version
              ))
              AND (p.source_kind <> 'journal' OR EXISTS (
                  SELECT 1 FROM labtrack.journal j WHERE j.id = p.source_id AND j.student_id = $1 AND j.filled
              ))
        ), history AS (
            SELECT 'task_event'::text AS kind, e.id, (e.occurred_at AT TIME ZONE $4)::date AS date,
                   t.title, jsonb_build_object('taskId', t.id, 'eventKind', e.kind) AS source
            FROM labtrack.task_event e
            JOIN visible_tasks t ON t.id = e.task_id
            WHERE e.assignee_id = $1 AND ($9 IS NULL OR e.topic_id = $9)
            UNION ALL
            SELECT 'task_log', l.id, (l.created_at AT TIME ZONE $4)::date,
                   t.title, jsonb_build_object('taskId', t.id)
            FROM labtrack.task_log l
            JOIN visible_tasks t ON t.id = l.task_id
            WHERE l.author_id = $1 AND ($9 IS NULL OR EXISTS (
                SELECT 1 FROM labtrack.task_topic_period p WHERE p.task_id = l.task_id AND p.topic_id = $9
                  AND p.started_at <= l.created_at AND (p.ended_at IS NULL OR l.created_at < p.ended_at)
            ))
            UNION ALL
            SELECT 'journal', j.id, j.journal_date, '实验日志', jsonb_build_object('studentId', j.student_id)
            FROM labtrack.journal j
            WHERE j.student_id = $1 AND j.filled
              AND ($9 IS NULL OR EXISTS (SELECT 1 FROM topic_journals linked WHERE linked.journal_id = j.id))
            UNION ALL
            SELECT 'presentation', pr.id, pr.held_date, pr.title,
                   jsonb_build_object('meetingId', pr.meeting_id, 'presentationKind', pr.kind)
            FROM held_presentations pr
            WHERE pr.effective AND ($9 IS NULL OR EXISTS (SELECT 1 FROM decisions d WHERE d.presentation_id = pr.id))
            UNION ALL
            SELECT 'progress', p.id, p.week_start, p.conclusion, jsonb_build_object('weekStart', p.report_week_start)
            FROM progress p
            UNION ALL
            SELECT 'guidance', g.id, (g.created_at AT TIME ZONE 'Asia/Shanghai')::date, '指导记录',
                   jsonb_build_object('guidanceId', g.id)
            FROM guidance g
        ), page AS (
            SELECT kind, id, date, title, source FROM history
            WHERE ($2::date IS NULL OR date >= $2) AND ($3::date IS NULL OR date <= $3)
              AND ($10::text IS NULL OR kind = $10)
            ORDER BY date DESC, id, kind
            LIMIT $7 OFFSET $8
        ), topics AS (
            SELECT t.id, coalesce(th.current_title, t.title) AS title, t.state,
                   CASE WHEN m.student_id = $1 THEN 'main'
                        WHEN t.owner_id = $1 THEN 'owner' ELSE 'collaborator' END AS role
            FROM labtrack.research_topic t
            LEFT JOIN labtrack.research_topic_main m ON m.topic_id = t.id AND m.ended_at IS NULL
            LEFT JOIN labtrack.thesis_record th ON th.student_id = m.student_id
            WHERE labtrack.topic_has_membership(t.id, $1)
              AND ($5 OR labtrack.topic_has_member(t.id, $6))
        ), feedback AS (
            SELECT 'guidance' AS kind, g.id, activity.occurred_at, '导师指导' AS title, NULL::date AS week_start
            FROM guidance g
            CROSS JOIN LATERAL (
                SELECT max(av.occurred_at) AS occurred_at FROM (
                    SELECT h.occurred_at
                    FROM labtrack.guidance_history h JOIN labtrack.person p ON p.id = h.actor_id
                    WHERE h.guidance_id = g.id AND p.kind = 'advisor'
                    UNION ALL
                    SELECT r.created_at
                    FROM labtrack.guidance_reply r JOIN labtrack.person p ON p.id = r.author_id
                    WHERE r.guidance_id = g.id AND p.kind = 'advisor'
                ) av
            ) activity
            WHERE activity.occurred_at IS NOT NULL
            UNION ALL
            SELECT 'weekly_report', f.id, f.created_at, '周报留言', r.week_start
            FROM labtrack.weekly_report_feedback f
            JOIN labtrack.weekly_report r ON r.id = f.report_id
            JOIN labtrack.weekly_report_revision v ON v.report_id = f.report_id AND v.version = f.version
            WHERE r.student_id = $1 AND ($9 IS NULL OR EXISTS (
                SELECT 1 FROM progress p WHERE (v.snapshot -> 'progress') ? p.id::text
            ) OR EXISTS (
                SELECT 1 FROM labtrack.weekly_report_task rt JOIN visible_tasks t ON t.id = rt.task_id
                WHERE rt.report_id = f.report_id AND rt.version = f.version AND t.topic_id = $9
            ))
            ORDER BY occurred_at DESC, id
            LIMIT 10
        )
        SELECT coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.date DESC, p.id, p.kind) FROM page p), '[]') AS entries,
               jsonb_build_object(
                   'topics', coalesce((
                       SELECT jsonb_agg(to_jsonb(t) ORDER BY
                           CASE t.role WHEN 'main' THEN 0 WHEN 'owner' THEN 1 ELSE 2 END, t.title, t.id)
                       FROM topics t
                   ), '[]'),
                   'weekItems', coalesce((
                       SELECT jsonb_agg(jsonb_build_object('id', w.id, 'weekStart', w.week_start, 'goal', w.goal,
                           'dueDate', w.due_date, 'taskId', t.id, 'result', w.result, 'deferred', w.deferred)
                           ORDER BY w.due_date NULLS LAST, w.created_at, w.id)
                       FROM labtrack.weekly_item w LEFT JOIN visible_tasks t ON t.id = w.task_id
                       WHERE w.student_id = $1 AND w.week_start = date_trunc('week',
                           transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date
                         AND ($9 IS NULL OR t.topic_id = $9)
                   ), '[]'),
                   'upcoming', coalesce((
                       SELECT jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'topicId', t.topic_id,
                           'dueDate', t.due_date, 'status', t.status, 'confirmation', t.confirmation)
                           ORDER BY t.due_date NULLS LAST, t.id)
                       FROM visible_tasks t
                       WHERE t.assignee_id = $1 AND t.disposition_state = 'active'
                         AND t.status <> 'completed' AND t.confirmation <> 'declined'
                         AND ($9 IS NULL OR t.topic_id = $9)
                   ), '[]'),
                   'feedback', coalesce((
                       SELECT jsonb_agg(jsonb_build_object('kind', f.kind, 'id', f.id, 'title', f.title,
                           'date', (f.occurred_at AT TIME ZONE 'Asia/Shanghai')::date, 'weekStart', f.week_start)
                           ORDER BY f.occurred_at DESC, f.id) FROM feedback f
                   ), '[]'),
                   'lastDecisions', coalesce((
                       SELECT jsonb_agg(jsonb_build_object('id', d.id, 'meetingId', d.meeting_id,
                           'presentationId', d.presentation_id, 'taskId', d.task_id, 'title', d.title, 'date', d.held_date,
                           'decision', d.decision, 'originalDueDate', d.original_due_date, 'dueDate', d.due_date,
                           'status', d.status, 'confirmation', d.confirmation, 'disposition', d.disposition_state)
                           ORDER BY d.recorded_at DESC, d.id)
                       FROM (SELECT * FROM decisions ORDER BY recorded_at DESC, id LIMIT 10) d
                   ), '[]')
               ) AS overview
        FROM student
        WHERE $9 IS NULL OR EXISTS (
            SELECT 1 FROM labtrack.research_topic t WHERE t.id = $9 AND ($5 OR labtrack.topic_has_member(t.id, $6))
        )"#,
    );
    let Research {
        entries: DbJson(mut entries),
        overview: DbJson(overview),
    } = sqlx::query_as(AssertSqlSafe(sql))
        .bind(id)
        .bind(from)
        .bind(to)
        .bind(business_time_zone())
        .bind(advisor)
        .bind(principal.effective.person_id)
        .bind(limit + 1)
        .bind(offset)
        .bind(filter.topic_id)
        .bind(filter.kind)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::missing)?;
    tx.commit().await?;
    let next_offset = (entries.len() > limit as usize).then(|| {
        entries.pop();
        offset + limit
    });
    Ok(Json(Page {
        entries,
        next_offset,
        overview,
    }))
}
