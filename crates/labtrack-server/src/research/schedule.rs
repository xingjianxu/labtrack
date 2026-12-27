use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use crate::{api::ApiResult, identity::lock_authorization, reports::progress};
use chrono::NaiveDate;
use sqlx::{AssertSqlSafe, PgConnection, PgPool};
use tokio::sync::RwLock;
use uuid::Uuid;

use super::alerts;

const RECHECK_INTERVAL: Duration = Duration::from_secs(300);
const BATCH_SIZE: usize = 16;

const ALERT_EVENTS: &str = "
    SELECT a.id, a.id, a.student_id, '有科研进展提醒待跟进', a.activated_at
    FROM labtrack.research_inbox_alert a WHERE a.assessment = 'active' AND a.state = 'active'
    UNION ALL
    SELECT a.followup_id, a.id, a.student_id, '科研进展提醒复查已到期', transaction_timestamp()
    FROM labtrack.research_inbox_alert a
    WHERE a.assessment = 'active' AND a.state = 'active' AND a.review_on IS NOT NULL
";

pub(crate) fn start(pool: PgPool, maintenance: Arc<RwLock<()>>) {
    tokio::spawn(async move {
        let mut last_day = None;
        let mut last_recheck: Option<Instant> = None;
        let metrics = std::env::var_os("LABTRACK_RESEARCH_SCHEDULE_METRICS").is_some();
        loop {
            if let Ok(_running) = maintenance.try_read()
                && let Err(error) = tick(&pool, &mut last_day, &mut last_recheck, metrics).await
            {
                eprintln!("科研提醒调度稍后重试 ({})", error.code);
            }
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
}

// Between reconciliations only the two weeks whose submission deadlines can
// change are inspected. The same membership rule applies to both read paths.
async fn candidates(pool: &PgPool, reconcile: bool) -> ApiResult<Vec<(Uuid, bool, bool)>> {
    Ok(sqlx::query_as(AssertSqlSafe(format!(
        "WITH calendar AS (
            SELECT (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai') AS local,
                   date_trunc('week', transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AS week
         ), missing AS (
            SELECT r.student_id, r.week_start
            FROM labtrack.research_required_report r CROSS JOIN calendar c
            WHERE $1 AND NOT r.submitted AND r.week_start <= c.week
            UNION ALL
            SELECT m.student_id, w.week_start
            FROM labtrack.weekly_report_membership m
            JOIN labtrack.research_advising assignment ON assignment.student_id = m.student_id
            CROSS JOIN labtrack.weekly_report_settings settings CROSS JOIN calendar c
            CROSS JOIN LATERAL (VALUES (c.week), (c.week - 7)) w(week_start)
            LEFT JOIN labtrack.weekly_report r ON r.student_id = m.student_id AND r.week_start = w.week_start
            WHERE NOT $1 AND NOT COALESCE(r.submitted, false)
              AND w.week_start >= GREATEST(m.started_at, settings.enabled_at) AT TIME ZONE 'Asia/Shanghai'
              AND (m.ended_at IS NULL OR w.week_start + 7 <= m.ended_at AT TIME ZONE 'Asia/Shanghai')
         ), digest_members AS (
            SELECT m.student_id, m.week_start, assignment.advisor_id,
                   COALESCE(assignment.advisor_id::text, '') AS scope
            FROM missing m CROSS JOIN calendar c
            JOIN labtrack.research_advising assignment ON assignment.student_id = m.student_id
            WHERE m.week_start < c.week
         ), pending_digests AS MATERIALIZED (
            SELECT g.week_start, g.scope
            FROM (SELECT DISTINCT week_start, advisor_id, scope FROM digest_members) g
            LEFT JOIN labtrack.research_schedule_event e ON e.kind = 'report_missing_digest' AND e.week_start = g.week_start
            WHERE e.id IS NULL OR EXISTS (
                SELECT FROM labtrack.person advisor JOIN labtrack.account recipient
                    ON recipient.person_id = advisor.id AND recipient.enabled
                WHERE advisor.kind = 'advisor' AND advisor.in_group
                  AND (g.advisor_id IS NULL OR g.advisor_id = advisor.id)
                  AND NOT EXISTS (
                      SELECT FROM labtrack.notification n WHERE n.event_id = e.id AND n.recipient_account_id = recipient.id
                  )
            )
         ), report_pending AS (
            SELECT m.student_id
            FROM missing m CROSS JOIN calendar c
            LEFT JOIN labtrack.research_schedule_event e ON e.student_id = m.student_id AND e.week_start = m.week_start
                AND e.kind = CASE WHEN m.week_start < c.week THEN 'report_unsubmitted' ELSE 'report_due' END
            LEFT JOIN labtrack.account recipient ON recipient.person_id = m.student_id AND recipient.enabled
            LEFT JOIN labtrack.notification receipt ON receipt.event_id = e.id AND receipt.recipient_account_id = recipient.id
            WHERE (m.week_start < c.week OR c.local >= c.week + interval '4 days 9 hours')
              AND (e.id IS NULL OR (recipient.id IS NOT NULL AND receipt.event_id IS NULL))
            UNION
            SELECT m.student_id
            FROM digest_members m JOIN pending_digests g USING (week_start, scope)
         ), alert_events (event_id, source_id, student_id, message, occurred_at) AS ({ALERT_EVENTS}),
         alert_pending AS (
            SELECT DISTINCT e.student_id FROM alert_events e
            JOIN labtrack.research_advising assignment ON assignment.student_id = e.student_id
            JOIN labtrack.person advisor ON advisor.kind = 'advisor' AND advisor.in_group
                AND (assignment.advisor_id IS NULL OR assignment.advisor_id = advisor.id)
            JOIN labtrack.account recipient ON recipient.person_id = advisor.id AND recipient.enabled
            WHERE NOT EXISTS (
                SELECT FROM labtrack.notification n WHERE n.event_id = e.event_id AND n.recipient_account_id = recipient.id
            )
         )
         SELECT COALESCE(r.student_id, a.student_id), r.student_id IS NOT NULL, a.student_id IS NOT NULL
         FROM report_pending r FULL JOIN alert_pending a ON a.student_id = r.student_id
         ORDER BY 1"
    )))
    .bind(reconcile)
    .fetch_all(pool)
    .await?)
}

async fn tick(
    pool: &PgPool,
    last_day: &mut Option<NaiveDate>,
    last_recheck: &mut Option<Instant>,
    metrics: bool,
) -> ApiResult<()> {
    let today: NaiveDate =
        sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date")
            .fetch_one(pool)
            .await?;
    if *last_day != Some(today) {
        let students: Vec<Uuid> = sqlx::query_scalar(
            "SELECT student_id FROM labtrack.research_advising ORDER BY student_id",
        )
        .fetch_all(pool)
        .await?;
        for student in students {
            let mut tx = pool.begin().await?;
            lock_authorization(&mut tx).await?;
            let enrolled: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT FROM labtrack.research_advising WHERE student_id = $1)",
            )
            .bind(student)
            .fetch_one(&mut *tx)
            .await?;
            if enrolled {
                alerts::refresh_student(&mut tx, student).await?;
            }
            tx.commit().await?;
        }
        *last_day = Some(today);
    }

    let reconcile = last_recheck.is_none_or(|last| last.elapsed() >= RECHECK_INTERVAL);
    let scan = Instant::now();
    let candidates = candidates(pool, reconcile).await?;
    let scan_time = scan.elapsed();
    let mut sent = 0;
    let mut transaction_time = Duration::ZERO;
    let mut lock_time = Duration::ZERO;
    for batch in candidates.chunks(BATCH_SIZE) {
        let start = Instant::now();
        let mut tx = pool.begin().await?;
        let lock = Instant::now();
        lock_authorization(&mut tx).await?;
        let claimed: bool = sqlx::query_scalar(
            "SELECT pg_try_advisory_xact_lock(hashtextextended('research reminders', 0))",
        )
        .fetch_one(&mut *tx)
        .await?;
        if !claimed {
            return Ok(());
        }
        let mut reports_waiting = Vec::new();
        let mut alerts_waiting = Vec::new();
        for &(student, report, alert) in batch {
            progress::lock_student(&mut tx, student).await?;
            if report {
                reports_waiting.push(student);
            }
            if alert {
                alerts_waiting.push(student);
            }
        }
        lock_time += lock.elapsed();
        if !reports_waiting.is_empty() {
            sent += reports(&mut tx, &reports_waiting).await?;
        }
        if !alerts_waiting.is_empty() {
            sent += deliver_assigned(&mut tx, &alerts_waiting).await?;
        }
        tx.commit().await?;
        transaction_time += start.elapsed();
    }
    if reconcile {
        *last_recheck = Some(Instant::now());
    }
    if metrics {
        eprintln!(
            "科研提醒调度 reconcile={reconcile} candidates={} deliveries={sent} scan_ms={} transaction_ms={} lock_ms={}",
            candidates.len(),
            scan_time.as_millis(),
            transaction_time.as_millis(),
            lock_time.as_millis(),
        );
    }
    Ok(())
}

async fn reports(db: &mut PgConnection, students: &[Uuid]) -> ApiResult<u64> {
    sqlx::query(
        "WITH calendar AS (
            SELECT transaction_timestamp() AT TIME ZONE 'Asia/Shanghai' AS local,
                   date_trunc('week', transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AS week
         ), events (kind, student_id, week_start) AS (
            SELECT CASE WHEN r.week_start < c.week THEN 'report_unsubmitted' ELSE 'report_due' END,
                   r.student_id, r.week_start
            FROM labtrack.research_required_report r CROSS JOIN calendar c
            WHERE r.student_id = ANY($1) AND NOT r.submitted
              AND (r.week_start < c.week OR c.local >= c.week + interval '4 days 9 hours')
            UNION
            SELECT 'report_missing_digest', NULL, r.week_start
            FROM labtrack.research_required_report r CROSS JOIN calendar c
            WHERE r.student_id = ANY($1) AND NOT r.submitted AND r.week_start < c.week
         )
         INSERT INTO labtrack.research_schedule_event (kind, student_id, week_start)
         SELECT kind, student_id, week_start FROM events ON CONFLICT DO NOTHING",
    )
    .bind(students)
    .execute(&mut *db)
    .await?;
    let sent = sqlx::query(
        "INSERT INTO labtrack.notification
            (event_id, recipient_account_id, source_kind, source_id, message, created_at)
         SELECT e.id, account.id, 'weekly_report_reminder', e.id,
                CASE e.kind WHEN 'report_due' THEN '本周科研周报待提交' ELSE '请补交科研周报' END,
                transaction_timestamp()
         FROM labtrack.research_schedule_event e
         JOIN labtrack.research_required_report r ON r.week_start = e.week_start AND r.student_id = e.student_id
         JOIN labtrack.account account ON account.person_id = r.student_id AND account.enabled
         WHERE r.student_id = ANY($1) AND NOT r.submitted AND
               (e.kind = 'report_unsubmitted' OR e.week_start = date_trunc('week',
                    transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date)
         ON CONFLICT (event_id, recipient_account_id) DO NOTHING",
    )
    .bind(students)
    .execute(&mut *db)
    .await?.rows_affected();
    Ok(sent + deliver_report_digests(db, students).await?)
}

async fn deliver_report_digests(db: &mut PgConnection, students: &[Uuid]) -> ApiResult<u64> {
    Ok(sqlx::query(
        "INSERT INTO labtrack.notification
            (event_id, recipient_account_id, source_kind, source_id, message, created_at)
         SELECT DISTINCT e.id, account.id, 'weekly_report_missing', e.id,
                '有应报学生尚未提交科研周报', transaction_timestamp()
         FROM labtrack.research_schedule_event e
         JOIN labtrack.research_required_report r ON r.week_start = e.week_start AND NOT r.submitted
         JOIN labtrack.research_advising assignment ON assignment.student_id = r.student_id
         JOIN labtrack.person advisor ON advisor.kind = 'advisor' AND advisor.in_group
             AND (assignment.advisor_id IS NULL OR assignment.advisor_id = advisor.id)
         JOIN labtrack.account account ON account.person_id = advisor.id AND account.enabled
         WHERE e.kind = 'report_missing_digest' AND r.student_id = ANY($1)
         ON CONFLICT (event_id, recipient_account_id) DO NOTHING",
    )
    .bind(students)
    .execute(db)
    .await?
    .rows_affected())
}

pub(crate) async fn transfer(db: &mut PgConnection, student: Uuid) -> ApiResult<()> {
    deliver_report_digests(db, &[student]).await?;
    deliver_assigned(db, &[student]).await?;
    Ok(())
}

async fn deliver_assigned(db: &mut PgConnection, students: &[Uuid]) -> ApiResult<u64> {
    Ok(sqlx::query(AssertSqlSafe(format!(
        "WITH events (event_id, source_id, student_id, message, occurred_at) AS ({ALERT_EVENTS})
         INSERT INTO labtrack.notification
            (event_id, recipient_account_id, source_kind, source_id, message, created_at)
         SELECT e.event_id, account.id, 'research_alert', e.source_id, e.message, e.occurred_at
         FROM events e JOIN labtrack.research_advising assignment ON assignment.student_id = e.student_id
         JOIN labtrack.person advisor ON advisor.kind = 'advisor' AND advisor.in_group
              AND (assignment.advisor_id IS NULL OR assignment.advisor_id = advisor.id)
         JOIN labtrack.account account ON account.person_id = advisor.id AND account.enabled
         WHERE e.student_id = ANY($1)
         ON CONFLICT (event_id, recipient_account_id) DO NOTHING"
    )))
    .bind(students)
    .execute(db)
    .await?.rows_affected())
}
