mod day;
mod document;
mod links;
mod writes;

use crate::{
    api::{ApiError, ApiResult, Params, Search},
    identity::{App, Principal, protected},
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use day::{Day, Detail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, PgPool, Postgres, Transaction, types::Json as SqlJson};
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/journals", get(list))
            .route(
                "/journals/{studentId}/{date}",
                get(detail).put(writes::save),
            )
            .route(
                "/journals/{studentId}/{date}/tasks",
                get(links::get).put(links::put),
            )
            .route(
                "/journals/{studentId}/{date}/task-candidates",
                get(links::candidates),
            )
            .route("/tasks/{taskId}/journal-links", get(links::reverse))
            .route(
                "/journals/{studentId}/{date}/requests",
                post(writes::request),
            )
            .route(
                "/journals/{studentId}/{date}/decision",
                post(writes::decide),
            )
            .route("/journals/{studentId}/{date}/finish", post(writes::finish))
            .route(
                "/journals/{studentId}/{date}/comments",
                post(writes::comment),
            )
            .with_state(app.clone()),
        app,
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Student,
    Advisor,
}

impl Role {
    fn get(principal: &Principal) -> ApiResult<Self> {
        principal.full()?;
        match principal.effective.kind.as_str() {
            "student" => Ok(Self::Student),
            "advisor" => Ok(Self::Advisor),
            _ => Err(ApiError::forbidden()),
        }
    }

    fn can_read(self, principal: &Principal, student_id: Uuid) -> bool {
        self == Self::Advisor || principal.effective.person_id == student_id
    }
}

pub(crate) fn can_read(principal: &Principal, student_id: Uuid) -> bool {
    Role::get(principal).is_ok_and(|role| role.can_read(principal, student_id))
}

async fn authorize(
    db: &mut PgConnection,
    principal: &Principal,
    role: Role,
    student_id: Uuid,
) -> ApiResult<()> {
    if !role.can_read(principal, student_id) {
        return Err(ApiError::missing());
    }
    let is_student: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM labtrack.person WHERE id=$1 AND kind='student')",
    )
    .bind(student_id)
    .fetch_one(db)
    .await?;
    if !is_student {
        return Err(ApiError::missing());
    }
    Ok(())
}

type Tx = Transaction<'static, Postgres>;

async fn actor(pool: &PgPool, headers: &HeaderMap) -> ApiResult<(Tx, Principal, Role)> {
    let mut tx = pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    let role = Role::get(&principal)?;
    Ok((tx, principal, role))
}

fn date(input: &str) -> ApiResult<NaiveDate> {
    let parsed: NaiveDate = input.parse().map_err(|_| ApiError::invalid())?;
    if input.len() != 10 || parsed.year() < 1 || parsed.to_string() != input {
        return Err(ApiError::invalid());
    }
    Ok(parsed)
}

type JournalPath = (Uuid, String);

fn state_conflict() -> ApiError {
    ApiError::conflict("JOURNAL_STATE_CONFLICT", "当前日志状态不允许此操作")
}

#[derive(sqlx::FromRow)]
struct Clock {
    now: DateTime<Utc>,
    today: NaiveDate,
    day_end: DateTime<Utc>,
}

