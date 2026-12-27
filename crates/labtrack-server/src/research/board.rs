use super::inbox::{ALERT_HISTORY, ALERT_SUMMARY, advisor};

use crate::{
    api::{ApiError, ApiResult, Params, Search},
    identity::App,
    meetings::EFFECTIVE_PRESENTATION,
    tasks::business_time_zone,
};
use axum::{Json, extract::State, http::HeaderMap};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::AssertSqlSafe;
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
    todo: Option<TodoFilter>,
    attention: Option<AttentionFilter>,
    include_alert_history: Option<bool>,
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

#[derive(Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum TodoFilter {
    All,
    TopicConfirmation,
    TaskConfirmation,
    TaskTopicRequest,
    PendingReview,
    DeadlineChange,
    ReportReview,
    ThesisRequest,
    JournalEdit,
}

#[derive(Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum AttentionFilter {
    All,
    Overdue,
    NoProgress,
    MissingReport,
    VerifyProgress,
    RepeatedPlan,
    NoArrangement,
}

// Both endpoints use the same current task facts and the same task business date.
const TASK_FACTS: &str = r#"
    SELECT t.assignee_id, t.id AS "taskId", t.title, t.due_date AS "dueDate", t.status, t.confirmation, r.id AS request_id,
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

// The workbench only admits in-group advisers, who may read any student's submitted
// progress and topic titles. Select effective attribution with the conclusion itself.
const PROGRESS_FACTS: &str = r#"
    SELECT p.id, p.student_id, p.effective_topic_id AS topic_id, p.week_start, p.report_week_start,
           p.created_at, p.conclusion, COALESCE(thesis.current_title, t.title) AS title
    FROM labtrack.weekly_report_effective_progress p
    LEFT JOIN labtrack.research_topic t ON t.id = p.effective_topic_id
    LEFT JOIN labtrack.research_topic_main main ON main.topic_id = t.id AND main.ended_at IS NULL
    LEFT JOIN labtrack.thesis_record thesis ON thesis.student_id = main.student_id
"#;

