use std::collections::BTreeSet;

use chrono::{Days, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    api::{ApiError, ApiResult, present},
    identity::Principal,
    planning::week_start,
    tasks,
};

use super::aggregate::{LogVersion, Visible};

#[derive(Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Input {
    Reference {
        id: Uuid,
    },
    New {
        conclusion: String,
        #[serde(
            rename = "topicId",
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        topic_id: Option<Uuid>,
        #[serde(
            rename = "taskId",
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        task_id: Option<Uuid>,
        #[serde(
            rename = "sourceId",
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        source_id: Option<Uuid>,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Draft {
    Ready(Input),
    Unavailable {
        unavailable: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        conclusion: Option<String>,
    },
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(super) struct Progress {
    id: Uuid,
    week_start: NaiveDate,
    topic_id: Option<Uuid>,
    task_id: Option<Uuid>,
    conclusion: String,
    source_id: Option<Uuid>,
    source_kind: Option<String>,
    valid: bool,
    #[serde(skip)]
    source_log_id: Option<Uuid>,
    #[serde(skip)]
    source_log_version: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct Source {
    id: Uuid,
    kind: String,
    day: NaiveDate,
    task_id: Option<Uuid>,
    topic_id: Option<Uuid>,
    log_id: Option<Uuid>,
    log_version: Option<i64>,
}

async fn source(db: &mut PgConnection, student: Uuid, id: Uuid) -> ApiResult<Option<Source>> {
    Ok(sqlx::query_as(
        "SELECT id, 'journal' AS kind, journal_date AS day, NULL::uuid AS task_id,
                NULL::uuid AS topic_id, NULL::uuid AS log_id, NULL::bigint AS log_version
         FROM labtrack.journal WHERE id = $2 AND student_id = $1 AND filled
         UNION ALL
         SELECT e.id, 'task_event', (COALESCE(v.saved_at, e.occurred_at) AT TIME ZONE 'Asia/Shanghai')::date,
                e.task_id, e.topic_id, v.log_id, v.version
         FROM labtrack.task_event e
         LEFT JOIN labtrack.task_log_version v ON e.kind = 'log_updated'
              AND v.log_id = (e.material->>'logId')::uuid AND v.version = (e.material->>'version')::bigint
         WHERE e.id = $2 AND e.kind NOT IN ('log_created', 'log_deleted', 'log_version_deleted')
           AND (CASE WHEN e.kind = 'log_updated' THEN e.actor_id = $1 AND v.log_id IS NOT NULL
                     WHEN e.kind IN ('attachment_added', 'attachment_replaced', 'attachment_unlinked')
                       THEN e.assignee_id = $1 AND e.actor_id = $1
                     ELSE e.assignee_id = $1 END)
         UNION ALL
         SELECT l.id, 'task_log', (v.saved_at AT TIME ZONE 'Asia/Shanghai')::date,
                l.task_id, p.topic_id, l.id, v.version
         FROM labtrack.task_log l
         JOIN labtrack.task_log_version v ON v.log_id = l.id AND v.version = 1
         LEFT JOIN labtrack.task_topic_period p ON p.task_id = l.task_id AND p.started_at <= v.saved_at
              AND (p.ended_at IS NULL OR p.ended_at > v.saved_at)
         WHERE l.author_id = $1 AND (l.id = $2 OR EXISTS (
             SELECT 1 FROM labtrack.task_event e WHERE e.id = $2 AND e.kind = 'log_created'
               AND e.task_id = l.task_id AND e.material->>'logId' = l.id::text
         ))",
    )
    .bind(student)
    .bind(id)
    .fetch_optional(db)
    .await?)
}

async fn task_topic(
    db: &mut PgConnection,
    student: Uuid,
    id: Uuid,
    week: NaiveDate,
) -> ApiResult<Option<Uuid>> {
    sqlx::query_scalar(
        "WITH facts AS (
           SELECT e.id, e.topic_id, e.assignee_id,
                  e.occurred_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai') AS in_week
           FROM labtrack.task_event e
           WHERE e.task_id = $2 AND e.occurred_at < ($4::date::timestamp AT TIME ZONE 'Asia/Shanghai')
           ORDER BY e.position DESC
         )
         SELECT f.topic_id FROM facts f WHERE f.assignee_id = $1
           AND (f.in_week OR f.id = (SELECT id FROM facts LIMIT 1))
         LIMIT 1",
    )
    .bind(student)
    .bind(id)
    .bind(week)
    .bind(week + Days::new(7))
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)
}

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct EligibleTopic {
    id: Uuid,
    title: String,
}

pub(super) async fn eligible_topics(
    db: &mut PgConnection,
    student: Uuid,
    week: NaiveDate,
    topic: Option<Uuid>,
) -> ApiResult<Vec<EligibleTopic>> {
    Ok(sqlx::query_as(
        "WITH bounds AS (
            SELECT $2::date::timestamp AT TIME ZONE 'Asia/Shanghai' AS starts,
                   ($2::date + 7)::timestamp AT TIME ZONE 'Asia/Shanghai' AS ends
         )
         SELECT t.id, COALESCE(th.current_title, t.title) AS title
         FROM labtrack.research_topic t
         LEFT JOIN labtrack.research_topic_main main ON main.topic_id = t.id AND main.ended_at IS NULL
         LEFT JOIN labtrack.thesis_record th ON th.student_id = main.student_id
         CROSS JOIN bounds b
         WHERE ($3::uuid IS NULL OR t.id = $3) AND labtrack.topic_has_member(t.id, $1)
           AND EXISTS (
               SELECT 1 FROM labtrack.research_topic_period p
               WHERE p.topic_id = t.id AND p.started_at < b.ends
                 AND COALESCE(p.ended_at, b.ends) > GREATEST(p.started_at, b.starts)
                 AND (t.owner_id = $1 OR EXISTS (
                     SELECT 1 FROM labtrack.topic_membership m
                     WHERE m.topic_id = t.id AND m.student_id = $1
                       AND m.joined_at < LEAST(COALESCE(p.ended_at, b.ends), b.ends)
                       AND COALESCE(m.ended_at, b.ends) > GREATEST(p.started_at, b.starts, m.joined_at)
                 ))
           )
         ORDER BY title, t.id",
    )
    .bind(student)
    .bind(week)
    .bind(topic)
    .fetch_all(db)
    .await?)
}

