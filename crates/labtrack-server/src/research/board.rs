use std::collections::BTreeSet;

use crate::{
    api::{ApiError, ApiResult, Params, Search},
    identity::{App, Principal},
    meetings::EFFECTIVE_PRESENTATION,
    reports::progress,
    tasks::business_time_zone,
};
use axum::{Json, extract::State, http::HeaderMap};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, Postgres, Transaction};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Filter {
    offset: Option<i64>,
    limit: Option<i64>,
    name: Option<String>,
    advisor_id: Option<Uuid>,
    direction_id: Option<Uuid>,
    year: Option<i32>,
    mine: Option<bool>,
}

#[derive(Serialize)]
struct Counts {
    people: i64,
    items: i64,
}

#[derive(Serialize)]
pub(super) struct Page {
    rows: Value,
    total: i64,
    counts: Counts,
}

async fn advisor(
    app: &App,
    headers: &HeaderMap,
) -> ApiResult<(Transaction<'static, Postgres>, Principal)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    principal.full()?;
    if principal.effective.kind != "advisor" {
        return Err(ApiError::forbidden());
    }
    Ok((tx, principal))
}

// Both endpoints use the same current task facts and the same task business date.
const TASK_FACTS: &str = r#"
    SELECT t.assignee_id, t.id AS "taskId", t.title, t.due_date AS "dueDate", t.status,
           fact.closed, t.disposition_state = 'paused' AS paused, work.active,
           work.active
               AND COALESCE(t.due_date < (transaction_timestamp() AT TIME ZONE $1)::date, false) AS overdue,
           r.task_id IS NOT NULL AS "deadlineChangePending"
    FROM labtrack.task t JOIN students s ON s.id = t.assignee_id
    LEFT JOIN labtrack.task_deadline_request r ON r.task_id = t.id AND r.outcome = 'pending'
    CROSS JOIN LATERAL (SELECT t.status = 'completed' OR t.confirmation = 'declined' AS closed) AS fact
    CROSS JOIN LATERAL (SELECT NOT fact.closed AND t.disposition_state = 'active' AS active) AS work
    WHERE work.active OR r.task_id IS NOT NULL
"#;

fn recent_sources() -> String {
    format!(
        "LEFT JOIN LATERAL (
             SELECT j.journal_date AS date
             FROM labtrack.journal j WHERE j.student_id = s.id AND j.filled
             ORDER BY j.journal_date DESC LIMIT 1
         ) journal ON true
         LEFT JOIN LATERAL (
             SELECT pr.id AS presentation_id, m.id AS meeting_id, m.held_date AS date
             FROM labtrack.presentation pr
             JOIN labtrack.meeting m ON m.id = pr.meeting_id
             WHERE pr.presenter_id = s.id AND pr.kind = 'work' AND {EFFECTIVE_PRESENTATION}
               AND m.held_date <= (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date
               AND (m.held_at IS NULL OR m.held_at <= transaction_timestamp())
             ORDER BY m.held_date DESC, m.held_at DESC NULLS LAST, pr.id LIMIT 1
         ) work ON true"
    )
}

