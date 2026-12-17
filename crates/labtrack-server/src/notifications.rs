use crate::{
    api::{ApiError, ApiResult, Params},
    identity::{App, Principal, protected},
    journals,
    tasks::Access,
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, put},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/notifications", get(list))
            .route("/notifications/{notificationId}/read", put(read_one))
            .route("/notifications/read-all", put(read_all))
            .with_state(app.clone()),
        app,
    )
}

pub(crate) struct Delivery<'a> {
    pub event_id: Uuid,
    pub source_kind: &'a str,
    pub source_id: Uuid,
    /// Use a message that remains safe to display after source access is lost.
    pub message: &'a str,
    pub occurred_at: DateTime<Utc>,
    pub broadcast_advisors: bool,
    pub directed_people: &'a [Uuid],
    pub include_departed_direct: bool,
}

/// Call in the transaction that writes the business event. A direct and broadcast
/// match for the same enabled member produce one personal receipt.
pub(crate) async fn dispatch(
    db: &mut PgConnection,
    principal: &Principal,
    delivery: Delivery<'_>,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.notification
            (event_id, recipient_account_id, source_kind, source_id, message, created_at)
         SELECT $1, a.id, $2, $3, $4, $5
         FROM labtrack.account a JOIN labtrack.person p ON p.id = a.person_id
         WHERE a.enabled AND ((p.id = ANY($6) AND (p.in_group OR $9))
              OR ($7 AND p.in_group AND p.kind = 'advisor' AND a.id <> $8))
         ON CONFLICT (event_id, recipient_account_id) DO NOTHING",
    )
    .bind(delivery.event_id)
    .bind(delivery.source_kind)
    .bind(delivery.source_id)
    .bind(delivery.message)
    .bind(delivery.occurred_at)
    .bind(delivery.directed_people)
    .bind(delivery.broadcast_advisors)
    .bind(principal.effective.account_id)
    .bind(delivery.include_departed_direct)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Receipt {
    id: Uuid,
    source_kind: String,
    source_id: Uuid,
    message: String,
    created_at: DateTime<Utc>,
    read_at: Option<DateTime<Utc>>,
    task_visible: bool,
    thesis_student: Option<Uuid>,
    thesis_advisor: Option<Uuid>,
    journal_student: Option<Uuid>,
    journal_date: Option<NaiveDate>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    #[serde(skip_serializing_if = "Option::is_none")]
    person_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    date: Option<NaiveDate>,
    kind: String,
    id: Uuid,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Notification {
    id: Uuid,
    message: String,
    created_at: DateTime<Utc>,
    read_at: Option<DateTime<Utc>>,
    source: Option<Source>,
}

impl Receipt {
    fn view(self, p: &Principal) -> Notification {
        let visible = match self.source_kind.as_str() {
            "task" => self.task_visible,
            "thesis_request" | "thesis_record" => self.thesis_student.is_some_and(|student| {
                student == p.effective.person_id
                    || p.is_admin()
                    || (p.effective.kind == "advisor"
                        && self.thesis_advisor == Some(p.effective.person_id))
            }),
            "journal" => self
                .journal_student
                .is_some_and(|student| journals::can_read(p, student)),
            _ => false,
        };
        Notification {
            id: self.id,
            message: self.message,
            created_at: self.created_at,
            read_at: self.read_at,
            source: visible.then_some(Source {
                person_id: self.thesis_student.or(self.journal_student),
                date: self.journal_date,
                kind: self.source_kind,
                id: self.source_id,
            }),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Inbox {
    items: Vec<Notification>,
    unread_count: usize,
}

async fn principal_in<'a>(
    app: &'a App,
    headers: &HeaderMap,
) -> ApiResult<(Transaction<'a, Postgres>, Principal)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    principal.full()?;
    Ok((tx, principal))
}

async fn list(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<Inbox>> {
    let (mut tx, principal) = principal_in(&app, &headers).await?;
    let access = Access::for_principal(&principal).ok();
    let rows = sqlx::query_as::<_, Receipt>(
        "SELECT n.*, (t.id IS NOT NULL AND
                ($2 OR labtrack.task_student_can_read(t.topic_id, t.assignee_id, $3))) AS task_visible,
                c.student_id AS thesis_student,
                s.advisor_id AS thesis_advisor, jp.id AS journal_student, j.journal_date
         FROM labtrack.notification n
         LEFT JOIN labtrack.task t ON n.source_kind = 'task' AND t.id = n.source_id
         LEFT JOIN labtrack.thesis_change c ON n.source_kind IN ('thesis_request','thesis_record') AND c.id=n.source_id
         LEFT JOIN labtrack.person s ON s.id=c.student_id
         LEFT JOIN labtrack.journal j ON n.source_kind='journal' AND j.id=n.source_id
         LEFT JOIN labtrack.person jp ON jp.id=j.student_id AND jp.kind='student'
         WHERE n.recipient_account_id = $1 ORDER BY n.created_at DESC, n.id",
    )
    .bind(principal.effective.account_id)
    .bind(access.is_some_and(|access| access.manager))
    .bind(access.and_then(|access| access.student_id))
    .fetch_all(&mut *tx)
    .await?;
    let unread_count = rows.iter().filter(|row| row.read_at.is_none()).count();
    Ok(Json(Inbox {
        items: rows.into_iter().map(|row| row.view(&principal)).collect(),
        unread_count,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UnreadCount {
    unread_count: i64,
}

async fn count_unread(db: &mut PgConnection, account: Uuid) -> ApiResult<Json<UnreadCount>> {
    let unread_count = sqlx::query_scalar(
        "SELECT count(*) FROM labtrack.notification WHERE recipient_account_id = $1 AND read_at IS NULL",
    )
    .bind(account)
    .fetch_one(db)
    .await?;
    Ok(Json(UnreadCount { unread_count }))
}

async fn read_one(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<UnreadCount>> {
    let (mut tx, principal) = principal_in(&app, &headers).await?;
    let account = principal.effective.account_id;
    let changed = sqlx::query(
        "UPDATE labtrack.notification SET read_at = clock_timestamp()
         WHERE id = $1 AND recipient_account_id = $2 AND read_at IS NULL",
    )
    .bind(id)
    .bind(account)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() == 0 {
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM labtrack.notification WHERE id = $1 AND recipient_account_id = $2)",
        )
        .bind(id)
        .bind(account)
        .fetch_one(&mut *tx)
        .await?;
        if !owned {
            return Err(ApiError::missing());
        }
    }
    let result = count_unread(&mut tx, account).await?;
    tx.commit().await?;
    Ok(result)
}

async fn read_all(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<UnreadCount>> {
    let (mut tx, principal) = principal_in(&app, &headers).await?;
    let account = principal.effective.account_id;
    sqlx::query(
        "UPDATE labtrack.notification SET read_at = statement_timestamp()
         WHERE recipient_account_id = $1 AND read_at IS NULL",
    )
    .bind(account)
    .execute(&mut *tx)
    .await?;
    let result = count_unread(&mut tx, account).await?;
    tx.commit().await?;
    Ok(result)
}
