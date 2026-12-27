use super::*;
use crate::{
    identity::{digest, token},
    topics::{members, scope},
};

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/task-topic-requests", get(list).post(create))
        .route("/task-topic-requests/{id}/preview", post(preview))
        .route("/task-topic-requests/{id}/decision", post(decide))
}

#[derive(Clone, Copy, PartialEq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum RequestState {
    Pending,
    Approved,
    Rejected,
    Cancelled,
}

#[derive(Serialize, sqlx::FromRow)]
struct RequestResult {
    id: Uuid,
    state: RequestState,
}

#[derive(sqlx::FromRow)]
struct Request {
    topic_id: Uuid,
    requested_by: Uuid,
    requested_as_student: bool,
    state: RequestState,
    task_ids: Vec<Uuid>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateRequest {
    task_ids: Vec<Uuid>,
    topic_id: Uuid,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Approve,
    Reject,
    Cancel,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DecideRequest {
    decision: Decision,
    #[serde(default, deserialize_with = "supplied")]
    scope_version: Option<String>,
}

fn require_participant(access: Access) -> ApiResult<()> {
    if access.advisor || access.student_id.is_some() {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListFilter {
    request_id: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<ListFilter>,
) -> ApiResult<Json<Vec<Value>>> {
    let (mut tx, _, access) = principal_in(&app, &headers).await?;
    require_participant(access)?;
    let requests = sqlx::query_scalar(
        "SELECT jsonb_build_object(
             'id', r.id, 'state', r.state, 'taskIds', selection.task_ids, 'tasks', selection.tasks,
             'topicId', r.topic_id, 'topicTitle', COALESCE(thesis.current_title, topic.title),
             'requestedBy', jsonb_build_object('id', applicant.id, 'name', applicant.name),
             'createdAt', r.created_at)
         FROM labtrack.task_topic_request r
         JOIN labtrack.person applicant ON applicant.id = r.requested_by
         JOIN labtrack.research_topic topic ON topic.id = r.topic_id
         LEFT JOIN labtrack.research_topic_main main ON main.topic_id = topic.id AND main.ended_at IS NULL
         LEFT JOIN labtrack.thesis_record thesis ON thesis.student_id = main.student_id
         CROSS JOIN LATERAL (
             SELECT array_agg(t.id ORDER BY t.id) AS task_ids,
                    jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title) ORDER BY t.id) AS tasks,
                    bool_and(t.assignee_id = $2 AND labtrack.task_student_can_read(t.topic_id, t.assignee_id, $2))
                        AS student_can_read
             FROM labtrack.task_topic_request_item i JOIN labtrack.task t ON t.id = i.task_id
             WHERE i.request_id = r.id
         ) selection
         WHERE r.state = 'pending' AND ($3::uuid IS NULL OR r.id = $3) AND ($1 OR (
             r.requested_by = $2 AND labtrack.topic_has_member(r.topic_id, $2) AND selection.student_can_read))
         ORDER BY r.created_at DESC, r.id",
    )
    .bind(access.advisor)
    .bind(access.person_id)
    .bind(filter.request_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(requests))
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(mut input): Body<CreateRequest>,
) -> ApiResult<(StatusCode, Json<RequestResult>)> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    require_participant(access)?;
    input.task_ids.sort_unstable();
    if input.task_ids.is_empty()
        || input.task_ids.len() > 100
        || input.task_ids.windows(2).any(|pair| pair[0] == pair[1])
    {
        return Err(ApiError::invalid());
    }
    let tasks =
        topic::lock_for_scope_changes(&mut tx, &input.task_ids, Some(input.topic_id), access)
            .await?;
    if !access.advisor && tasks.iter().any(|task| !access.executes(task)) {
        return Err(ApiError::forbidden());
    }
    topic::require_readable(&mut tx, &principal, input.topic_id).await?;
    validate_transfer(&mut tx, input.topic_id, &tasks).await?;
    let (id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO labtrack.task_topic_request (topic_id, requested_by, requested_as_student)
         VALUES ($1, $2, $3) RETURNING id, created_at",
    )
    .bind(input.topic_id)
    .bind(access.person_id)
    .bind(!access.advisor)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO labtrack.task_topic_request_item (request_id, task_id) SELECT $1, unnest($2::uuid[])",
    )
    .bind(id)
    .bind(&input.task_ids)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "task.topic_request.create",
        Some(id),
        "success",
        json!({"topicId": input.topic_id, "taskIds": input.task_ids}),
    )
    .await?;
    if !access.advisor {
        dispatch(
            &mut tx,
            &principal,
            Delivery {
                event_id: id,
                source_kind: "task_topic_request",
                source_id: id,
                message: "有任务转入协作课题的申请待处理",
                occurred_at: created_at,
                broadcast_advisors: true,
                directed_people: &[],
                include_departed_direct: false,
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(RequestResult {
            id,
            state: RequestState::Pending,
        }),
    ))
}