pub(super) async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<Page>> {
    let (mut tx, principal) = advisor(&app, &headers).await?;
    let offset = filter.offset.unwrap_or(0);
    let limit = filter.limit.unwrap_or(20);
    if offset < 0
        || !(1..=100).contains(&limit)
        || filter.year.is_some_and(|year| !(1..=9999).contains(&year))
        || filter
            .name
            .as_ref()
            .is_some_and(|name| name.contains('\0') || name.chars().count() > 200)
    {
        return Err(ApiError::invalid());
    }
    let name = filter
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty());
    let mine = filter
        .mine
        .unwrap_or(false)
        .then_some(principal.effective.person_id);
    let recent_sources = recent_sources();
    let (total, people, items, rows): (i64, i64, i64, Value) = sqlx::query_as(AssertSqlSafe(
        format!(
            r#"WITH students AS (
                SELECT p.id, p.name, p.advisor_id, p.degree,
                       NULLIF(left(p.enrollment_month, 4), '0000')::integer AS enrollment_year
                FROM labtrack.person p
                WHERE p.kind = 'student' AND p.in_group
                  AND ($2::text IS NULL OR strpos(p.name, $2) > 0)
                  AND ($3::uuid IS NULL OR p.advisor_id = $3)
                  AND ($4::uuid IS NULL OR p.direction_id = $4)
                  AND ($5::integer IS NULL OR left(p.enrollment_month, 4) = lpad($5::text, 4, '0'))
                  AND ($6::uuid IS NULL OR p.advisor_id = $6)
            ), task_facts AS ({TASK_FACTS}), task_counts AS (
                SELECT assignee_id,
                       count(*) FILTER (WHERE active AND status = 'pending_review') AS pending_review,
                       count(*) FILTER (WHERE "deadlineChangePending") AS deadline_change,
                       count(*) FILTER (WHERE overdue) AS overdue
                FROM task_facts GROUP BY assignee_id
            ), page AS (
                SELECT s.*, row_number() OVER (ORDER BY s.enrollment_year DESC NULLS LAST,
                    a.name COLLATE pg_catalog."zh-x-icu" NULLS LAST,
                    CASE s.degree WHEN 'bachelor' THEN 1 WHEN 'academic_master' THEN 2
                                  WHEN 'professional_master' THEN 3 WHEN 'phd' THEN 4 ELSE 5 END,
                    s.name COLLATE pg_catalog."zh-x-icu", s.id) AS roster_position
                FROM students s LEFT JOIN labtrack.person a ON a.id = s.advisor_id
                ORDER BY roster_position OFFSET $7 LIMIT $8
            )
            SELECT (SELECT count(*) FROM students),
                   count(*) FILTER (WHERE pending_review + deadline_change + overdue > 0),
                   COALESCE(sum(pending_review + deadline_change + overdue), 0)::bigint,
                   COALESCE((
                       SELECT jsonb_agg(jsonb_build_object(
                           'studentId', s.id, 'name', s.name, 'enrollmentYear', s.enrollment_year,
                           'thesisTitle', thesis.current_title, 'nextTask', next_task.item,
                           'lastJournalDate', journal.date, 'lastWorkDate', work.date,
                           'taskCounts', jsonb_build_object('pendingReview', COALESCE(c.pending_review, 0),
                               'deadlineChange', COALESCE(c.deadline_change, 0), 'overdue', COALESCE(c.overdue, 0))
                       ) ORDER BY s.roster_position)
                       FROM page s
                       LEFT JOIN labtrack.thesis_record thesis ON thesis.student_id = s.id
                       LEFT JOIN task_counts c ON c.assignee_id = s.id
                       LEFT JOIN LATERAL (
                           SELECT to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active'] AS item
                           FROM task_facts t WHERE t.assignee_id = s.id AND t.active
                           ORDER BY t."dueDate" NULLS LAST, t."taskId" LIMIT 1
                       ) next_task ON true
                       {recent_sources}
                   ), '[]'::jsonb)
            FROM task_counts"#
        ),
    ))
    .bind(business_time_zone())
    .bind(name)
    .bind(filter.advisor_id)
    .bind(filter.direction_id)
    .bind(filter.year)
    .bind(mine)
    .bind(offset)
    .bind(limit)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(Page {
        rows,
        total,
        counts: Counts { people, items },
    }))
}

pub(super) async fn detail(
    State(app): State<App>,
    headers: HeaderMap,
    Params(student_id): Params<Uuid>,
) -> ApiResult<Json<Value>> {
    let (mut tx, principal) = advisor(&app, &headers).await?;
    let recent_sources = recent_sources();
    let mut student: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        r#"WITH students AS (
            SELECT id FROM labtrack.person WHERE id = $2 AND kind = 'student' AND in_group
        ), task_facts AS ({TASK_FACTS})
        SELECT jsonb_build_object(
            'studentId', s.id,
            'tasks', COALESCE((SELECT jsonb_agg(to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active']
                                              ORDER BY t."dueDate" NULLS LAST, t."taskId")
                               FROM task_facts t WHERE t.active), '[]'::jsonb),
            'completedDeadlineChanges', COALESCE((
                SELECT jsonb_agg(to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active']
                                 ORDER BY t."dueDate" NULLS LAST, t."taskId")
                FROM task_facts t WHERE t.closed
            ), '[]'::jsonb),
            'sources', jsonb_build_object(
                'journal', CASE WHEN journal.date IS NOT NULL THEN jsonb_build_object('date', journal.date) END,
                'workPresentation', CASE WHEN work.presentation_id IS NOT NULL THEN jsonb_build_object(
                    'presentationId', work.presentation_id, 'meetingId', work.meeting_id, 'date', work.date
                ) END
            )
        ) || COALESCE((
            SELECT jsonb_build_object('pausedDeadlineChanges',
                jsonb_agg(to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active']
                          ORDER BY t."dueDate" NULLS LAST, t."taskId"))
            FROM task_facts t WHERE t.paused AND NOT t.closed AND t."deadlineChangePending"
            HAVING count(*) > 0
        ), '{{}}'::jsonb)
        FROM students s {recent_sources}"#,
    )))
    .bind(business_time_zone())
    .bind(student_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    progress::lock_student(&mut tx, student_id).await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT p.id FROM labtrack.weekly_report_effective_progress p
         LEFT JOIN labtrack.research_topic_main m ON m.student_id = $1
           AND m.ended_at IS NULL AND m.topic_id = p.effective_topic_id
         WHERE p.student_id = $1 AND p.effective_topic_id IS NOT NULL AND m.id IS NULL
         ORDER BY p.week_start DESC, p.created_at DESC, p.id",
    )
    .bind(student_id)
    .fetch_all(&mut *tx)
    .await?;
    let mut shown = BTreeSet::new();
    let other_topics: Vec<_> = progress::read_evidence(&mut tx, &principal, student_id, &ids)
        .await?
        .into_iter()
        .filter_map(|item| {
            let (topic, title) = item.visible_topic()?;
            shown.insert(topic).then(|| {
                json!({
                    "topicId": topic, "title": title, "weekStart": item.week_start,
                    "reportWeekStart": item.report_week_start, "conclusion": item.conclusion,
                })
            })
        })
        .collect();
    student["otherTopicProgress"] = json!(other_topics);
    tx.commit().await?;
    Ok(Json(student))
}
