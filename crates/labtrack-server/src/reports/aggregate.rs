use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Days, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, types::Json as SqlJson};
use uuid::Uuid;

use crate::{
    api::ApiResult, identity::Principal, meetings::blocks::block_text, planning, tasks::TaskStatus,
};

#[derive(Deserialize, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Journal {
    id: Uuid,
    date: NaiveDate,
    summary: String,
    task_ids: Vec<Uuid>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskFact {
    id: Uuid,
    task_id: Uuid,
    topic_id: Option<Uuid>,
    topic_title: Option<String>,
    title: String,
    kind: String,
    occurred_at: DateTime<Utc>,
    status: TaskStatus,
    due_date: Option<NaiveDate>,
    summary: Option<String>,
    can_cite: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    log_version: Option<LogVersion>,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord, sqlx::FromRow)]
pub(super) struct LogVersion {
    pub(super) id: Uuid,
    pub(super) version: i64,
}

#[derive(sqlx::FromRow)]
struct FactRow {
    #[sqlx(flatten)]
    fact: FactRecord,
    blocks: Option<SqlJson<Value>>,
}

#[derive(sqlx::FromRow)]
struct FactRecord {
    id: Uuid,
    task_id: Uuid,
    topic_id: Option<Uuid>,
    topic_title: Option<String>,
    title: String,
    kind: String,
    occurred_at: DateTime<Utc>,
    status: TaskStatus,
    due_date: Option<NaiveDate>,
    can_cite: bool,
    log_id: Option<Uuid>,
    log_version: Option<i64>,
}

#[derive(Deserialize, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Request {
    id: Uuid,
    task_id: Option<Uuid>,
    journal_date: Option<NaiveDate>,
    question: Option<String>,
    state: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Aggregate {
    items: Vec<planning::WeekItem>,
    journals: Vec<Journal>,
    tasks: Vec<TaskFact>,
    requests: Vec<Request>,
    pub(super) next_items: Vec<planning::WeekItem>,
}

fn summary(blocks: &Value) -> Option<String> {
    fn append(blocks: &[Value], text: &mut String) {
        for block in blocks {
            if let Ok(value) = block_text(block)
                && !value.trim().is_empty()
            {
                if !text.is_empty() {
                    text.push(' ');
                }
                text.push_str(value.trim());
            }
            if let Some(children) = block.get("children").and_then(Value::as_array) {
                append(children, text);
            }
        }
    }
    let mut text = String::new();
    append(blocks.as_array()?, &mut text);
    (!text.is_empty()).then(|| text.chars().take(240).collect())
}

