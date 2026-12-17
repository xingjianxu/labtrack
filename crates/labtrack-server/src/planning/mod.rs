mod calendar;

pub(crate) use calendar::week_start;

use std::collections::BTreeSet;

use crate::{
    api::{ApiError, ApiResult, Body, Params, Search, present},
    audit,
    identity::{App, Principal, protected},
    tasks::{self, CreateTask, Priority},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, Postgres, Transaction, types::Json as SqlJson};
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/weekly-items", get(list).post(create))
            .route("/weekly-items/{itemId}", patch(update))
            .route("/weekly-items/{itemId}/carry", post(carry))
            .with_state(app.clone()),
        app,
    )
}

#[derive(Clone, Copy)]
enum Viewer {
    Advisor,
    Student(Uuid),
}

impl Viewer {
    fn load(principal: &Principal) -> ApiResult<Self> {
        principal.full()?;
        match principal.effective.kind.as_str() {
            "advisor" => Ok(Self::Advisor),
            "student" => Ok(Self::Student(principal.effective.person_id)),
            _ => Err(ApiError::forbidden()),
        }
    }

    fn own_id(self) -> Option<Uuid> {
        match self {
            Self::Advisor => None,
            Self::Student(id) => Some(id),
        }
    }

    fn student_id(self, requested: Option<Uuid>) -> ApiResult<Uuid> {
        match self {
            Self::Advisor => requested.ok_or_else(ApiError::invalid),
            Self::Student(id) if requested.is_none_or(|requested| requested == id) => Ok(id),
            Self::Student(_) => Err(ApiError::missing()),
        }
    }
}

type Tx = Transaction<'static, Postgres>;

async fn actor(app: &App, headers: &HeaderMap) -> ApiResult<(Tx, Principal, Viewer)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    let viewer = Viewer::load(&principal)?;
    Ok((tx, principal, viewer))
}

async fn require_student(db: &mut PgConnection, id: Uuid, writing: bool) -> ApiResult<()> {
    let in_group: bool = sqlx::query_scalar(
        "SELECT in_group FROM labtrack.person WHERE id = $1 AND kind = 'student' FOR SHARE",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)?;
    if writing && !in_group {
        return Err(ApiError::forbidden());
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum ResultState {
    Completed,
    Partial,
    Incomplete,
    Cancelled,
}

fn require_open(result: Option<ResultState>) -> ApiResult<()> {
    if is_closed(result) {
        return Err(ApiError::conflict(
            "WEEK_ITEM_CLOSED",
            "已完成或取消的事项无法执行此操作",
        ));
    }
    Ok(())
}

fn is_closed(result: Option<ResultState>) -> bool {
    matches!(
        result,
        Some(ResultState::Completed | ResultState::Cancelled)
    )
}

#[derive(Deserialize, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: Uuid,
    student_id: Uuid,
    week_start: NaiveDate,
    goal: String,
    due_date: Option<NaiveDate>,
    task_id: Option<Uuid>,
    previous_id: Option<Uuid>,
    carry_count: i32,
    result: Option<ResultState>,
    reason: Option<String>,
    deferred: bool,
    version: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Adjustment {
    version: i64,
    goal: String,
    due_date: Option<NaiveDate>,
    changed_at: DateTime<Utc>,
}

#[derive(Deserialize, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WeekItem {
    #[serde(flatten)]
    #[sqlx(flatten)]
    item: Item,
    original_goal: String,
    original_due_date: Option<NaiveDate>,
    previous_week_start: Option<NaiveDate>,
    next_id: Option<Uuid>,
    next_week_start: Option<NaiveDate>,
    task_linked: bool,
    adjustments: SqlJson<Vec<Adjustment>>,
}

impl WeekItem {
    pub(crate) fn task_id(&self) -> Option<Uuid> {
        self.item.task_id
    }

    pub(crate) fn hide_task(&mut self) {
        self.item.task_id = None;
    }
}

pub(crate) async fn snapshots(
    db: &mut PgConnection,
    student_id: Uuid,
    week: Option<NaiveDate>,
    id: Option<Uuid>,
) -> ApiResult<Vec<WeekItem>> {
    Ok(sqlx::query_as(
        "SELECT item.*, prior.week_start AS previous_week_start, next.id AS next_id,
                next.week_start AS next_week_start, (item.task_id IS NOT NULL) AS task_linked,
                COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'version', a.version, 'goal', a.goal, 'dueDate', a.due_date, 'changedAt', a.changed_at
                ) ORDER BY a.version) FROM labtrack.weekly_item_adjustment a WHERE a.item_id = item.id), '[]') AS adjustments
         FROM labtrack.weekly_item item
         LEFT JOIN labtrack.weekly_item prior ON prior.id = item.previous_id
         LEFT JOIN labtrack.weekly_item next ON next.previous_id = item.id
         WHERE item.student_id = $1 AND ($2::date IS NULL OR item.week_start = $2)
             AND ($3::uuid IS NULL OR item.id = $3)
         ORDER BY item.created_at, item.id",
    )
    .bind(student_id)
    .bind(week)
    .bind(id)
    .fetch_all(db)
    .await?)
}

