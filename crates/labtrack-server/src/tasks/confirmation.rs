use super::*;

pub(super) fn routes() -> Router<App> {
    Router::new().route("/tasks/confirmations", post(decide))
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub(super) enum Confirmation {
    Pending,
    Confirmed,
    Declined,
}

pub(super) fn require_adopted(task: &TaskRow) -> ApiResult<()> {
    if task.confirmation == Confirmation::Declined {
        return Err(ApiError::conflict("TASK_DECLINED", "任务已不采纳"));
    }
    Ok(())
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(super) struct Submission {
    due_at_submission: Option<NaiveDate>,
    submitted_at: DateTime<Utc>,
    accepted_at: Option<DateTime<Utc>>,
    on_time: Option<bool>,
    #[serde(skip)]
    pub(super) pending: bool,
}

pub(super) async fn submissions(db: &mut PgConnection, id: Uuid) -> ApiResult<Vec<Submission>> {
    Ok(sqlx::query_as(
        "SELECT s.due_at_submission, s.submitted_at, s.accepted_at, s.on_time, s.closed_at IS NULL AS pending
         FROM labtrack.task_submission s JOIN labtrack.task_event e ON e.id = s.submitted_event_id
         WHERE s.task_id = $1 ORDER BY e.position",
    )
    .bind(id)
    .fetch_all(db)
    .await?)
}

pub(super) async fn record_submission(
    db: &mut PgConnection,
    task: &TaskRow,
    event_id: Uuid,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.task_submission
                  (submitted_event_id, task_id, submitted_at, due_at_submission, on_time)
         VALUES ($1, $2, $3, $4, ($3::timestamptz AT TIME ZONE $5)::date <= $4::date)",
    )
    .bind(event_id)
    .bind(task.id)
    .bind(task.updated_at)
    .bind(task.due_date)
    .bind(business_time_zone())
    .execute(db)
    .await?;
    Ok(())
}

pub(super) async fn close_submission(
    db: &mut PgConnection,
    task: &TaskRow,
    accepted_at: Option<DateTime<Utc>>,
) -> ApiResult<()> {
    sqlx::query(
        "UPDATE labtrack.task_submission SET closed_at = $2, accepted_at = $3
         WHERE task_id = $1 AND closed_at IS NULL",
    )
    .bind(task.id)
    .bind(task.updated_at)
    .bind(accepted_at)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Decision {
    Confirm,
    Decline,
    ConfirmAndAccept,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Item {
    task_id: Uuid,
    version: i64,
    decision: Decision,
    #[serde(default, deserialize_with = "supplied")]
    note: Option<String>,
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Batch>,
) -> ApiResult<Json<Vec<TaskDetail>>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    if !access.advisor {
        return Err(ApiError::forbidden());
    }
    let mut items: Vec<_> = input.items.into_iter().enumerate().collect();
    items.sort_unstable_by_key(|(_, item)| item.task_id);
    if items.is_empty()
        || items
            .windows(2)
            .any(|pair| pair[0].1.task_id == pair[1].1.task_id)
    {
        return Err(ApiError::invalid());
    }

    let mut results = Vec::with_capacity(items.len());
    for (index, item) in items {
        let note = normalize_note(item.note.as_deref())?;
        if item.version < 1 || (item.decision == Decision::Decline && note.is_none()) {
            return Err(ApiError::invalid());
        }
        let mut task = lock_task(&mut tx, item.task_id, access).await?;
        decide_locked(
            &mut tx,
            &principal,
            &mut task,
            item.decision,
            item.version,
            note,
            true,
        )
        .await?;
        results.push((index, detail(&mut tx, task, access).await?));
    }

    tx.commit().await?;
    results.sort_unstable_by_key(|(index, _)| *index);
    Ok(Json(
        results.into_iter().map(|(_, detail)| detail).collect(),
    ))
}

pub(crate) async fn decide_locked(
    db: &mut PgConnection,
    principal: &Principal,
    task: &mut TaskRow,
    decision: Decision,
    version: i64,
    note: Option<&str>,
    notify_confirmation: bool,
) -> ApiResult<()> {
    let access = Access::for_principal(principal)?;
    if !access.advisor {
        return Err(ApiError::forbidden());
    }
    if version != task.version {
        return Err(ApiError::stale());
    }
    disposition::require_active(task)?;
    if task.confirmation != Confirmation::Pending {
        return Err(ApiError::conflict(
            "TASK_CONFIRMATION_RESOLVED",
            "此任务已完成确认裁决",
        ));
    }
    if decision == Decision::ConfirmAndAccept {
        // Check after the task lock so a submission committed by a concurrent writer is visible.
        let pending: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM labtrack.task_submission WHERE task_id = $1 AND closed_at IS NULL)",
        )
        .bind(task.id)
        .fetch_one(&mut *db)
        .await?;
        if task.status != TaskStatus::PendingReview || !pending {
            return Err(ApiError::conflict(
                "TASK_SUBMISSION_REQUIRED",
                "当前没有待验收的学生提交",
            ));
        }
    }

    save_decision(db, principal, task, decision, note, notify_confirmation).await?;
    if decision == Decision::ConfirmAndAccept {
        set_status(db, principal, access, task, TaskStatus::Completed, None).await?;
    }
    Ok(())
}

async fn save_decision(
    db: &mut PgConnection,
    principal: &Principal,
    task: &mut TaskRow,
    decision: Decision,
    note: Option<&str>,
    notify: bool,
) -> ApiResult<()> {
    let (confirmation, kind, message) = match decision {
        Decision::Confirm | Decision::ConfirmAndAccept => {
            (Confirmation::Confirmed, "confirmed", "任务已确认")
        }
        Decision::Decline => (Confirmation::Declined, "declined", "任务未采纳"),
    };
    (task.updated_at, task.version) = sqlx::query_as(
        "UPDATE labtrack.task SET confirmation = $2, updated_at = clock_timestamp(), version = version + 1
         WHERE id = $1 RETURNING updated_at, version",
    )
    .bind(task.id)
    .bind(confirmation)
    .fetch_one(&mut *db)
    .await?;
    task.confirmation = confirmation;
    if confirmation == Confirmation::Declined {
        close_submission(db, task, None).await?;
    }
    persist_event(
        db,
        principal,
        task,
        EventChange {
            kind,
            before: Some(task.status),
            occurred_at: task.updated_at,
            fields: &[],
            note,
            message,
            directed: &[task.assignee_id],
        },
        None,
        notify,
    )
    .await?;
    Ok(())
}
