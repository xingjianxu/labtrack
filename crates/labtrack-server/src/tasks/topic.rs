use super::*;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/tasks/{taskId}/topic", post(set_topic))
        .route(
            "/people/{studentId}/task-topics",
            get(list_assignable_topics),
        )
}

#[derive(Serialize, sqlx::FromRow)]
pub(crate) struct AssignableTopic {
    pub id: Uuid,
    pub title: String,
    role: String,
}

pub(crate) async fn assignable_topics(
    db: &mut PgConnection,
    student: Uuid,
) -> ApiResult<Vec<AssignableTopic>> {
    Ok(sqlx::query_as(
        "SELECT t.id, COALESCE(th.current_title, t.title) AS title,
                CASE WHEN m.student_id = $1 THEN 'main'
                     WHEN t.owner_id = $1 THEN 'owner' ELSE 'collaborator' END AS role
         FROM labtrack.research_topic t
         LEFT JOIN labtrack.research_topic_main m ON m.topic_id = t.id AND m.ended_at IS NULL
         LEFT JOIN labtrack.thesis_record th ON th.student_id = m.student_id
         WHERE t.state = 'active' AND labtrack.topic_has_member(t.id, $1)
         ORDER BY title, t.id",
    )
    .bind(student)
    .fetch_all(db)
    .await?)
}

async fn list_assignable_topics(
    State(app): State<App>,
    headers: HeaderMap,
    Params(student): Params<Uuid>,
) -> ApiResult<Json<Vec<AssignableTopic>>> {
    let (mut tx, _, access) = principal_in(&app, &headers).await?;
    if !access.advisor || !access.manager {
        return Err(ApiError::forbidden());
    }
    Ok(Json(assignable_topics(&mut tx, student).await?))
}

pub(super) async fn require_readable(
    db: &mut PgConnection,
    principal: &Principal,
    topic_id: Uuid,
) -> ApiResult<()> {
    crate::topics::require_readable(db, principal, topic_id).await
}

pub(super) async fn require_target(
    db: &mut PgConnection,
    principal: &Principal,
    assignee: Uuid,
    topic_id: Uuid,
) -> ApiResult<()> {
    let active: Option<bool> = sqlx::query_scalar(
        "SELECT state = 'active' FROM labtrack.research_topic WHERE id = $1 FOR SHARE",
    )
    .bind(topic_id)
    .fetch_optional(&mut *db)
    .await?;
    require_assignee(db, assignee).await?;
    if !crate::topics::can_read(principal, assignee) {
        return Err(ApiError::forbidden());
    }
    let active = active.ok_or_else(ApiError::missing)?;
    require_readable(db, principal, topic_id).await?;
    if !crate::topics::members::has_membership(db, topic_id, assignee).await? {
        return Err(ApiError::forbidden());
    }
    if !active {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "TASK_TOPIC_INELIGIBLE",
            "请选择已开展的课题",
        ));
    }
    Ok(())
}

pub(super) async fn lock_for_scope_change(
    db: &mut PgConnection,
    id: Uuid,
    target: Option<Uuid>,
    access: Access,
) -> ApiResult<TaskRow> {
    lock_for_scope_changes(db, &[id], target, access)
        .await?
        .pop()
        .ok_or_else(ApiError::missing)
}

pub(super) async fn lock_for_scope_changes(
    db: &mut PgConnection,
    ids: &[Uuid],
    target: Option<Uuid>,
    access: Access,
) -> ApiResult<Vec<TaskRow>> {
    let current: Vec<(Uuid, Option<Uuid>)> =
        sqlx::query_as("SELECT id, topic_id FROM labtrack.task WHERE id = ANY($1) ORDER BY id")
            .bind(ids)
            .fetch_all(&mut *db)
            .await?;
    if current.len() != ids.len() {
        return Err(ApiError::missing());
    }
    // Membership changes take the topic lock before task locks. Sorting both
    // sets also serializes overlapping or opposite-direction batch transfers.
    let topics: Vec<_> = current
        .iter()
        .filter_map(|(_, topic)| *topic)
        .chain(target)
        .collect();
    sqlx::query("SELECT id FROM labtrack.research_topic WHERE id = ANY($1) ORDER BY id FOR SHARE")
        .bind(topics)
        .fetch_all(&mut *db)
        .await?;
    let mut tasks = Vec::with_capacity(ids.len());
    for (id, source) in current {
        let row = lock_task(db, id, access).await?;
        if row.topic_id != source {
            return Err(ApiError::stale());
        }
        tasks.push(row);
    }
    Ok(tasks)
}

pub(super) async fn require_source(db: &mut PgConnection, row: &TaskRow) -> ApiResult<()> {
    if let Some(current) = row.topic_id
        && crate::topics::members::is_collaborative(db, current).await?
        && !crate::topics::members::has_membership(db, current, row.assignee_id).await?
    {
        return Err(scope_confirmation_required());
    }
    Ok(())
}

