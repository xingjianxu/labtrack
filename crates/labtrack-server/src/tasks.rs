mod confirmation;
mod handoff;
mod materials;
mod topic;
pub(crate) use handoff::{deadline_todos, departed_assignee_todos};
pub use materials::register_files;

use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    identity::{App, Principal, protected},
    notifications::{Delivery, dispatch},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgConnection, Postgres, Transaction};
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/tasks", get(list_tasks).post(create_task))
            .route("/tasks/{taskId}", get(get_task).patch(update_task))
            .route("/tasks/{taskId}/status", post(change_status))
            .merge(confirmation::routes())
            .merge(materials::routes())
            .merge(handoff::routes())
            .merge(topic::routes())
            .with_state(app.clone()),
        app,
    )
}

#[derive(Clone, Copy)]
pub(crate) struct Access {
    pub person_id: Uuid,
    pub manager: bool,
    advisor: bool,
    student_id: Option<Uuid>,
}

impl Access {
    pub(crate) fn for_principal(principal: &Principal) -> ApiResult<Self> {
        principal.full()?;
        let manager = principal.advisor_or_admin().is_ok();
        if !manager {
            principal.own_student()?;
        }
        Ok(Self {
            person_id: principal.effective.person_id,
            manager,
            advisor: principal.effective.kind == "advisor",
            student_id: principal
                .own_student()
                .ok()
                .map(|()| principal.effective.person_id),
        })
    }

    pub(crate) fn reader(self, assignee_id: Uuid) -> bool {
        self.manager || self.person_id == assignee_id
    }

    fn reads_topic(self, owner_id: Uuid) -> bool {
        self.advisor || self.student_id == Some(owner_id)
    }

    fn can_edit(self, task: &TaskRow) -> bool {
        self.manager
            || (task.created_by == self.person_id
                && task.assignee_id == self.person_id
                && task.status != TaskStatus::Completed)
    }

