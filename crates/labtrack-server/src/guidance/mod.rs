use crate::{
    api::{ApiError, ApiResult, Body, Params, Search, present},
    audit,
    identity::{App, Principal, protected},
    notifications::{self, Delivery},
    tasks::{self, Access},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction, types::Json as SqlJson};
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/guidance", get(list).post(create))
            .route("/guidance/{id}", patch(update))
            .route("/guidance/{id}/replies", post(reply))
            .route(
                "/tasks/{taskId}/discussion",
                get(list_discussion).post(post_discussion),
            )
            .with_state(app.clone()),
        app,
    )
}

type Tx = Transaction<'static, Postgres>;

async fn actor(app: &App, headers: &HeaderMap) -> ApiResult<(Tx, Principal)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, headers).await?;
    principal.full()?;
    Ok((tx, principal))
}

fn is_advisor(principal: &Principal) -> bool {
    principal.effective.kind == "advisor"
}

fn require_guidance_role(principal: &Principal) -> ApiResult<()> {
    if is_advisor(principal) {
        return Ok(());
    }
    principal.own_student()
}

#[derive(Clone, Copy, Deserialize, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
enum GuidanceState {
    Open,
    Following,
    Resolved,
}

#[derive(Deserialize, Serialize)]
struct Author {
    id: Uuid,
    name: String,
    kind: String,
}

#[derive(Deserialize, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: Uuid,
    author: SqlJson<Author>,
    body: String,
    created_at: DateTime<Utc>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryEntry {
    version: i64,
    actor: Author,
    occurred_at: DateTime<Utc>,
    state: GuidanceState,
    review_on: Option<NaiveDate>,
    decision: Option<String>,
    result: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Guidance {
    id: Uuid,
    student_id: Uuid,
    student_name: String,
    #[serde(skip)]
    created_by: Uuid,
    task_id: Option<Uuid>,
    journal_date: Option<NaiveDate>,
    question: String,
    attempts: String,
    need: String,
    state: GuidanceState,
    review_on: Option<NaiveDate>,
    decision: Option<String>,
    result: Option<String>,
    can_share_excerpt: bool,
    version: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    replies: SqlJson<Vec<Message>>,
    history: SqlJson<Vec<HistoryEntry>>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filters {
    #[serde(default, deserialize_with = "present")]
    id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    student_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    task_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    journal_date: Option<NaiveDate>,
    #[serde(default, deserialize_with = "present")]
    state: Option<GuidanceState>,
}

async fn read_guidance(
    db: &mut PgConnection,
    principal: &Principal,
    filters: Filters,
) -> ApiResult<Vec<Guidance>> {
    if !is_advisor(principal)
        && filters
            .student_id
            .is_some_and(|id| id != principal.effective.person_id)
    {
        return Err(ApiError::missing());
    }
    if let Some(task_id) = filters.task_id
        && !tasks::can_access_task(db, principal, task_id).await?
    {
        return Err(ApiError::missing());
    }
    let mut threads = sqlx::query_as::<_, Guidance>(
        "SELECT g.*, p.name AS student_name, false AS can_share_excerpt,
          COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
              'id', r.id, 'body', r.body, 'createdAt', r.created_at,
              'author', jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind)
            ) ORDER BY r.created_at, r.id)
            FROM labtrack.guidance_reply r JOIN labtrack.person a ON a.id = r.author_id
            WHERE r.guidance_id = g.id
          ), '[]') AS replies,
          COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
              'version', h.version, 'occurredAt', h.occurred_at, 'state', h.state,
              'reviewOn', h.review_on, 'decision', h.decision, 'result', h.result,
              'actor', jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind)
            ) ORDER BY h.version)
            FROM labtrack.guidance_history h JOIN labtrack.person a ON a.id = h.actor_id
            WHERE h.guidance_id = g.id
          ), '[]') AS history
         FROM labtrack.guidance g JOIN labtrack.person p ON p.id = g.student_id
         WHERE ($1 OR g.student_id = $2)
           AND ($3::uuid IS NULL OR g.id = $3)
           AND ($4::uuid IS NULL OR g.student_id = $4)
           AND ($5::uuid IS NULL OR g.task_id = $5)
           AND ($6::date IS NULL OR g.journal_date = $6)
           AND ($7::text IS NULL OR g.state = $7)
         ORDER BY g.updated_at DESC, g.id",
    )
    .bind(is_advisor(principal))
    .bind(principal.effective.person_id)
    .bind(filters.id)
    .bind(filters.student_id)
    .bind(filters.task_id)
    .bind(filters.journal_date)
    .bind(filters.state)
    .fetch_all(&mut *db)
    .await?;
    if filters.id.is_some() && threads.is_empty() {
        return Err(ApiError::missing());
    }
    // Match the task domain's stable lock order when a student's grants must be
    // rechecked across several sources. The guidance body remains private.
    let mut task_ids: Vec<_> = threads.iter().filter_map(|item| item.task_id).collect();
    task_ids.sort_unstable();
    task_ids.dedup();
    let mut readable = Vec::with_capacity(task_ids.len());
    let mut shareable = Vec::new();
    let person_id = principal.effective.person_id;
    for task_id in task_ids {
        if filters.task_id == Some(task_id)
            || tasks::can_access_task(db, principal, task_id).await?
        {
            readable.push(task_id);
            if principal.own_student().is_ok() && student_executes(db, person_id, task_id).await? {
                shareable.push(task_id);
            }
        }
    }
    for item in &mut threads {
        item.task_id = item.task_id.filter(|id| readable.binary_search(id).is_ok());
        item.can_share_excerpt = item.created_by == person_id
            && item
                .task_id
                .is_some_and(|id| shareable.binary_search(&id).is_ok());
    }
    Ok(threads)
}