fn scope_confirmation_required() -> ApiError {
    ApiError::conflict(
        "TASK_TOPIC_SCOPE_CONFIRMATION_REQUIRED",
        "请先确认任务历史材料的共享范围",
    )
}

pub(super) async fn periods(
    db: &mut PgConnection,
    task_id: Uuid,
    access: Access,
) -> ApiResult<Vec<Value>> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object(
             'topicId', t.id, 'topicTitle', COALESCE(r.current_title, t.title),
             'startedAt', p.started_at, 'endedAt', p.ended_at,
             'startedBy', jsonb_build_object('id', starter.id, 'name', starter.name),
             'endedBy', CASE WHEN ender.id IS NOT NULL
                         THEN jsonb_build_object('id', ender.id, 'name', ender.name) END)
         FROM labtrack.task_topic_period p
         JOIN labtrack.research_topic t ON t.id = p.topic_id
         LEFT JOIN labtrack.research_topic_main m ON m.topic_id = t.id AND m.ended_at IS NULL
         LEFT JOIN labtrack.thesis_record r ON r.student_id = m.student_id
         JOIN labtrack.person starter ON starter.id = p.started_by
         LEFT JOIN labtrack.person ender ON ender.id = p.ended_by
         WHERE p.task_id = $1 AND ($2 OR labtrack.topic_has_member(t.id, $3)) ORDER BY p.started_at",
    )
    .bind(task_id)
    .bind(access.advisor)
    .bind(access.student_id)
    .fetch_all(db)
    .await?)
}

pub(super) async fn open_period(
    db: &mut PgConnection,
    row: &TaskRow,
    topic_id: Uuid,
    actor: Uuid,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.task_topic_period (task_id, topic_id, started_at, started_by)
         VALUES ($1, $2, $3, $4)",
    )
    .bind(row.id)
    .bind(topic_id)
    .bind(row.updated_at)
    .bind(actor)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetTopic {
    version: i64,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    topic_id: Option<Uuid>,
}

async fn set_topic(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<SetTopic>,
) -> ApiResult<Json<TaskDetail>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    if !access.advisor {
        // Keep the existing distinction between unreadable tasks and readable tasks.
        read_task(&mut tx, id, access).await?;
        return Err(ApiError::forbidden());
    }
    let mut row = lock_for_scope_change(&mut tx, id, input.topic_id, access).await?;
    handoff::check_version(&row, input.version)?;
    if row.topic_id != input.topic_id {
        if let Some(target) = input.topic_id {
            require_target(&mut tx, &principal, row.assignee_id, target).await?;
            if crate::topics::members::has_open_collaborators(&mut tx, target).await? {
                return Err(scope_confirmation_required());
            }
        }
        require_source(&mut tx, &row).await?;
        change_in_tx(&mut tx, &principal, &mut row, input.topic_id).await?;
    }
    let response = detail(&mut tx, row, access).await?;
    tx.commit().await?;
    Ok(Json(response))
}

pub(super) async fn change_in_tx(
    db: &mut PgConnection,
    principal: &Principal,
    row: &mut TaskRow,
    topic_id: Option<Uuid>,
) -> ApiResult<()> {
    disposition::require_unsettled(row)?;
    let actor = principal.effective.person_id;
    (row.updated_at, row.version) = sqlx::query_as(
        "UPDATE labtrack.task SET topic_id = $2, version = version + 1,
             updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond', (
                 SELECT GREATEST(started_at, ended_at) + interval '1 microsecond'
                 FROM labtrack.task_topic_period WHERE task_id = $1 ORDER BY started_at DESC LIMIT 1
             ))
         WHERE id = $1 RETURNING updated_at, version",
    )
    .bind(row.id)
    .bind(topic_id)
    .fetch_one(&mut *db)
    .await?;
    if row.topic_id.is_some() {
        sqlx::query(
            "UPDATE labtrack.task_topic_period SET ended_at = $2, ended_by = $3
             WHERE task_id = $1 AND ended_at IS NULL",
        )
        .bind(row.id)
        .bind(row.updated_at)
        .bind(actor)
        .execute(&mut *db)
        .await?;
    }
    row.topic_id = topic_id;
    if let Some(topic_id) = row.topic_id {
        open_period(db, row, topic_id, actor).await?;
    }
    record_event(
        db,
        principal,
        row,
        EventChange {
            kind: "topic_changed",
            before: Some(row.status),
            occurred_at: row.updated_at,
            fields: &[],
            note: None,
            message: "任务的课题归属已更新",
            directed: &[row.assignee_id],
        },
    )
    .await?;
    Ok(())
}