impl Clock {
    async fn read(db: &mut PgConnection, journal_date: Option<NaiveDate>) -> ApiResult<Self> {
        Ok(sqlx::query_as(
            "SELECT now, today,
                ((COALESCE($1::date, today) + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') AS day_end
             FROM (SELECT now, (now AT TIME ZONE 'Asia/Shanghai')::date AS today
                   FROM (SELECT clock_timestamp() AS now) t) d",
        )
        .bind(journal_date)
        .fetch_one(db)
        .await?)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum JournalState {
    Open,
    Locked,
    Pending,
    Editing,
}

impl Clock {
    fn window(
        &self,
        date: NaiveDate,
        pending: bool,
        expires_at: Option<DateTime<Utc>>,
    ) -> (JournalState, Option<DateTime<Utc>>) {
        if date == self.today {
            (JournalState::Open, Some(self.day_end))
        } else if pending {
            (JournalState::Pending, None)
        } else if let Some(expiry) = expires_at.filter(|expiry| *expiry > self.now) {
            (JournalState::Editing, Some(expiry))
        } else {
            (JournalState::Locked, None)
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    student_id: Option<Uuid>,
    from: Option<String>,
    to: Option<String>,
    q: Option<String>,
    pending: Option<bool>,
    offset: Option<i64>,
    limit: Option<i64>,
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Student {
    id: Uuid,
    name: String,
    in_group: bool,
}

#[derive(Deserialize)]
struct ListRow {
    student_id: Uuid,
    date: NaiveDate,
    filled: bool,
    summary: String,
    updated_at: Option<DateTime<Utc>>,
    comment_count: i64,
    pending: bool,
    expires_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    student_id: Uuid,
    date: NaiveDate,
    filled: bool,
    summary: String,
    updated_at: Option<DateTime<Utc>>,
    comment_count: i64,
    state: JournalState,
    editable_until: Option<DateTime<Utc>>,
}

impl ListRow {
    fn view(self, clock: &Clock) -> Summary {
        let (state, editable_until) = clock.window(self.date, self.pending, self.expires_at);
        Summary {
            student_id: self.student_id,
            date: self.date,
            filled: self.filled,
            summary: self.summary,
            updated_at: self.updated_at,
            comment_count: self.comment_count,
            state,
            editable_until,
        }
    }
}

#[derive(Serialize)]
struct List {
    today: NaiveDate,
    students: Vec<Student>,
    items: Vec<Summary>,
    total: i64,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<List>> {
    let (mut tx, principal, role) = actor(&app.pool, &headers).await?;
    if let Some(student_id) = filter.student_id {
        authorize(&mut tx, &principal, role, student_id).await?;
    }
    let from = filter.from.as_deref().map(date).transpose()?;
    let to = filter.to.as_deref().map(date).transpose()?;
    let q = filter.q.as_deref().unwrap_or_default();
    let offset = filter.offset.unwrap_or(0);
    let limit = filter.limit.unwrap_or(100);
    let clock = Clock::read(&mut tx, None).await?;
    if offset < 0
        || !(1..=500).contains(&limit)
        || q.chars().count() > 200
        || q.contains('\0')
        || from.is_some_and(|from| from > clock.today || to.is_some_and(|to| from > to))
        || to.is_some_and(|to| to > clock.today)
    {
        return Err(ApiError::invalid());
    }
    let own_id = (role == Role::Student).then_some(principal.effective.person_id);
    let students = sqlx::query_as(
        "SELECT id, name, in_group FROM labtrack.person
         WHERE kind='student' AND ($1::uuid IS NULL OR id=$1) ORDER BY name, id",
    )
    .bind(own_id)
    .fetch_all(&mut *tx)
    .await?;
    let (total, SqlJson(rows)): (i64, SqlJson<Vec<ListRow>>) = sqlx::query_as(
        "WITH matched AS (
            SELECT j.id, j.student_id, j.journal_date, j.filled, j.updated_at, j.body_text,
                   COALESCE(r.status='pending', false) AS pending, r.expires_at,
                   strpos(lower(j.body_text), lower($4)) AS hit
            FROM labtrack.journal j
            JOIN labtrack.person p ON p.id=j.student_id AND p.kind='student'
            LEFT JOIN labtrack.journal_request r ON r.journal_id=j.id
                AND r.status IN ('pending', 'approved') AND r.ended_at IS NULL
            WHERE ($1::uuid IS NULL OR j.student_id=$1)
            AND ($2::date IS NULL OR j.journal_date >= $2)
            AND ($3::date IS NULL OR j.journal_date <= $3)
            AND (NOT $5 OR r.status='pending')
            AND ($4='' OR strpos(lower(j.body_text), lower($4)) > 0)
         ), paged AS (
            SELECT m.student_id, m.journal_date AS date, m.filled, m.updated_at, m.pending, m.expires_at,
                   (SELECT count(*) FROM labtrack.journal_comment c WHERE c.journal_id=m.id) AS comment_count,
                   CASE WHEN $4='' THEN left(m.body_text, 140)
                        ELSE substring(m.body_text FROM greatest(1, m.hit-30)
                             FOR greatest(140, char_length($4)+60)) END AS summary
            FROM matched m ORDER BY journal_date DESC, student_id OFFSET $6 LIMIT $7
         )
         SELECT (SELECT count(*) FROM matched),
                COALESCE(jsonb_agg(paged ORDER BY paged.date DESC, paged.student_id), '[]')
         FROM paged",
    )
    .bind(own_id.or(filter.student_id))
    .bind(from)
    .bind(to)
    .bind(q.trim())
    .bind(filter.pending.unwrap_or(false))
    .bind(offset)
    .bind(limit)
    .fetch_one(&mut *tx)
    .await?;
    Ok(Json(List {
        today: clock.today,
        students,
        items: rows.into_iter().map(|row| row.view(&clock)).collect(),
        total,
    }))
}

async fn detail(
    State(app): State<App>,
    headers: HeaderMap,
    Params(path): Params<JournalPath>,
) -> ApiResult<Json<Detail>> {
    Day::load(&app.pool, &headers, path, false, None)
        .await?
        .into_response()
        .await
}

pub(crate) async fn pending_todos(db: &mut PgConnection) -> ApiResult<Vec<Value>> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('kind','journal_request','id',r.id,'personId',j.student_id,
                'date',j.journal_date,'studentName',p.name,'createdAt',r.requested_at)
         FROM labtrack.journal_request r
         JOIN labtrack.journal j ON j.id=r.journal_id
         JOIN labtrack.person p ON p.id=j.student_id AND p.kind='student'
         WHERE r.status='pending' ORDER BY r.requested_at,r.id",
    )
    .fetch_all(db)
    .await?)
}
