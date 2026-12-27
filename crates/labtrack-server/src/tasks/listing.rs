use super::*;
use sqlx::types::Json as DbJson;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SearchPage {
    q: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
    #[serde(default)]
    include_pending_deadline: bool,
}

impl SearchPage {
    fn validated(&self) -> ApiResult<(&str, i64, i64)> {
        let q = self.q.as_deref().unwrap_or_default().trim();
        let offset = self.offset.unwrap_or(0);
        let limit = self.limit.unwrap_or(10);
        if q.chars().count() > 200 || q.contains('\0') || offset < 0 || !(1..=100).contains(&limit)
        {
            return Err(ApiError::invalid());
        }
        Ok((q, offset, limit))
    }
}

#[derive(Serialize)]
pub(super) struct Page<T> {
    items: Vec<T>,
    total: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SummaryQuery {
    q: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
    assignee_id: Option<Uuid>,
    topic_id: Option<Uuid>,
    #[serde(default)]
    independent: bool,
    state: Option<String>,
    confirmation: Option<Confirmation>,
    priority: Option<Priority>,
    deadline: Option<Deadline>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Deadline {
    Today,
    Overdue,
}

#[derive(Deserialize)]
pub(super) struct SummaryRow {
    id: Uuid,
    title: String,
    priority: Priority,
    due_date: Option<NaiveDate>,
    status: TaskStatus,
    confirmation: Confirmation,
    disposition_state: disposition::DispositionState,
    topic_id: Option<Uuid>,
    assignee_id: Uuid,
    assignee_name: String,
    version: i64,
    has_pending_submission: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    id: Uuid,
    title: String,
    priority: Priority,
    due_date: Option<NaiveDate>,
    status: TaskStatus,
    confirmation: Confirmation,
    disposition: SummaryDisposition,
    topic_id: Option<Uuid>,
    due_today: bool,
    overdue: bool,
    assignee: PersonRef,
    version: i64,
    permissions: SummaryPermissions,
}

#[derive(Serialize)]
struct SummaryDisposition {
    state: disposition::DispositionState,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SummaryPermissions {
    confirm: bool,
    confirm_and_accept: bool,
    disposition_actions: &'static [disposition::Action],
}

impl SummaryRow {
    fn view(self, access: Access, today: NaiveDate) -> Summary {
        let active = self.disposition_state == disposition::DispositionState::Active;
        let confirm = access.advisor && active && self.confirmation == Confirmation::Pending;
        let disposition_actions = if access.advisor {
            disposition::available_actions(self.status, self.confirmation, self.disposition_state)
        } else {
            &[]
        };
        let open = active && self.confirmation != Confirmation::Declined;
        Summary {
            id: self.id,
            title: self.title,
            priority: self.priority,
            due_date: self.due_date,
            status: self.status,
            confirmation: self.confirmation,
            disposition: SummaryDisposition {
                state: self.disposition_state,
            },
            topic_id: self.topic_id,
            due_today: open && self.status != TaskStatus::Completed && self.due_date == Some(today),
            overdue: open && overdue(self.status, self.due_date, today),
            assignee: PersonRef {
                id: self.assignee_id,
                name: self.assignee_name,
            },
            version: self.version,
            permissions: SummaryPermissions {
                confirm,
                confirm_and_accept: confirm
                    && self.status == TaskStatus::PendingReview
                    && self.has_pending_submission,
                disposition_actions,
            },
        }
    }
}

pub(super) async fn summaries(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filters): Search<SummaryQuery>,
) -> ApiResult<Json<Page<Summary>>> {
    let (mut tx, principal, access) = principal_in(&app, &headers).await?;
    let page = SearchPage {
        q: filters.q,
        offset: filters.offset,
        limit: filters.limit,
        include_pending_deadline: false,
    };
    let (q, offset, limit) = page.validated()?;
    if filters.topic_id.is_some() && filters.independent
        || filters.state.as_deref().is_some_and(|state| {
            !matches!(
                state,
                "not_started"
                    | "in_progress"
                    | "pending_review"
                    | "returned"
                    | "completed"
                    | "paused"
                    | "stopped"
                    | "merged"
                    | "planned"
            )
        })
    {
        return Err(ApiError::invalid());
    }
    if let Some(topic_id) = filters.topic_id {
        topic::require_readable(&mut tx, &principal, topic_id).await?;
    }
    let today = business_date(&mut tx).await?;
    let deadline = filters.deadline.map(|deadline| match deadline {
        Deadline::Today => "today",
        Deadline::Overdue => "overdue",
    });
    let (total, DbJson(rows)): (i64, DbJson<Vec<SummaryRow>>) = sqlx::query_as(
        "WITH matched AS (
            SELECT t.id, t.updated_at,
                   CASE WHEN $1 OR labtrack.topic_has_member(t.topic_id, $2)
                        THEN t.topic_id END AS readable_topic_id
            FROM labtrack.task t
            WHERE ($3 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, $2))
              AND ($4::uuid IS NULL OR t.topic_id = $4)
              AND (NOT $5 OR t.topic_id IS NULL OR NOT ($1 OR labtrack.topic_has_member(t.topic_id, $2)))
              AND ($6::uuid IS NULL OR t.assignee_id = $6)
              AND ($7 = '' OR strpos(lower(t.title), lower($7)) > 0)
              AND ($8::text IS NULL OR CASE WHEN t.disposition_state = 'active'
                    THEN t.status ELSE t.disposition_state END = $8)
              AND ($9::text IS NULL OR t.confirmation = $9)
              AND ($10::text IS NULL OR t.priority = $10)
              AND ($11::text IS NULL OR (
                    t.disposition_state = 'active' AND t.confirmation <> 'declined' AND t.status <> 'completed'
                    AND (($11 = 'today' AND t.due_date = $12) OR ($11 = 'overdue' AND t.due_date < $12))))
         ), page AS (
            SELECT * FROM matched ORDER BY updated_at DESC, id OFFSET $13 LIMIT $14
         ), details AS (
            SELECT t.id, t.title, t.priority, t.due_date, t.status, t.confirmation, t.disposition_state,
                   page.readable_topic_id AS topic_id, t.assignee_id, assignee.name AS assignee_name,
                   t.version, t.updated_at,
                   EXISTS (SELECT 1 FROM labtrack.task_submission s
                           WHERE s.task_id = page.id AND s.closed_at IS NULL) AS has_pending_submission
            FROM page JOIN labtrack.task t ON t.id = page.id
            JOIN labtrack.person assignee ON assignee.id = t.assignee_id
         )
         SELECT (SELECT count(*) FROM matched),
                COALESCE(jsonb_agg(to_jsonb(details) ORDER BY updated_at DESC, id), '[]'::jsonb)
         FROM details",
    )
    .bind(access.advisor)
    .bind(access.student_id)
    .bind(access.manager)
    .bind(filters.topic_id)
    .bind(filters.independent)
    .bind(filters.assignee_id)
    .bind(q)
    .bind(filters.state)
    .bind(filters.confirmation)
    .bind(filters.priority)
    .bind(deadline)
    .bind(today)
    .bind(offset)
    .bind(limit)
    .fetch_one(&mut *tx)
    .await?;
    let items = rows
        .into_iter()
        .map(|row| row.view(access, today))
        .collect();
    Ok(Json(Page { items, total }))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub(super) struct TaskChoice {
    id: Uuid,
    title: String,
    assignee_name: String,
    due_date: Option<NaiveDate>,
    same_title: bool,
    same_label: bool,
}

pub(super) async fn merge_candidates(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Search(page): Search<SearchPage>,
) -> ApiResult<Json<Page<TaskChoice>>> {
    let (mut tx, _, access) = principal_in(&app, &headers).await?;
    let source = read_task(&mut tx, id, access).await?;
    if !access.advisor {
        return Err(ApiError::forbidden());
    }
    let (q, offset, limit) = page.validated()?;
    if !disposition::actions(&source).contains(&disposition::Action::Merge) {
        return Ok(Json(Page {
            items: Vec::new(),
            total: 0,
        }));
    }
    let (total, DbJson(items)): (i64, DbJson<Vec<TaskChoice>>) = sqlx::query_as(
        "WITH matched AS (
            SELECT t.id, t.title, p.name AS assignee_name, t.due_date,
                   count(*) OVER (PARTITION BY t.title) > 1 AS same_title,
                   count(*) OVER (PARTITION BY t.title, p.name, t.due_date) > 1 AS same_label
            FROM labtrack.task t JOIN labtrack.person p ON p.id = t.assignee_id
            WHERE t.id <> $1 AND t.topic_id IS NOT DISTINCT FROM $2
              AND ($2::uuid IS NOT NULL OR t.assignee_id = $3)
              AND t.disposition_state = 'active' AND t.status <> 'completed'
              AND t.confirmation <> 'declined'
              AND ($7 OR NOT EXISTS (SELECT 1 FROM labtrack.task_deadline_request r
                              WHERE r.task_id = t.id AND r.outcome = 'pending'))
              AND ($4 = '' OR strpos(lower(t.title), lower($4)) > 0)
         ), page AS (
            SELECT * FROM matched ORDER BY title, id OFFSET $5 LIMIT $6
         )
         SELECT (SELECT count(*) FROM matched),
                COALESCE(jsonb_agg(to_jsonb(page) ORDER BY title, id), '[]'::jsonb)
         FROM page",
    )
    .bind(source.id)
    .bind(source.topic_id)
    .bind(source.assignee_id)
    .bind(q)
    .bind(offset)
    .bind(limit)
    .bind(page.include_pending_deadline)
    .fetch_one(&mut *tx)
    .await?;
    Ok(Json(Page { items, total }))
}
