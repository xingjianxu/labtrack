mod files;
pub use files::register as register_files;

use crate::{
    api::{ApiError, ApiResult, Body, Params},
    audit,
    identity::{App, Principal, protected},
    notifications::{Delivery, dispatch},
    topics,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/people/{personId}/thesis", get(get_record))
            .route("/people/{personId}/thesis-title", put(direct))
            .route("/people/{personId}/thesis-requests", post(request))
            .route(
                "/people/{personId}/thesis-requests/{requestId}/withdraw",
                post(withdraw),
            )
            .route(
                "/people/{personId}/thesis-requests/{requestId}/decision",
                post(decide),
            )
            .route("/todos", get(todos))
            .with_state(app.clone()),
        app,
    )
}

#[derive(sqlx::FromRow)]
struct Student {
    id: Uuid,
    name: String,
    advisor_id: Option<Uuid>,
    active_advisor: bool,
    current_title: Option<String>,
    version: i64,
    final_file_id: Option<Uuid>,
}
impl Student {
    async fn load(db: &mut PgConnection, id: Uuid) -> ApiResult<Self> {
        sqlx::query_as(
        "SELECT p.id,p.name,p.advisor_id,COALESCE(a.in_group AND a.kind='advisor',false) active_advisor,
          t.current_title,COALESCE(t.version,1) version,t.final_file_id
          FROM labtrack.person p LEFT JOIN labtrack.person a ON a.id=p.advisor_id
          LEFT JOIN labtrack.thesis_record t ON t.student_id=p.id WHERE p.id=$1 AND p.kind='student'",
        )
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
    }
    fn owns(&self, p: &Principal) -> bool {
        self.id == p.effective.person_id
    }
    fn manages(&self, p: &Principal) -> bool {
        p.is_admin() || self.advised_by(p)
    }
    fn advised_by(&self, p: &Principal) -> bool {
        p.access() == "full"
            && p.effective.kind == "advisor"
            && self.advisor_id == Some(p.effective.person_id)
    }
    fn reads(&self, p: &Principal) -> bool {
        (self.owns(p) && p.access() != "complete_profile") || p.advisor_or_admin().is_ok()
    }
}
async fn record(db: &mut PgConnection, p: &Principal, student: Student) -> ApiResult<Json<Value>> {
    if !student.reads(p) {
        return Err(ApiError::forbidden());
    }
    let final_file: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'filename',filename,'mediaType',media_type,
        'byteLength',byte_length,'sha256',sha256,'uploaderId',uploader_id,
        'owner',jsonb_build_object('domain',domain,'id',owner_id,'purpose',purpose))
        FROM labtrack.file WHERE id=$1",
    )
    .bind(student.final_file_id)
    .fetch_optional(&mut *db)
    .await?;
    let mut actions = vec![];
    let mut view = json!({"student":{"id":student.id,"name":student.name},"currentTitle":student.current_title,
        "version":student.version,"finalFile":final_file});
    if topics::can_read(p, student.id) {
        view["mainTopicId"] = json!(topics::thesis::current(db, student.id).await?);
    }
    if p.access() == "full" && (student.owns(p) || student.manages(p)) {
        let history: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',c.id,'previousTitle',previous_title,
            'proposedTitle',proposed_title,'createdAt',c.created_at,'requestedBy',jsonb_build_object('id',r.id,'name',r.name),
            'outcome',outcome,'decidedAt',decided_at,'decidedBy',CASE WHEN d.id IS NOT NULL THEN jsonb_build_object('id',d.id,'name',d.name) END,
            'note',note) FROM labtrack.thesis_change c JOIN labtrack.person r ON c.requested_by=r.id
            LEFT JOIN labtrack.person d ON c.decided_by=d.id WHERE c.student_id=$1 ORDER BY c.created_at DESC,c.id",
        )
        .bind(student.id)
        .fetch_all(&mut *db)
        .await?;
        let pending = history.iter().any(|row| row["outcome"] == "pending");
        if student.owns(p) {
            if pending {
                actions.push("withdraw")
            } else if student.active_advisor {
                actions.push("request")
            }
        }
        if student.manages(p) {
            actions.push("set_title");
            if pending {
                actions.push("decide")
            }
        }
        if student.advised_by(p) {
            actions.push("select_main_topic");
        }
        actions.push("write_final");
        view["history"] = json!(history);
    }
    view["actions"] = json!(actions);
    Ok(Json(view))
}

