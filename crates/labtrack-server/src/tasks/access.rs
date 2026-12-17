use super::*;

#[derive(Clone, Copy)]
pub(crate) struct Access {
    pub person_id: Uuid,
    pub manager: bool,
    pub(super) advisor: bool,
    pub(crate) student_id: Option<Uuid>,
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

    pub(crate) fn executes(self, task: &TaskRow) -> bool {
        self.student_id == Some(task.assignee_id) && task.student_readable
    }

    pub(super) fn can_edit(self, task: &TaskRow) -> bool {
        task.is_active()
            && (self.manager
                || (task.created_by == self.person_id
                    && self.executes(task)
                    && task.status != TaskStatus::Completed))
    }

    pub(super) fn permissions(self, task: &TaskRow) -> TaskPermissions {
        let confirm =
            self.advisor && task.is_active() && task.confirmation == Confirmation::Pending;
        let transitions = if !task.is_active() || task.confirmation == Confirmation::Declined {
            Vec::new()
        } else if self.manager {
            TaskStatus::ALL
                .into_iter()
                .filter(|status| *status != task.status)
                .filter(|status| {
                    *status != TaskStatus::Completed || task.confirmation == Confirmation::Confirmed
                })
                .collect()
        } else if self.executes(task) {
            task.status.student_transitions().to_vec()
        } else {
            Vec::new()
        };
        TaskPermissions {
            edit: self.can_edit(task),
            edit_due_date: self.manager && task.is_active(),
            edit_topic: self.advisor && !task.disposition_state.is_terminal(),
            confirm,
            confirm_and_accept: confirm
                && task.status == TaskStatus::PendingReview
                && task.has_pending_submission,
            transitions,
            disposition_actions: if self.advisor {
                disposition::actions(task)
            } else {
                &[]
            },
        }
    }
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

pub(crate) async fn can_execute_task(
    db: &mut PgConnection,
    student_id: Uuid,
    task_id: Uuid,
) -> ApiResult<bool> {
    if !lock_task_id(db, task_id, "FOR SHARE").await? {
        return Ok(false);
    }
    Ok(sqlx::query_scalar(
        "SELECT assignee_id = $2 AND labtrack.active_task_student($2)
            AND labtrack.task_student_can_read(topic_id, assignee_id, $2)
         FROM labtrack.task WHERE id = $1",
    )
    .bind(task_id)
    .bind(student_id)
    .fetch_one(db)
    .await?)
}

async fn lock_task_id(db: &mut PgConnection, id: Uuid, lock: &'static str) -> ApiResult<bool> {
    let sql = format!("SELECT id FROM labtrack.task WHERE id = $1 {lock}");
    Ok(sqlx::query_scalar::<_, Uuid>(AssertSqlSafe(sql))
        .bind(id)
        .fetch_optional(db)
        .await?
        .is_some())
}

pub(super) async fn lock_visible_task_id(
    db: &mut PgConnection,
    id: Uuid,
    access: Access,
    lock: &'static str,
) -> ApiResult<bool> {
    if !lock_task_id(db, id, lock).await? {
        return Ok(false);
    }
    // A transaction removing a member locks the task before changing access.
    // Read the new membership snapshot after any wait for that row.
    Ok(sqlx::query_scalar(
        "SELECT $2 OR labtrack.task_student_can_read(topic_id, assignee_id, $3)
         FROM labtrack.task WHERE id = $1",
    )
    .bind(id)
    .bind(access.manager)
    .bind(access.student_id)
    .fetch_one(db)
    .await?)
}