pub(super) async fn load(
    db: &mut PgConnection,
    student: Uuid,
    week: NaiveDate,
) -> ApiResult<Aggregate> {
    let next = week + Days::new(7);
    let items = planning::snapshots(db, student, Some(week), None).await?;
    let next_items = planning::snapshots(db, student, Some(next), None).await?;
    let journals = sqlx::query_as(
        "SELECT j.id, j.journal_date AS date, left(j.body_text, 240) AS summary,
                ARRAY(SELECT l.task_id FROM labtrack.journal_task_link l
                      WHERE l.journal_id = j.id ORDER BY l.task_id) AS task_ids
         FROM labtrack.journal j
         WHERE j.student_id = $1 AND j.journal_date >= $2 AND j.journal_date < $3 AND j.filled
         ORDER BY j.journal_date",
    )
    .bind(student)
    .bind(week)
    .bind(next)
    .fetch_all(&mut *db)
    .await?;
    let tasks: Vec<FactRow> = sqlx::query_as(
        "WITH bounds AS (
            SELECT $2::date::timestamp AT TIME ZONE 'Asia/Shanghai' AS starts,
                   $3::date::timestamp AT TIME ZONE 'Asia/Shanghai' AS ends,
                   transaction_timestamp() AS as_of
         ), participant_tasks AS (
            SELECT DISTINCT e.task_id FROM labtrack.task_event e CROSS JOIN bounds b
            WHERE e.assignee_id = $1 AND e.occurred_at < b.ends AND e.occurred_at <= b.as_of
         ), latest AS (
            SELECT e.*, labtrack.weekly_report_task_due_at(e.task_id, e.position) AS due_date
            FROM participant_tasks t CROSS JOIN bounds b
            JOIN LATERAL (
                SELECT e.* FROM labtrack.task_event e
                WHERE e.task_id = t.task_id AND e.occurred_at < b.ends AND e.occurred_at <= b.as_of
                ORDER BY e.position DESC LIMIT 1
            ) e ON true
            WHERE e.assignee_id = $1 AND e.after_status <> 'completed'
              AND (SELECT c.kind FROM labtrack.task_event c
                   WHERE c.task_id = e.task_id AND c.position <= e.position
                     AND c.kind IN ('confirmed', 'declined')
                   ORDER BY c.position DESC LIMIT 1) IS DISTINCT FROM 'declined'
              AND COALESCE((SELECT d.disposition->>'state' FROM labtrack.task_event d
                            WHERE d.task_id = e.task_id AND d.kind = 'disposition_changed'
                              AND d.position <= e.position AND d.occurred_at < b.ends AND d.occurred_at <= b.as_of
                            ORDER BY d.position DESC LIMIT 1), 'active') = 'active'
         ), facts AS (
            SELECT e.id, e.task_id, e.topic_id, e.kind, e.occurred_at, e.after_status AS status,
                   labtrack.weekly_report_task_due_at(e.task_id, e.position) AS due_date,
                   NULL::jsonb AS blocks, NULL::uuid AS log_id, NULL::bigint AS log_version,
                   (e.kind NOT IN ('attachment_added', 'attachment_replaced', 'attachment_unlinked')
                      OR e.actor_id = $1) AS can_cite
            FROM labtrack.task_event e CROSS JOIN bounds b
            WHERE e.assignee_id = $1 AND e.occurred_at >= b.starts AND e.occurred_at < b.ends
              AND e.kind NOT IN ('log_created', 'log_updated', 'log_deleted', 'log_version_deleted')
            UNION ALL
            SELECT l.id, l.task_id, period.topic_id, 'task_log', occurrence.saved_at,
                   COALESCE(event.after_status, 'not_started'),
                   labtrack.weekly_report_task_due_at(l.task_id, event.position),
                   version.blocks, l.id, 1, (version.log_id IS NOT NULL)
            FROM labtrack.task_log l
            CROSS JOIN bounds b
            LEFT JOIN labtrack.task_log_version version ON version.log_id = l.id AND version.version = 1
            CROSS JOIN LATERAL (SELECT COALESCE(version.saved_at, l.created_at) AS saved_at) occurrence
            LEFT JOIN LATERAL (
                SELECT p.topic_id FROM labtrack.task_topic_period p
                WHERE p.task_id = l.task_id AND p.started_at <= occurrence.saved_at
                  AND (p.ended_at IS NULL OR p.ended_at > occurrence.saved_at)
                ORDER BY p.started_at DESC LIMIT 1
            ) period ON true
            LEFT JOIN LATERAL (
                SELECT e.position, e.after_status FROM labtrack.task_event e WHERE e.task_id = l.task_id
                  AND e.occurred_at <= occurrence.saved_at ORDER BY e.position DESC LIMIT 1
            ) event ON true
            WHERE l.author_id = $1 AND occurrence.saved_at >= b.starts AND occurrence.saved_at < b.ends
            UNION ALL
            SELECT e.id, e.task_id, e.topic_id, e.kind, v.saved_at, e.after_status,
                   labtrack.weekly_report_task_due_at(e.task_id, e.position),
                   v.blocks, v.log_id, v.version, true
            FROM labtrack.task_event e CROSS JOIN bounds b
            JOIN labtrack.task_log_version v
                ON v.log_id = (e.material->>'logId')::uuid AND v.version = (e.material->>'version')::bigint
            WHERE e.kind = 'log_updated' AND e.actor_id = $1
              AND v.saved_at >= b.starts AND v.saved_at < b.ends
            UNION ALL
            SELECT e.task_id, e.task_id, e.topic_id,
                   CASE WHEN e.due_date < cut.business_date THEN 'overdue' ELSE 'awaiting_review' END,
                   e.occurred_at, e.after_status, e.due_date, NULL::jsonb, NULL::uuid, NULL::bigint, false
            FROM latest e CROSS JOIN bounds b
            CROSS JOIN LATERAL (
                SELECT ((LEAST(b.ends - interval '1 microsecond', b.as_of))
                    AT TIME ZONE $4)::date AS business_date
            ) cut
            WHERE e.after_status = 'pending_review' OR e.due_date < cut.business_date
         )
         SELECT f.*, t.title, COALESCE(th.current_title, rt.title) AS topic_title
         FROM facts f JOIN labtrack.task t ON t.id = f.task_id
         LEFT JOIN labtrack.research_topic rt ON rt.id = f.topic_id
         LEFT JOIN labtrack.research_topic_main m ON m.topic_id = rt.id AND m.ended_at IS NULL
         LEFT JOIN labtrack.thesis_record th ON th.student_id = m.student_id
         ORDER BY f.topic_id NULLS LAST, f.occurred_at, f.id",
    )
    .bind(student)
    .bind(week)
    .bind(next)
    .bind(crate::tasks::business_time_zone())
    .fetch_all(&mut *db)
    .await?;
    let tasks = tasks
        .into_iter()
        .map(|row| {
            let FactRecord {
                id,
                task_id,
                topic_id,
                topic_title,
                title,
                kind,
                occurred_at,
                status,
                due_date,
                can_cite,
                log_id,
                log_version,
            } = row.fact;
            TaskFact {
                id,
                task_id,
                topic_id,
                topic_title,
                title,
                kind,
                occurred_at,
                status,
                due_date,
                summary: row.blocks.and_then(|blocks| summary(&blocks.0)),
                can_cite,
                log_version: log_id
                    .zip(log_version)
                    .map(|(id, version)| LogVersion { id, version }),
            }
        })
        .collect();
    let requests = sqlx::query_as(
        "SELECT g.id, g.task_id, g.journal_date, g.question, g.state FROM labtrack.guidance g
         WHERE g.student_id = $1 AND g.created_at < ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')
           AND (g.state <> 'resolved' OR g.updated_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Shanghai'))
         ORDER BY g.created_at, g.id",
    )
    .bind(student)
    .bind(week)
    .bind(next)
    .fetch_all(db)
    .await?;
    Ok(Aggregate {
        items,
        journals,
        tasks,
        requests,
        next_items,
    })
}