impl Input {
    async fn resolve(
        &mut self,
        db: &mut PgConnection,
        principal: &Principal,
        week: NaiveDate,
    ) -> ApiResult<Option<Source>> {
        let student = principal.effective.person_id;
        match self {
            Self::Reference { id } => {
                let item = read(db, student, &[*id])
                    .await?
                    .pop()
                    .ok_or_else(ApiError::missing)?;
                if item.week_start > week {
                    return Err(ApiError::missing());
                }
                if let Some(task) = item.task_id
                    && !tasks::can_access_task(db, principal, task).await?
                {
                    return Err(ApiError::missing());
                }
                if item.task_id.is_none()
                    && let Some(topic) = item.topic_id
                {
                    let visible: bool =
                        sqlx::query_scalar("SELECT labtrack.topic_has_member($1, $2)")
                            .bind(topic)
                            .bind(student)
                            .fetch_one(&mut *db)
                            .await?;
                    if !visible {
                        return Err(ApiError::missing());
                    }
                }
                if item.log_version().is_some()
                    && source(db, student, item.source_id.ok_or_else(ApiError::missing)?)
                        .await?
                        .is_none()
                {
                    return Err(ApiError::missing());
                }
                Ok(None)
            }
            Self::New {
                conclusion,
                topic_id,
                task_id,
                source_id,
            } => {
                *conclusion = super::text(conclusion)?;
                if conclusion.is_empty() {
                    return Err(ApiError::invalid());
                }
                let evidence = if let Some(id) = source_id {
                    let evidence = source(db, student, *id)
                        .await?
                        .ok_or_else(ApiError::missing)?;
                    if week_start(evidence.day) > week {
                        return Err(ApiError::invalid());
                    }
                    Some(evidence)
                } else {
                    None
                };
                let occurrence = evidence
                    .as_ref()
                    .map_or(week, |evidence| week_start(evidence.day));
                if let Some(evidence_task) = evidence.as_ref().and_then(|evidence| evidence.task_id)
                {
                    if task_id.is_some_and(|supplied| supplied != evidence_task) {
                        return Err(ApiError::invalid());
                    }
                    *task_id = Some(evidence_task);
                }
                if let Some(task) = *task_id {
                    if !tasks::can_access_task(db, principal, task).await? {
                        return Err(ApiError::missing());
                    }
                    let historical =
                        if let Some(evidence) = evidence.as_ref().filter(|s| s.task_id.is_some()) {
                            evidence.topic_id
                        } else {
                            task_topic(db, student, task, occurrence).await?
                        };
                    if topic_id.is_some() && *topic_id != historical {
                        return Err(ApiError::invalid());
                    }
                    *topic_id = historical;
                } else if let Some(topic) = *topic_id
                    && eligible_topics(db, student, occurrence, Some(topic))
                        .await?
                        .is_empty()
                {
                    return Err(ApiError::missing());
                }
                Ok(evidence)
            }
        }
    }
}

