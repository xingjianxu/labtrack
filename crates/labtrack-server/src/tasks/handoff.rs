use super::*;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/tasks/{taskId}/deadline-requests", post(submit))
        .route(
            "/tasks/{taskId}/deadline-requests/{requestId}/decision",
            post(decide),
        )
        .route("/tasks/{taskId}/reassign", post(reassign))
}

pub(super) async fn pending(db: &mut PgConnection, task: Uuid) -> ApiResult<Option<Value>> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('id', r.id, 'applicant', jsonb_build_object('id', p.id, 'name', p.name),
          'createdAt', r.created_at, 'originalDueDate', r.original_due_date, 'requestedDueDate', r.requested_due_date, 'note', r.note)
         FROM labtrack.task_deadline_request r JOIN labtrack.person p ON p.id=r.applicant_id
         WHERE r.task_id=$1 AND r.outcome='pending'",
   )
    .bind(task)
    .fetch_optional(db)
    .await?)
}

pub(super) fn check_version(row: &TaskRow, version: i64) -> ApiResult<()> {
    if version < 1 {
        Err(ApiError::invalid())
    } else if version != row.version {
        Err(ApiError::stale())
    } else {
        Ok(())
    }
}

fn require_unfinished(row: &TaskRow) -> ApiResult<()> {
    if row.status == TaskStatus::Completed {
        return Err(ApiError::conflict("TASK_COMPLETED", "任务已完成"));
    }
    Ok(())
}

fn deadline_event(
    id: Uuid,
    requested: NaiveDate,
    before: Option<NaiveDate>,
    after: Option<NaiveDate>,
) -> Value {
    json!({"deadline": {"requestId": id, "requestedDueDate": requested, "beforeDueDate": before, "afterDueDate": after}})
}

// Each caller holds the task row lock. Apply its new values and version before recording the
// matching timeline event and rendering the response in the same transaction.
async fn save(db: &mut PgConnection, task: &mut TaskRow) -> ApiResult<()> {
    (task.updated_at, task.version) = sqlx::query_as(
        "UPDATE labtrack.task SET due_date=$2, assignee_id=$3, updated_at=clock_timestamp(), version=version+1
         WHERE id=$1 RETURNING updated_at, version",
   )
    .bind(task.id)
    .bind(task.due_date)
    .bind(task.assignee_id)
    .fetch_one(db)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Submit {
    version: i64,
    requested_due_date: String,
    #[serde(default, deserialize_with = "supplied")]
    note: Option<String>,
}

async fn submit(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Submit>,
) -> ApiResult<(StatusCode, Json<TaskDetail>)> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let mut row = lock_task(&mut tx, id, access).await?;
    principal.own_student()?;
    if !access.executes(&row) {
        return Err(ApiError::forbidden());
    }
    confirmation::require_adopted(&row)?;
    require_unfinished(&row)?;
    disposition::require_active(&row)?;
    if pending(&mut tx, id).await?.is_some() {
        return Err(ApiError::conflict(
            "DEADLINE_REQUEST_PENDING",
            "此任务已有待审改期申请",
        ));
    }
    check_version(&row, input.version)?;
    let requested = due_date(Some(&input.requested_due_date))?.ok_or_else(ApiError::invalid)?;
    if Some(requested) == row.due_date {
        return Err(ApiError::invalid());
    }
    let note = input.note.as_deref();
    if let Some(text) = note {
        validate_text(text)?;
    }
    let request = sqlx::query_scalar(
        "INSERT INTO labtrack.task_deadline_request(task_id, applicant_id, original_due_date, requested_due_date, note)
         VALUES ($1,$2,$3,$4,$5) RETURNING id",
   )
    .bind(id)
    .bind(row.assignee_id)
    .bind(row.due_date)
    .bind(requested)
    .bind(note)
    .fetch_one(&mut *tx)
    .await?;
    save(&mut tx, &mut row).await?;
    record_event_with_target(
        &mut tx,
        &principal,
        &row,
        EventChange {
            kind: "deadline_requested",
            before: Some(row.status),
            occurred_at: row.updated_at,
            fields: &[],
            note,
            message: "任务有待审改期申请",
            directed: &[],
        },
        Some(EventTarget::Handoff(deadline_event(
            request,
            requested,
            row.due_date,
            row.due_date,
        ))),
    )
    .await?;
    let detail = detail(&mut tx, row, access).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Approved,
    Rejected,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    version: i64,
    outcome: Outcome,
    #[serde(default, deserialize_with = "supplied")]
    note: Option<String>,
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Params((id, request)): Params<(Uuid, Uuid)>,
    Body(input): Body<Decision>,
) -> ApiResult<Json<TaskDetail>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let mut row = lock_task(&mut tx, id, access).await?;
    principal.advisor_or_admin()?;
    let (status, requested, applicant): (String, NaiveDate, Uuid) = sqlx::query_as(
        "SELECT outcome, requested_due_date, applicant_id FROM labtrack.task_deadline_request WHERE task_id=$1 AND id=$2",
   )
    .bind(id)
    .bind(request)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    if status != "pending" {
        return Err(ApiError::conflict(
            "DEADLINE_REQUEST_CLOSED",
            "改期申请已结束",
        ));
    }
    check_version(&row, input.version)?;
    let before = row.due_date;
    let (outcome, kind, message) = match input.outcome {
        Outcome::Approved => {
            row.due_date = Some(requested);
            ("approved", "deadline_approved", "任务改期申请已批准")
        }
        Outcome::Rejected => ("rejected", "deadline_rejected", "任务改期申请已驳回"),
    };
    let note = input.note.as_deref();
    if let Some(text) = note {
        validate_text(text)?;
    }
    save(&mut tx, &mut row).await?;
    sqlx::query(
        "UPDATE labtrack.task_deadline_request SET outcome=$2, closed_at=$3, closed_by=$4
                 WHERE id=$1 AND outcome='pending'",
    )
    .bind(request)
    .bind(outcome)
    .bind(row.updated_at)
    .bind(access.person_id)
    .execute(&mut *tx)
    .await?;
    record_event_with_target(
        &mut tx,
        &principal,
        &row,
        EventChange {
            kind,
            before: Some(row.status),
            occurred_at: row.updated_at,
            fields: &[],
            note,
            message,
            directed: &[applicant],
        },
        Some(EventTarget::Handoff(deadline_event(
            request,
            requested,
            before,
            row.due_date,
        ))),
    )
    .await?;
    let detail = detail(&mut tx, row, access).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reassign {
    version: i64,
    assignee_id: Uuid,
}