pub(super) struct Visible {
    tasks: BTreeSet<Uuid>,
    topics: BTreeMap<Uuid, String>,
    logs: BTreeSet<LogVersion>,
}

pub(super) async fn lock_tasks(db: &mut PgConnection, ids: &[Uuid]) -> ApiResult<()> {
    if !ids.is_empty() {
        sqlx::query("SELECT id FROM labtrack.task WHERE id = ANY($1) ORDER BY id FOR SHARE")
            .bind(ids)
            .fetch_all(db)
            .await?;
    }
    Ok(())
}

impl Visible {
    pub(super) async fn load(
        db: &mut PgConnection,
        principal: &Principal,
        tasks: &BTreeSet<Uuid>,
        topics: &BTreeSet<Uuid>,
        logs: &BTreeSet<LogVersion>,
    ) -> ApiResult<Self> {
        let advisor = principal.effective.kind == "advisor";
        let viewer = principal.effective.person_id;
        let ids: Vec<_> = tasks.iter().copied().collect();
        lock_tasks(db, &ids).await?;
        let tasks = sqlx::query_scalar(
            "SELECT id FROM labtrack.task WHERE id = ANY($1)
             AND ($2 OR labtrack.task_student_can_read(topic_id, assignee_id, $3))",
        )
        .bind(&ids)
        .bind(advisor)
        .bind(viewer)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect();
        let topics = sqlx::query_as(
            "SELECT t.id, COALESCE(th.current_title, t.title) AS title
             FROM labtrack.research_topic t
             LEFT JOIN labtrack.research_topic_main m ON m.topic_id = t.id AND m.ended_at IS NULL
             LEFT JOIN labtrack.thesis_record th ON th.student_id = m.student_id
             WHERE t.id = ANY($1) AND ($2 OR labtrack.topic_has_member(t.id, $3))",
        )
        .bind(topics.iter().copied().collect::<Vec<_>>())
        .bind(advisor)
        .bind(viewer)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect();
        let (log_ids, versions): (Vec<_>, Vec<_>) =
            logs.iter().map(|log| (log.id, log.version)).unzip();
        let logs = sqlx::query_as(
            "SELECT v.log_id AS id, v.version
             FROM unnest($1::uuid[], $2::bigint[]) requested(id, version)
             JOIN labtrack.task_log_version v ON v.log_id = requested.id AND v.version = requested.version",
        )
        .bind(log_ids)
        .bind(versions)
        .fetch_all(db)
        .await?
        .into_iter()
        .collect();
        Ok(Self {
            tasks,
            topics,
            logs,
        })
    }