    fn permissions(self, task: &TaskRow) -> TaskPermissions {
        let confirm = self.advisor && task.confirmation == Confirmation::Pending;
        let transitions = if task.confirmation == Confirmation::Declined {
            Vec::new()
        } else if self.manager {
            TaskStatus::ALL
                .into_iter()
                .filter(|status| *status != task.status)
                .filter(|status| {
                    *status != TaskStatus::Completed || task.confirmation == Confirmation::Confirmed
                })
                .collect()
        } else {
            task.status.student_transitions().to_vec()
        };
        TaskPermissions {
            edit: self.can_edit(task),
            edit_due_date: self.manager,
            edit_topic: self.advisor,
            confirm,
            confirm_and_accept: confirm
                && task.status == TaskStatus::PendingReview
                && task.has_pending_submission,
            transitions,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub(crate) enum TaskStatus {
    NotStarted,
    InProgress,
    PendingReview,
    Returned,
    Completed,
}

impl TaskStatus {
    const ALL: [Self; 5] = [
        Self::NotStarted,
        Self::InProgress,
        Self::PendingReview,
        Self::Returned,
        Self::Completed,
    ];

    fn student_transitions(self) -> &'static [Self] {
        use TaskStatus::*;
        match self {
            NotStarted | Returned => &[InProgress, PendingReview],
            InProgress => &[PendingReview],
            PendingReview => &[InProgress],
            Completed => &[],
        }
    }

    fn notice(self) -> &'static str {
        match self {
            Self::NotStarted => "任务已设为待开始",
            Self::InProgress => "任务已进入进行中",
            Self::PendingReview => "任务待验收",
            Self::Returned => "任务已退回",
            Self::Completed => "任务已完成",
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize, Eq, PartialEq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub(crate) enum Priority {
    Low,
    #[default]
    Medium,
    High,
}

use confirmation::Confirmation;

#[derive(sqlx::FromRow)]
pub(crate) struct TaskRow {
    pub id: Uuid,
    pub created_by: Uuid,
    created_by_name: String,
    pub assignee_id: Uuid,
    assignee_name: String,
    topic_id: Option<Uuid>,
    topic_owner_id: Option<Uuid>,
    title: String,
    description: String,
    expected_outcome: String,
    priority: Priority,
    pub due_date: Option<NaiveDate>,
    original_due_date: Option<NaiveDate>,
    confirmation: Confirmation,
    has_pending_submission: bool,
    pub status: TaskStatus,
    pub completed_at: Option<DateTime<Utc>>,
    updated_at: DateTime<Utc>,
    pub version: i64,
}

const TASK_COLUMNS: &str =
    "SELECT t.*, creator.name AS created_by_name, assignee.name AS assignee_name, topic.owner_id AS topic_owner_id,
        EXISTS (SELECT 1 FROM labtrack.task_submission s WHERE s.task_id = t.id AND s.closed_at IS NULL)
        AS has_pending_submission
     FROM labtrack.task t JOIN labtrack.person creator ON creator.id = t.created_by
     JOIN labtrack.person assignee ON assignee.id = t.assignee_id
     LEFT JOIN labtrack.research_topic topic ON topic.id = t.topic_id";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskPermissions {
    edit: bool,
    edit_due_date: bool,
    edit_topic: bool,
    confirm: bool,
    confirm_and_accept: bool,
    transitions: Vec<TaskStatus>,
}

#[derive(Serialize)]
struct PersonRef {
    id: Uuid,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskView {
    pub(crate) id: Uuid,
    title: String,
    description: String,
    expected_outcome: String,
    priority: Priority,
    due_date: Option<NaiveDate>,
    original_due_date: Option<NaiveDate>,
    status: TaskStatus,
    confirmation: Confirmation,
    topic_id: Option<Uuid>,
    completed_at: Option<DateTime<Utc>>,
    due_today: bool,
    overdue: bool,
    created_by: PersonRef,
    assignee: PersonRef,
    updated_at: DateTime<Utc>,
    version: i64,
    permissions: TaskPermissions,
}

fn overdue(status: TaskStatus, due_date: Option<NaiveDate>, today: NaiveDate) -> bool {
    status != TaskStatus::Completed && due_date.is_some_and(|date| date < today)
}

impl TaskRow {
    fn view(self, access: Access, today: NaiveDate) -> TaskView {
        let permissions = access.permissions(&self);
        let adopted = self.confirmation != Confirmation::Declined;
        TaskView {
            id: self.id,
            title: self.title,
            description: self.description,
            expected_outcome: self.expected_outcome,
            priority: self.priority,
            due_date: self.due_date,
            original_due_date: self.original_due_date,
            status: self.status,
            confirmation: self.confirmation,
            topic_id: self.topic_id.filter(|_| {
                self.topic_owner_id
                    .is_some_and(|owner| access.reads_topic(owner))
            }),
            completed_at: self.completed_at,
            due_today: adopted
                && self.status != TaskStatus::Completed
                && self.due_date == Some(today),
            overdue: adopted && overdue(self.status, self.due_date, today),
            created_by: PersonRef {
                id: self.created_by,
                name: self.created_by_name,
            },
            assignee: PersonRef {
                id: self.assignee_id,
                name: self.assignee_name,
            },
            updated_at: self.updated_at,
            version: self.version,
            permissions,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskEvent {
    id: Uuid,
    kind: String,
    actor: PersonRef,
    assignee: PersonRef,
    occurred_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    topic_id: Option<Option<Uuid>>,
    before_status: Option<TaskStatus>,
    after_status: TaskStatus,
    changed_fields: Vec<String>,
    note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<Value>,
    #[serde(flatten)]
    handoff: Option<Value>,
}

#[derive(sqlx::FromRow)]
struct EventRow {
    id: Uuid,
    kind: String,
    actor_id: Uuid,
    actor_name: String,
    assignee_id: Uuid,
    assignee_name: String,
    occurred_at: DateTime<Utc>,
    topic_id: Option<Uuid>,
    topic_owner_id: Option<Uuid>,
    before_status: Option<TaskStatus>,
    after_status: TaskStatus,
    changed_fields: Vec<String>,
    note: Option<String>,
    material: Option<Value>,
    handoff: Option<Value>,
}

impl TaskEvent {
    fn from_row(row: EventRow, access: Access) -> Self {
        Self {
            id: row.id,
            kind: row.kind,
            actor: PersonRef {
                id: row.actor_id,
                name: row.actor_name,
            },
            assignee: PersonRef {
                id: row.assignee_id,
                name: row.assignee_name,
            },
            occurred_at: row.occurred_at,
            topic_id: row
                .topic_owner_id
                .is_none_or(|id| access.reads_topic(id))
                .then_some(row.topic_id),
            before_status: row.before_status,
            after_status: row.after_status,
            changed_fields: row.changed_fields,
            note: row.note,
            material: row.material,
            handoff: row.handoff,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskDetail {
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_deadline_request: Option<Value>,
    pub(crate) task: TaskView,
    timeline: Vec<TaskEvent>,
    submissions: Vec<confirmation::Submission>,
    topic_periods: Vec<Value>,
}

pub(crate) fn business_time_zone() -> String {
    std::env::var("LABTRACK_TASK_TIME_ZONE").unwrap_or_else(|_| "Asia/Shanghai".into())
}

async fn business_date(db: &mut PgConnection) -> ApiResult<NaiveDate> {
    // PostgreSQL resolves IANA time zones, including local date boundaries and DST.
    Ok(
        sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE $1)::date")
            .bind(business_time_zone())
            .fetch_one(db)
            .await?,
    )
}

async fn principal_in<'a>(
    app: &'a App,
    headers: &HeaderMap,
) -> ApiResult<(Transaction<'a, Postgres>, Principal, Access)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    let access = Access::for_principal(&principal)?;
    Ok((tx, principal, access))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskFilters {
    topic_id: Option<Uuid>,
    #[serde(default)]
    independent: bool,
}

async fn list_tasks(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filters): Search<TaskFilters>,
) -> ApiResult<Json<Vec<TaskView>>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    if let Some(topic_id) = filters.topic_id {
        if filters.independent {
            return Err(ApiError::invalid());
        }
        topic::require_readable(&mut tx, &principal, topic_id).await?;
    }
    let today = business_date(&mut tx).await?;
    let sql = format!(
        "{TASK_COLUMNS} WHERE ($1 OR t.assignee_id = $2)
         AND ($3::uuid IS NULL OR t.topic_id = $3)
         AND (NOT $4 OR t.topic_id IS NULL OR NOT ($5 OR COALESCE(topic.owner_id = $6, FALSE)))
         ORDER BY t.updated_at DESC, t.id"
    );
    let rows: Vec<TaskRow> = sqlx::query_as(AssertSqlSafe(sql))
        .bind(access.manager)
        .bind(access.person_id)
        .bind(filters.topic_id)
        .bind(filters.independent)
        .bind(access.advisor)
        .bind(access.student_id)
        .fetch_all(&mut *tx)
        .await?;
    Ok(Json(
        rows.into_iter()
            .map(|row| row.view(access, today))
            .collect(),
    ))
}

async fn get_task(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<TaskDetail>> {
    let (mut tx, _, access) = principal_in(&app, &headers).await?;
    let row = read_task(&mut tx, id, access).await?;
    Ok(Json(detail(&mut tx, row, access).await?))
}

async fn read_task(db: &mut PgConnection, id: Uuid, access: Access) -> ApiResult<TaskRow> {
    select_task(db, id, access, "FOR SHARE").await
}

pub(crate) async fn can_access_task(
    db: &mut PgConnection,
    principal: &Principal,
    id: Uuid,
) -> ApiResult<bool> {
    let Ok(access) = Access::for_principal(principal) else {
        return Ok(false);
    };
    lock_visible_task_id(db, id, access, "FOR SHARE").await
}

pub(crate) async fn lock_task(
    db: &mut PgConnection,
    id: Uuid,
    access: Access,
) -> ApiResult<TaskRow> {
    select_task(db, id, access, "FOR UPDATE").await
}

async fn lock_visible_task_id(
    db: &mut PgConnection,
    id: Uuid,
    access: Access,
    lock: &'static str,
) -> ApiResult<bool> {
    let sql =
        format!("SELECT id FROM labtrack.task WHERE id = $1 AND ($2 OR assignee_id = $3) {lock}");
    Ok(sqlx::query_scalar::<_, Uuid>(AssertSqlSafe(sql))
        .bind(id)
        .bind(access.manager)
        .bind(access.person_id)
        .fetch_optional(db)
        .await?
        .is_some())
}

async fn select_task(
    db: &mut PgConnection,
    id: Uuid,
    access: Access,
    lock: &'static str,
) -> ApiResult<TaskRow> {
    // After waiting for a reassignment, a joined locking query can recheck the
    // new task row against the old assignee tuple and lose the authorized row.
    if !lock_visible_task_id(db, id, access, lock).await? {
        return Err(ApiError::missing());
    }
    let sql = format!("{TASK_COLUMNS} WHERE t.id = $1");
    sqlx::query_as(AssertSqlSafe(sql))
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
}

async fn detail(db: &mut PgConnection, mut row: TaskRow, access: Access) -> ApiResult<TaskDetail> {
    let timeline = sqlx::query_as::<_, EventRow>(
        "SELECT e.id, e.kind, e.actor_id, actor.name AS actor_name, e.assignee_id,
              assignee.name AS assignee_name, e.occurred_at, e.before_status, e.after_status, e.changed_fields, e.note,
              e.material, e.handoff, e.topic_id, t.owner_id AS topic_owner_id
         FROM labtrack.task_event e JOIN labtrack.person actor ON actor.id = e.actor_id
         JOIN labtrack.person assignee ON assignee.id = e.assignee_id
         LEFT JOIN labtrack.research_topic t ON t.id = e.topic_id
         WHERE e.task_id = $1 ORDER BY e.position",
    )
    .bind(row.id)
    .fetch_all(&mut *db)
    .await?
    .into_iter()
    .map(|event| TaskEvent::from_row(event, access))
    .collect();
    let submissions = confirmation::submissions(db, row.id).await?;
    row.has_pending_submission = submissions
        .last()
        .is_some_and(|submission| submission.pending);
    Ok(TaskDetail {
        pending_deadline_request: handoff::pending(db, row.id).await?,
        topic_periods: topic::periods(db, row.id, access).await?,
        submissions,
        task: row.view(access, business_date(db).await?),
        timeline,
    })
}

pub(crate) struct EventChange<'a> {
    pub kind: &'a str,
    pub before: Option<TaskStatus>,
    pub occurred_at: DateTime<Utc>,
    pub fields: &'a [&'a str],
    pub note: Option<&'a str>,
    pub message: &'a str,
    pub directed: &'a [Uuid],
}

pub(crate) async fn record_event(
    db: &mut PgConnection,
    principal: &Principal,
    task: &TaskRow,
    change: EventChange<'_>,
) -> ApiResult<Uuid> {
    persist_event(db, principal, task, change, None).await
}

enum EventTarget {
    Material(Value),
    Handoff(Value),
}

async fn record_event_with_target(
    db: &mut PgConnection,
    principal: &Principal,
    task: &TaskRow,
    change: EventChange<'_>,
    target: Option<EventTarget>,
) -> ApiResult<()> {
    persist_event(db, principal, task, change, target).await?;
    Ok(())
}

async fn persist_event(
    db: &mut PgConnection,
    principal: &Principal,
    task: &TaskRow,
    change: EventChange<'_>,
    target: Option<EventTarget>,
) -> ApiResult<Uuid> {
    let (material, handoff) = match target {
        Some(EventTarget::Material(value)) => (Some(value), None),
        Some(EventTarget::Handoff(value)) => (None, Some(value)),
        None => (None, None),
    };
    let event_id: Uuid = sqlx::query_scalar(
        "INSERT INTO labtrack.task_event
            (task_id, kind, actor_id, assignee_id, occurred_at, before_status, after_status, changed_fields, note, material, handoff, topic_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id",
    )
    .bind(task.id)
    .bind(change.kind)
    .bind(principal.effective.person_id)
    .bind(task.assignee_id)
    .bind(change.occurred_at)
    .bind(change.before)
    .bind(task.status)
    .bind(change.fields)
    .bind(change.note)
    .bind(&material)
    .bind(&handoff)
    .bind(task.topic_id)
    .fetch_one(&mut *db)
    .await?;
    dispatch(
        db,
        principal,
        Delivery {
            event_id,
            source_kind: "task",
            source_id: task.id,
            message: change.message,
            occurred_at: change.occurred_at,
            broadcast_advisors: true,
            directed_people: change.directed,
            include_departed_direct: handoff.is_some(),
        },
    )
    .await?;
    let mut details = json!({
        "eventId": event_id,
        "beforeStatus": change.before,
        "afterStatus": task.status,
        "changedFields": change.fields,
        "topicId": task.topic_id
    });
    if let Some(target) = material {
        details["material"] = target;
    }
    if let Some(target) = handoff {
        details["handoff"] = target;
    }
    audit::record(
        db,
        Some(principal.actors()),
        &format!("task.{}", change.kind),
        Some(task.id),
        "success",
        details,
    )
    .await?;
    Ok(event_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateTask {
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) description: String,
    #[serde(default)]
    pub(crate) expected_outcome: String,
    #[serde(default)]
    pub(crate) priority: Priority,
    pub(crate) due_date: Option<String>,
    #[serde(default, deserialize_with = "supplied")]
    pub(crate) assignee_id: Option<Uuid>,
    pub(crate) topic_id: Option<Uuid>,
}

fn supplied<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    value: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(value).map(Some)
}

fn validate_text(value: &str) -> ApiResult<()> {
    if value.contains('\0') {
        return Err(ApiError::invalid());
    }
    Ok(())
}

fn title(value: &str) -> ApiResult<&str> {
    let value = value.trim();
    validate_text(value)?;
    if value.is_empty() {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

fn due_date(value: Option<&str>) -> ApiResult<Option<NaiveDate>> {
    value
        .map(|date| {
            let parsed =
                NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| ApiError::invalid())?;
            if date.len() != 10
                || parsed.format("%Y-%m-%d").to_string() != date
                || date.starts_with("0000")
            {
                return Err(ApiError::invalid());
            }
            Ok(parsed)
        })
        .transpose()
}

async fn require_assignee(db: &mut PgConnection, id: Uuid) -> ApiResult<String> {
    sqlx::query_scalar(
        "SELECT p.name FROM labtrack.person p JOIN labtrack.account a ON a.person_id = p.id
         WHERE p.id = $1 AND p.kind = 'student' AND p.in_group AND a.enabled FOR SHARE OF p, a",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ASSIGNEE_INELIGIBLE",
            "请选择已开户且账号启用的在组学生",
        )
    })
}

async fn create_task(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<CreateTask>,
) -> ApiResult<(StatusCode, Json<TaskDetail>)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    let response = create_in_tx(&mut tx, &principal, input).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(response)))
}

pub(crate) async fn create_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    principal: &Principal,
    input: CreateTask,
) -> ApiResult<TaskDetail> {
    let access = Access::for_principal(principal)?;
    let assignee = if access.manager {
        input.assignee_id.ok_or_else(ApiError::invalid)?
    } else {
        if input.assignee_id.is_some_and(|id| id != access.person_id) {
            return Err(ApiError::forbidden());
        }
        access.person_id
    };
    require_assignee(tx, assignee).await?;
    if let Some(topic_id) = input.topic_id {
        topic::require_target(tx, principal, assignee, topic_id).await?;
    }
    let title = title(&input.title)?;
    validate_text(&input.description)?;
    validate_text(&input.expected_outcome)?;
    let date = due_date(input.due_date.as_deref())?;
    let confirmation = if access.manager {
        Confirmation::Confirmed
    } else {
        Confirmation::Pending
    };
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO labtrack.task (created_by, assignee_id, title, description, expected_outcome,
                                   priority, due_date, original_due_date, confirmation, topic_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9) RETURNING id",
    )
    .bind(access.person_id)
    .bind(assignee)
    .bind(title)
    .bind(input.description)
    .bind(input.expected_outcome)
    .bind(input.priority)
    .bind(date)
    .bind(confirmation)
    .bind(input.topic_id)
    .fetch_one(&mut **tx)
    .await?;
    let row = lock_task(tx, id, access).await?;
    if let Some(topic_id) = row.topic_id {
        topic::open_period(tx, &row, topic_id, access.person_id).await?;
    }
    let directed = [assignee];
    record_event(
        tx,
        principal,
        &row,
        EventChange {
            kind: "created",
            occurred_at: row.updated_at,
            before: None,
            fields: &[],
            note: None,
            message: if access.manager {
                "有新的交办任务"
            } else {
                "学生新建了任务"
            },
            directed: if access.manager { &directed } else { &[] },
        },
    )
    .await?;
    detail(tx, row, access).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateTask {
    version: i64,
    #[serde(default, deserialize_with = "supplied")]
    title: Option<String>,
    #[serde(default, deserialize_with = "supplied")]
    description: Option<String>,
    #[serde(default, deserialize_with = "supplied")]
    expected_outcome: Option<String>,
    #[serde(default, deserialize_with = "supplied")]
    priority: Option<Priority>,
    #[serde(default, deserialize_with = "supplied")]
    due_date: Option<Option<String>>,
}

async fn update_task(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<UpdateTask>,
) -> ApiResult<Json<TaskDetail>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let mut row = lock_task(&mut tx, id, access).await?;
    if !access.can_edit(&row) || (!access.manager && input.due_date.is_some()) {
        return Err(ApiError::forbidden());
    }
    if input.version < 1
        || (input.title.is_none()
            && input.description.is_none()
            && input.expected_outcome.is_none()
            && input.priority.is_none()
            && input.due_date.is_none())
    {
        return Err(ApiError::invalid());
    }
    let mut fields = Vec::new();
    if let Some(value) = input.title {
        let value = title(&value)?;
        if value != row.title {
            row.title = value.to_owned();
            fields.push("title");
        }
    }
    if let Some(value) = input.description {
        validate_text(&value)?;
        if value != row.description {
            row.description = value;
            fields.push("description");
        }
    }
    if let Some(value) = input.expected_outcome {
        validate_text(&value)?;
        if value != row.expected_outcome {
            row.expected_outcome = value;
            fields.push("expectedOutcome");
        }
    }
    if let Some(value) = input.priority
        && value != row.priority
    {
        row.priority = value;
        fields.push("priority");
    }
    if let Some(value) = input.due_date {
        let date = due_date(value.as_deref())?;
        if date != row.due_date {
            row.due_date = date;
            fields.push("dueDate");
        }
    }
    if !fields.is_empty() {
        if input.version != row.version {
            return Err(ApiError::stale());
        }
        (row.updated_at, row.version) = sqlx::query_as(
            "UPDATE labtrack.task SET title = $2, description = $3, expected_outcome = $4, priority = $5, due_date = $6,
                                      version = version + 1, updated_at = clock_timestamp()
             WHERE id = $1 RETURNING updated_at, version",
        )
        .bind(id)
        .bind(&row.title)
        .bind(&row.description)
        .bind(&row.expected_outcome)
        .bind(row.priority)
        .bind(row.due_date)
        .fetch_one(&mut *tx)
        .await?;
        let directed = [row.assignee_id];
        record_event(
            &mut tx,
            &principal,
            &row,
            EventChange {
                kind: "updated",
                occurred_at: row.updated_at,
                before: Some(row.status),
                fields: &fields,
                note: None,
                message: "任务资料已更新",
                directed: if access.manager { &directed } else { &[] },
            },
        )
        .await?;
    }
    let response = detail(&mut tx, row, access).await?;
    tx.commit().await?;
    Ok(Json(response))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangeStatus {
    version: i64,
    status: TaskStatus,
    #[serde(default, deserialize_with = "supplied")]
    note: Option<String>,
}

async fn change_status(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<ChangeStatus>,
) -> ApiResult<Json<TaskDetail>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let mut row = lock_task(&mut tx, id, access).await?;
    if !access.manager
        && (input.note.is_some()
            || !matches!(
                input.status,
                TaskStatus::InProgress | TaskStatus::PendingReview
            ))
    {
        return Err(ApiError::forbidden());
    }
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let note = normalize_note(input.note.as_deref())?;
    if input.status != row.status {
        if input.version != row.version {
            return Err(ApiError::stale());
        }
        if !access.manager && !row.status.student_transitions().contains(&input.status) {
            return Err(ApiError::conflict(
                "INVALID_TASK_TRANSITION",
                "当前任务状态不允许此操作",
            ));
        }
        confirmation::require_adopted(&row)?;
        if input.status == TaskStatus::Completed && row.confirmation == Confirmation::Pending {
            return Err(ApiError::conflict(
                "TASK_CONFIRMATION_REQUIRED",
                "请先确认任务再验收",
            ));
        }
        set_status(&mut tx, &principal, access, &mut row, input.status, note).await?;
    }
    let response = detail(&mut tx, row, access).await?;
    tx.commit().await?;
    Ok(Json(response))
}

fn normalize_note(note: Option<&str>) -> ApiResult<Option<&str>> {
    let note = note.map(str::trim).filter(|note| !note.is_empty());
    if let Some(note) = note {
        validate_text(note)?;
    }
    Ok(note)
}

// The caller holds the task lock and has validated the transition.
async fn set_status(
    db: &mut PgConnection,
    principal: &Principal,
    access: Access,
    row: &mut TaskRow,
    status: TaskStatus,
    note: Option<&str>,
) -> ApiResult<()> {
    let before = row.status;
    (row.updated_at, row.completed_at, row.version) = sqlx::query_as(
        "WITH changed AS (SELECT clock_timestamp() AS at)
         UPDATE labtrack.task SET status = $2, updated_at = changed.at, version = version + 1,
            completed_at = CASE WHEN $2 = 'completed' THEN changed.at ELSE NULL END
         FROM changed WHERE id = $1 RETURNING updated_at, completed_at, version",
    )
    .bind(row.id)
    .bind(status)
    .fetch_one(&mut *db)
    .await?;
    row.status = status;
    let directed = [row.assignee_id];
    let event_id = record_event(
        db,
        principal,
        row,
        EventChange {
            kind: "status_changed",
            occurred_at: row.updated_at,
            before: Some(before),
            fields: &[],
            note,
            message: status.notice(),
            directed: if access.manager { &directed } else { &[] },
        },
    )
    .await?;
    if before == TaskStatus::PendingReview {
        let accepted_at = row.completed_at;
        confirmation::close_submission(db, row, accepted_at).await?;
    }
    if status == TaskStatus::PendingReview
        && principal.effective.kind == "student"
        && access.person_id == row.assignee_id
    {
        confirmation::record_submission(db, row, event_id).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overdue_begins_after_the_due_date_and_stops_on_completion() {
        let due = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        let next = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
        assert!(!overdue(TaskStatus::PendingReview, Some(due), due));
        assert!(overdue(TaskStatus::PendingReview, Some(due), next));
        assert!(!overdue(TaskStatus::Completed, Some(due), next));
        assert!(!overdue(TaskStatus::InProgress, None, next));
    }
}