async fn reassign(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Reassign>,
) -> ApiResult<Json<TaskDetail>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    if !access.manager {
        read_task(&mut tx, id, access).await?;
        return Err(ApiError::forbidden());
    }
    let mut row = topic::lock_for_scope_change(&mut tx, id, None, access).await?;
    require_unfinished(&row)?;
    check_version(&row, input.version)?;
    reassign_in_tx(&mut tx, &principal, &mut row, input.assignee_id).await?;
    let detail = detail(&mut tx, row, access).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

pub(super) async fn reassign_in_tx(
    db: &mut PgConnection,
    principal: &Principal,
    row: &mut TaskRow,
    assignee_id: Uuid,
) -> ApiResult<()> {
    disposition::require_unsettled(row)?;
    if row.assignee_id == assignee_id {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ASSIGNEE_INELIGIBLE",
            "请选择另一位执行人",
        ));
    }
    if let Some(topic_id) = row.topic_id {
        if !crate::topics::members::is_collaborative(db, topic_id).await? {
            return Err(ApiError::conflict(
                "TASK_TOPIC_DETACH_REQUIRED",
                "请先解除任务的个人课题归属再转派",
            ));
        }
        if !crate::topics::members::has_membership(db, topic_id, assignee_id).await? {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "TASK_TOPIC_MEMBER_REQUIRED",
                "请选择该课题的当前成员",
            ));
        }
    }
    let new_name = require_assignee(db, assignee_id).await?;
    let previous = PersonRef {
        id: row.assignee_id,
        name: std::mem::replace(&mut row.assignee_name, new_name),
    };
    row.assignee_id = assignee_id;
    save(db, row).await?;
    let closed: Option<Uuid> = sqlx::query_scalar(
        "UPDATE labtrack.task_deadline_request SET outcome='reassigned', closed_at=$2, closed_by=$3
         WHERE task_id=$1 AND outcome='pending' RETURNING id",
    )
    .bind(row.id)
    .bind(row.updated_at)
    .bind(principal.effective.person_id)
    .fetch_optional(&mut *db)
    .await?;
    let handoff = json!({"reassignment": {"previousAssignee":previous, "newAssignee":{"id":row.assignee_id,"name":row.assignee_name},
        "closedRequestId":closed}});
    record_event_with_target(
        db,
        principal,
        row,
        EventChange {
            kind: "reassigned",
            before: Some(row.status),
            occurred_at: row.updated_at,
            fields: &[],
            note: None,
            message: "任务已转派",
            directed: &[previous.id, row.assignee_id],
        },
        Some(EventTarget::Handoff(handoff)),
    )
    .await?;
    Ok(())
}

pub(crate) async fn deadline_todos(db: &mut PgConnection) -> ApiResult<Vec<Value>> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('kind','task_deadline_request','taskId',t.id,'requestId',r.id,'title',t.title,
              'student',jsonb_build_object('id',p.id,'name',p.name),'currentDueDate',t.due_date,
              'requestedDueDate',r.requested_due_date,'createdAt',r.created_at)
         FROM labtrack.task_deadline_request r JOIN labtrack.task t ON t.id=r.task_id
         JOIN labtrack.person p ON p.id=r.applicant_id WHERE r.outcome='pending' ORDER BY r.created_at, r.id",
    )
    .fetch_all(db)
    .await?)
}

pub(crate) async fn departed_assignee_todos(db: &mut PgConnection) -> ApiResult<Vec<Value>> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('kind','departed_assignee_task','taskId',t.id,'title',t.title,
             'student',jsonb_build_object('id',p.id,'name',p.name),'status',t.status)
         FROM labtrack.task t JOIN labtrack.person p ON p.id=t.assignee_id
         WHERE NOT p.in_group AND t.status<>'completed' AND t.confirmation<>'declined'
           AND t.disposition_state IN ('active', 'paused')
         ORDER BY t.updated_at DESC,t.id",
    )
    .fetch_all(db)
    .await?)
}
