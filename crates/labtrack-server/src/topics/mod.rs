pub(crate) mod members;
mod results;
pub(crate) mod scope;
pub(crate) mod thesis;

use crate::{
    api::{ApiError, ApiResult, Body, Params, present},
    audit,
    identity::{App, Principal, protected},
};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/topics", get(list).post(create))
            .route("/topics/{topicId}", get(get_topic).patch(update))
            .route("/topics/{topicId}/decision", post(decide))
            .merge(members::routes())
            .merge(results::routes())
            .with_state(app.clone()),
        app,
    )
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum TopicState {
    Proposed,
    Revision,
    Active,
    Paused,
    Completed,
    Terminated,
    Rejected,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Approve,
    RequestRevision,
    Reject,
    Resubmit,
    Pause,
    Resume,
    Complete,
    Terminate,
}

impl Decision {
    fn next(self, state: TopicState) -> Option<TopicState> {
        use TopicState::*;
        match (self, state) {
            (Self::Approve, Proposed) | (Self::Resume, Paused) => Some(Active),
            (Self::RequestRevision, Proposed) => Some(Revision),
            (Self::Reject, Proposed) => Some(Rejected),
            (Self::Resubmit, Revision) => Some(Proposed),
            (Self::Pause, Active) => Some(Paused),
            (Self::Complete, Active | Paused) => Some(Completed),
            (Self::Terminate, Active | Paused) => Some(Terminated),
            _ => None,
        }
    }

    fn allowed(self, viewer: Viewer) -> bool {
        match self {
            Self::Resubmit => matches!(viewer, Viewer::Student(_)),
            _ => matches!(viewer, Viewer::Advisor),
        }
    }
}

const DECISIONS: [Decision; 8] = [
    Decision::Approve,
    Decision::RequestRevision,
    Decision::Reject,
    Decision::Resubmit,
    Decision::Pause,
    Decision::Resume,
    Decision::Complete,
    Decision::Terminate,
];

#[derive(Clone, Copy)]
enum Viewer {
    Advisor,
    Student(Uuid),
}

impl Viewer {
    fn load(p: &Principal) -> ApiResult<Self> {
        p.full()?;
        match p.effective.kind.as_str() {
            "advisor" => Ok(Self::Advisor),
            "student" => Ok(Self::Student(p.effective.person_id)),
            _ => Err(ApiError::forbidden()),
        }
    }

    fn student_id(self) -> Option<Uuid> {
        match self {
            Self::Advisor => None,
            Self::Student(id) => Some(id),
        }
    }

    fn restrict_owner(self, owner: Option<Uuid>) -> ApiResult<Option<Uuid>> {
        match self {
            Self::Advisor => Ok(owner),
            Self::Student(id) if owner.is_none_or(|owner| owner == id) => Ok(Some(id)),
            _ => Err(ApiError::forbidden()),
        }
    }

    fn can_edit(self, state: TopicState) -> bool {
        matches!(self, Self::Advisor)
            || matches!(state, TopicState::Proposed | TopicState::Revision)
    }
}

pub(crate) fn can_read(p: &Principal, owner_id: Uuid) -> bool {
    match Viewer::load(p) {
        Ok(Viewer::Advisor) => true,
        Ok(Viewer::Student(id)) => id == owner_id,
        Err(_) => false,
    }
}