async fn lock_request(db: &mut PgConnection, id: Uuid, access: Access) -> ApiResult<Request> {
    sqlx::query_as(
        "SELECT topic_id, requested_by, requested_as_student, state,
            ARRAY(SELECT task_id FROM labtrack.task_topic_request_item WHERE request_id = r.id ORDER BY task_id)
                AS task_ids
         FROM labtrack.task_topic_request r WHERE r.id = $1 AND ($2 OR r.requested_by = $3) FOR UPDATE",
    )
    .bind(id)
    .bind(access.advisor)
    .bind(access.person_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)
}

fn require_pending(request: &Request) -> ApiResult<()> {
    if request.state != RequestState::Pending {
        return Err(ApiError::conflict(
            "TASK_TOPIC_REQUEST_PROCESSED",
            "此任务转入申请已处理",
        ));
    }
    Ok(())
}

async fn validate_transfer(
    db: &mut PgConnection,
    target: Uuid,
    tasks: &[TaskRow],
) -> ApiResult<(i64, String)> {
    let (active, version, title): (bool, i64, String) = sqlx::query_as(
        "SELECT t.state = 'active', t.version, COALESCE(thesis.current_title, t.title)
         FROM labtrack.research_topic t
         LEFT JOIN labtrack.research_topic_main main ON main.topic_id = t.id AND main.ended_at IS NULL
         LEFT JOIN labtrack.thesis_record thesis ON thesis.student_id = main.student_id
         WHERE t.id = $1",
    )
    .bind(target)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;
    if !active {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "TASK_TOPIC_INELIGIBLE",
            "请选择已开展的课题",
        ));
    }
    if tasks.is_empty()
        || tasks
            .iter()
            .any(|task| task.topic_id == Some(target) || task.disposition_state.is_terminal())
        || !members::has_open_collaborators(db, target).await?
    {
        return Err(ApiError::conflict(
            "TASK_TOPIC_TRANSFER_UNAVAILABLE",
            "当前任务或课题无法执行转入",
        ));
    }
    for task in tasks {
        topic::require_source(db, task).await?;
        require_assignee(db, task.assignee_id).await?;
        if !members::has_membership(db, target, task.assignee_id).await? {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "TASK_TOPIC_MEMBER_REQUIRED",
                "请选择该课题的当前成员",
            ));
        }
    }
    Ok((version, title))
}

async fn load_scope(
    db: &mut PgConnection,
    request: &Request,
    access: Access,
) -> ApiResult<(Vec<TaskRow>, scope::Snapshot)> {
    let tasks =
        topic::lock_for_scope_changes(db, &request.task_ids, Some(request.topic_id), access)
            .await?;
    let applicant_eligible: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM labtrack.person p JOIN labtrack.account a ON a.person_id = p.id
         WHERE p.id = $1 AND p.kind = $2 AND p.in_group AND a.enabled)",
    )
    .bind(request.requested_by)
    .bind(if request.requested_as_student { "student" } else { "advisor" })
    .fetch_one(&mut *db)
    .await?;
    if !applicant_eligible
        || request.requested_as_student
            && tasks
                .iter()
                .any(|task| task.assignee_id != request.requested_by)
    {
        return Err(ApiError::stale());
    }
    let (version, title) = validate_transfer(db, request.topic_id, &tasks).await?;
    let scope =
        scope::load_transfer(db, request.topic_id, version, title, &request.task_ids).await?;
    Ok((tasks, scope))
}

