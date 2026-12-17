use std::{sync::Arc, time::Duration};

use crate::{api::ApiResult, identity::lock_authorization, reports::progress};
use chrono::NaiveDate;
use sqlx::{PgConnection, PgPool};
use tokio::sync::RwLock;
use uuid::Uuid;

use super::alerts;

pub(crate) fn start(pool: PgPool, maintenance: Arc<RwLock<()>>) {
    tokio::spawn(async move {
        let mut last_day = None;
        loop {
            if let Ok(_running) = maintenance.try_read()
                && let Err(error) = tick(&pool, &mut last_day).await
            {
                eprintln!("科研提醒调度稍后重试 ({})", error.code);
            }
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
}

async fn tick(pool: &PgPool, last_day: &mut Option<NaiveDate>) -> ApiResult<()> {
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
    let mut tx = pool.begin().await?;
    lock_authorization(&mut tx).await?;
    let running: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(hashtextextended('research reminders', 0))",
    )
    .fetch_one(&mut *tx)
    .await?;
    if running {
        let students: Vec<Uuid> = sqlx::query_scalar(
            "SELECT student_id FROM labtrack.research_required_report
             WHERE NOT submitted AND (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')
                 >= week_start + interval '4 days 9 hours'
             UNION
             SELECT student_id FROM labtrack.research_inbox_alert WHERE state = 'active'
             ORDER BY student_id",
        )
        .fetch_all(&mut *tx)
        .await?;
        for &student in &students {
            progress::lock_student(&mut tx, student).await?;
        }
        reports(&mut tx, &students).await?;
        deliver_assigned(&mut tx, None, Some(&students)).await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn reports(db: &mut PgConnection, students: &[Uuid]) -> ApiResult<()> {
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
    sqlx::query(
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
    .await?;
    deliver_report_digests(db, students).await
}

async fn deliver_report_digests(db: &mut PgConnection, students: &[Uuid]) -> ApiResult<()> {
    sqlx::query(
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
    .await?;
    Ok(())
}

pub(crate) async fn transfer(db: &mut PgConnection, student: Uuid) -> ApiResult<()> {
    deliver_report_digests(db, &[student]).await?;
    deliver_assigned(db, Some(student), None).await
}

async fn deliver_assigned(
    db: &mut PgConnection,
    student: Option<Uuid>,
    locked: Option<&[Uuid]>,
) -> ApiResult<()> {
    sqlx::query(
        "WITH events (event_id, source_id, student_id, source_kind, message, occurred_at) AS (
            SELECT g.id, g.id, g.student_id, 'guidance', '收到一条私密指导消息', g.created_at
            FROM labtrack.guidance g
            WHERE g.created_by = g.student_id AND g.state <> 'resolved'
            UNION ALL
            SELECT a.id, a.id, a.student_id, 'research_alert', '有科研进展提醒待跟进', a.activated_at
            FROM labtrack.research_inbox_alert a WHERE a.state = 'active'
            UNION ALL
            SELECT a.followup_id, a.id, a.student_id, 'research_alert', '科研进展提醒复查已到期', transaction_timestamp()
            FROM labtrack.research_inbox_alert a WHERE a.state = 'active' AND a.review_on IS NOT NULL
         )
         INSERT INTO labtrack.notification
            (event_id, recipient_account_id, source_kind, source_id, message, created_at)
         SELECT e.event_id, account.id, e.source_kind, e.source_id, e.message, e.occurred_at
         FROM events e JOIN labtrack.research_advising assignment ON assignment.student_id = e.student_id
         JOIN labtrack.person advisor ON advisor.kind = 'advisor' AND advisor.in_group
              AND (assignment.advisor_id IS NULL OR assignment.advisor_id = advisor.id)
         JOIN labtrack.account account ON account.person_id = advisor.id AND account.enabled
         WHERE ($1::uuid IS NULL OR e.student_id = $1)
           AND (e.source_kind <> 'research_alert' OR $2::uuid[] IS NULL OR e.student_id = ANY($2))
         ON CONFLICT (event_id, recipient_account_id) DO NOTHING",
    )
    .bind(student)
    .bind(locked)
    .execute(db)
    .await?;
    Ok(())
}
