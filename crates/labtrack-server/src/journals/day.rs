use super::{
    Clock, JournalPath, JournalState, Role, Summary, Tx, actor, authorize, date, document, links,
    state_conflict,
};
use crate::{
    api::{ApiError, ApiResult},
    audit,
    identity::Principal,
    notifications::{self, Delivery},
};
use axum::{Json, http::HeaderMap};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

pub(super) struct Day {
    pub tx: Tx,
    pub principal: Principal,
    pub role: Role,
    pub student_id: Uuid,
    pub clock: Clock,
    pub active: Option<LiveRequest>,
    date: NaiveDate,
    entry: Option<Entry>,
}

#[derive(sqlx::FromRow)]
struct Entry {
    id: Uuid,
    revision: i64,
    blocks: Value,
    body_text: String,
    filled: bool,
    updated_at: Option<DateTime<Utc>>,
    initial_finalized: bool,
}

#[derive(Clone, Copy, sqlx::FromRow)]
pub(super) struct LiveRequest {
    pub id: Uuid,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Request {
    id: Uuid,
    reason: String,
    requested_at: DateTime<Utc>,
    status: String,
    decided_by: Option<String>,
    decided_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
    ended_at: Option<DateTime<Utc>>,
    end_kind: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Version {
    number: i64,
    created_at: DateTime<Utc>,
    blocks: Value,
    request_id: Option<Uuid>,
    task_ids: Vec<Uuid>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Comment {
    id: Uuid,
    author_id: Uuid,
    author_name: String,
    created_at: DateTime<Utc>,
    text: String,
    reply_to: Option<Uuid>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Detail {
    #[serde(flatten)]
    overview: Summary,
    today: NaiveDate,
    revision: i64,
    blocks: Value,
    requests: Vec<Request>,
    versions: Vec<Version>,
    comments: Vec<Comment>,
    tasks: Vec<links::TaskLabel>,
}

async fn lock_entry(
    db: &mut PgConnection,
    student_id: Uuid,
    date: NaiveDate,
) -> ApiResult<Option<Entry>> {
    Ok(sqlx::query_as(
        "SELECT id, revision, blocks, body_text, filled, updated_at, initial_finalized
         FROM labtrack.journal WHERE student_id=$1 AND journal_date=$2 FOR UPDATE",
    )
    .bind(student_id)
    .bind(date)
    .fetch_optional(db)
    .await?)
}

async fn snapshot(
    db: &mut PgConnection,
    entry: &Entry,
    number: i64,
    created_at: DateTime<Utc>,
    request_id: Option<Uuid>,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.journal_version (journal_id,number,created_at,blocks,request_id,task_ids)
         VALUES ($1,$2,$3,$4,$5,ARRAY(SELECT task_id FROM labtrack.journal_task_link
                                   WHERE journal_id=$1 ORDER BY task_id))",
    )
    .bind(entry.id)
    .bind(number)
    .bind(created_at)
    .bind(&entry.blocks)
    .bind(request_id)
    .execute(db)
    .await?;
    Ok(())
}

impl Day {
    pub async fn load(
        pool: &PgPool,
        headers: &HeaderMap,
        (student_id, input): JournalPath,
        create: bool,
        write_role: Option<Role>,
    ) -> ApiResult<Self> {
        let (mut tx, principal, role) = actor(pool, headers).await?;
        authorize(&mut tx, &principal, role, student_id).await?;
        if write_role.is_some_and(|required| role != required) {
            return Err(ApiError::forbidden());
        }
        let date = date(&input)?;
        let mut entry = lock_entry(&mut tx, student_id, date).await?;
        if entry.is_none() && create {
            sqlx::query(
                "INSERT INTO labtrack.journal (student_id, journal_date, blocks) VALUES ($1,$2,$3)
                 ON CONFLICT (student_id, journal_date) DO NOTHING",
            )
            .bind(student_id)
            .bind(date)
            .bind(document::template())
            .execute(&mut *tx)
            .await?;
            entry = lock_entry(&mut tx, student_id, date).await?;
        }
        // The entry lock covers both publication of the previous window and the new mutation.
        // Evaluate the wall clock after contention for that lock.
        let clock = Clock::read(&mut tx, Some(date)).await?;
        if date > clock.today {
            return Err(ApiError::invalid());
        }
        let active = if let Some(entry) = &entry {
            sqlx::query_as(
                "SELECT id, expires_at FROM labtrack.journal_request WHERE journal_id=$1
                 AND status IN ('pending', 'approved') AND ended_at IS NULL",
            )
            .bind(entry.id)
            .fetch_optional(&mut *tx)
            .await?
        } else {
            None
        };
        let mut day = Self {
            tx,
            principal,
            role,
            student_id,
            date,
            clock,
            entry,
            active,
        };
        day.settle().await?;
        Ok(day)
    }

    pub fn id(&self) -> ApiResult<Uuid> {
        self.entry
            .as_ref()
            .map(|entry| entry.id)
            .ok_or_else(state_conflict)
    }

    fn window(&self) -> (JournalState, Option<DateTime<Utc>>) {
        self.clock.window(
            self.date,
            self.active
                .is_some_and(|request| request.expires_at.is_none()),
            self.active.and_then(|request| request.expires_at),
        )
    }

    pub fn state(&self) -> JournalState {
        self.window().0
    }

    pub fn check_editable(&self) -> ApiResult<()> {
        match self.state() {
            JournalState::Open | JournalState::Editing => Ok(()),
            _ => Err(state_conflict()),
        }
    }

    pub async fn recheck_editable(&mut self) -> ApiResult<()> {
        self.clock = Clock::read(&mut self.tx, Some(self.date)).await?;
        self.check_editable()
    }

    pub fn revision(&self) -> i64 {
        self.entry.as_ref().map_or(0, |entry| entry.revision)
    }

    pub fn check_revision(&self, supplied: i64) -> ApiResult<()> {
        if supplied < 0 {
            return Err(ApiError::invalid());
        }
        if supplied != self.revision() {
            return Err(ApiError::stale());
        }
        Ok(())
    }

    pub async fn task_ids(&mut self) -> ApiResult<Vec<Uuid>> {
        match &self.entry {
            Some(entry) => links::current(&mut self.tx, entry.id).await,
            None => Ok(Vec::new()),
        }
    }

    pub async fn advance_revision(&mut self) -> ApiResult<()> {
        let entry = self.entry.as_mut().ok_or_else(state_conflict)?;
        entry.revision = sqlx::query_scalar(
            "UPDATE labtrack.journal SET revision=revision+1 WHERE id=$1 RETURNING revision",
        )
        .bind(entry.id)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok(())
    }

    pub async fn save(&mut self, blocks: Value, text: String) -> ApiResult<bool> {
        let entry = self.entry.as_mut().ok_or_else(state_conflict)?;
        if entry.blocks == blocks && entry.updated_at.is_some() {
            return Ok(false);
        }
        let filled = !text.is_empty();
        entry.revision = sqlx::query_scalar(
            "UPDATE labtrack.journal SET blocks=$2,body_text=$3,filled=$4,updated_at=$5,
                    revision=revision+1 WHERE id=$1 RETURNING revision",
        )
        .bind(entry.id)
        .bind(&blocks)
        .bind(&text)
        .bind(filled)
        .bind(self.clock.now)
        .fetch_one(&mut *self.tx)
        .await?;
        entry.blocks = blocks;
        entry.body_text = text;
        entry.filled = filled;
        entry.updated_at = Some(self.clock.now);
        Ok(true)
    }

    async fn settle(&mut self) -> ApiResult<()> {
        let Some(entry) = &mut self.entry else {
            return Ok(());
        };
        if !entry.initial_finalized && self.date < self.clock.today {
            if entry.filled {
                snapshot(&mut self.tx, entry, 1, self.clock.day_end, None).await?;
            }
            sqlx::query("UPDATE labtrack.journal SET initial_finalized=true WHERE id=$1")
                .bind(entry.id)
                .execute(&mut *self.tx)
                .await?;
            entry.initial_finalized = true;
        }
        if let Some(expiry) = self
            .active
            .and_then(|request| request.expires_at)
            .filter(|expiry| *expiry <= self.clock.now)
        {
            self.end_window(expiry, "expired").await?;
        }
        Ok(())
    }

    pub async fn end_window(&mut self, ended_at: DateTime<Utc>, kind: &str) -> ApiResult<()> {
        let request = self.active.ok_or_else(state_conflict)?;
        let entry = self.entry.as_ref().ok_or_else(state_conflict)?;
        // The previous snapshot is also the baseline of every subsequent editing window.
        // The first version requires effective content, including when the day started blank.
        let latest: Option<(i64, Value)> = sqlx::query_as(
            "SELECT number,blocks FROM labtrack.journal_version WHERE journal_id=$1
             ORDER BY number DESC LIMIT 1",
        )
        .bind(entry.id)
        .fetch_optional(&mut *self.tx)
        .await?;
        let next_version = match latest {
            Some((number, blocks)) if !document::same_blocks(&blocks, &entry.blocks) => {
                Some(number + 1)
            }
            None if entry.filled => Some(1),
            _ => None,
        };
        if let Some(number) = next_version {
            snapshot(&mut self.tx, entry, number, ended_at, Some(request.id)).await?;
        }
        sqlx::query("UPDATE labtrack.journal_request SET ended_at=$2,end_kind=$3 WHERE id=$1")
            .bind(request.id)
            .bind(ended_at)
            .bind(kind)
            .execute(&mut *self.tx)
            .await?;
        self.active = None;
        self.advance_revision().await
    }

    pub async fn audit(&mut self, action: &str, object_id: Uuid) -> ApiResult<()> {
        let id = self.id()?;
        audit::record(
            &mut self.tx,
            Some(self.principal.actors()),
            action,
            Some(id),
            "success",
            json!({"objectId": object_id}),
        )
        .await
    }

    pub async fn notify(
        &mut self,
        event_id: Uuid,
        message: &str,
        broadcast_advisors: bool,
        directed_people: &[Uuid],
    ) -> ApiResult<()> {
        let id = self.id()?;
        notifications::dispatch(
            &mut self.tx,
            &self.principal,
            Delivery {
                event_id,
                source_kind: "journal",
                source_id: id,
                message,
                occurred_at: self.clock.now,
                broadcast_advisors,
                directed_people,
                include_departed_direct: false,
            },
        )
        .await
    }

    pub async fn into_response(mut self) -> ApiResult<Json<Detail>> {
        let (state, editable_until) = self.window();
        let (requests, versions, comments, tasks) = if let Some(entry) = &self.entry {
            let requests = sqlx::query_as(
                "SELECT r.id,r.reason,r.requested_at,r.status,p.name AS decided_by,r.decided_at,
                        r.expires_at,r.ended_at,r.end_kind
                 FROM labtrack.journal_request r LEFT JOIN labtrack.person p ON p.id=r.decided_by
                 WHERE r.journal_id=$1 ORDER BY r.requested_at,r.id",
            )
            .bind(entry.id)
            .fetch_all(&mut *self.tx)
            .await?;
            let mut versions: Vec<Version> = sqlx::query_as(
                "SELECT number,created_at,blocks,request_id,task_ids FROM labtrack.journal_version
                 WHERE journal_id=$1 ORDER BY number",
            )
            .bind(entry.id)
            .fetch_all(&mut *self.tx)
            .await?;
            let current = links::current(&mut self.tx, entry.id).await?;
            let mut readable: Vec<Uuid> = versions
                .iter()
                .flat_map(|version| version.task_ids.iter().copied())
                .chain(current.iter().copied())
                .collect();
            readable.sort_unstable();
            readable.dedup();
            links::retain_readable(&mut self.tx, &self.principal, &mut readable).await?;
            for version in &mut versions {
                version
                    .task_ids
                    .retain(|id| readable.binary_search(id).is_ok());
            }
            let current = current
                .into_iter()
                .filter(|id| readable.binary_search(id).is_ok())
                .collect::<Vec<_>>();
            let student_id = (self.role == Role::Student).then_some(self.student_id);
            let tasks = links::labels(&mut self.tx, &current, student_id).await?;
            let comments = sqlx::query_as(
                "SELECT c.id,c.author_id,p.name AS author_name,c.created_at,c.text,c.reply_to
                 FROM labtrack.journal_comment c JOIN labtrack.person p ON p.id=c.author_id
                 WHERE c.journal_id=$1 ORDER BY c.created_at,c.id",
            )
            .bind(entry.id)
            .fetch_all(&mut *self.tx)
            .await?;
            (requests, versions, comments, tasks)
        } else {
            (Vec::new(), Vec::new(), Vec::new(), Vec::new())
        };
        self.tx.commit().await?;
        let (filled, summary, updated_at, revision, blocks) = if let Some(entry) = self.entry {
            (
                entry.filled,
                entry.body_text.chars().take(140).collect(),
                entry.updated_at,
                entry.revision,
                entry.blocks,
            )
        } else {
            (false, String::new(), None, 0, document::template())
        };
        Ok(Json(Detail {
            overview: Summary {
                student_id: self.student_id,
                date: self.date,
                filled,
                summary,
                updated_at,
                comment_count: comments.len() as i64,
                state,
                editable_until,
            },
            today: self.clock.today,
            revision,
            blocks,
            requests,
            versions,
            comments,
            tasks,
        }))
    }
}