const PROGRESS_VIEW: &str = r#"jsonb_build_object(
    'id', p.id, 'weekStart', p.week_start, 'reportWeekStart', p.report_week_start,
    'conclusion', p.conclusion, 'topicId', p.topic_id, 'title', p.title
)"#;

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
    let alert_history = if filter.include_alert_history.unwrap_or(true) {
        ALERT_HISTORY
    } else {
        "'[]'::jsonb"
    };
    // Truncate each period's latest possible start before checking full-week
    // eligibility. The newest qualifying period wins even after a student returns.
    let (total, people, items, rows): (i64, i64, i64, Value) =
        sqlx::query_as(AssertSqlSafe(format!(
            r#"WITH students AS (
                SELECT p.id, p.name, p.advisor_id, p.degree,
                       (assignment.advisor_id IS NULL OR assignment.advisor_id = $9) AS assigned,
                       NULLIF(left(p.enrollment_month, 4), '0000')::integer AS enrollment_year
                FROM labtrack.person p
                JOIN labtrack.research_advising assignment ON assignment.student_id = p.id
                WHERE ($2::text IS NULL OR strpos(p.name, $2) > 0)
                  AND ($3::uuid IS NULL OR p.advisor_id = $3)
                  AND ($4::uuid IS NULL OR p.direction_id = $4)
                  AND ($5::integer IS NULL OR left(p.enrollment_month, 4) = lpad($5::text, 4, '0'))
                  AND ($6::uuid IS NULL OR p.advisor_id = $6)
            ), task_facts AS ({TASK_FACTS}), task_counts AS (
                SELECT assignee_id,
                       count(*) FILTER (WHERE active AND status = 'pending_review') AS pending_review,
                       count(*) FILTER (WHERE "deadlineChangePending") AS deadline_change,
                       count(*) FILTER (WHERE overdue) AS overdue,
                       bool_or(active) AS has_active
                FROM task_facts GROUP BY assignee_id
            ), calendar AS (
                SELECT date_trunc('week', transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AS week
            ), reports AS (
                SELECT DISTINCT ON (m.student_id) m.student_id, w.week_start::date AS week_start,
                       r.id, r.version, COALESCE(r.submitted, false) AS submitted
                FROM labtrack.weekly_report_membership m
                JOIN students s ON s.id = m.student_id CROSS JOIN calendar c
                CROSS JOIN labtrack.weekly_report_settings settings
                CROSS JOIN LATERAL (
                    SELECT date_trunc('week', LEAST(c.week - interval '7 days',
                        (m.ended_at AT TIME ZONE 'Asia/Shanghai') - interval '7 days')) AS week_start
                ) w
                LEFT JOIN labtrack.weekly_report r
                    ON r.student_id = m.student_id AND r.week_start = w.week_start::date
                WHERE w.week_start >= GREATEST(m.started_at, settings.enabled_at) AT TIME ZONE 'Asia/Shanghai'
                ORDER BY m.student_id, w.week_start DESC
            ), plans AS (
                SELECT w.student_id, count(DISTINCT COALESCE(w.task_id, w.id)) AS planned,
                       count(DISTINCT COALESCE(w.task_id, w.id)) FILTER (WHERE w.carry_count > 0) AS repeated,
                       bool_or(w.result IS DISTINCT FROM 'completed' AND w.result IS DISTINCT FROM 'cancelled'
                               AND NOT w.deferred AND NOT EXISTS (
                                   SELECT FROM labtrack.weekly_item next WHERE next.previous_id = w.id
                               )) AS has_open
                FROM labtrack.weekly_item w JOIN students s ON s.id = w.student_id CROSS JOIN calendar c
                WHERE w.week_start = c.week
                GROUP BY w.student_id
            ), visible_alerts AS (
                SELECT a.* FROM labtrack.research_inbox_alert a
                JOIN students s ON s.id = a.student_id AND s.assigned
                WHERE a.assessment = 'active'
            ), todos (student_id, kind, id, title, owner, task_id, date) AS (
                SELECT t.owner_id, 'topic_confirmation', t.id, t.title, 'advisor', NULL::uuid, NULL::date
                FROM labtrack.research_topic t JOIN students s ON s.id = t.owner_id WHERE t.state = 'proposed'
                UNION ALL
                SELECT t.assignee_id, item.kind, COALESCE(item.id, t."taskId"), t.title, item.owner,
                       t."taskId", t."dueDate"
                FROM task_facts t
                CROSS JOIN LATERAL (VALUES
                    ('task_confirmation', NULL::uuid, 'advisor', t.active AND t.confirmation = 'pending'),
                    ('pending_review', NULL, 'advisor', t.active AND t.status = 'pending_review'),
                    ('deadline_change', t.request_id, 'advisor', t."deadlineChangePending"),
                    ('overdue', NULL, 'student', t.overdue)
                ) AS item(kind, id, owner, applies)
                WHERE item.applies
                UNION
                SELECT t.assignee_id, 'task_topic_request', r.id, topic.title, 'advisor', NULL, NULL
                FROM labtrack.task_topic_request r JOIN labtrack.research_topic topic ON topic.id = r.topic_id
                JOIN labtrack.task_topic_request_item item ON item.request_id = r.id
                JOIN labtrack.task t ON t.id = item.task_id JOIN students s ON s.id = t.assignee_id
                WHERE r.state = 'pending'
                UNION ALL
                SELECT r.student_id, 'report_review', r.id, '待阅周报', 'advisor', NULL, r.week_start
                FROM labtrack.weekly_report r JOIN students s ON s.id = r.student_id
                WHERE s.assigned AND r.submitted AND NOT EXISTS (
                    SELECT FROM labtrack.weekly_report_read seen
                    WHERE seen.report_id = r.id AND seen.version = r.version AND seen.advisor_account_id = $10
                )
                UNION ALL
                SELECT r.student_id, 'missing_report', COALESCE(r.id, r.student_id), '缺周报', 'student', NULL, r.week_start
                FROM reports r JOIN students s ON s.id = r.student_id
                WHERE s.assigned AND NOT r.submitted AND NOT EXISTS (
                    SELECT FROM visible_alerts a WHERE a.student_id = r.student_id
                    AND a.reason = 'missing_report' AND a.assessment = 'active'
                )
                UNION ALL
                SELECT c.student_id, 'thesis_request', c.id, c.proposed_title, 'advisor', NULL, NULL
                FROM labtrack.thesis_change c JOIN students s ON s.id = c.student_id
                WHERE c.outcome = 'pending' AND (s.advisor_id = $9 OR $13)
                UNION ALL
                SELECT j.student_id, 'journal_edit', r.id, '待审日志修改', 'advisor', NULL, j.journal_date
                FROM labtrack.journal_request r JOIN labtrack.journal j ON j.id = r.journal_id
                JOIN students s ON s.id = j.student_id WHERE r.status = 'pending'
            ), todo_counts AS (
                SELECT student_id, count(*) AS amount, array_agg(kind) AS kinds,
                       bool_or(owner = 'advisor') AS has_advisor,
                       bool_or(owner = 'student') AS has_attention
                FROM todos GROUP BY student_id
            ), alert_counts AS (
                SELECT student_id, count(*) AS amount, array_agg(reason) AS reasons
                FROM visible_alerts WHERE state = 'active' GROUP BY student_id
            ), matched AS (
                SELECT s.*, COALESCE(t.amount, 0) + COALESCE(a.amount, 0) AS amount,
                       COALESCE(p.planned, 0) AS planned, COALESCE(p.repeated, 0) AS repeated
                FROM students s LEFT JOIN todo_counts t ON t.student_id = s.id
                LEFT JOIN alert_counts a ON a.student_id = s.id
                LEFT JOIN plans p ON p.student_id = s.id
                LEFT JOIN task_counts tc ON tc.assignee_id = s.id
                WHERE ($11::text IS NULL OR ($11 = 'all' AND t.has_advisor)
                       OR ($11 <> 'all' AND $11 = ANY(t.kinds)))
                  AND ($12::text IS NULL
                       OR ($12 = 'all' AND (t.has_attention OR a.amount > 0))
                       OR ($12 = 'repeated_plan' AND p.repeated > 0)
                       OR ($12 = 'no_arrangement' AND NOT COALESCE(p.has_open, false) AND NOT COALESCE(tc.has_active, false))
                       OR ($12 = ANY(a.reasons))
                       OR ($12 IN ('overdue', 'missing_report') AND $12 = ANY(t.kinds)))
            ), page AS (
                SELECT s.*, row_number() OVER (ORDER BY s.enrollment_year DESC NULLS LAST,
                    a.name COLLATE pg_catalog."zh-x-icu" NULLS LAST,
                    CASE s.degree WHEN 'bachelor' THEN 1 WHEN 'academic_master' THEN 2
                                  WHEN 'professional_master' THEN 3 WHEN 'phd' THEN 4 ELSE 5 END,
                    s.name COLLATE pg_catalog."zh-x-icu", s.id) AS roster_position
                FROM matched s LEFT JOIN labtrack.person a ON a.id = s.advisor_id
                ORDER BY roster_position OFFSET $7 LIMIT $8
            ), progress_facts AS NOT MATERIALIZED ({PROGRESS_FACTS})
            SELECT count(*), count(*) FILTER (WHERE amount > 0),
                   (SELECT count(DISTINCT (t.kind, t.id)) FROM todos t JOIN matched s ON s.id = t.student_id)
                   + (SELECT count(*) FROM visible_alerts a JOIN matched s ON s.id = a.student_id WHERE a.state = 'active'),

                   COALESCE((
                       SELECT jsonb_agg(jsonb_build_object(
                           'studentId', s.id, 'name', s.name, 'enrollmentYear', s.enrollment_year,
                           'thesisTitle', thesis.current_title, 'nextTask', next_task.item,
                           'lastJournalDate', journal.date, 'lastWorkDate', work.date,
                           'progress', progress.item, 'mainProgress', main_progress.item,
                           'report', CASE WHEN report.week_start IS NOT NULL THEN jsonb_build_object(
                               'weekStart', report.week_start, 'state', CASE WHEN report.submitted THEN 'submitted' ELSE 'missing' END,
                               'version', CASE WHEN report.submitted THEN report.version END, 'readAt', report_seen.read_at
                           ) END,
                           'weekPlan', jsonb_build_object('weekStart', calendar.week,
                               'plannedCount', s.planned, 'repeatedCount', s.repeated),
                           'todos', COALESCE(todo.items, '[]'::jsonb),
                           'alerts', COALESCE(alert.items, '[]'::jsonb),
                           'taskCounts', jsonb_build_object('pendingReview', COALESCE(c.pending_review, 0),
                               'deadlineChange', COALESCE(c.deadline_change, 0), 'overdue', COALESCE(c.overdue, 0))
                       ) ORDER BY s.roster_position)
                       FROM page s CROSS JOIN calendar
                       LEFT JOIN labtrack.thesis_record thesis ON thesis.student_id = s.id
                       LEFT JOIN task_counts c ON c.assignee_id = s.id
                       LEFT JOIN reports report ON report.student_id = s.id
                       LEFT JOIN labtrack.weekly_report_read report_seen ON report_seen.report_id = report.id
                           AND report_seen.version = report.version AND report_seen.advisor_account_id = $10
                       LEFT JOIN labtrack.research_topic_main main ON main.student_id = s.id AND main.ended_at IS NULL
                       LEFT JOIN LATERAL (
                           SELECT {PROGRESS_VIEW} AS item FROM progress_facts p WHERE p.student_id = s.id
                           ORDER BY p.week_start DESC, p.created_at DESC, p.id LIMIT 1
                       ) progress ON true
                       LEFT JOIN LATERAL (
                           SELECT {PROGRESS_VIEW} AS item FROM progress_facts p
                           WHERE p.student_id = s.id AND p.topic_id = main.topic_id
                           ORDER BY p.week_start DESC, p.created_at DESC, p.id LIMIT 1
                       ) main_progress ON true
                       LEFT JOIN LATERAL (
                           SELECT to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active', 'confirmation', 'request_id'] AS item
                           FROM task_facts t WHERE t.assignee_id = s.id AND t.active
                           ORDER BY t."dueDate" NULLS LAST, t."taskId" LIMIT 1
                       ) next_task ON true
                       LEFT JOIN LATERAL (
                           SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                               'kind', t.kind, 'id', t.id, 'title', t.title, 'owner', t.owner,
                               'taskId', t.task_id, 'date', t.date
                           )) ORDER BY t.kind, t.date, t.id) AS items
                           FROM todos t WHERE t.student_id = s.id
                       ) todo ON true
                       LEFT JOIN LATERAL (
                           SELECT jsonb_agg(jsonb_build_object({ALERT_SUMMARY}, 'history', {alert_history})
                               ORDER BY a.state, a.reason, a.id) AS items
                           FROM visible_alerts a
                           LEFT JOIN labtrack.research_alert_read seen ON seen.alert_id = a.id AND seen.account_id = $10
                           WHERE a.student_id = s.id AND a.state <> 'resolved'
                       ) alert ON true
                       {recent_sources}
                   ), '[]'::jsonb)
            FROM matched"#,
        )))
        .bind(business_time_zone())
        .bind(name)
        .bind(filter.advisor_id)
        .bind(filter.direction_id)
        .bind(filter.year)
        .bind(mine)
        .bind(offset)
        .bind(limit)
        .bind(principal.effective.person_id)
        .bind(principal.effective.account_id)
        .bind(filter.todo)
        .bind(filter.attention)
        .bind(principal.is_admin())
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
    let (mut tx, _) = advisor(&app, &headers).await?;
    let recent_sources = recent_sources();
    let student: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        r#"WITH students AS (
            SELECT id FROM labtrack.person WHERE id = $2 AND kind = 'student' AND in_group
        ), task_facts AS ({TASK_FACTS}), progress_facts AS NOT MATERIALIZED ({PROGRESS_FACTS})
        SELECT jsonb_build_object(
            'studentId', s.id,
            'otherTopicProgress', COALESCE((
                SELECT jsonb_agg(p.item ORDER BY p.week_start DESC, p.created_at DESC, p.id)
                FROM (
                    SELECT DISTINCT ON (p.topic_id) p.id, p.week_start, p.created_at,
                           jsonb_build_object('topicId', p.topic_id, 'title', p.title, 'weekStart', p.week_start,
                               'reportWeekStart', p.report_week_start, 'conclusion', p.conclusion) AS item
                    FROM progress_facts p
                    WHERE p.student_id = s.id AND p.topic_id IS NOT NULL AND NOT EXISTS (
                        SELECT FROM labtrack.research_topic_main m
                        WHERE m.student_id = s.id AND m.topic_id = p.topic_id AND m.ended_at IS NULL
                    )
                    ORDER BY p.topic_id, p.week_start DESC, p.created_at DESC, p.id
                ) p
            ), '[]'::jsonb),
            'tasks', COALESCE((SELECT jsonb_agg(to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active', 'confirmation', 'request_id']
                                              ORDER BY t."dueDate" NULLS LAST, t."taskId")
                               FROM task_facts t WHERE t.active), '[]'::jsonb),
            'completedDeadlineChanges', COALESCE((
                SELECT jsonb_agg(to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active', 'confirmation', 'request_id']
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
                jsonb_agg(to_jsonb(t) - ARRAY['assignee_id', 'closed', 'paused', 'active', 'confirmation', 'request_id']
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
    tx.commit().await?;
    Ok(Json(student))
}