pub(crate) async fn require_readable(
    db: &mut PgConnection,
    principal: &Principal,
    id: Uuid,
) -> ApiResult<()> {
    let viewer = Viewer::load(principal)?;
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM labtrack.research_topic WHERE id = $1 FOR SHARE")
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(ApiError::missing)?;
    if let Some(student) = viewer.student_id()
        && !members::has_member(db, id, student).await?
    {
        return Err(ApiError::missing());
    }
    Ok(())
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Topic {
    id: Uuid,
    owner_id: Uuid,
    owner_name: String,
    main_for: Option<Uuid>,
    title: String,
    goal: Option<String>,
    expected: Option<String>,
    due_date: Option<NaiveDate>,
    state: TopicState,
    version: i64,
    has_collaborators: bool,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Period {
    state: TopicState,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    actor_id: Option<Uuid>,
    note: Option<String>,
}

#[derive(Serialize)]
struct Permissions {
    edit: bool,
    decisions: Vec<Decision>,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    topic: Topic,
    permissions: Permissions,
    periods: Vec<Period>,
}

const SELECT_TOPICS: &str = "
    SELECT t.id, t.owner_id, p.name AS owner_name, m.student_id AS main_for,
           COALESCE(r.current_title, t.title) AS title, t.goal, t.expected, t.due_date, t.state, t.version,
           EXISTS (SELECT 1 FROM labtrack.topic_membership c WHERE c.topic_id = t.id AND c.ended_at IS NULL)
               AS has_collaborators
    FROM labtrack.research_topic t
    JOIN labtrack.person p ON p.id = t.owner_id
    LEFT JOIN labtrack.research_topic_main m ON m.topic_id = t.id AND m.ended_at IS NULL
    LEFT JOIN labtrack.thesis_record r ON r.student_id = m.student_id
    WHERE ($1::uuid IS NULL OR t.owner_id = $1) AND ($2::uuid IS NULL OR t.id = $2)
      AND ($3::uuid IS NULL OR labtrack.topic_has_member(t.id, $3))
    ORDER BY (m.student_id IS NULL), t.title, t.id";

async fn load_topic(db: &mut PgConnection, viewer: Viewer, id: Uuid) -> ApiResult<Topic> {
    sqlx::query_as(SELECT_TOPICS)
        .bind(None::<Uuid>)
        .bind(id)
        .bind(viewer.student_id())
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
}

async fn detail(db: &mut PgConnection, viewer: Viewer, topic: Topic) -> ApiResult<Detail> {
    let permissions = Permissions {
        edit: viewer.can_edit(topic.state)
            && viewer.student_id().is_none_or(|id| id == topic.owner_id),
        decisions: DECISIONS
            .into_iter()
            .filter(|action| action.allowed(viewer) && action.next(topic.state).is_some())
            .collect(),
    };
    let periods = sqlx::query_as(
        "SELECT state, started_at, ended_at, actor_id, note
         FROM labtrack.research_topic_period WHERE topic_id = $1 ORDER BY started_at, id",
    )
    .bind(topic.id)
    .fetch_all(db)
    .await?;
    Ok(Detail {
        topic,
        permissions,
        periods,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filters {
    owner_id: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<Filters>, axum::extract::rejection::QueryRejection>,
) -> ApiResult<Json<Vec<Topic>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    let Query(filters) = query.map_err(|_| ApiError::invalid())?;
    let viewer = Viewer::load(&p)?;
    if let Some(owner) = filters.owner_id {
        viewer.restrict_owner(Some(owner))?;
    }
    let rows = sqlx::query_as(SELECT_TOPICS)
        .bind(filters.owner_id)
        .bind(None::<Uuid>)
        .bind(viewer.student_id())
        .fetch_all(&mut *tx)
        .await?;
    Ok(Json(rows))
}

async fn get_topic(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Detail>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    let viewer = Viewer::load(&p)?;
    require_readable(&mut tx, &p, id).await?;
    let topic = load_topic(&mut tx, viewer, id).await?;
    Ok(Json(detail(&mut tx, viewer, topic).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    #[serde(default, deserialize_with = "present")]
    owner_id: Option<Uuid>,
    title: String,
    goal: Option<String>,
    expected: Option<String>,
    due_date: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    version: i64,
    #[serde(default, deserialize_with = "present")]
    title: Option<String>,
    #[serde(default, deserialize_with = "present")]
    goal: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    expected: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    due_date: Option<Option<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Verdict {
    version: i64,
    action: Decision,
    note: Option<String>,
}

fn clean(raw: &str, limit: usize) -> ApiResult<Option<String>> {
    if raw.contains('\0') || raw.chars().count() > limit {
        return Err(ApiError::invalid());
    }
    let value = raw.trim();
    Ok((!value.is_empty()).then(|| value.to_owned()))
}

fn title(raw: &str) -> ApiResult<String> {
    clean(raw, 300)?.ok_or_else(ApiError::invalid)
}

fn optional_text(raw: Option<String>, limit: usize) -> ApiResult<Option<String>> {
    raw.map(|value| clean(&value, limit))
        .transpose()
        .map(Option::flatten)
}

fn date(value: Option<String>) -> ApiResult<Option<NaiveDate>> {
    value
        .map(|raw| {
            NaiveDate::parse_from_str(&raw, "%Y-%m-%d")
                .ok()
                .filter(|date| {
                    raw.len() == 10
                        && !raw.starts_with("0000")
                        && date.format("%Y-%m-%d").to_string() == raw
                })
                .ok_or_else(ApiError::invalid)
        })
        .transpose()
}

fn check_version(current: i64, supplied: i64) -> ApiResult<()> {
    if supplied < 1 {
        Err(ApiError::invalid())
    } else if supplied != current {
        Err(ApiError::stale())
    } else {
        Ok(())
    }
}

async fn insert_period(
    db: &mut PgConnection,
    id: Uuid,
    state: TopicState,
    actor_id: Uuid,
    note: Option<String>,
) -> ApiResult<()> {
    sqlx::query(
        "WITH closing AS (
            UPDATE labtrack.research_topic_period
            SET ended_at = GREATEST(clock_timestamp(), started_at)
            WHERE topic_id = $1 AND ended_at IS NULL
            RETURNING ended_at
         )
         INSERT INTO labtrack.research_topic_period(topic_id, state, actor_id, note, started_at)
         VALUES ($1, $2, $3, $4, COALESCE((SELECT ended_at FROM closing), clock_timestamp()))",
    )
    .bind(id)
    .bind(state)
    .bind(actor_id)
    .bind(note)
    .execute(db)
    .await?;
    Ok(())
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Create>,
) -> ApiResult<(StatusCode, Json<Detail>)> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    let viewer = Viewer::load(&p)?;
    let owner = viewer
        .restrict_owner(input.owner_id)?
        .ok_or_else(ApiError::invalid)?;
    let state = match viewer {
        Viewer::Student(_) => TopicState::Proposed,
        Viewer::Advisor => {
            let eligible: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM labtrack.person WHERE id = $1 AND kind = 'student' AND in_group)",
            )
            .bind(owner)
            .fetch_one(&mut *tx)
            .await?;
            if !eligible {
                return Err(ApiError::invalid());
            }
            TopicState::Active
        }
    };
    let id = sqlx::query_scalar(
        "INSERT INTO labtrack.research_topic(owner_id, title, goal, expected, due_date, state)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    )
    .bind(owner)
    .bind(title(&input.title)?)
    .bind(optional_text(input.goal, 4000)?)
    .bind(optional_text(input.expected, 4000)?)
    .bind(date(input.due_date)?)
    .bind(state)
    .fetch_one(&mut *tx)
    .await?;
    insert_period(&mut tx, id, state, p.effective.person_id, None).await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "topic_create",
        Some(id),
        "success",
        json!({"ownerId": owner, "state": state}),
    )
    .await?;
    let topic = load_topic(&mut tx, viewer, id).await?;
    let result = detail(&mut tx, viewer, topic).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Edit>,
) -> ApiResult<Json<Detail>> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    let viewer = Viewer::load(&p)?;
    let mut topic = load_topic(&mut tx, viewer, id).await?;
    check_version(topic.version, input.version)?;
    if !viewer.can_edit(topic.state) || viewer.student_id().is_some_and(|id| id != topic.owner_id) {
        return Err(ApiError::forbidden());
    }
    let title = input
        .title
        .as_deref()
        .map(title)
        .transpose()?
        .unwrap_or_else(|| topic.title.clone());
    if topic.main_for.is_some() && title != topic.title {
        return Err(ApiError::invalid());
    }
    let goal = input
        .goal
        .map(|raw| optional_text(raw, 4000))
        .transpose()?
        .unwrap_or_else(|| topic.goal.clone());
    let expected = input
        .expected
        .map(|raw| optional_text(raw, 4000))
        .transpose()?
        .unwrap_or_else(|| topic.expected.clone());
    let due_date = input
        .due_date
        .map(date)
        .transpose()?
        .unwrap_or(topic.due_date);
    if title != topic.title
        || goal != topic.goal
        || expected != topic.expected
        || due_date != topic.due_date
    {
        sqlx::query(
            "UPDATE labtrack.research_topic
             SET title = $2, goal = $3, expected = $4, due_date = $5, version = version + 1 WHERE id = $1",
        )
        .bind(id)
        .bind(&title)
        .bind(&goal)
        .bind(&expected)
        .bind(due_date)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            Some(p.actors()),
            "topic_edit",
            Some(id),
            "success",
            json!({"previousVersion": topic.version}),
        )
        .await?;
        topic = load_topic(&mut tx, viewer, id).await?;
    }
    let result = detail(&mut tx, viewer, topic).await?;
    tx.commit().await?;
    Ok(Json(result))
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Verdict>,
) -> ApiResult<Json<Detail>> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    let viewer = Viewer::load(&p)?;
    let topic = load_topic(&mut tx, viewer, id).await?;
    if !input.action.allowed(viewer) || viewer.student_id().is_some_and(|id| id != topic.owner_id) {
        return Err(ApiError::forbidden());
    }
    check_version(topic.version, input.version)?;
    let next = input.action.next(topic.state).ok_or_else(|| {
        ApiError::conflict("TOPIC_INVALID_TRANSITION", "当前课题状态无法执行该操作")
    })?;
    let note = optional_text(input.note, 1000)?;
    sqlx::query(
        "UPDATE labtrack.research_topic SET state = $2, version = version + 1 WHERE id = $1",
    )
    .bind(id)
    .bind(next)
    .execute(&mut *tx)
    .await?;
    insert_period(&mut tx, id, next, p.effective.person_id, note).await?;
    if topic.main_for.is_some() {
        crate::research::alerts::refresh_student(&mut tx, topic.owner_id).await?;
    }
    audit::record(
        &mut tx,
        Some(p.actors()),
        "topic_decision",
        Some(id),
        "success",
        json!({"action": input.action, "from": topic.state, "to": next}),
    )
    .await?;
    let topic = load_topic(&mut tx, viewer, id).await?;
    let result = detail(&mut tx, viewer, topic).await?;
    tx.commit().await?;
    Ok(Json(result))
}
