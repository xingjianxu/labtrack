use super::members::{self, Action, Member};
use crate::api::{ApiError, ApiResult};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

#[derive(Serialize, sqlx::FromRow)]
struct Task {
    id: Uuid,
    title: String,
    version: i64,
    #[serde(skip)]
    needs_handoff: bool,
}

#[derive(Serialize, sqlx::FromRow)]
struct Materials {
    logs: Value,
    log_versions: Value,
    file_references: Value,
    discussion_post_ids: Vec<Uuid>,
    log_count: i64,
    log_version_count: i64,
    attachment_count: i64,
}

pub(super) struct Snapshot {
    pub fingerprint: Vec<u8>,
    tasks: Vec<Task>,
    members: Vec<Member>,
    inactive_members: Vec<Member>,
    materials: Materials,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Preview {
    scope_version: String,
    member_ids: Vec<Uuid>,
    members: Vec<Member>,
    inactive_members: Vec<Member>,
    task_ids: Vec<Uuid>,
    tasks: Vec<Task>,
    handoff_task_ids: Vec<Uuid>,
    log_count: i64,
    log_version_count: i64,
    attachment_count: i64,
    discussion_count: usize,
}

impl Snapshot {
    pub(super) fn handoff_task_ids(&self) -> impl Iterator<Item = Uuid> {
        self.tasks
            .iter()
            .filter(|task| task.needs_handoff)
            .map(|task| task.id)
    }

    pub(super) fn preview(self, token: String) -> Preview {
        Preview {
            scope_version: token,
            member_ids: self.members.iter().map(|member| member.id).collect(),
            task_ids: self.tasks.iter().map(|task| task.id).collect(),
            handoff_task_ids: self.handoff_task_ids().collect(),
            members: self.members,
            inactive_members: self.inactive_members,
            tasks: self.tasks,
            log_count: self.materials.log_count,
            log_version_count: self.materials.log_version_count,
            attachment_count: self.materials.attachment_count,
            discussion_count: self.materials.discussion_post_ids.len(),
        }
    }
}

// The caller holds the topic lock. All code changing task scope takes the topic
// lock before task locks. Material edits and discussion posts hold the task lock through commit.
pub(super) async fn load(
    db: &mut PgConnection,
    topic: Uuid,
    topic_version: i64,
    action: Action,
    student: Uuid,
) -> ApiResult<Snapshot> {
    let tasks: Vec<Task> = sqlx::query_as(
        "SELECT id, title, version, (COALESCE(assignee_id = $2, FALSE) AND status <> 'completed'
            AND confirmation <> 'declined') AS needs_handoff
         FROM labtrack.task WHERE topic_id = $1 ORDER BY id FOR UPDATE",
    )
    .bind(topic)
    .bind((action == Action::Remove).then_some(student))
    .fetch_all(&mut *db)
    .await?;
    let task_ids: Vec<_> = tasks.iter().map(|task| task.id).collect();
    let materials = materials(db, &task_ids).await?;
    let mut members = members::roster(db, topic, true).await?;
    let mut inactive_members = members::roster(db, topic, false).await?;
    let membership_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM labtrack.topic_membership WHERE topic_id = $1 AND ended_at IS NULL ORDER BY id",
    )
    .bind(topic)
    .fetch_all(&mut *db)
    .await?;
    let current_ids: Vec<_> = members
        .iter()
        .chain(&inactive_members)
        .map(|member| member.id)
        .chain([student])
        .collect();
    let eligibility_versions: Vec<(Uuid, i64, Option<i64>)> = sqlx::query_as(
        "SELECT p.id, p.version, a.version FROM labtrack.person p
         LEFT JOIN labtrack.account a ON a.person_id = p.id
         WHERE p.id = ANY($1) ORDER BY p.id",
    )
    .bind(current_ids)
    .fetch_all(&mut *db)
    .await?;
    let current = json!({"members": members, "inactiveMembers": inactive_members});
    if action == Action::Remove {
        members.retain(|member| member.id != student);
        inactive_members.retain(|member| member.id != student);
    } else if let Some(member) = sqlx::query_as::<_, Member>(
        "SELECT id, name FROM labtrack.person WHERE id = $1 AND labtrack.active_task_student(id)",
    )
    .bind(student)
    .fetch_optional(&mut *db)
    .await?
        && !members.iter().any(|current| current.id == student)
    {
        members.push(member);
        members.sort_unstable_by_key(|member| member.id);
    }
    let payload = json!({
        "topicVersion": topic_version,
        "currentMembers": current,
        "nextMembers": members,
        "nextInactiveMembers": inactive_members,
        "membershipPeriods": membership_ids,
        "eligibilityVersions": eligibility_versions,
        "tasks": tasks,
        "materials": materials,
    });
    let bytes = serde_json::to_vec(&payload).map_err(|_| ApiError::internal())?;
    Ok(Snapshot {
        fingerprint: Sha256::digest(bytes).to_vec(),
        tasks,
        members,
        inactive_members,
        materials,
    })
}

async fn materials(db: &mut PgConnection, tasks: &[Uuid]) -> ApiResult<Materials> {
    Ok(sqlx::query_as(
        "WITH logs AS (
            SELECT id, version FROM labtrack.task_log WHERE task_id = ANY($1)
         ), versions AS (
            SELECT v.log_id, v.version FROM labtrack.task_log_version v JOIN logs l ON l.id = v.log_id
         ), refs AS (
            SELECT 'attachment' AS kind, task_id AS target, NULL::bigint AS version, file_id
              FROM labtrack.task_attachment WHERE task_id = ANY($1)
            UNION ALL
            SELECT 'log', r.log_id, NULL, r.file_id FROM labtrack.task_log_file r JOIN logs l ON l.id = r.log_id
            UNION ALL
            SELECT 'version', r.log_id, r.version, r.file_id
              FROM labtrack.task_log_version_file r JOIN logs l ON l.id = r.log_id
         )
         SELECT
            (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]') FROM logs l) AS logs,
            (SELECT COALESCE(jsonb_agg(to_jsonb(v) ORDER BY v.log_id, v.version), '[]')
                FROM versions v) AS log_versions,
            (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.kind, r.target, r.version, r.file_id), '[]')
                FROM refs r) AS file_references,
            (SELECT count(*) FROM logs) AS log_count,
            (SELECT count(*) FROM versions) AS log_version_count,
            (SELECT count(DISTINCT file_id) FROM refs) AS attachment_count,
            ARRAY(SELECT d.id FROM labtrack.task_discussion_post d
                  WHERE d.task_id = ANY($1) ORDER BY d.id) AS discussion_post_ids",
    )
    .bind(tasks)
    .fetch_one(db)
    .await?)
}