async fn student_executes(
    db: &mut PgConnection,
    student_id: Uuid,
    task_id: Uuid,
) -> ApiResult<bool> {
    Ok(
        sqlx::query_scalar("SELECT assignee_id = $2 FROM labtrack.task WHERE id = $1")
            .bind(task_id)
            .bind(student_id)
            .fetch_optional(db)
            .await?
            .unwrap_or_default(),
    )
}

async fn by_id(db: &mut PgConnection, principal: &Principal, id: Uuid) -> ApiResult<Guidance> {
    read_guidance(
        db,
        principal,
        Filters {
            id: Some(id),
            ..Filters::default()
        },
    )
    .await?
    .pop()
    .ok_or_else(ApiError::missing)
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filters): Search<Filters>,
) -> ApiResult<Json<Vec<Guidance>>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    if filters.id.is_some() && require_guidance_role(&principal).is_err() {
        return Err(ApiError::missing());
    }
    require_guidance_role(&principal)?;
    if let Some(date) = filters.journal_date {
        validate_date(date)?;
    }
    let threads = read_guidance(&mut tx, &principal, filters).await?;
    tx.commit().await?;
    Ok(Json(threads))
}

fn text(value: &str, allow_empty: bool) -> ApiResult<&str> {
    let value = value.trim();
    if (!allow_empty && value.is_empty()) || value.chars().count() > 4000 || value.contains('\0') {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

fn validate_date(date: NaiveDate) -> ApiResult<()> {
    if !(1..=9999).contains(&date.year()) {
        return Err(ApiError::invalid());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateGuidance {
    #[serde(default, deserialize_with = "present")]
    student_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    task_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    journal_date: Option<NaiveDate>,
    question: String,
    #[serde(default)]
    attempts: String,
    #[serde(default)]
    need: String,
    #[serde(default, deserialize_with = "present")]
    decision: Option<String>,
    #[serde(default, deserialize_with = "present")]
    review_on: Option<NaiveDate>,
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<CreateGuidance>,
) -> ApiResult<(StatusCode, Json<Guidance>)> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    require_guidance_role(&principal)?;
    let advisor = is_advisor(&principal);
    let student_id = if advisor {
        input.student_id.ok_or_else(ApiError::invalid)?
    } else {
        if input
            .student_id
            .is_some_and(|id| id != principal.effective.person_id)
        {
            return Err(ApiError::missing());
        }
        if input.decision.is_some() || input.review_on.is_some() {
            return Err(ApiError::forbidden());
        }
        principal.effective.person_id
    };
    let in_group: bool = sqlx::query_scalar(
        "SELECT in_group FROM labtrack.person WHERE id = $1 AND kind = 'student' FOR SHARE",
    )
    .bind(student_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    if !in_group {
        return Err(ApiError::forbidden());
    }
    if let Some(date) = input.journal_date {
        validate_date(date)?;
        let today: NaiveDate =
            sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date")
                .fetch_one(&mut *tx)
                .await?;
        if date > today {
            return Err(ApiError::invalid());
        }
    }
    if let Some(review_on) = input.review_on {
        validate_date(review_on)?;
    }
    if let Some(task_id) = input.task_id {
        tasks::lock_task(&mut tx, task_id, Access::for_principal(&principal)?).await?;
        if !student_executes(&mut tx, student_id, task_id).await? {
            return Err(ApiError::missing());
        }
    }

    let (id, at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO labtrack.guidance
            (student_id, created_by, task_id, journal_date, question, attempts, need, state, review_on, decision)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, created_at",
    )
    .bind(student_id)
    .bind(principal.effective.person_id)
    .bind(input.task_id)
    .bind(input.journal_date)
    .bind(text(&input.question, false)?)
    .bind(text(&input.attempts, true)?)
    .bind(text(&input.need, true)?)
    .bind(if input.review_on.is_some() { GuidanceState::Following } else { GuidanceState::Open })
    .bind(input.review_on)
    .bind(input.decision.as_deref().map(|value| text(value, false)).transpose()?)
    .fetch_one(&mut *tx)
    .await?;
    record_history(&mut tx, &principal, id).await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "guidance.create",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    notify(
        &mut tx,
        &principal,
        student_id,
        (id, id, at),
        "收到一条私密指导消息",
    )
    .await?;
    let thread = by_id(&mut tx, &principal, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(thread)))
}

async fn record_history(db: &mut PgConnection, principal: &Principal, id: Uuid) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.guidance_history
            (guidance_id, version, actor_id, occurred_at, state, review_on, decision, result)
         SELECT id, version, $2, updated_at, state, review_on, decision, result
         FROM labtrack.guidance WHERE id = $1",
    )
    .bind(id)
    .bind(principal.effective.person_id)
    .execute(db)
    .await?;
    Ok(())
}

async fn notify(
    db: &mut PgConnection,
    principal: &Principal,
    student_id: Uuid,
    (source_id, event_id, occurred_at): (Uuid, Uuid, DateTime<Utc>),
    message: &str,
) -> ApiResult<()> {
    let recipient = if is_advisor(principal) {
        Some(student_id)
    } else {
        sqlx::query_scalar(
            "SELECT a.person_id FROM labtrack.person s
             JOIN labtrack.person p ON p.id = s.advisor_id AND p.kind = 'advisor' AND p.in_group
             JOIN labtrack.account a ON a.person_id = p.id AND a.enabled
             WHERE s.id = $1",
        )
        .bind(student_id)
        .fetch_optional(&mut *db)
        .await?
    };
    notifications::dispatch(
        db,
        principal,
        Delivery {
            source_kind: "guidance",
            source_id,
            event_id,
            occurred_at,
            message,
            broadcast_advisors: recipient.is_none(),
            directed_people: recipient.as_slice(),
            include_departed_direct: false,
        },
    )
    .await
}

async fn lock_thread(
    db: &mut PgConnection,
    principal: &Principal,
    id: Uuid,
    expected: i64,
) -> ApiResult<Uuid> {
    if require_guidance_role(principal).is_err() {
        return Err(ApiError::missing());
    }
    if expected < 1 {
        return Err(ApiError::invalid());
    }
    let (student_id, state, version): (Uuid, GuidanceState, i64) = sqlx::query_as(
        "SELECT student_id, state, version
         FROM labtrack.guidance WHERE id = $1 AND ($2 OR student_id = $3) FOR UPDATE",
    )
    .bind(id)
    .bind(is_advisor(principal))
    .bind(principal.effective.person_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)?;
    if expected != version {
        return Err(ApiError::stale());
    }
    if matches!(state, GuidanceState::Resolved) {
        return Err(ApiError::conflict("GUIDANCE_RESOLVED", "该指导已解决"));
    }
    Ok(student_id)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewReply {
    version: i64,
    body: String,
}

async fn reply(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<NewReply>,
) -> ApiResult<(StatusCode, Json<Guidance>)> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let student_id = lock_thread(&mut tx, &principal, id, input.version).await?;
    let (reply_id, at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO labtrack.guidance_reply (guidance_id, author_id, body)
         VALUES ($1, $2, $3) RETURNING id, created_at",
    )
    .bind(id)
    .bind(principal.effective.person_id)
    .bind(text(&input.body, false)?)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE labtrack.guidance SET updated_at = $2, version = version + 1 WHERE id = $1",
    )
    .bind(id)
    .bind(at)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "guidance.reply",
        Some(id),
        "success",
        json!({"replyId": reply_id}),
    )
    .await?;
    notify(
        &mut tx,
        &principal,
        student_id,
        (id, reply_id, at),
        "私密指导有新回复",
    )
    .await?;
    let thread = by_id(&mut tx, &principal, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(thread)))
}

