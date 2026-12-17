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

use super::aggregate::Visible;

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
}

#[derive(sqlx::FromRow)]
struct Source {
    kind: String,
    day: NaiveDate,
    task_id: Option<Uuid>,
    topic_id: Option<Uuid>,
}

async fn source(db: &mut PgConnection, student: Uuid, id: Uuid) -> ApiResult<Option<Source>> {
    Ok(sqlx::query_as(
        "SELECT 'journal' AS kind, journal_date AS day, NULL::uuid AS task_id, NULL::uuid AS topic_id
         FROM labtrack.journal WHERE id = $2 AND student_id = $1 AND filled
         UNION ALL
         SELECT 'task_event', (occurred_at AT TIME ZONE 'Asia/Shanghai')::date, task_id, topic_id
         FROM labtrack.task_event WHERE id = $2 AND assignee_id = $1
           AND (kind NOT IN ('log_created', 'log_updated', 'log_deleted', 'log_version_deleted',
                             'attachment_added', 'attachment_replaced', 'attachment_unlinked') OR actor_id = $1)
         UNION ALL
         SELECT 'task_log', (l.created_at AT TIME ZONE 'Asia/Shanghai')::date, l.task_id, p.topic_id
         FROM labtrack.task_log l
         LEFT JOIN labtrack.task_topic_period p ON p.task_id = l.task_id AND p.started_at <= l.created_at
              AND (p.ended_at IS NULL OR p.ended_at > l.created_at)
         WHERE l.id = $2 AND l.author_id = $1",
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
                if item.source_kind.as_deref() == Some("task_log")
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
                } else if let Some(topic) = *topic_id {
                    let related: bool = sqlx::query_scalar(
                        "SELECT EXISTS(
                            SELECT 1 FROM labtrack.research_topic t WHERE t.id = $1
                              AND labtrack.topic_has_member(t.id, $2)
                              AND (t.owner_id = $2 OR EXISTS (
                                SELECT 1 FROM labtrack.topic_membership m
                                WHERE m.topic_id = t.id AND m.student_id = $2
                                  AND m.joined_at < ($4::date::timestamp AT TIME ZONE 'Asia/Shanghai')
                                  AND (m.ended_at IS NULL OR m.ended_at > ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai'))
                              ))
                        )",
                    )
                    .bind(topic)
                    .bind(student)
                    .bind(occurrence)
                    .bind(occurrence + Days::new(7))
                    .fetch_one(db)
                    .await?;
                    if !related {
                        return Err(ApiError::missing());
                    }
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
                source_id,
            } => {
                let (source_kind, occurs) = resolved.as_ref().map_or(("report", week), |source| {
                    (source.kind.as_str(), week_start(source.day))
                });
                let source_id = source_id.unwrap_or(report);
                let inserted = sqlx::query_scalar(
                    "INSERT INTO labtrack.weekly_report_progress
                         (student_id, origin_report_id, week_start, topic_id, task_id, conclusion,
                          conclusion_hash, source_id, source_kind)
                         VALUES ($1, $2, $3, $4, $5, $6, sha256(convert_to($6, 'UTF8')), $7, $8)
                     ON CONFLICT (student_id, source_kind, source_id, conclusion_hash)
                     DO NOTHING RETURNING id",
                )
                .bind(student)
                .bind(report)
                .bind(occurs)
                .bind(topic_id)
                .bind(task_id)
                .bind(&conclusion)
                .bind(source_id)
                .bind(source_kind)
                .fetch_optional(&mut *db)
                .await?;
                if let Some(id) = inserted {
                    id
                } else {
                    sqlx::query_scalar(
                        "SELECT id FROM labtrack.weekly_report_progress
                         WHERE student_id = $1 AND source_id = $2 AND source_kind = $3
                           AND conclusion_hash = sha256(convert_to($4, 'UTF8')) AND conclusion = $4",
                    )
                    .bind(student)
                    .bind(source_id)
                    .bind(source_kind)
                    .bind(conclusion)
                    .fetch_optional(&mut *db)
                    .await?
                    .ok_or_else(ApiError::stale)?
                }
            }
        };
        if seen.insert(id) {
            ids.push(id);
        }
    }
    sqlx::query(
        "UPDATE labtrack.weekly_report_progress SET withdrawn_at = NULL
         WHERE origin_report_id = $1 AND week_start = $2 AND id = ANY($3) AND withdrawn_at IS NOT NULL",
    )
    .bind(report)
    .bind(week)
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
    pub(super) fn references(
        &self,
        tasks: &mut BTreeSet<Uuid>,
        topics: &mut BTreeSet<Uuid>,
        logs: &mut BTreeSet<Uuid>,
    ) {
        tasks.extend(self.task_id);
        topics.extend(self.topic_id);
        if self.source_kind.as_deref() == Some("task_log") {
            logs.extend(self.source_id);
        }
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
        if self.source_kind.as_deref() == Some("task_log")
            && self.source_id.is_some_and(|id| !visible.log(id))
        {
            self.source_id = None;
            self.source_kind = None;
        }
    }
}

pub(super) async fn trim_draft(
    db: &mut PgConnection,
    principal: &Principal,
    student: Uuid,
    inputs: &mut Vec<Input>,
    visible: &Visible,
) -> ApiResult<()> {
    let mut retained = Vec::new();
    for mut input in inputs.drain(..) {
        match &mut input {
            Input::Reference { id } => {
                let Some(mut item) = read(db, student, &[*id]).await?.pop() else {
                    continue;
                };
                let original = (item.topic_id, item.task_id, item.source_id);
                item.trim(visible);
                if original != (item.topic_id, item.task_id, item.source_id) {
                    continue;
                }
            }
            Input::New {
                topic_id,
                task_id,
                source_id,
                ..
            } => {
                if task_id.is_some_and(|id| !visible.task(id)) {
                    *task_id = None;
                    *topic_id = None;
                    *source_id = None;
                }
                if topic_id.is_some_and(|id| !visible.topic(id)) {
                    *topic_id = None;
                }
                if let Some(id) = *source_id {
                    let evidence = source(db, student, id).await?;
                    if evidence.is_none() {
                        *source_id = None;
                    } else if let Some(task) = evidence.and_then(|evidence| evidence.task_id)
                        && !tasks::can_access_task(db, principal, task).await?
                    {
                        *source_id = None;
                    }
                }
            }
        }
        retained.push(input);
    }
    *inputs = retained;
    Ok(())
}

pub(super) async fn draft_references(
    db: &mut PgConnection,
    student: Uuid,
    inputs: &[Input],
    tasks: &mut BTreeSet<Uuid>,
    topics: &mut BTreeSet<Uuid>,
    logs: &mut BTreeSet<Uuid>,
) -> ApiResult<()> {
    let mut refs = Vec::new();
    for input in inputs {
        match input {
            Input::Reference { id } => refs.push(*id),
            Input::New {
                task_id, topic_id, ..
            } => {
                tasks.extend(*task_id);
                topics.extend(*topic_id);
            }
        }
    }
    for item in read(db, student, &refs).await? {
        item.references(tasks, topics, logs);
    }
    Ok(())
}
