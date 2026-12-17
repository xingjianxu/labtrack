use super::*;

pub(super) fn routes() -> Router<App> {
    Router::new().route("/tasks/{taskId}/disposition", post(dispose))
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub(super) enum DispositionState {
    Active,
    Paused,
    Stopped,
    Merged,
    Planned,
}

impl DispositionState {
    pub(super) fn is_terminal(self) -> bool {
        matches!(self, Self::Stopped | Self::Merged | Self::Planned)
    }
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Action {
    Pause,
    Resume,
    Stop,
    Merge,
    ToPlan,
}

impl Action {
    fn description(self) -> &'static str {
        match self {
            Self::Pause => "任务已暂缓",
            Self::Resume => "任务已恢复",
            Self::Stop => "任务已终止",
            Self::Merge => "任务已合并",
            Self::ToPlan => "任务已转周计划",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    state: DispositionState,
    #[serde(skip_serializing_if = "Option::is_none")]
    review_on: Option<NaiveDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_task_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    item_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    week_start: Option<NaiveDate>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Event {
    action: Action,
    #[serde(flatten)]
    view: View,
}

impl Event {
    pub(super) fn redact(&mut self, current: &View) -> bool {
        self.view.target_task_id = self
            .view
            .target_task_id
            .filter(|id| current.target_task_id == Some(*id));
        self.view.item_id = self.view.item_id.filter(|id| current.item_id == Some(*id));
        self.view.week_start = self.view.week_start.filter(|_| self.view.item_id.is_some());
        match self.action {
            Action::Merge => self.view.target_task_id.is_none(),
            Action::ToPlan => self.view.item_id.is_none(),
            _ => false,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResultView {
    state: DispositionState,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_task_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    item_id: Option<Uuid>,
}

impl From<&View> for ResultView {
    fn from(view: &View) -> Self {
        Self {
            state: view.state,
            target_task_id: view.target_task_id,
            item_id: view.item_id,
        }
    }
}

impl TaskRow {
    pub(super) fn disposition(&self, access: Access) -> View {
        let can_read_item = access.advisor
            || access
                .student_id
                .is_some_and(|id| self.disposition_item_student == Some(id));
        let can_read_target = access.manager || self.disposition_target_readable;
        View {
            state: self.disposition_state,
            review_on: self.disposition_review_on,
            target_task_id: self.disposition_target_id.filter(|_| can_read_target),
            target_title: self
                .disposition_target_title
                .clone()
                .filter(|_| can_read_target),
            item_id: self.disposition_item_id.filter(|_| can_read_item),
            week_start: self.disposition_week_start.filter(|_| can_read_item),
        }
    }
}

pub(super) fn actions(task: &TaskRow) -> &'static [Action] {
    if task.status == TaskStatus::Completed || task.confirmation == Confirmation::Declined {
        return &[];
    }
    match task.disposition_state {
        DispositionState::Active => &[Action::Pause, Action::Stop, Action::Merge, Action::ToPlan],
        DispositionState::Paused => &[Action::Resume, Action::Stop, Action::Merge, Action::ToPlan],
        _ => &[],
    }
}

fn unavailable() -> ApiError {
    ApiError::conflict("TASK_DISPOSITION_UNAVAILABLE", "当前任务无法执行此处置")
}

pub(super) fn require_active(task: &TaskRow) -> ApiResult<()> {
    task.is_active().then_some(()).ok_or_else(unavailable)
}

pub(super) fn require_unsettled(task: &TaskRow) -> ApiResult<()> {
    (!task.disposition_state.is_terminal())
        .then_some(())
        .ok_or_else(unavailable)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    version: i64,
    action: Action,
    #[serde(default, deserialize_with = "supplied")]
    target_task_id: Option<Uuid>,
    #[serde(default, deserialize_with = "supplied")]
    target_version: Option<i64>,
    #[serde(default, deserialize_with = "supplied")]
    week_start: Option<String>,
    #[serde(default, deserialize_with = "supplied")]
    review_on: Option<String>,
    note: String,
}

impl Request {
    fn validate(&self, id: Uuid) -> ApiResult<()> {
        if self.version < 1
            || self.note.chars().count() > 4000
            || (self.action == Action::Stop && self.note.trim().is_empty())
            || (self.action == Action::Merge) != self.target_task_id.is_some()
            || self
                .target_version
                .is_some_and(|version| self.action != Action::Merge || version < 1)
            || (self.action == Action::ToPlan) != self.week_start.is_some()
            || (self.action == Action::Pause) != self.review_on.is_some()
            || self.target_task_id == Some(id)
        {
            return Err(ApiError::invalid());
        }
        Ok(())
    }
}

async fn dispose(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Request>,
) -> ApiResult<Json<ResultView>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    if !access.advisor {
        read_task(&mut tx, id, access).await?;
        return Err(ApiError::forbidden());
    }
    input.validate(id)?;
    let note = normalize_note(Some(&input.note))?;
    let week = due_date(input.week_start.as_deref())?;
    if week.is_some_and(|date| crate::planning::week_start(date) != date) {
        return Err(ApiError::invalid());
    }
    let review_on = due_date(input.review_on.as_deref())?;
    let (mut task, target) = lock_tasks(&mut tx, access, id, input.target_task_id).await?;

    if let Some(week) = week
        && let Some(result) = retry_plan(&mut tx, &task, access, input.version, week, note).await?
    {
        return Ok(Json(result));
    }
    handoff::check_version(&task, input.version)?;
    if !actions(&task).contains(&input.action) {
        return Err(unavailable());
    }
    if matches!(input.action, Action::Stop | Action::Merge | Action::ToPlan) {
        require_no_deadline_request(&mut tx, id).await?;
    }

    let mut view = View {
        state: match input.action {
            Action::Pause => DispositionState::Paused,
            Action::Resume => DispositionState::Active,
            Action::Stop => DispositionState::Stopped,
            Action::Merge => DispositionState::Merged,
            Action::ToPlan => DispositionState::Planned,
        },
        review_on,
        target_task_id: input.target_task_id,
        target_title: None,
        item_id: None,
        week_start: week,
    };
    if let Some(target) = target {
        if let Some(version) = input.target_version {
            handoff::check_version(&target, version)?;
        }
        validate_target(&mut tx, &task, &target).await?;
    }
    if let Some(week) = week {
        view.item_id = Some(create_plan_item(&mut tx, &task, week).await?);
    }
    let result = ResultView::from(&view);
    save(&mut tx, &principal, &mut task, input.action, view, note).await?;
    tx.commit().await?;
    Ok(Json(result))
}

async fn lock_tasks(
    db: &mut PgConnection,
    access: Access,
    id: Uuid,
    target: Option<Uuid>,
) -> ApiResult<(TaskRow, Option<TaskRow>)> {
    if let Some(target) = target.filter(|target| *target < id) {
        let destination = lock_task(db, target, access).await?;
        return Ok((lock_task(db, id, access).await?, Some(destination)));
    }
    let task = lock_task(db, id, access).await?;
    let destination = match target {
        Some(target) => Some(lock_task(db, target, access).await?),
        None => None,
    };
    Ok((task, destination))
}

async fn require_no_deadline_request(db: &mut PgConnection, id: Uuid) -> ApiResult<()> {
    let pending: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM labtrack.task_deadline_request WHERE task_id = $1 AND outcome = 'pending')",
    )
    .bind(id)
    .fetch_one(db)
    .await?;
    if pending {
        return Err(ApiError::conflict(
            "TASK_DEADLINE_REQUEST_PENDING",
            "请先处理待审改期申请",
        ));
    }
    Ok(())
}

async fn validate_target(db: &mut PgConnection, task: &TaskRow, target: &TaskRow) -> ApiResult<()> {
    if target.disposition_state != DispositionState::Active
        || target.status == TaskStatus::Completed
        || target.confirmation == Confirmation::Declined
    {
        return Err(ApiError::conflict(
            "TASK_MERGE_TARGET_UNAVAILABLE",
            "请选择仍需推进的其他任务",
        ));
    }
    if task.topic_id != target.topic_id
        || (task.topic_id.is_none() && task.assignee_id != target.assignee_id)
    {
        return Err(ApiError::conflict(
            "TASK_MERGE_SCOPE_MISMATCH",
            "只能合并同范围任务，请先办理课题归属调整",
        ));
    }
    require_no_deadline_request(db, target.id).await
}

async fn create_plan_item(
    db: &mut PgConnection,
    task: &TaskRow,
    week: NaiveDate,
) -> ApiResult<Uuid> {
    require_assignee(db, task.assignee_id).await?;
    if !can_execute_task(db, task.assignee_id, task.id).await? {
        return Err(unavailable());
    }
    // Plan edits can hold an item lock before reading the task. Do not wait on them
    // while holding the task lock. The caller can retry after the edit commits.
    let existing: Vec<Uuid> = sqlx::query_scalar(
        "SELECT item.id FROM labtrack.weekly_item item
         WHERE item.student_id = $1 AND item.week_start = $2 AND item.task_id = $3
           AND item.result IS DISTINCT FROM 'completed' AND item.result IS DISTINCT FROM 'cancelled'
           AND NOT EXISTS (SELECT 1 FROM labtrack.weekly_item next WHERE next.previous_id = item.id)
         ORDER BY item.id LIMIT 2 FOR NO KEY UPDATE NOWAIT",
    )
    .bind(task.assignee_id)
    .bind(week)
    .bind(task.id)
    .fetch_all(&mut *db)
    .await
    .map_err(|error| {
        if error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref()
            == Some("55P03")
        {
            ApiError::stale()
        } else {
            error.into()
        }
    })?;
    match existing.as_slice() {
        [item] => Ok(*item),
        [] => Ok(sqlx::query_scalar(
            "INSERT INTO labtrack.weekly_item (student_id, week_start, task_id, goal, original_goal)
             VALUES ($1, $2, $3, left($4, 4000), left($4, 4000)) RETURNING id",
        )
        .bind(task.assignee_id)
        .bind(week)
        .bind(task.id)
        .bind(&task.title)
        .fetch_one(db)
        .await?),
        _ => Err(ApiError::conflict("TASK_PLAN_ITEMS_CONFLICT", "该周已有多个关联事项，请先处理重复安排")),
    }
}

async fn retry_plan(
    db: &mut PgConnection,
    task: &TaskRow,
    access: Access,
    version: i64,
    week: NaiveDate,
    note: Option<&str>,
) -> ApiResult<Option<ResultView>> {
    if task.disposition_request_version != Some(version)
        || task.disposition_week_start != Some(week)
    {
        return Ok(None);
    }
    let previous_note: Option<String> = sqlx::query_scalar(
        "SELECT note FROM labtrack.task_event
         WHERE task_id = $1 AND kind = 'disposition_changed' ORDER BY position DESC LIMIT 1",
    )
    .bind(task.id)
    .fetch_one(db)
    .await?;
    Ok((previous_note.as_deref() == note).then(|| ResultView::from(&task.disposition(access))))
}

async fn save(
    db: &mut PgConnection,
    principal: &Principal,
    task: &mut TaskRow,
    action: Action,
    view: View,
    note: Option<&str>,
) -> ApiResult<()> {
    (task.updated_at, task.version) = sqlx::query_as(
        "UPDATE labtrack.task SET disposition_state = $2, disposition_review_on = $3,
                disposition_target_id = $4, disposition_item_id = $5, disposition_request_version = $6,
                version = version + 1, updated_at = clock_timestamp()
         WHERE id = $1 RETURNING updated_at, version",
    )
    .bind(task.id)
    .bind(view.state)
    .bind(view.review_on)
    .bind(view.target_task_id)
    .bind(view.item_id)
    .bind((view.state == DispositionState::Planned).then_some(task.version))
    .fetch_one(&mut *db)
    .await?;
    if view.state.is_terminal() {
        confirmation::close_submission(db, task, None).await?;
    }
    record_event_with_target(
        db,
        principal,
        task,
        EventChange {
            kind: "disposition_changed",
            before: Some(task.status),
            occurred_at: task.updated_at,
            fields: &[],
            note,
            message: action.description(),
            directed: &[task.assignee_id],
        },
        Some(EventTarget::Disposition(Event { action, view })),
    )
    .await
}

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct Source {
    id: Uuid,
    title: String,
}

pub(super) async fn sources(
    db: &mut PgConnection,
    target: Uuid,
    access: Access,
) -> ApiResult<Vec<Source>> {
    Ok(sqlx::query_as(
        "SELECT t.id, t.title FROM labtrack.task t
         WHERE t.disposition_target_id = $1
           AND ($2 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, $3))
         ORDER BY t.updated_at DESC, t.id",
    )
    .bind(target)
    .bind(access.manager)
    .bind(access.student_id)
    .fetch_all(db)
    .await?)
}