async fn preview(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<scope::Preview>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    if !access.advisor {
        return Err(ApiError::forbidden());
    }
    let request = lock_request(&mut tx, id, access).await?;
    require_pending(&request)?;
    let (_, scope) = load_scope(&mut tx, &request, access).await?;
    let scope_version = token()?;
    sqlx::query(
        "INSERT INTO labtrack.task_topic_request_preview
            (request_id, real_account_id, effective_account_id, token_hash, fingerprint, expires_at)
         VALUES ($1, $2, $3, $4, $5, clock_timestamp() + interval '10 minutes')
         ON CONFLICT (request_id, real_account_id, effective_account_id) DO UPDATE
         SET token_hash = EXCLUDED.token_hash, fingerprint = EXCLUDED.fingerprint, expires_at = EXCLUDED.expires_at",
    )
    .bind(id)
    .bind(principal.real.account_id)
    .bind(principal.effective.account_id)
    .bind(digest(&scope_version))
    .bind(&scope.fingerprint)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(scope.preview(scope_version)))
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<DecideRequest>,
) -> ApiResult<Json<RequestResult>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    require_participant(access)?;
    let request = lock_request(&mut tx, id, access).await?;
    if !access.advisor && input.decision != Decision::Cancel {
        return Err(ApiError::forbidden());
    }
    require_pending(&request)?;
    if input.scope_version.as_ref().is_some_and(|value| {
        value.len() != 64
            || !value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    }) {
        return Err(ApiError::invalid());
    }
    let state = match input.decision {
        Decision::Approve => {
            let scope_version = input
                .scope_version
                .as_deref()
                .ok_or_else(ApiError::invalid)?;
            let (mut tasks, scope) =
                load_scope(&mut tx, &request, access)
                    .await
                    .map_err(|error| {
                        if error.status.is_client_error() {
                            ApiError::stale()
                        } else {
                            error
                        }
                    })?;
            let matches: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM labtrack.task_topic_request_preview
                 WHERE request_id = $1 AND real_account_id = $2 AND effective_account_id = $3
                 AND token_hash = $4 AND fingerprint = $5 AND expires_at > clock_timestamp())",
            )
            .bind(id)
            .bind(principal.real.account_id)
            .bind(principal.effective.account_id)
            .bind(digest(scope_version))
            .bind(scope.fingerprint)
            .fetch_one(&mut *tx)
            .await?;
            if !matches {
                return Err(ApiError::stale());
            }
            for task in &mut tasks {
                topic::change_in_tx(&mut tx, &principal, task, Some(request.topic_id)).await?;
            }
            RequestState::Approved
        }
        Decision::Reject => RequestState::Rejected,
        Decision::Cancel => RequestState::Cancelled,
    };
    let decided_at: DateTime<Utc> = sqlx::query_scalar(
        "UPDATE labtrack.task_topic_request SET state = $2, decided_by = $3,
             decided_at = GREATEST(clock_timestamp(), created_at) WHERE id = $1 RETURNING decided_at",
    )
    .bind(id)
    .bind(state)
    .bind(access.person_id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM labtrack.task_topic_request_preview WHERE request_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "task.topic_request.decision",
        Some(id),
        "success",
        json!({"state": state, "topicId": request.topic_id, "taskIds": request.task_ids}),
    )
    .await?;
    if request.requested_by != access.person_id {
        dispatch(
            &mut tx,
            &principal,
            Delivery {
                event_id: Uuid::new_v4(),
                source_kind: "task_topic_request",
                source_id: id,
                message: match input.decision {
                    Decision::Approve => "任务转入协作课题的申请已批准",
                    Decision::Reject => "任务转入协作课题的申请已拒绝",
                    Decision::Cancel => "任务转入协作课题的申请已由导师取消",
                },
                occurred_at: decided_at,
                broadcast_advisors: false,
                directed_people: &[request.requested_by],
                include_departed_direct: false,
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(RequestResult { id, state }))
}