async fn views(
    db: &mut PgConnection,
    principal: &Principal,
    student_id: Uuid,
    week: Option<NaiveDate>,
    id: Option<Uuid>,
) -> ApiResult<Vec<WeekItem>> {
    let mut items = snapshots(db, student_id, week, id).await?;
    // Use the same task lock order as batch confirmation.
    let linked: BTreeSet<_> = items.iter().filter_map(|item| item.item.task_id).collect();
    let mut hidden = BTreeSet::new();
    for task_id in linked {
        if !tasks::can_access_task(db, principal, task_id).await? {
            hidden.insert(task_id);
        }
    }
    for item in &mut items {
        if item
            .item
            .task_id
            .is_some_and(|task_id| hidden.contains(&task_id))
        {
            item.item.task_id = None;
        }
    }
    Ok(items)
}

async fn view(
    db: &mut PgConnection,
    principal: &Principal,
    student_id: Uuid,
    id: Uuid,
) -> ApiResult<WeekItem> {
    views(db, principal, student_id, None, Some(id))
        .await?
        .pop()
        .ok_or_else(ApiError::missing)
}

async fn lock_item(db: &mut PgConnection, viewer: Viewer, id: Uuid) -> ApiResult<Item> {
    let linked_task: Option<Uuid> = sqlx::query_scalar(
        "SELECT task_id FROM labtrack.weekly_item WHERE id = $1 AND ($2::uuid IS NULL OR student_id = $2)",
    )
    .bind(id)
    .bind(viewer.own_id())
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;
    // Conversion holds the task lock while selecting an open item. A linked
    // item's writers must take the task lock before changing its open state.
    if let Some(task_id) = linked_task {
        sqlx::query("SELECT id FROM labtrack.task WHERE id = $1 FOR SHARE")
            .bind(task_id)
            .fetch_one(&mut *db)
            .await?;
    }
    let item: Item = sqlx::query_as(
        "SELECT * FROM labtrack.weekly_item WHERE id = $1 AND ($2::uuid IS NULL OR student_id = $2) FOR UPDATE",
    )
    .bind(id)
    .bind(viewer.own_id())
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;
    if item.task_id != linked_task {
        return Err(ApiError::stale());
    }
    require_student(db, item.student_id, true).await?;
    Ok(item)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    student_id: Option<Uuid>,
    week_start: Option<String>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<Vec<WeekItem>>> {
    let (mut tx, principal, viewer) = actor(&app, &headers).await?;
    let student_id = viewer.student_id(filter.student_id)?;
    require_student(&mut tx, student_id, false).await?;
    let week_start = if let Some(week) = filter.week_start {
        calendar::monday(&week)?
    } else {
        let today =
            sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date")
                .fetch_one(&mut *tx)
                .await?;
        week_start(today)
    };
    Ok(Json(
        views(&mut tx, &principal, student_id, Some(week_start), None).await?,
    ))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewTask {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    expected_outcome: String,
    #[serde(default)]
    priority: Priority,
    due_date: Option<String>,
}

async fn associate_task(
    tx: &mut Tx,
    principal: &Principal,
    student_id: Uuid,
    existing: Option<Uuid>,
    new: Option<NewTask>,
) -> ApiResult<Option<Uuid>> {
    match (existing, new) {
        (Some(_), Some(_)) => Err(ApiError::invalid()),
        (Some(id), None) => can_link_existing(tx, student_id, id)
            .await?
            .then_some(Some(id))
            .ok_or_else(ApiError::missing),
        (None, Some(input)) => Ok(Some(
            tasks::create_in_tx(
                tx,
                principal,
                CreateTask {
                    title: input.title,
                    description: input.description,
                    expected_outcome: input.expected_outcome,
                    priority: input.priority,
                    due_date: input.due_date,
                    assignee_id: Some(student_id),
                    topic_id: None,
                },
            )
            .await?
            .task
            .id,
        )),
        (None, None) => Ok(None),
    }
}

pub(crate) async fn can_link_existing(
    db: &mut PgConnection,
    student_id: Uuid,
    task_id: Uuid,
) -> ApiResult<bool> {
    if !tasks::can_execute_task(db, student_id, task_id).await? {
        return Ok(false);
    }
    Ok(sqlx::query_scalar(
        "SELECT status <> 'completed' AND confirmation <> 'declined' AND disposition_state = 'active'
         FROM labtrack.task WHERE id = $1",
    )
    .bind(task_id)
    .fetch_one(db)
    .await?)
}

fn text(value: &str) -> ApiResult<&str> {
    if value.contains('\0') || value.chars().count() > 4000 {
        return Err(ApiError::invalid());
    }
    Ok(value.trim())
}

fn reason(value: &Option<String>) -> ApiResult<Option<&str>> {
    Ok(value
        .as_deref()
        .map(text)
        .transpose()?
        .filter(|value| !value.is_empty()))
}

fn reason_conflict() -> ApiError {
    ApiError::conflict("WEEK_ITEM_REASON_CONFLICT", "请先单独修改原事项的原因")
}

fn goal(value: &str) -> ApiResult<&str> {
    let value = text(value)?;
    (!value.is_empty())
        .then_some(value)
        .ok_or_else(ApiError::invalid)
}

fn check_version(version: i64, current: i64) -> ApiResult<()> {
    if version < 1 {
        return Err(ApiError::invalid());
    }
    if version != current {
        return Err(ApiError::stale());
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PlanInput {
    pub(crate) goal: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) due_date: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) task_id: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    new_task: Option<NewTask>,
}

impl PlanInput {
    pub(crate) fn validate(&self) -> ApiResult<()> {
        goal(&self.goal)?;
        self.due_date.as_deref().map(calendar::date).transpose()?;
        if self.task_id.is_some() && self.new_task.is_some() {
            return Err(ApiError::invalid());
        }
        if let Some(task) = &self.new_task {
            if task.title.trim().is_empty() || task.title.contains('\0') {
                return Err(ApiError::invalid());
            }
            task.due_date.as_deref().map(calendar::date).transpose()?;
        }
        Ok(())
    }
}

struct NewItem<'a> {
    student_id: Uuid,
    week_start: NaiveDate,
    goal: &'a str,
    due_date: Option<NaiveDate>,
    task_id: Option<Uuid>,
    previous: Option<&'a Item>,
    carry_reason: Option<&'a str>,
}

async fn insert(db: &mut PgConnection, item: NewItem<'_>) -> ApiResult<Uuid> {
    Ok(sqlx::query_scalar(
        "INSERT INTO labtrack.weekly_item
             (student_id, week_start, goal, due_date, original_goal, original_due_date, task_id, previous_id,
              carry_count, carry_source_version, carry_source_goal, carry_source_reason, carry_reason)
         VALUES ($1, $2, $3, $4, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
    )
    .bind(item.student_id)
    .bind(item.week_start)
    .bind(item.goal)
    .bind(item.due_date)
    .bind(item.task_id)
    .bind(item.previous.map(|previous| previous.id))
    .bind(item.previous.map_or(0, |previous| previous.carry_count + 1))
    .bind(item.previous.map(|previous| previous.version))
    .bind(item.previous.map(|previous| previous.goal.as_str()))
    .bind(item.previous.and_then(|previous| previous.reason.as_deref()))
    .bind(item.carry_reason)
    .fetch_one(db)
    .await?)
}

async fn open_task_items(
    db: &mut PgConnection,
    student_id: Uuid,
    week: NaiveDate,
    task_id: Uuid,
) -> ApiResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT item.id FROM labtrack.weekly_item item
         WHERE item.student_id = $1 AND item.week_start = $2 AND item.task_id = $3
           AND item.result IS DISTINCT FROM 'completed' AND item.result IS DISTINCT FROM 'cancelled'
           AND NOT EXISTS (SELECT 1 FROM labtrack.weekly_item next WHERE next.previous_id = item.id)
         ORDER BY item.id LIMIT 2",
    )
    .bind(student_id)
    .bind(week)
    .bind(task_id)
    .fetch_all(db)
    .await?)
}