#[derive(Deserialize)]
#[serde(
    tag = "state",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum UpdateGuidance {
    Following {
        version: i64,
        review_on: NaiveDate,
        #[serde(default, deserialize_with = "present")]
        decision: Option<String>,
    },
    Resolved {
        version: i64,
        result: String,
    },
}

async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<UpdateGuidance>,
) -> ApiResult<Json<Guidance>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let (version, state, review_on, decision, result) = match &input {
        UpdateGuidance::Following {
            version,
            review_on,
            decision,
        } => {
            validate_date(*review_on)?;
            (
                *version,
                GuidanceState::Following,
                Some(*review_on),
                decision.as_deref(),
                None,
            )
        }
        UpdateGuidance::Resolved { version, result } => (
            *version,
            GuidanceState::Resolved,
            None,
            None,
            Some(result.as_str()),
        ),
    };
    let student_id = lock_thread(&mut tx, &principal, id, version).await?;
    if review_on.is_some() && !is_advisor(&principal) {
        return Err(ApiError::forbidden());
    }
    let at = sqlx::query_scalar(
        "UPDATE labtrack.guidance SET state = $2, review_on = COALESCE($3, review_on),
           decision = COALESCE($4, decision), result = $5,
           updated_at = clock_timestamp(), version = version + 1
         WHERE id = $1 RETURNING updated_at",
    )
    .bind(id)
    .bind(state)
    .bind(review_on)
    .bind(decision.map(|value| text(value, false)).transpose()?)
    .bind(result.map(|value| text(value, false)).transpose()?)
    .fetch_one(&mut *tx)
    .await?;
    record_history(&mut tx, &principal, id).await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "guidance.update",
        Some(id),
        "success",
        json!({"state": state, "version": version + 1}),
    )
    .await?;
    notify(
        &mut tx,
        &principal,
        student_id,
        (id, Uuid::new_v4(), at),
        "私密指导的处理状态已更新",
    )
    .await?;
    let thread = by_id(&mut tx, &principal, id).await?;
    tx.commit().await?;
    Ok(Json(thread))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Discussion {
    can_post: bool,
    items: Vec<Message>,
}

