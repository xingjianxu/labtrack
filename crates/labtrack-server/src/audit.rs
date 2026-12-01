use crate::api::ApiResult;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Actors {
    pub real: Uuid,
    pub effective: Uuid,
}

pub async fn record(
    db: &mut PgConnection,
    actors: Option<Actors>,
    action: &str,
    target: Option<Uuid>,
    result: &str,
    details: Value,
) -> ApiResult<()> {
    sqlx::query("INSERT INTO labtrack.audit_event(real_account_id,effective_account_id,action,target_id,result,details) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(actors.as_ref().map(|a| a.real)).bind(actors.map(|a| a.effective))
        .bind(action).bind(target).bind(result).bind(details).execute(db).await?;
    Ok(())
}