fn plan_items_conflict() -> ApiError {
    ApiError::conflict(
        "TASK_PLAN_ITEMS_CONFLICT",
        "该周已有多个关联事项，请先处理重复安排",
    )
}

// The task domain holds the task write lock and has checked the student's eligibility.
pub(crate) async fn item_for_task_disposition(
    db: &mut PgConnection,
    student_id: Uuid,
    week_start: NaiveDate,
    task_id: Uuid,
    title: &str,
) -> ApiResult<Uuid> {
    let existing = open_task_items(db, student_id, week_start, task_id).await?;
    match existing.as_slice() {
        [id] => Ok(*id),
        [] => {
            let goal: String = title.chars().take(4000).collect();
            insert(
                db,
                NewItem {
                    student_id,
                    week_start,
                    goal: &goal,
                    due_date: None,
                    task_id: Some(task_id),
                    previous: None,
                    carry_reason: None,
                },
            )
            .await
        }
        _ => Err(plan_items_conflict()),
    }
}

async fn converted_plan_origin(
    db: &mut PgConnection,
    task_id: Uuid,
    student_id: Uuid,
) -> ApiResult<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT item.id FROM labtrack.task t
         JOIN labtrack.weekly_item item ON item.id = t.disposition_item_id AND item.task_id = t.id
         WHERE t.id = $1 AND item.student_id = $2",
    )
    .bind(task_id)
    .bind(student_id)
    .fetch_optional(db)
    .await?)
}