async fn list_discussion(
    State(app): State<App>,
    headers: HeaderMap,
    Params(task_id): Params<Uuid>,
) -> ApiResult<Json<Discussion>> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    if !tasks::can_access_task(&mut tx, &principal, task_id).await? {
        return Err(ApiError::missing());
    }
    let can_post = may_post(&mut tx, &principal, task_id).await?;
    let items = sqlx::query_as(
        "SELECT d.id, d.body, d.created_at,
             jsonb_build_object('id', p.id, 'name', p.name, 'kind', p.kind) AS author
         FROM labtrack.task_discussion_post d JOIN labtrack.person p ON p.id = d.author_id
         WHERE d.task_id = $1 ORDER BY d.created_at, d.id",
    )
    .bind(task_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(Discussion { can_post, items }))
}

async fn may_post(db: &mut PgConnection, principal: &Principal, task_id: Uuid) -> ApiResult<bool> {
    if is_advisor(principal) {
        return Ok(true);
    }
    if principal.own_student().is_err() {
        return Ok(false);
    }
    student_executes(db, principal.effective.person_id, task_id).await
}

async fn lock_discussion_task(
    db: &mut PgConnection,
    principal: &Principal,
    task_id: Uuid,
) -> ApiResult<i64> {
    let task = tasks::lock_task(db, task_id, Access::for_principal(principal)?).await?;
    if !may_post(db, principal, task_id).await? {
        return Err(ApiError::forbidden());
    }
    Ok(task.version)
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum DiscussionInput {
    Comment { body: String },
    ExcerptPreview { source: ExcerptSource, body: String },
    ExcerptConfirm { preview_id: Uuid },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum ExcerptSource {
    Journal { date: NaiveDate },
    Guidance { id: Uuid, field: GuidanceField },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum GuidanceField {
    Question,
    Attempts,
    Need,
}

struct ExcerptOrigin {
    journal_id: Option<Uuid>,
    guidance_id: Option<Uuid>,
    version: i64,
}

fn excerpt_text(value: &str) -> ApiResult<&str> {
    let value = text(value, false)?;
    let decoded = percent_encoding::percent_decode_str(value).decode_utf8_lossy();
    let lower = decoded.to_lowercase();
    // Plain text still must not carry the addresses of source pages or files.
    // The published DTO never includes the rich-text link markup or its target.
    if [
        "://",
        "http:",
        "https:",
        "www.",
        "mailto:",
        "tel:",
        "data:",
        "javascript:",
        "/api/",
        "/guidance",
        "/journals",
        "/files/",
        "guidance?",
        "journals?",
        "api/files",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
    {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

fn journal_contains(blocks: &Value, selected: &str) -> bool {
    blocks.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            (!matches!(
                item["type"].as_str(),
                Some("image" | "video" | "audio" | "file")
            ) && content_contains(&item["content"], selected))
                || journal_contains(&item["children"], selected)
        })
    })
}

fn plain_text(node: &Value) -> Option<&str> {
    node.as_str().or_else(|| {
        (node["type"] == "text" && node.get("href").is_none())
            .then(|| node["text"].as_str())
            .flatten()
    })
}

fn content_contains(content: &Value, selected: &str) -> bool {
    if let Some(text) = plain_text(content) {
        return text.contains(selected);
    }
    if let Some(nodes) = content.as_array() {
        let mut run = String::new();
        for node in nodes {
            if let Some(text) = plain_text(node) {
                run.push_str(text);
            } else {
                if run.contains(selected) {
                    return true;
                }
                run.clear();
            }
        }
        return run.contains(selected);
    }
    content["rows"].as_array().is_some_and(|rows| {
        rows.iter().any(|row| {
            row["cells"].as_array().is_some_and(|cells| {
                cells
                    .iter()
                    .any(|cell| content_contains(cell.get("content").unwrap_or(cell), selected))
            })
        })
    })
}

async fn find_excerpt(
    db: &mut PgConnection,
    student_id: Uuid,
    task_id: Uuid,
    source: ExcerptSource,
    body: &str,
) -> ApiResult<ExcerptOrigin> {
    match source {
        ExcerptSource::Journal { date } => {
            validate_date(date)?;
            let (id, version, blocks): (Uuid, i64, SqlJson<Value>) = sqlx::query_as(
                "SELECT id, revision, blocks FROM labtrack.journal
                 WHERE student_id = $1 AND journal_date = $2 FOR SHARE",
            )
            .bind(student_id)
            .bind(date)
            .fetch_optional(db)
            .await?
            .ok_or_else(ApiError::missing)?;
            if version < 1 || !journal_contains(&blocks.0, body) {
                return Err(ApiError::invalid());
            }
            Ok(ExcerptOrigin {
                journal_id: Some(id),
                guidance_id: None,
                version,
            })
        }
        ExcerptSource::Guidance { id, field } => {
            let (version, question, attempts, need): (i64, String, String, String) =
                sqlx::query_as(
                    "SELECT version, question, attempts, need FROM labtrack.guidance
                 WHERE id = $1 AND task_id = $2 AND student_id = $3 AND created_by = $3 FOR SHARE",
                )
                .bind(id)
                .bind(task_id)
                .bind(student_id)
                .fetch_optional(db)
                .await?
                .ok_or_else(ApiError::missing)?;
            let value = match field {
                GuidanceField::Question => question,
                GuidanceField::Attempts => attempts,
                GuidanceField::Need => need,
            };
            if !value.contains(body) {
                return Err(ApiError::invalid());
            }
            Ok(ExcerptOrigin {
                journal_id: None,
                guidance_id: Some(id),
                version,
            })
        }
    }
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Preview {
    preview_id: Uuid,
    body: String,
    expires_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct SavedPreview {
    journal_id: Option<Uuid>,
    guidance_id: Option<Uuid>,
    source_version: i64,
    task_version: i64,
}

fn stale_preview() -> ApiError {
    ApiError::conflict("DISCUSSION_PREVIEW_STALE", "摘录预览已失效，请重新预览")
}

async fn preview(
    db: &mut PgConnection,
    principal: &Principal,
    task_id: Uuid,
    source: ExcerptSource,
    body: String,
) -> ApiResult<Preview> {
    principal.own_student()?;
    let body = excerpt_text(&body)?;
    // Journal linking and private thread updates take the source lock before
    // touching tasks. The task lock serializes discussion with reassignment.
    let origin = find_excerpt(db, principal.effective.person_id, task_id, source, body).await?;
    let task_version = lock_discussion_task(db, principal, task_id).await?;
    sqlx::query(
        "DELETE FROM labtrack.task_discussion_preview
         WHERE effective_account_id = $1 AND expires_at < clock_timestamp() - interval '1 day'",
    )
    .bind(principal.effective.account_id)
    .execute(&mut *db)
    .await?;
    Ok(sqlx::query_as(
        "INSERT INTO labtrack.task_discussion_preview
            (task_id, real_account_id, effective_account_id, journal_id, guidance_id,
             source_version, task_version, body)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id AS preview_id, body, expires_at",
    )
    .bind(task_id)
    .bind(principal.real.account_id)
    .bind(principal.effective.account_id)
    .bind(origin.journal_id)
    .bind(origin.guidance_id)
    .bind(origin.version)
    .bind(task_version)
    .bind(body)
    .fetch_one(db)
    .await?)
}

async fn confirm_preview(
    db: &mut PgConnection,
    principal: &Principal,
    task_id: Uuid,
    preview_id: Uuid,
) -> ApiResult<String> {
    principal.own_student()?;
    let saved: SavedPreview = sqlx::query_as(
        "SELECT journal_id, guidance_id, source_version, task_version
         FROM labtrack.task_discussion_preview WHERE id = $1 AND task_id = $2
           AND real_account_id = $3 AND effective_account_id = $4",
    )
    .bind(preview_id)
    .bind(task_id)
    .bind(principal.real.account_id)
    .bind(principal.effective.account_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;

    let source_version: Option<i64> = if let Some(id) = saved.journal_id {
        sqlx::query_scalar(
            "SELECT revision FROM labtrack.journal WHERE id = $1 AND student_id = $2 FOR SHARE",
        )
        .bind(id)
        .bind(principal.effective.person_id)
        .fetch_optional(&mut *db)
        .await?
    } else {
        sqlx::query_scalar(
            "SELECT version FROM labtrack.guidance WHERE id = $1 AND task_id = $2
             AND student_id = $3 AND created_by = $3 FOR SHARE",
        )
        .bind(saved.guidance_id)
        .bind(task_id)
        .bind(principal.effective.person_id)
        .fetch_optional(&mut *db)
        .await?
    };

    let task_version = lock_discussion_task(db, principal, task_id).await?;
    if source_version != Some(saved.source_version) || task_version != saved.task_version {
        return Err(stale_preview());
    }
    sqlx::query_scalar(
        "UPDATE labtrack.task_discussion_preview SET consumed_at = clock_timestamp()
         WHERE id = $1 AND consumed_at IS NULL AND expires_at > clock_timestamp()
         RETURNING body",
    )
    .bind(preview_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(stale_preview)
}

async fn publish(
    db: &mut PgConnection,
    principal: &Principal,
    task_id: Uuid,
    body: &str,
) -> ApiResult<Message> {
    let message: Message = sqlx::query_as(
        "WITH inserted AS (
           INSERT INTO labtrack.task_discussion_post (task_id, author_id, body)
           VALUES ($1, $2, $3) RETURNING *
         )
         SELECT d.id, d.body, d.created_at,
           jsonb_build_object('id', p.id, 'name', p.name, 'kind', p.kind) AS author
         FROM inserted d JOIN labtrack.person p ON p.id = d.author_id",
    )
    .bind(task_id)
    .bind(principal.effective.person_id)
    .bind(body)
    .fetch_one(&mut *db)
    .await?;
    audit::record(
        db,
        Some(principal.actors()),
        "task.discussion.post",
        Some(task_id),
        "success",
        json!({"postId": message.id}),
    )
    .await?;
    Ok(message)
}

async fn post_discussion(
    State(app): State<App>,
    headers: HeaderMap,
    Params(task_id): Params<Uuid>,
    Body(input): Body<DiscussionInput>,
) -> ApiResult<Response> {
    let (mut tx, principal) = actor(&app, &headers).await?;
    let response = match input {
        DiscussionInput::Comment { body } => {
            lock_discussion_task(&mut tx, &principal, task_id).await?;
            let post = publish(&mut tx, &principal, task_id, text(&body, false)?).await?;
            (StatusCode::CREATED, Json(post)).into_response()
        }
        DiscussionInput::ExcerptPreview { source, body } => {
            Json(preview(&mut tx, &principal, task_id, source, body).await?).into_response()
        }
        DiscussionInput::ExcerptConfirm { preview_id } => {
            let body = confirm_preview(&mut tx, &principal, task_id, preview_id).await?;
            let post = publish(&mut tx, &principal, task_id, &body).await?;
            (StatusCode::CREATED, Json(post)).into_response()
        }
    };
    tx.commit().await?;
    Ok(response)
}