pub(super) async fn validate(
    db: &mut PgConnection,
    principal: &Principal,
    week: NaiveDate,
    inputs: &mut [Input],
) -> ApiResult<()> {
    for input in inputs {
        input.resolve(db, principal, week).await?;
    }
    Ok(())
}

pub(super) async fn publish(
    db: &mut PgConnection,
    principal: &Principal,
    report: Uuid,
    week: NaiveDate,
    inputs: Vec<Input>,
) -> ApiResult<Vec<Uuid>> {
    let student = principal.effective.person_id;
    let mut ids = Vec::new();
    let mut seen = BTreeSet::new();
    for mut input in inputs {
        let resolved = input.resolve(db, principal, week).await?;
        let id = match input {
            Input::Reference { id } => id,
            Input::New {
                conclusion,
                topic_id,
                task_id,
                ..
            } => {
                let (source_kind, occurs) = resolved.as_ref().map_or(("report", week), |source| {
                    (source.kind.as_str(), week_start(source.day))
                });
                let source_id = resolved.as_ref().map_or(report, |source| source.id);
                let log_id = resolved.as_ref().and_then(|source| source.log_id);
                let log_version = resolved.as_ref().and_then(|source| source.log_version);
                let inserted = sqlx::query_scalar(
                    "INSERT INTO labtrack.weekly_report_progress
                         (student_id, origin_report_id, week_start, topic_id, task_id, conclusion,
                          conclusion_hash, source_id, source_kind, source_log_id, source_log_version)
                     VALUES ($1, $2, $3, $4, $5, $6, sha256(convert_to($6, 'UTF8')), $7, $8, $9, $10)
                     ON CONFLICT DO NOTHING RETURNING id",
                )
                .bind(student)
                .bind(report)
                .bind(occurs)
                .bind(topic_id)
                .bind(task_id)
                .bind(&conclusion)
                .bind(source_id)
                .bind(source_kind)
                .bind(log_id)
                .bind(log_version)
                .fetch_optional(&mut *db)
                .await?;
                if let Some(id) = inserted {
                    id
                } else {
                    let (id, existing_topic, existing_task): (Uuid, Option<Uuid>, Option<Uuid>) =
                    sqlx::query_as(
                        "SELECT id, topic_id, task_id FROM labtrack.weekly_report_progress
                         WHERE student_id = $1 AND COALESCE(source_log_id, source_id) = COALESCE($7, $2)
                           AND (CASE WHEN source_log_id IS NULL THEN source_kind ELSE 'task_log' END)
                             = CASE WHEN $7::uuid IS NULL THEN $3 ELSE 'task_log' END
                           AND conclusion_hash = sha256(convert_to($4, 'UTF8')) AND conclusion = $4
                           AND ($3 <> 'report' OR
                               (topic_id IS NOT DISTINCT FROM $5 AND task_id IS NOT DISTINCT FROM $6))",
                    )
                    .bind(student)
                    .bind(source_id)
                    .bind(source_kind)
                    .bind(conclusion)
                    .bind(topic_id)
                    .bind(task_id)
                    .bind(log_id)
                    .fetch_optional(&mut *db)
                    .await?
                    .ok_or_else(ApiError::stale)?;
                    if (existing_topic, existing_task) != (topic_id, task_id) {
                        return Err(ApiError::new(
                            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                            "INVALID_FIELDS",
                            "同一来源已记录该结论，请引用原进展",
                        ));
                    }
                    id
                }
            }
        };
        if seen.insert(id) {
            ids.push(id);
        }
    }
    sqlx::query(
        "UPDATE labtrack.weekly_report_progress SET withdrawn_at = NULL
         WHERE origin_report_id = $1 AND id = ANY($2) AND withdrawn_at IS NOT NULL",
    )
    .bind(report)
    .bind(&ids)
    .execute(db)
    .await?;
    Ok(ids)
}

pub(super) async fn withdraw(
    db: &mut PgConnection,
    report: Uuid,
    retained: &[Uuid],
) -> ApiResult<()> {
    sqlx::query(
        "UPDATE labtrack.weekly_report_progress SET withdrawn_at = clock_timestamp()
         WHERE origin_report_id = $1 AND NOT (id = ANY($2)) AND withdrawn_at IS NULL",
    )
    .bind(report)
    .bind(retained)
    .execute(db)
    .await?;
    Ok(())
}

