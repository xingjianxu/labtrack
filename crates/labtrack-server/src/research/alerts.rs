use std::collections::{BTreeMap, BTreeSet};

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Days, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, Postgres, Transaction, types::Json as SqlJson};
use uuid::Uuid;

use crate::{
    api::{ApiError, ApiResult, Body, Search},
    audit,
    identity::{App, Principal},
    reports::{self, progress},
};

use super::calendar::{latest_due_weeks, week_due_at};

#[cfg(test)]
mod tests;

#[derive(Clone, Debug)]
pub(crate) struct WeekFact {
    pub(crate) student_id: Uuid,
    pub(crate) topic_id: Option<Uuid>,
    pub(crate) week_start: NaiveDate,
    pub(crate) due_at: DateTime<Utc>,
    pub(crate) required: bool,
    pub(crate) exempt: bool,
    pub(crate) submitted: bool,
    pub(crate) progress_ids: Vec<Uuid>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AlertScope {
    Student,
    Main,
}

impl AlertScope {
    fn for_topic(topic: Option<Uuid>) -> Self {
        if topic.is_some() {
            Self::Main
        } else {
            Self::Student
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub(crate) enum AlertReason {
    NoProgress,
    MissingReport,
    VerifyProgress,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AlertDecision {
    pub(crate) student_id: Uuid,
    pub(crate) topic_id: Option<Uuid>,
    pub(crate) scope: AlertScope,
    pub(crate) reason: AlertReason,
    pub(crate) weeks: [NaiveDate; 2],
}

struct WeekStatus {
    required: bool,
    exempt: bool,
    submitted: bool,
    has_progress: bool,
}

fn pair_reasons(scope: AlertScope, weeks: [WeekStatus; 2]) -> impl Iterator<Item = AlertReason> {
    let required = weeks.iter().all(|week| week.required && !week.exempt);
    let missing = weeks.iter().any(|week| !week.submitted);
    let no_progress = weeks.iter().all(|week| !week.has_progress);
    [
        (required && missing && scope == AlertScope::Student).then_some(AlertReason::MissingReport),
        (required && no_progress).then_some(if missing {
            AlertReason::VerifyProgress
        } else {
            AlertReason::NoProgress
        }),
    ]
    .into_iter()
    .flatten()
}

/// `facts` supplies one row per student, scope and week, including ineligible weeks.
pub(crate) fn evaluate_weeks(as_of: DateTime<Utc>, facts: &[WeekFact]) -> Vec<AlertDecision> {
    let mut by_scope = BTreeMap::<_, Vec<_>>::new();
    for fact in facts.iter().filter(|fact| fact.due_at <= as_of) {
        by_scope
            .entry((fact.student_id, fact.topic_id))
            .or_default()
            .push(fact);
    }
    let mut decisions = Vec::new();
    for ((student_id, topic_id), mut group) in by_scope {
        group.sort_unstable_by_key(|fact| std::cmp::Reverse(fact.week_start));
        let [latest, preceding, ..] = group.as_slice() else {
            continue;
        };
        if preceding.week_start.checked_add_days(Days::new(7)) != Some(latest.week_start) {
            continue;
        }
        let weeks = [preceding.week_start, latest.week_start];
        let scope = AlertScope::for_topic(topic_id);
        let status = [*preceding, *latest].map(|fact| WeekStatus {
            required: fact.required,
            exempt: fact.exempt,
            submitted: fact.submitted,
            has_progress: !fact.progress_ids.is_empty(),
        });
        decisions.extend(pair_reasons(scope, status).map(|reason| AlertDecision {
            student_id,
            topic_id,
            scope,
            reason,
            weeks,
        }));
    }
    decisions
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum AlertState {
    Active,
    Resolved,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
struct WeekSnapshot {
    week_start: NaiveDate,
    required: bool,
    exempt: bool,
    report_version: Option<i64>,
    progress_ids: Vec<Uuid>,
}

impl WeekSnapshot {
    fn fact(&self, student_id: Uuid, topic_id: Option<Uuid>) -> WeekFact {
        WeekFact {
            student_id,
            topic_id,
            week_start: self.week_start,
            due_at: week_due_at(self.week_start),
            required: self.required,
            exempt: self.exempt,
            submitted: self.report_version.is_some(),
            progress_ids: self.progress_ids.clone(),
        }
    }

    fn status(&self) -> WeekStatus {
        WeekStatus {
            required: self.required,
            exempt: self.exempt,
            submitted: self.report_version.is_some(),
            has_progress: !self.progress_ids.is_empty(),
        }
    }
}

type Snapshot = [WeekSnapshot; 2];

struct CalendarWeek {
    evidence: WeekSnapshot,
    required_now: bool,
}

impl CalendarWeek {
    fn current_evidence(&self) -> WeekSnapshot {
        WeekSnapshot {
            required: self.required_now,
            ..self.evidence.clone()
        }
    }
}

async fn snapshots(
    db: &mut PgConnection,
    student: Uuid,
    first: NaiveDate,
    last: NaiveDate,
) -> ApiResult<BTreeMap<Option<Uuid>, Vec<CalendarWeek>>> {
    #[derive(sqlx::FromRow)]
    struct Row {
        topic_id: Option<Uuid>,
        week_start: NaiveDate,
        required: bool,
        required_now: bool,
        exempt: bool,
        report_version: Option<i64>,
        progress_ids: Vec<Uuid>,
    }

    let rows: Vec<Row> = sqlx::query_as(
        "WITH weeks AS (
             SELECT week, week::timestamp AT TIME ZONE 'Asia/Shanghai' AS starts,
                    (week + 7)::timestamp AT TIME ZONE 'Asia/Shanghai' AS ends
             FROM generate_series(0, ($3::date - $2::date) / 7) offsets(n)
             CROSS JOIN LATERAL (SELECT $2::date + n * 7 AS week) bounds
         ), main AS (
             SELECT m.topic_id, GREATEST(m.started_at, p.started_at) AS started_at
             FROM labtrack.research_topic_main m
             JOIN labtrack.research_topic_period p ON p.topic_id = m.topic_id
             WHERE m.student_id = $1 AND m.ended_at IS NULL
               AND p.state = 'active' AND p.ended_at IS NULL
         ), scopes AS (
             SELECT NULL::uuid AS topic_id
             UNION SELECT topic_id FROM main
             UNION SELECT topic_id FROM labtrack.research_progress_alert
                 WHERE student_id = $1 AND state = 'active'
         )
         SELECT s.topic_id, w.week AS week_start,
                e.enabled_at <= w.starts AND EXISTS (
                    SELECT 1 FROM labtrack.weekly_report_membership past
                    WHERE past.student_id = $1 AND past.started_at <= w.starts
                      AND (past.ended_at IS NULL OR past.ended_at >= w.ends)
                ) AND (s.topic_id IS NULL OR EXISTS (
                    SELECT 1 FROM labtrack.research_topic_main previous_main
                    JOIN labtrack.research_topic_period p ON p.topic_id = previous_main.topic_id
                    WHERE previous_main.student_id = $1 AND previous_main.topic_id = s.topic_id
                      AND previous_main.started_at <= w.starts
                      AND (previous_main.ended_at IS NULL OR previous_main.ended_at >= w.ends)
                      AND p.state = 'active' AND p.started_at <= w.starts
                      AND (p.ended_at IS NULL OR p.ended_at >= w.ends)
                )) AS required,
                COALESCE(e.enabled_at <= w.starts AND m.started_at <= w.starts
                    AND (s.topic_id IS NULL OR main.started_at <= w.starts), false) AS required_now,
                EXISTS (SELECT 1 FROM labtrack.research_progress_exemption x
                    WHERE x.student_id = $1 AND x.topic_id IS NOT DISTINCT FROM s.topic_id
                      AND x.starts_on < w.week + 7 AND x.ends_on >= w.week) AS exempt,
                r.version AS report_version,
                ARRAY(SELECT p.id FROM labtrack.weekly_report_effective_progress p
                    WHERE p.student_id = $1 AND p.week_start = w.week
                      AND (s.topic_id IS NULL OR p.effective_topic_id = s.topic_id)
                    ORDER BY p.id) AS progress_ids
         FROM scopes s CROSS JOIN weeks w CROSS JOIN labtrack.weekly_report_settings e
         LEFT JOIN main ON main.topic_id = s.topic_id
         LEFT JOIN labtrack.weekly_report_membership m ON m.student_id = $1 AND m.ended_at IS NULL
         LEFT JOIN labtrack.weekly_report r ON r.student_id = $1 AND r.week_start = w.week AND r.submitted
         ORDER BY s.topic_id NULLS FIRST, w.week",
    )
    .bind(student)
    .bind(first)
    .bind(last)
    .fetch_all(db)
    .await?;
    let mut by_topic = BTreeMap::<_, Vec<_>>::new();
    for row in rows {
        by_topic
            .entry(row.topic_id)
            .or_default()
            .push(CalendarWeek {
                required_now: row.required_now,
                evidence: WeekSnapshot {
                    week_start: row.week_start,
                    required: row.required,
                    exempt: row.exempt,
                    report_version: row.report_version,
                    progress_ids: row.progress_ids,
                },
            });
    }
    Ok(by_topic)
}

#[derive(sqlx::FromRow)]
struct ActiveAlert {
    id: Uuid,
    topic_id: Option<Uuid>,
    reason: AlertReason,
    version: i64,
    evidence: SqlJson<Snapshot>,
}

fn missed_interruption(alert: &ActiveAlert, timeline: &[CalendarWeek]) -> Option<Snapshot> {
    let last_observed = alert.evidence[1].week_start;
    let scope = AlertScope::for_topic(alert.topic_id);
    let [elapsed @ .., _current] = timeline else {
        return None;
    };
    elapsed
        .windows(2)
        .find(|pair| {
            pair[1].evidence.week_start > last_observed
                && !pair_reasons(
                    scope,
                    [pair[0].evidence.status(), pair[1].evidence.status()],
                )
                .any(|reason| reason == alert.reason)
        })
        .map(|pair| [pair[0].evidence.clone(), pair[1].evidence.clone()])
}

async fn record(
    db: &mut PgConnection,
    id: Uuid,
    version: i64,
    state: AlertState,
    evidence: &Snapshot,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.research_progress_alert_event (alert_id, version, state, evidence)
         VALUES ($1, $2, $3, $4)",
    )
    .bind(id)
    .bind(version)
    .bind(state)
    .bind(SqlJson(evidence))
    .execute(db)
    .await?;
    Ok(())
}

/// Refresh a student's alert state inside the caller's transaction. Time comes from the server.
pub(crate) async fn refresh_student(db: &mut PgConnection, student: Uuid) -> ApiResult<()> {
    progress::lock_student(db, student).await?;
    let as_of: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *db)
        .await?;
    let active: Vec<ActiveAlert> = sqlx::query_as(
        "SELECT a.id, a.topic_id, a.reason, a.version, e.evidence
         FROM labtrack.research_progress_alert a
         JOIN labtrack.research_progress_alert_event e ON e.alert_id = a.id AND e.version = a.version
         WHERE a.student_id = $1 AND a.state = 'active'",
    ).bind(student).fetch_all(&mut *db).await?;
    let [previous, latest] = latest_due_weeks(as_of);
    let first = active
        .iter()
        .map(|alert| alert.evidence[1].week_start)
        .fold(previous, NaiveDate::min);
    let timelines = snapshots(db, student, first, latest).await?;
    let mut snapshots = BTreeMap::new();
    for (topic, weeks) in &timelines {
        let [.., previous, latest] = weeks.as_slice() else {
            return Err(ApiError::internal());
        };
        snapshots.insert(
            *topic,
            [previous.current_evidence(), latest.current_evidence()],
        );
    }
    let facts: Vec<_> = snapshots
        .iter()
        .flat_map(|(topic, weeks)| weeks.iter().map(|week| week.fact(student, *topic)))
        .collect();
    let mut desired: BTreeSet<_> = evaluate_weeks(as_of, &facts)
        .into_iter()
        .map(|decision| (decision.topic_id, decision.reason))
        .collect();
    for alert in active {
        // Inspect only windows that closed after the alert's last recorded evaluation.
        let timeline = timelines
            .get(&alert.topic_id)
            .ok_or_else(ApiError::internal)?;
        let interruption = missed_interruption(&alert, timeline);
        let keep = interruption.is_none() && desired.remove(&(alert.topic_id, alert.reason));
        let evidence = snapshots
            .get(&alert.topic_id)
            .ok_or_else(ApiError::internal)?;
        if keep && alert.evidence.0 == *evidence {
            continue;
        }
        let state = if keep {
            AlertState::Active
        } else {
            AlertState::Resolved
        };
        let version = alert.version + 1;
        sqlx::query(
            "UPDATE labtrack.research_progress_alert SET state = $2, version = $3 WHERE id = $1",
        )
        .bind(alert.id)
        .bind(state)
        .bind(version)
        .execute(&mut *db)
        .await?;
        record(
            db,
            alert.id,
            version,
            state,
            interruption.as_ref().unwrap_or(evidence),
        )
        .await?;
    }
    for (topic, reason) in desired {
        let id = sqlx::query_scalar(
            "INSERT INTO labtrack.research_progress_alert (student_id, topic_id, reason, state, version)
             VALUES ($1, $2, $3, 'active', 1) RETURNING id",
        ).bind(student).bind(topic).bind(reason).fetch_one(&mut *db).await?;
        let evidence = snapshots.get(&topic).ok_or_else(ApiError::internal)?;
        record(db, id, 1, AlertState::Active, evidence).await?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AlertQuery {
    student_id: Uuid,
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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvidence {
    id: Uuid,
    report_week_start: NaiveDate,
    conclusion: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Evidence {
    week_start: NaiveDate,
    due_at: DateTime<Utc>,
    required: bool,
    exempt: bool,
    submitted: bool,
    report_version: Option<i64>,
    no_progress_reason: Option<String>,
    difficulties: Option<String>,
    progress: Vec<ProgressEvidence>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    version: i64,
    state: AlertState,
    occurred_at: DateTime<Utc>,
    weeks: [NaiveDate; 2],
    evidence: [Evidence; 2],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Alert {
    id: Uuid,
    student_id: Uuid,
    scope: AlertScope,
    topic_id: Option<Uuid>,
    reason: AlertReason,
    weeks: [NaiveDate; 2],
    evidence: [Evidence; 2],
    state: AlertState,
    version: i64,
    history: Vec<Event>,
}

#[derive(sqlx::FromRow)]
struct EventRow {
    id: Uuid,
    topic_id: Option<Uuid>,
    reason: AlertReason,
    version: i64,
    state: AlertState,
    occurred_at: DateTime<Utc>,
    evidence: SqlJson<Snapshot>,
}

async fn history(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
) -> ApiResult<Vec<Alert>> {
    let rows: Vec<EventRow> = sqlx::query_as(
        "SELECT a.id, a.topic_id, a.reason, e.version, e.state, e.occurred_at, e.evidence
         FROM labtrack.research_progress_alert a
         JOIN labtrack.research_progress_alert_event e ON e.alert_id = a.id
         WHERE a.student_id = $1 ORDER BY e.occurred_at, e.version, a.id",
    )
    .bind(student)
    .fetch_all(&mut *db)
    .await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let snapshots = rows.iter().flat_map(|row| &row.evidence.0);
    let progress_ids: BTreeSet<_> = snapshots
        .clone()
        .flat_map(|week| week.progress_ids.iter().copied())
        .collect();
    let revisions: BTreeSet<_> = snapshots
        .filter_map(|week| Some((week.week_start, week.report_version?)))
        .collect();
    let progress_by_id: BTreeMap<_, _> = progress::read_evidence(
        db,
        principal,
        student,
        &progress_ids.into_iter().collect::<Vec<_>>(),
    )
    .await?
    .into_iter()
    .map(|item| {
        (
            item.id,
            ProgressEvidence {
                id: item.id,
                report_week_start: item.report_week_start,
                conclusion: item.conclusion,
            },
        )
    })
    .collect();
    let notes = reports::evidence_notes(db, student, revisions).await?;
    let evidence = |week: WeekSnapshot| {
        let notes = week
            .report_version
            .and_then(|version| notes.get(&(week.week_start, version)));
        Evidence {
            week_start: week.week_start,
            due_at: week_due_at(week.week_start),
            required: week.required,
            exempt: week.exempt,
            submitted: week.report_version.is_some(),
            report_version: week.report_version,
            difficulties: notes.and_then(|notes| notes.difficulties.clone()),
            no_progress_reason: notes.and_then(|notes| notes.no_progress_reason.clone()),
            progress: week
                .progress_ids
                .iter()
                .filter_map(|id| progress_by_id.get(id).cloned())
                .collect(),
        }
    };

    let mut by_alert = BTreeMap::<_, (_, _, Vec<_>)>::new();
    for row in rows {
        let (_, _, events) = by_alert
            .entry(row.id)
            .or_insert_with(|| (row.topic_id, row.reason, Vec::new()));
        let weeks = row.evidence.0.each_ref().map(|week| week.week_start);
        events.push(Event {
            version: row.version,
            state: row.state,
            occurred_at: row.occurred_at,
            weeks,
            evidence: row.evidence.0.map(evidence),
        });
    }
    let mut alerts: Vec<_> = by_alert
        .into_iter()
        .map(|(id, (topic_id, reason, mut history))| {
            history.sort_unstable_by_key(|event| event.version);
            let event = history.last().ok_or_else(ApiError::internal)?;
            Ok((
                event.occurred_at,
                Alert {
                    id,
                    student_id: student,
                    topic_id,
                    scope: AlertScope::for_topic(topic_id),
                    reason,
                    weeks: event.weeks,
                    evidence: event.evidence.clone(),
                    state: event.state,
                    version: event.version,
                    history,
                },
            ))
        })
        .collect::<ApiResult<_>>()?;
    alerts.sort_unstable_by_key(|(at, alert)| {
        (
            alert.state == AlertState::Resolved,
            std::cmp::Reverse(*at),
            alert.id,
        )
    });
    Ok(alerts.into_iter().map(|(_, alert)| alert).collect())
}

pub(super) async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(query): Search<AlertQuery>,
) -> ApiResult<Json<Vec<Alert>>> {
    let (mut tx, principal) = advisor(&app, &headers).await?;
    reports::require_student(&mut tx, query.student_id).await?;
    refresh_student(&mut tx, query.student_id).await?;
    let alerts = history(&mut tx, &principal, query.student_id).await?;
    tx.commit().await?;
    Ok(Json(alerts))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ExemptionInput {
    student_id: Uuid,
    topic_id: Option<Uuid>,
    from: String,
    to: String,
    reason: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Exemption {
    id: Uuid,
    student_id: Uuid,
    topic_id: Option<Uuid>,
    from: NaiveDate,
    to: NaiveDate,
    reason: String,
}

pub(super) async fn exempt(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<ExemptionInput>,
) -> ApiResult<(StatusCode, Json<Exemption>)> {
    let (mut tx, principal) = advisor(&app, &headers).await?;
    let from = reports::date(&input.from)?;
    let to = reports::date(&input.to)?;
    let reason = input.reason.trim();
    if from > to
        || reason.is_empty()
        || reason.contains('\0')
        || input.reason.chars().count() > 1000
    {
        return Err(ApiError::invalid());
    }
    let student = input.student_id;
    reports::require_student(&mut tx, student).await?;
    progress::lock_student(&mut tx, student).await?;
    if let Some(topic) = input.topic_id {
        let main: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM labtrack.research_topic_main
             WHERE student_id = $1 AND topic_id = $2
               AND started_at < ($4::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'
               AND (ended_at IS NULL OR ended_at > $3::date::timestamp AT TIME ZONE 'Asia/Shanghai'))",
        ).bind(student).bind(topic).bind(from).bind(to).fetch_one(&mut *tx).await?;
        if !main {
            return Err(ApiError::missing());
        }
    }
    let existing = sqlx::query_scalar(
        "SELECT id FROM labtrack.research_progress_exemption
         WHERE student_id = $1 AND topic_id IS NOT DISTINCT FROM $2
           AND starts_on = $3 AND ends_on = $4 AND reason = $5",
    )
    .bind(student)
    .bind(input.topic_id)
    .bind(from)
    .bind(to)
    .bind(reason)
    .fetch_optional(&mut *tx)
    .await?;
    let id = if let Some(id) = existing {
        id
    } else {
        let id = sqlx::query_scalar(
            "INSERT INTO labtrack.research_progress_exemption (student_id, topic_id, starts_on, ends_on, reason)
             VALUES ($1, $2, $3, $4, $5) RETURNING id",
        ).bind(student).bind(input.topic_id).bind(from).bind(to).bind(reason).fetch_one(&mut *tx).await?;
        audit::record(
            &mut tx,
            Some(principal.actors()),
            "research_progress_exemption",
            Some(id),
            "success",
            json!({ "studentId": student, "topicId": input.topic_id, "from": from, "to": to }),
        )
        .await?;
        id
    };
    refresh_student(&mut tx, student).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(Exemption {
            id,
            student_id: student,
            topic_id: input.topic_id,
            from,
            to,
            reason: reason.to_owned(),
        }),
    ))
}