    pub(super) fn task(&self, id: Uuid) -> bool {
        self.tasks.contains(&id)
    }
    pub(super) fn topic(&self, id: Uuid) -> bool {
        self.topics.contains_key(&id)
    }
    pub(super) fn topic_title(&self, id: Uuid) -> Option<&str> {
        self.topics.get(&id).map(String::as_str)
    }
    pub(super) fn log(&self, version: LogVersion) -> bool {
        self.logs.contains(&version)
    }
}

impl Aggregate {
    pub(super) fn references(
        &self,
        tasks: &mut BTreeSet<Uuid>,
        topics: &mut BTreeSet<Uuid>,
        logs: &mut BTreeSet<LogVersion>,
    ) {
        tasks.extend(
            self.items
                .iter()
                .chain(&self.next_items)
                .filter_map(planning::WeekItem::task_id),
        );
        tasks.extend(
            self.journals
                .iter()
                .flat_map(|journal| journal.task_ids.iter().copied()),
        );
        tasks.extend(self.tasks.iter().map(|fact| fact.task_id));
        tasks.extend(self.requests.iter().filter_map(|request| request.task_id));
        topics.extend(self.tasks.iter().filter_map(|fact| fact.topic_id));
        logs.extend(self.tasks.iter().filter_map(|fact| fact.log_version));
    }

    pub(super) fn trim(&mut self, visible: &Visible) {
        for item in self.items.iter_mut().chain(&mut self.next_items) {
            if item.task_id().is_some_and(|id| !visible.task(id)) {
                item.hide_task();
            }
        }
        for journal in &mut self.journals {
            journal.task_ids.retain(|id| visible.task(*id));
        }
        self.tasks.retain(|fact| visible.task(fact.task_id));
        for fact in &mut self.tasks {
            // The internal reference is saved in the snapshot and omitted from the API.
            if fact
                .log_version
                .take()
                .is_some_and(|version| !visible.log(version))
            {
                fact.summary = None;
                fact.can_cite = false;
            }
            if fact.topic_id.is_some_and(|id| !visible.topic(id)) {
                fact.topic_id = None;
                fact.topic_title = None;
            }
        }
        for request in &mut self.requests {
            if request.task_id.is_some_and(|id| !visible.task(id)) {
                request.task_id = None;
                request.question = None;
            }
        }
    }
}