async fn get_record(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    let student = Student::load(&mut tx, id).await?;
    record(&mut tx, &p, student).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposal {
    title: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Direct {
    title: String,
    version: i64,
    note: Option<String>,
    #[serde(default, deserialize_with = "crate::api::present")]
    main_topic_id: Option<Uuid>,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Decision {
    Approved,
    Rejected,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Verdict {
    outcome: Decision,
    note: Option<String>,
    #[serde(default, deserialize_with = "crate::api::present")]
    main_topic_id: Option<Uuid>,
}

fn title(raw: &str, student: &Student) -> ApiResult<String> {
    let normalized = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() || raw.chars().count() > 300 {
        return Err(ApiError::invalid());
    }
    if student.current_title.as_ref() == Some(&normalized) {
        return Err(ApiError::conflict(
            "THESIS_TITLE_UNCHANGED",
            "题目与当前生效题目相同",
        ));
    }
    Ok(normalized)
}

fn note(value: Option<String>) -> ApiResult<Option<String>> {
    if value.as_ref().is_some_and(|n| n.chars().count() > 1000) {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

async fn writing<'a>(
    app: &'a App,
    headers: &HeaderMap,
    id: Uuid,
) -> ApiResult<(Transaction<'a, Postgres>, Principal, Student)> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, headers).await?;
    p.full()?;
    let student = Student::load(&mut tx, id).await?;
    Ok((tx, p, student))
}

async fn finish(
    mut tx: Transaction<'_, Postgres>,
    p: &Principal,
    id: Uuid,
) -> ApiResult<Json<Value>> {
    let student = Student::load(&mut tx, id).await?;
    let view = record(&mut tx, p, student).await?;
    tx.commit().await?;
    Ok(view)
}

async fn set_title(
    db: &mut PgConnection,
    p: &Principal,
    student: Uuid,
    title: &str,
    main_topic_id: Option<Uuid>,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO labtrack.thesis_record(student_id,current_title,version) VALUES($1,$2,2)
        ON CONFLICT(student_id) DO UPDATE SET current_title=EXCLUDED.current_title,version=thesis_record.version+1",
    )
    .bind(student)
    .bind(title)
    .execute(&mut *db)
    .await?;
    topics::thesis::sync(db, p, student, title, main_topic_id).await
}

struct Event<'a> {
    change: Uuid,
    kind: &'a str,
    previous_advisor: Option<Uuid>,
    advisor: Option<Uuid>,
    recipient: Option<Uuid>,
}

async fn log_event(db: &mut PgConnection, p: &Principal, event: Event<'_>) -> ApiResult<()> {
    let (id, at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO labtrack.thesis_event(change_id,kind,real_account_id,effective_account_id,previous_advisor,current_advisor)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id,occurred_at",
    )
    .bind(event.change)
    .bind(event.kind)
    .bind(p.real.account_id)
    .bind(p.effective.account_id)
    .bind(event.previous_advisor)
    .bind(event.advisor)
    .fetch_one(&mut *db)
    .await?;
    audit::record(
        db,
        Some(p.actors()),
        "thesis_title",
        Some(event.change),
        "success",
        json!({
            "eventId": id,
            "outcome": event.kind,
            "previousAdvisor": event.previous_advisor,
            "advisor": event.advisor,
        }),
    )
    .await?;
    if let Some(recipient) = event.recipient {
        let message = match event.kind {
            "pending" | "transferred" => "有学位论文题目待审",
            "approved" => "学位论文题目已批准",
            "rejected" => "学位论文题目已驳回",
            "direct" => "学位论文题目已更新",
            _ => return Ok(()),
        };
        dispatch(
            db,
            p,
            Delivery {
                include_departed_direct: false,
                event_id: id,
                occurred_at: at,
                source_kind: if event.kind == "direct" {
                    "thesis_record"
                } else {
                    "thesis_request"
                },
                source_id: event.change,
                message,
                broadcast_advisors: false,
                directed_people: &[recipient],
            },
        )
        .await?;
    }
    Ok(())
}

async fn request(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Proposal>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let (mut tx, p, s) = writing(&app, &headers, id).await?;
    if !s.owns(&p) {
        return Err(ApiError::forbidden());
    }
    let proposed = title(&input.title, &s)?;
    if !s.active_advisor {
        return Err(ApiError::conflict(
            "THESIS_ADVISOR_REQUIRED",
            "请先指定指导导师",
        ));
    }
    let change = sqlx::query_scalar(
        "INSERT INTO labtrack.thesis_change(student_id,previous_title,proposed_title,requested_by,outcome)
        VALUES($1,$2,$3,$4,'pending') ON CONFLICT(student_id) WHERE outcome='pending' DO NOTHING RETURNING id",
    )
    .bind(id)
    .bind(&s.current_title)
    .bind(proposed)
    .bind(p.real.person_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::conflict("THESIS_PENDING_EXISTS","已有待审题目申请"))?;
    log_event(
        &mut tx,
        &p,
        Event {
            change,
            kind: "pending",
            previous_advisor: None,
            advisor: s.advisor_id,
            recipient: s.advisor_id,
        },
    )
    .await?;
    Ok((StatusCode::CREATED, finish(tx, &p, id).await?))
}

async fn direct(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Direct>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p, s) = writing(&app, &headers, id).await?;
    if !s.manages(&p) {
        return Err(ApiError::forbidden());
    }
    if input.main_topic_id.is_some() && !s.advised_by(&p) {
        return Err(ApiError::forbidden());
    }
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    if input.version != s.version {
        return Err(ApiError::stale());
    }
    let proposed = title(&input.title, &s)?;
    let change = sqlx::query_scalar(
        "INSERT INTO labtrack.thesis_change(student_id,previous_title,proposed_title,requested_by,outcome,decided_at,decided_by,note)
        VALUES($1,$2,$3,$4,'direct',clock_timestamp(),$4,$5) RETURNING id",
    )
    .bind(id)
    .bind(&s.current_title)
    .bind(&proposed)
    .bind(p.real.person_id)
    .bind(note(input.note)?)
    .fetch_one(&mut *tx)
    .await?;
    set_title(&mut tx, &p, id, &proposed, input.main_topic_id).await?;
    log_event(
        &mut tx,
        &p,
        Event {
            change,
            kind: "direct",
            previous_advisor: None,
            advisor: s.advisor_id,
            recipient: Some(id),
        },
    )
    .await?;
    finish(tx, &p, id).await
}

async fn resolve(
    app: App,
    headers: HeaderMap,
    (id, change): (Uuid, Uuid),
    decision: Option<Verdict>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p, s) = writing(&app, &headers, id).await?;
    let (outcome, comment, main_topic_id) = match decision {
        Some(input) if s.manages(&p) => {
            let outcome = match input.outcome {
                Decision::Approved => "approved",
                Decision::Rejected if input.main_topic_id.is_none() => "rejected",
                Decision::Rejected => return Err(ApiError::invalid()),
            };
            if input.main_topic_id.is_some() && !s.advised_by(&p) {
                return Err(ApiError::forbidden());
            }
            (outcome, note(input.note)?, input.main_topic_id)
        }
        None if s.owns(&p) => ("withdrawn", None, None),
        _ => return Err(ApiError::forbidden()),
    };
    let title: Option<String> = sqlx::query_scalar(
        "UPDATE labtrack.thesis_change SET outcome=$3,decided_at=clock_timestamp(),decided_by=$4,note=$5,previous_title=$6
        WHERE student_id=$1 AND id=$2 AND outcome='pending' RETURNING proposed_title",
    )
    .bind(id)
    .bind(change)
    .bind(outcome)
    .bind(p.real.person_id)
    .bind(comment)
    .bind(&s.current_title)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(proposed) = title else {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM labtrack.thesis_change WHERE student_id=$1 AND id=$2)",
        )
        .bind(id)
        .bind(change)
        .fetch_one(&mut *tx)
        .await?;
        return Err(if exists {
            ApiError::conflict("THESIS_ALREADY_HANDLED", "题目申请已处理")
        } else {
            ApiError::missing()
        });
    };
    if outcome == "approved" {
        set_title(&mut tx, &p, id, &proposed, main_topic_id).await?;
    }
    log_event(
        &mut tx,
        &p,
        Event {
            change,
            kind: outcome,
            previous_advisor: None,
            advisor: s.advisor_id,
            recipient: (outcome != "withdrawn").then_some(id),
        },
    )
    .await?;
    finish(tx, &p, id).await
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Params(ids): Params<(Uuid, Uuid)>,
    Body(input): Body<Verdict>,
) -> ApiResult<Json<Value>> {
    resolve(app, headers, ids, Some(input)).await
}
async fn withdraw(
    State(app): State<App>,
    headers: HeaderMap,
    Params(ids): Params<(Uuid, Uuid)>,
) -> ApiResult<Json<Value>> {
    resolve(app, headers, ids, None).await
}

