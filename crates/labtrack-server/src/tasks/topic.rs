use super::*;

pub(super) fn routes() -> Router<App> {
    Router::new().route("/tasks/{taskId}/topic", post(set_topic))
}

pub(super) async fn require_readable(
    db: &mut PgConnection,
    principal: &Principal,
    topic_id: Uuid,
) -> ApiResult<()> {
    let owner = sqlx::query_scalar("SELECT owner_id FROM labtrack.research_topic WHERE id = $1")
        .bind(topic_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)?;
    if !crate::topics::can_read(principal, owner) {
        return Err(ApiError::missing());
    }
    Ok(())
}

pub(super) async fn require_target(
    db: &mut PgConnection,
    principal: &Principal,
    assignee: Uuid,
    topic_id: Uuid,
) -> ApiResult<()> {
    if !crate::topics::can_read(principal, assignee) {
        return Err(ApiError::forbidden());
    }
    let (owner, active): (Uuid, bool) = sqlx::query_as(
        "SELECT owner_id, state = 'active' FROM labtrack.research_topic WHERE id = $1 FOR SHARE",
    )
    .bind(topic_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)?;
    if !crate::topics::can_read(principal, owner) {
        return Err(ApiError::missing());
    }
    if owner != assignee {
        return Err(ApiError::forbidden());
    }
    if !active {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "TASK_TOPIC_INELIGIBLE",
            "请选择已开展的个人课题",
        ));
    }
    Ok(())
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
         WHERE p.task_id = $1 AND ($2 OR t.owner_id = $3) ORDER BY p.started_at",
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
    let mut row = lock_task(&mut tx, id, access).await?;
    if !access.advisor {
        return Err(ApiError::forbidden());
    }
    handoff::check_version(&row, input.version)?;
    if row.topic_id != input.topic_id {
        if let Some(topic_id) = input.topic_id {
            require_assignee(&mut tx, row.assignee_id).await?;
            require_target(&mut tx, &principal, row.assignee_id, topic_id).await?;
        }
        (row.updated_at, row.version) = sqlx::query_as(
            "UPDATE labtrack.task SET topic_id = $2, version = version + 1,
                 updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond', (
                     SELECT GREATEST(started_at, ended_at) + interval '1 microsecond'
                     FROM labtrack.task_topic_period WHERE task_id = $1 ORDER BY started_at DESC LIMIT 1
                 ))
             WHERE id = $1 RETURNING updated_at, version",
        )
        .bind(id)
        .bind(input.topic_id)
        .fetch_one(&mut *tx)
        .await?;
        if row.topic_id.is_some() {
            sqlx::query(
                "UPDATE labtrack.task_topic_period SET ended_at = $2, ended_by = $3
                 WHERE task_id = $1 AND ended_at IS NULL",
            )
            .bind(id)
            .bind(row.updated_at)
            .bind(access.person_id)
            .execute(&mut *tx)
            .await?;
        }
        row.topic_id = input.topic_id;
        row.topic_owner_id = input.topic_id.map(|_| row.assignee_id);
        if let Some(topic_id) = row.topic_id {
            open_period(&mut tx, &row, topic_id, access.person_id).await?;
        }
        record_event(
            &mut tx,
            &principal,
            &row,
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
    }
    let response = detail(&mut tx, row, access).await?;
    tx.commit().await?;
    Ok(Json(response))
}
