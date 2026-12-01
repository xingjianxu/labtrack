mod pdf;
mod selection;
mod snapshot;

use crate::{
    api::{ApiError, ApiResult, Body, Search},
    audit,
    identity::{Actor, Principal, protected},
    jobs::{Job, Service},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
pub(crate) use selection::subject;
use selection::{Period, Selection};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use std::fs::File;
use uuid::Uuid;

pub(crate) fn routes(svc: Service) -> Router {
    protected(
        Router::new()
            .route("/evidence/candidates", get(list))
            .route("/evidence/previews", post(preview))
            .route("/evidence/jobs", post(create))
            .with_state(svc.clone()),
        svc.app,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    subject_id: Uuid,
    #[serde(default)]
    period: Period,
}

async fn list(
    State(svc): State<Service>,
    h: HeaderMap,
    Search(q): Search<Query>,
) -> ApiResult<Json<selection::Candidates>> {
    let mut tx = svc.app.pool.begin().await?;
    let p = Principal::load(&mut tx, &h).await?;
    subject(&mut tx, &p.effective, q.subject_id).await?;
    Ok(Json(
        selection::candidates(&mut tx, q.subject_id, q.period).await?,
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    preview_id: Uuid,
    expires_at: DateTime<Utc>,
    readiness: &'static str,
    materials: Vec<snapshot::Material>,
}

async fn preview(
    State(svc): State<Service>,
    h: HeaderMap,
    Body(s): Body<Selection>,
) -> ApiResult<Json<Preview>> {
    s.validate()?;
    let _permit = svc
        .inspections
        .acquire()
        .await
        .map_err(|_| ApiError::internal())?;
    let mut tx = svc.app.pool.begin().await?;
    let p = Principal::load(&mut tx, &h).await?;
    let name = subject(&mut tx, &p.effective, s.subject_id).await?;
    let snap = snapshot::inspect(&mut tx, &svc, &s, &name, false).await?;
    let (preview_id, expires_at) = sqlx::query_as(
        "INSERT INTO labtrack.evidence_preview(requester_id,subject_id,selection,fingerprint,expires_at)
         VALUES($1,$2,$3,$4,clock_timestamp()+make_interval(secs => $5)) RETURNING id,expires_at"
    )
    .bind(p.effective.account_id)
    .bind(s.subject_id)
    .bind(sqlx::types::Json(&s))
    .bind(&snap.fingerprint)
    .bind(svc.settings.preview_ttl as f64)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(Preview {
        preview_id,
        expires_at,
        readiness: snap.readiness(),
        materials: snap.rows,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Confirm {
    preview_id: Uuid,
    confirm_missing: bool,
}

#[derive(Deserialize, Serialize)]
struct Input {
    selection: Selection,
    fingerprint: Vec<u8>,
    confirmed: bool,
}

fn changed() -> ApiError {
    ApiError::conflict(
        "EVIDENCE_PREVIEW_CHANGED",
        "所选成果或材料已变化，请重新核对",
    )
}
fn recheck(e: ApiError) -> ApiError {
    if e.status == StatusCode::NOT_FOUND || e.status == StatusCode::UNPROCESSABLE_ENTITY {
        changed()
    } else {
        e
    }
}
fn confirm_missing() -> ApiError {
    ApiError::conflict("EVIDENCE_CONFIRM_MISSING", "请确认仅导出已有材料")
}

async fn create(
    State(svc): State<Service>,
    h: HeaderMap,
    Body(req): Body<Confirm>,
) -> ApiResult<(StatusCode, Json<Job>)> {
    let _permit = svc
        .inspections
        .acquire()
        .await
        .map_err(|_| ApiError::internal())?;
    let mut tx = svc.app.pool.begin().await?;
    let p = Principal::load(&mut tx, &h).await?;
    let (subject_id, selection, fingerprint): (Uuid, Value, Vec<u8>) = sqlx::query_as(
        "SELECT subject_id,selection,fingerprint FROM labtrack.evidence_preview
         WHERE id=$1 AND requester_id=$2 FOR UPDATE",
    )
    .bind(req.preview_id)
    .bind(p.effective.account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    let name = subject(&mut tx, &p.effective, subject_id).await?;
    if let Some(job) = sqlx::query_as::<_, Job>(
        "SELECT * FROM labtrack.job WHERE kind='evidence' AND request_key=$1 AND requester_id=$2",
    )
    .bind(req.preview_id)
    .bind(p.effective.account_id)
    .fetch_optional(&mut *tx)
    .await?
    {
        if job.input["confirmed"] != req.confirm_missing {
            return Err(confirm_missing());
        }
        return Ok((StatusCode::ACCEPTED, Json(job)));
    }
    async fn current(db: &mut PgConnection, id: Uuid) -> ApiResult<()> {
        let valid: bool = sqlx::query_scalar(
            "SELECT expires_at>clock_timestamp() FROM labtrack.evidence_preview WHERE id=$1",
        )
        .bind(id)
        .fetch_one(db)
        .await?;
        valid
            .then_some(())
            .ok_or_else(|| ApiError::conflict("EVIDENCE_PREVIEW_EXPIRED", "预览已过期，请重新核对"))
    }
    current(&mut tx, req.preview_id).await?;
    let s: Selection = serde_json::from_value(selection).map_err(|_| ApiError::internal())?;
    let snap = snapshot::inspect(&mut tx, &svc, &s, &name, false)
        .await
        .map_err(recheck)?;
    if snap.fingerprint != fingerprint {
        return Err(changed());
    }
    match snap.readiness() {
        "all_missing" => {
            return Err(ApiError::conflict(
                "EVIDENCE_ALL_MISSING",
                "所选材料全部缺失",
            ));
        }
        "partial" if !req.confirm_missing => return Err(confirm_missing()),
        _ => {}
    }
    current(&mut tx, req.preview_id).await?;
    let input = Input {
        selection: s,
        fingerprint,
        confirmed: req.confirm_missing,
    };
    let job = sqlx::query_as::<_, Job>(
        "INSERT INTO labtrack.job(kind,requester_id,subject_id,request_key,input)
         VALUES('evidence',$1,$2,$3,$4) RETURNING *",
    )
    .bind(p.effective.account_id)
    .bind(subject_id)
    .bind(req.preview_id)
    .bind(sqlx::types::Json(input))
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "evidence_job",
        Some(job.id),
        "success",
        json!({"subjectId":subject_id}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(job)))
}

// Recompute against live ownership, current references and independently opened bytes.
async fn verified_input(
    svc: &Service,
    db: &mut Transaction<'_, Postgres>,
    job: &Job,
    include_bytes: bool,
) -> ApiResult<(String, Vec<pdf::PdfMaterial>)> {
    let owner = Actor::for_job(db, job.requester_id.ok_or_else(ApiError::internal)?)
        .await?
        .ok_or_else(ApiError::forbidden)?;
    let id = job.subject_id.ok_or_else(ApiError::internal)?;
    let name = subject(db, &owner, id).await?;
    let input: Input =
        serde_json::from_value(job.input.clone()).map_err(|_| ApiError::internal())?;
    if input.selection.subject_id != id {
        return Err(ApiError::internal());
    }
    let snap = snapshot::inspect(db, svc, &input.selection, &name, include_bytes)
        .await
        .map_err(recheck)?;
    if snap.fingerprint != input.fingerprint
        || snap.readiness() == "all_missing"
        || (snap.readiness() == "partial" && !input.confirmed)
    {
        return Err(changed());
    }
    Ok((name, snap.files))
}

// Keep the live source locks and fenced job row until the caller publishes.
pub(crate) async fn verify_before_publish(
    svc: &Service,
    db: &mut Transaction<'_, Postgres>,
    job: &Job,
) -> ApiResult<()> {
    verified_input(svc, db, job, false).await.map(drop)
}

pub(crate) async fn generate(svc: &Service, job: &Job, mut output: File) -> ApiResult<()> {
    let mut tx = svc.app.pool.begin().await?;
    let (name, materials) = verified_input(svc, &mut tx, job, true).await?;
    tx.commit().await?;
    let font = svc.settings.font.clone().ok_or_else(ApiError::internal)?;
    let permit = svc
        .pdf_work
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| ApiError::internal())?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        pdf::compose(&name, &materials, &font, &mut output)?;
        output.sync_all()?;
        anyhow::Ok(())
    })
    .await
    .map_err(|_| ApiError::internal())?
    .map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "EVIDENCE_RENDER_FAILED",
            "生成佐证 PDF 失败",
        )
    })
}