pub(super) async fn read(
    db: &mut PgConnection,
    student: Uuid,
    ids: &[Uuid],
) -> ApiResult<Vec<Progress>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    Ok(sqlx::query_as(
        "SELECT p.id, p.week_start, p.topic_id, p.task_id, p.conclusion, p.source_id, p.source_kind,
                p.source_log_id, p.source_log_version,
                (p.valid AND p.withdrawn_at IS NULL) AS valid
         FROM unnest($2::uuid[]) WITH ORDINALITY selected(id, ord)
         JOIN labtrack.weekly_report_progress p ON p.id = selected.id AND p.student_id = $1
         ORDER BY selected.ord",
    )
    .bind(student)
    .bind(ids)
    .fetch_all(db)
    .await?)
}

impl Progress {
    fn log_version(&self) -> Option<LogVersion> {
        self.source_log_id
            .zip(self.source_log_version)
            .map(|(id, version)| LogVersion { id, version })
    }

    pub(super) fn references(
        &self,
        tasks: &mut BTreeSet<Uuid>,
        topics: &mut BTreeSet<Uuid>,
        logs: &mut BTreeSet<LogVersion>,
    ) {
        tasks.extend(self.task_id);
        topics.extend(self.topic_id);
        logs.extend(self.log_version());
    }

    pub(super) fn trim(&mut self, visible: &Visible) {
        if self.task_id.is_some_and(|id| !visible.task(id)) {
            self.task_id = None;
            self.topic_id = None;
            self.source_id = None;
            self.source_kind = None;
        }
        if self.topic_id.is_some_and(|id| !visible.topic(id)) {
            self.topic_id = None;
        }
        if self
            .log_version()
            .is_some_and(|version| !visible.log(version))
        {
            self.source_id = None;
            self.source_kind = None;
        }
    }
}

pub(super) async fn project_draft(
    db: &mut PgConnection,
    student: Uuid,
    inputs: Vec<Input>,
    visible: &Visible,
) -> ApiResult<Vec<Draft>> {
    let mut projected = Vec::with_capacity(inputs.len());
    for input in inputs {
        let projected_input = match input {
            Input::Reference { id } => {
                let item = read(db, student, &[id]).await?.pop();
                if item.is_some_and(|item| {
                    item.task_id.is_none_or(|id| visible.task(id))
                        && (item.task_id.is_some()
                            || item.topic_id.is_none_or(|id| visible.topic(id)))
                        && item
                            .log_version()
                            .is_none_or(|version| visible.log(version))
                }) {
                    Draft::Ready(Input::Reference { id })
                } else {
                    Draft::Unavailable {
                        unavailable: true,
                        conclusion: None,
                    }
                }
            }
            Input::New {
                conclusion,
                task_id,
                topic_id,
                source_id,
            } => {
                let evidence_available = if let Some(id) = source_id {
                    source(db, student, id)
                        .await?
                        .is_some_and(|evidence| evidence.task_id.is_none_or(|id| visible.task(id)))
                } else {
                    true
                };
                if task_id.is_some_and(|id| !visible.task(id))
                    || (task_id.is_none() && topic_id.is_some_and(|id| !visible.topic(id)))
                    || !evidence_available
                {
                    Draft::Unavailable {
                        unavailable: true,
                        conclusion: Some(conclusion),
                    }
                } else {
                    Draft::Ready(Input::New {
                        conclusion,
                        task_id,
                        source_id,
                        topic_id: topic_id.filter(|id| visible.topic(*id)),
                    })
                }
            }
        };
        projected.push(projected_input);
    }
    Ok(projected)
}

pub(super) async fn draft_references(
    db: &mut PgConnection,
    student: Uuid,
    inputs: &[Input],
    tasks: &mut BTreeSet<Uuid>,
    topics: &mut BTreeSet<Uuid>,
    logs: &mut BTreeSet<LogVersion>,
) -> ApiResult<()> {
    let mut refs = Vec::new();
    for input in inputs {
        match input {
            Input::Reference { id } => refs.push(*id),
            Input::New {
                task_id,
                topic_id,
                source_id,
                ..
            } => {
                tasks.extend(*task_id);
                topics.extend(*topic_id);
                if let Some(id) = source_id
                    && let Some(evidence) = source(db, student, *id).await?
                {
                    tasks.extend(evidence.task_id);
                }
            }
        }
    }
    for item in read(db, student, &refs).await? {
        item.references(tasks, topics, logs);
    }
    Ok(())
}