async fn in_converted_plan(db: &mut PgConnection, item: Uuid, origin: Uuid) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "WITH RECURSIVE chain AS (
             SELECT id, previous_id FROM labtrack.weekly_item WHERE id = $1
             UNION ALL
             SELECT prior.id, prior.previous_id FROM labtrack.weekly_item prior
             JOIN chain ON prior.id = chain.previous_id WHERE chain.id <> $2
         ) SELECT EXISTS (SELECT 1 FROM chain WHERE id = $2)",
    )
    .bind(item)
    .bind(origin)
    .fetch_one(db)
    .await?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    #[serde(default, deserialize_with = "present")]
    student_id: Option<Uuid>,
    week_start: String,
    goal: String,
    due_date: Option<String>,
    #[serde(default, deserialize_with = "present")]
    task_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    new_task: Option<NewTask>,
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Create>,
) -> ApiResult<(StatusCode, Json<WeekItem>)> {
    let (mut tx, principal, viewer) = actor(&app, &headers).await?;
    let student_id = viewer.student_id(input.student_id)?;
    require_student(&mut tx, student_id, true).await?;
    let week_start = calendar::monday(&input.week_start)?;
    let plan = PlanInput {
        goal: input.goal,
        due_date: input.due_date,
        task_id: input.task_id,
        new_task: input.new_task,
    };
    let id = create_in_tx(&mut tx, &principal, student_id, week_start, plan).await?;
    let item = view(&mut tx, &principal, student_id, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(item)))
}