pub(crate) async fn transfer(
    db: &mut PgConnection,
    p: &Principal,
    student: Uuid,
    before: Option<Uuid>,
    after: Option<Uuid>,
) -> ApiResult<()> {
    if before == after {
        return Ok(());
    }
    let change: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM labtrack.thesis_change WHERE student_id=$1 AND outcome='pending'",
    )
    .bind(student)
    .fetch_optional(&mut *db)
    .await?;
    if let Some(change) = change {
        sqlx::query(
        "DELETE FROM labtrack.notification n USING labtrack.account a
            WHERE n.recipient_account_id=a.id AND a.person_id=$1 AND n.source_kind='thesis_request' AND n.source_id=$2",
        )
        .bind(before)
        .bind(change)
        .execute(&mut *db)
        .await?;
        log_event(
            db,
            p,
            Event {
                change,
                kind: "transferred",
                previous_advisor: before,
                advisor: after,
                recipient: after,
            },
        )
        .await?;
    }
    Ok(())
}

async fn todos(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<Vec<Value>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    let mut rows = sqlx::query_scalar(
        "SELECT jsonb_build_object('kind','thesis_request','requestId',c.id,
        'student',jsonb_build_object('id',s.id,'name',s.name),'createdAt',c.created_at,'title',c.proposed_title)
        FROM labtrack.thesis_change c JOIN labtrack.person s ON s.id=c.student_id
        WHERE c.outcome='pending' AND ($1 OR ($2 AND s.advisor_id=$3)) ORDER BY c.created_at,c.id",
    )
    .bind(p.is_admin())
    .bind(p.effective.kind == "advisor")
    .bind(p.effective.person_id)
    .fetch_all(&mut *tx)
    .await?;
    if p.advisor_or_admin().is_ok() {
        rows.extend(crate::tasks::departed_assignee_todos(&mut tx).await?);
        rows.extend(crate::tasks::deadline_todos(&mut tx).await?);
    }
    if p.effective.kind == "advisor" {
        rows.extend(crate::journals::pending_todos(&mut tx).await?);
    }
    Ok(Json(rows))
}
