use super::{App, Principal};
use crate::api::{ApiError, ApiResult, Search};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filter {
    kind: Option<String>,
    result: Option<String>,
    real_account_id: Option<Uuid>,
    effective_account_id: Option<Uuid>,
    target_id: Option<Uuid>,
    from: Option<DateTime<Utc>>,
    until: Option<DateTime<Utc>>,
    before_id: Option<i64>,
    limit: Option<i64>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    id: String,
    occurred_at: DateTime<Utc>,
    real_account_id: Option<Uuid>,
    effective_account_id: Option<Uuid>,
    action: String,
    target_id: Option<Uuid>,
    result: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    items: Vec<Event>,
    next_before_id: Option<String>,
}

pub async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<Page>> {
    let mut tx = app.pool.begin().await?;
    Principal::load(&mut tx, &headers).await?.admin()?;
    let limit = filter.limit.unwrap_or(50);
    if !(1..=100).contains(&limit)
        || filter.before_id.is_some_and(|i| i < 1)
        || filter.from.zip(filter.until).is_some_and(|(a, b)| a >= b)
        || !matches!(filter.kind.as_deref(), None | Some("login" | "operation"))
        || !matches!(filter.result.as_deref(), None | Some("success" | "denied"))
    {
        return Err(ApiError::invalid());
    }
    let mut items: Vec<Event> = sqlx::query_as(
        "SELECT e.id::text AS id,occurred_at,real_account_id,effective_account_id,action,target_id,result
        FROM labtrack.audit_event e WHERE ($1::text IS NULL OR (action='login')=($1='login'))
        AND ($2::text IS NULL OR result=$2) AND ($3::uuid IS NULL OR real_account_id=$3)
        AND ($4::uuid IS NULL OR effective_account_id=$4) AND ($5::uuid IS NULL OR target_id=$5)
        AND ($6::timestamptz IS NULL OR occurred_at>=$6) AND ($7::timestamptz IS NULL OR occurred_at<$7)
        AND ($8::bigint IS NULL OR e.id<$8) ORDER BY e.id DESC LIMIT $9",
    )
    .bind(filter.kind)
    .bind(filter.result)
    .bind(filter.real_account_id)
    .bind(filter.effective_account_id)
    .bind(filter.target_id)
    .bind(filter.from)
    .bind(filter.until)
    .bind(filter.before_id)
    .bind(limit+1)
    .fetch_all(&mut *tx)
    .await?;
    let next_before_id = if items.len() > limit as usize {
        items.pop();
        items.last().map(|e| e.id.clone())
    } else {
        None
    };
    Ok(Json(Page {
        items,
        next_before_id,
    }))
}