pub(crate) async fn create_in_tx(
    tx: &mut Tx,
    principal: &Principal,
    student_id: Uuid,
    week_start: NaiveDate,
    input: PlanInput,
) -> ApiResult<Uuid> {
    let goal = goal(&input.goal)?;
    let due_date = input.due_date.as_deref().map(calendar::date).transpose()?;
    let task_id = associate_task(tx, principal, student_id, input.task_id, input.new_task).await?;
    let id = insert(
        tx,
        NewItem {
            student_id,
            week_start,
            goal,
            due_date,
            task_id,
            previous: None,
            carry_reason: None,
        },
    )
    .await?;
    audit::record(
        tx,
        Some(principal.actors()),
        "weekly_item_create",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    Ok(id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    version: i64,
    #[serde(default, deserialize_with = "present")]
    goal: Option<String>,
    #[serde(default, deserialize_with = "present")]
    due_date: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    result: Option<Option<ResultState>>,
    #[serde(default, deserialize_with = "present")]
    reason: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    deferred: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    task_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    new_task: Option<NewTask>,
}

async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Update>,
) -> ApiResult<Json<WeekItem>> {
    let (mut tx, principal, viewer) = actor(&app, &headers).await?;
    let item = lock_item(&mut tx, viewer, id).await?;
    let linking = input.task_id.is_some() || input.new_task.is_some();
    if !linking
        && input.goal.is_none()
        && input.due_date.is_none()
        && input.result.is_none()
        && input.reason.is_none()
        && input.deferred.is_none()
    {
        return Err(ApiError::invalid());
    }
    if input.task_id.is_some() && input.new_task.is_some() {
        return Err(ApiError::invalid());
    }
    check_version(input.version, item.version)?;
    let goal = input
        .goal
        .as_deref()
        .map(goal)
        .transpose()?
        .unwrap_or(&item.goal);
    let due_date = input
        .due_date
        .as_ref()
        .map(|date| date.as_deref().map(calendar::date).transpose())
        .transpose()?
        .unwrap_or(item.due_date);
    let result = input.result.unwrap_or(item.result);
    if is_closed(item.result)
        && !is_closed(result)
        && let Some(task_id) = item.task_id
        && let Some(origin) = converted_plan_origin(&mut tx, task_id, item.student_id).await?
        && !in_converted_plan(&mut tx, item.id, origin).await?
        && successor(&mut tx, item.id).await?.is_none()
    {
        return Err(ApiError::conflict(
            "WEEK_ITEM_REOPEN_CONFLICT",
            "任务已转入周计划，请继续已有计划事项",
        ));
    }
    let reason = input
        .reason
        .as_ref()
        .map(reason)
        .transpose()?
        .unwrap_or(item.reason.as_deref());
    let deferred = input.deferred.unwrap_or(item.deferred);
    let task_id = if linking {
        require_open(item.result)?;
        require_open(result)?;
        if item.task_id.is_some() || successor(&mut tx, id).await?.is_some() {
            return Err(ApiError::conflict(
                "WEEK_ITEM_LINK_LOCKED",
                "事项已有任务关联或已经跨周延续",
            ));
        }
        associate_task(
            &mut tx,
            &principal,
            item.student_id,
            input.task_id,
            input.new_task,
        )
        .await?
    } else {
        item.task_id
    };
    let adjusted = goal != item.goal || due_date != item.due_date;
    if adjusted
        || result != item.result
        || reason != item.reason.as_deref()
        || deferred != item.deferred
        || task_id != item.task_id
    {
        let version: i64 = sqlx::query_scalar(
            "UPDATE labtrack.weekly_item SET goal = $2, due_date = $3, result = $4, reason = $5,
                deferred = $6, task_id = $7, version = version + 1 WHERE id = $1 RETURNING version",
        )
        .bind(id)
        .bind(goal)
        .bind(due_date)
        .bind(result)
        .bind(reason)
        .bind(deferred)
        .bind(task_id)
        .fetch_one(&mut *tx)
        .await?;
        if adjusted {
            sqlx::query("INSERT INTO labtrack.weekly_item_adjustment (item_id, version, goal, due_date) VALUES ($1, $2, $3, $4)")
                .bind(id).bind(version).bind(goal).bind(due_date).execute(&mut *tx).await?;
        }
        audit::record(
            &mut tx,
            Some(principal.actors()),
            "weekly_item_update",
            Some(id),
            "success",
            json!({"version": version}),
        )
        .await?;
    }
    let item = view(&mut tx, &principal, item.student_id, id).await?;
    tx.commit().await?;
    Ok(Json(item))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Carry {
    version: i64,
    #[serde(default, deserialize_with = "present")]
    week_start: Option<String>,
    #[serde(default, deserialize_with = "present")]
    goal: Option<String>,
    due_date: Option<String>,
    #[serde(default, deserialize_with = "present")]
    reason: Option<Option<String>>,
}

#[derive(sqlx::FromRow)]
struct Successor {
    id: Uuid,
    week_start: NaiveDate,
    original_goal: String,
    original_due_date: Option<NaiveDate>,
    carry_source_version: i64,
    carry_source_goal: String,
    carry_source_reason: Option<String>,
    carry_reason: Option<String>,
}

async fn successor(db: &mut PgConnection, id: Uuid) -> ApiResult<Option<Successor>> {
    Ok(sqlx::query_as(
        "SELECT id, week_start, original_goal, original_due_date, carry_source_version,
                carry_source_goal, carry_source_reason, carry_reason
         FROM labtrack.weekly_item WHERE previous_id = $1",
    )
    .bind(id)
    .fetch_optional(db)
    .await?)
}

async fn carry_task(
    db: &mut PgConnection,
    item: &Item,
    week_start: NaiveDate,
) -> ApiResult<Option<Uuid>> {
    let Some(task_id) = item.task_id else {
        return Ok(None);
    };
    if can_link_existing(db, item.student_id, task_id).await? {
        return Ok(Some(task_id));
    }
    let origin = converted_plan_origin(db, task_id, item.student_id)
        .await?
        .ok_or_else(ApiError::missing)?;
    if !in_converted_plan(db, item.id, origin).await? {
        return Err(ApiError::missing());
    }
    if !open_task_items(db, item.student_id, week_start, task_id)
        .await?
        .is_empty()
    {
        return Err(ApiError::conflict(
            "WEEK_ITEM_CARRY_CONFLICT",
            "目标周已有该任务的关联事项，请先处理重复安排",
        ));
    }
    Ok(Some(task_id))
}

async fn carry(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Carry>,
) -> ApiResult<(StatusCode, Json<WeekItem>)> {
    let (mut tx, principal, viewer) = actor(&app, &headers).await?;
    let item = lock_item(&mut tx, viewer, id).await?;
    let week_start = match input.week_start.as_deref() {
        Some(week) => calendar::monday(week)?,
        None => calendar::next_week(item.week_start)?,
    };
    if week_start <= item.week_start || input.version < 1 {
        return Err(ApiError::invalid());
    }
    let goal = input.goal.as_deref().map(goal).transpose()?;
    let due_date = input.due_date.as_deref().map(calendar::date).transpose()?;
    let reason = input.reason.as_ref().map(reason).transpose()?;

    if let Some(existing) = successor(&mut tx, id).await? {
        let (default_goal, default_reason, expected_reason) =
            if input.version == existing.carry_source_version {
                (
                    existing.carry_source_goal.as_str(),
                    existing.carry_source_reason.as_deref(),
                    existing.carry_reason.as_deref(),
                )
            } else {
                check_version(input.version, item.version)?;
                (
                    item.goal.as_str(),
                    item.reason.as_deref(),
                    item.reason.as_deref(),
                )
            };
        if existing.week_start != week_start
            || goal.unwrap_or(default_goal) != existing.original_goal
            || existing.original_due_date != due_date
        {
            return Err(ApiError::conflict(
                "WEEK_ITEM_ALREADY_CARRIED",
                "事项已有跨周后继",
            ));
        }
        if reason.unwrap_or(default_reason) != expected_reason {
            return Err(reason_conflict());
        }
        return Ok((
            StatusCode::OK,
            Json(view(&mut tx, &principal, item.student_id, existing.id).await?),
        ));
    }

    check_version(input.version, item.version)?;
    require_open(item.result)?;
    let original_reason = item.reason.as_deref();
    if original_reason.is_some() && reason.is_some_and(|reason| reason != original_reason) {
        return Err(reason_conflict());
    }
    let reason = reason.unwrap_or(original_reason);
    let task_id = carry_task(&mut tx, &item, week_start).await?;
    let successor = insert(
        &mut tx,
        NewItem {
            student_id: item.student_id,
            week_start,
            goal: goal.unwrap_or(&item.goal),
            due_date,
            task_id,
            previous: Some(&item),
            carry_reason: reason,
        },
    )
    .await?;
    sqlx::query("UPDATE labtrack.weekly_item SET reason = $2, version = version + 1 WHERE id = $1")
        .bind(id)
        .bind(reason)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "weekly_item_carry",
        Some(id),
        "success",
        json!({"nextId": successor}),
    )
    .await?;
    let successor = view(&mut tx, &principal, item.student_id, successor).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(successor)))
}
