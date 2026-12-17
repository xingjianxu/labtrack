use super::members::{Action, Member};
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
    #[serde(skip)]
    assignee_id: Uuid,
    #[serde(skip)]
    topic_id: Option<Uuid>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Materials {
    logs: Value,
    log_versions: Value,
    file_references: Value,
    discussion_posts: Value,
    discussion_count: i64,
    log_count: i64,
    log_version_count: i64,
    attachment_count: i64,
}

pub(crate) struct Snapshot {
    pub fingerprint: Vec<u8>,
    topic_title: Option<String>,
    tasks: Vec<Task>,
    members: Vec<Member>,
    inactive_members: Vec<Member>,
    materials: Materials,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    scope_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    topic_title: Option<String>,
    member_ids: Vec<Uuid>,
    members: Vec<Member>,
    inactive_members: Vec<Member>,
    task_ids: Vec<Uuid>,
    tasks: Vec<Task>,
    handoff_task_ids: Vec<Uuid>,
    log_count: i64,
    log_version_count: i64,
    attachment_count: i64,
    discussion_count: i64,
}

impl Snapshot {
    pub(super) fn handoff_task_ids(&self) -> impl Iterator<Item = Uuid> {
        self.tasks
            .iter()
            .filter(|task| task.needs_handoff)
            .map(|task| task.id)
    }

    pub(crate) fn preview(self, token: String) -> Preview {
        Preview {
            scope_version: token,
            member_ids: self.members.iter().map(|member| member.id).collect(),
            task_ids: self.tasks.iter().map(|task| task.id).collect(),
            handoff_task_ids: self.handoff_task_ids().collect(),
            topic_title: self.topic_title,
            members: self.members,
            inactive_members: self.inactive_members,
            tasks: self.tasks,
            log_count: self.materials.log_count,
            log_version_count: self.materials.log_version_count,
            attachment_count: self.materials.attachment_count,
            discussion_count: self.materials.discussion_count,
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
        "SELECT id, title, version, assignee_id, topic_id, (COALESCE(assignee_id = $2, FALSE) AND status <> 'completed'
            AND confirmation <> 'declined' AND disposition_state IN ('active', 'paused')) AS needs_handoff
         FROM labtrack.task WHERE topic_id = $1 ORDER BY id FOR UPDATE",
    )
    .bind(topic)
    .bind((action == Action::Remove).then_some(student))
    .fetch_all(&mut *db)
    .await?;
    let task_ids: Vec<_> = tasks.iter().map(|task| task.id).collect();
    let materials = materials(db, &task_ids).await?;
    let Roster {
        mut members,
        mut inactive_members,
        membership_periods,
        eligibility_versions,
    } = roster(db, topic, Some(student)).await?;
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
        "membershipPeriods": membership_periods,
        "eligibilityVersions": eligibility_versions,
        "tasks": tasks,
        "assignments": tasks.iter().map(|task| (task.id, task.assignee_id, task.topic_id)).collect::<Vec<_>>(),
        "materials": materials,
    });
    Snapshot::new(payload, None, tasks, members, inactive_members, materials)
}

// The caller has locked the destination, the source topics, and these tasks.
// The principal's authorization lock protects member and account eligibility.
pub(crate) async fn load_transfer(
    db: &mut PgConnection,
    topic: Uuid,
    topic_version: i64,
    topic_title: String,
    task_ids: &[Uuid],
) -> ApiResult<Snapshot> {
    let tasks: Vec<Task> = sqlx::query_as(
        "SELECT id, title, version, assignee_id, topic_id, FALSE AS needs_handoff
         FROM labtrack.task WHERE id = ANY($1) ORDER BY id",
    )
    .bind(task_ids)
    .fetch_all(&mut *db)
    .await?;
    let materials = materials(db, task_ids).await?;
    let roster = roster(db, topic, None).await?;
    let payload = json!({
        "topicVersion": topic_version,
        "topicTitle": topic_title,
        "roster": roster,
        "tasks": tasks,
        "assignments": tasks.iter().map(|task| (task.id, task.assignee_id, task.topic_id)).collect::<Vec<_>>(),
        "materials": materials,
    });
    Snapshot::new(
        payload,
        Some(topic_title),
        tasks,
        roster.members,
        roster.inactive_members,
        materials,
    )
}

impl Snapshot {
    fn new(
        payload: Value,
        topic_title: Option<String>,
        tasks: Vec<Task>,
        members: Vec<Member>,
        inactive_members: Vec<Member>,
        materials: Materials,
    ) -> ApiResult<Self> {
        let bytes = serde_json::to_vec(&payload).map_err(|_| ApiError::internal())?;
        Ok(Self {
            fingerprint: Sha256::digest(bytes).to_vec(),
            topic_title,
            tasks,
            members,
            inactive_members,
            materials,
        })
    }
}

#[derive(Serialize)]
struct Roster {
    members: Vec<Member>,
    inactive_members: Vec<Member>,
    membership_periods: Vec<Uuid>,
    eligibility_versions: Vec<(Uuid, i64, Option<i64>)>,
}

#[derive(sqlx::FromRow)]
struct Recipient {
    id: Uuid,
    name: String,
    has_relationship: bool,
    membership_id: Option<Uuid>,
    eligible: bool,
    person_version: i64,
    account_version: Option<i64>,
}

async fn roster(db: &mut PgConnection, topic: Uuid, candidate: Option<Uuid>) -> ApiResult<Roster> {
    let recipients: Vec<Recipient> = sqlx::query_as(
        "WITH relationships AS (
            SELECT owner_id AS person_id, NULL::uuid AS membership_id
              FROM labtrack.research_topic WHERE id = $1
            UNION ALL
            SELECT student_id, id FROM labtrack.topic_membership WHERE topic_id = $1 AND ended_at IS NULL
         )
         SELECT p.id, p.name, r.person_id IS NOT NULL AS has_relationship, r.membership_id,
                labtrack.active_task_student(p.id) AS eligible, p.version AS person_version,
                a.version AS account_version
         FROM labtrack.person p
         LEFT JOIN relationships r ON r.person_id = p.id
         LEFT JOIN labtrack.account a ON a.person_id = p.id
         WHERE r.person_id IS NOT NULL OR p.id = $2 ORDER BY p.id",
    )
    .bind(topic)
    .bind(candidate)
    .fetch_all(db)
    .await?;
    let mut roster = Roster {
        members: Vec::new(),
        inactive_members: Vec::new(),
        membership_periods: Vec::new(),
        eligibility_versions: Vec::new(),
    };
    for recipient in recipients {
        roster.eligibility_versions.push((
            recipient.id,
            recipient.person_version,
            recipient.account_version,
        ));
        roster.membership_periods.extend(recipient.membership_id);
        if recipient.has_relationship {
            let member = Member {
                id: recipient.id,
                name: recipient.name,
            };
            if recipient.eligible {
                roster.members.push(member);
            } else {
                roster.inactive_members.push(member);
            }
        }
    }
    roster.membership_periods.sort_unstable();
    Ok(roster)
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
         ), posts AS (
            SELECT id, task_id, author_id, created_at, encode(sha256(convert_to(body, 'UTF8')), 'hex') AS body_digest
              FROM labtrack.task_discussion_post WHERE task_id = ANY($1)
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
            (SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.created_at, d.id), '[]') FROM posts d)
                AS discussion_posts,
            (SELECT count(*) FROM posts) AS discussion_count",
    )
    .bind(tasks)
    .fetch_one(db)
    .await?)
}
