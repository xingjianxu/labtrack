//! Shared queue protocol. A domain controls its snapshot, output type and retention policy.
use super::{Job, Service};
use crate::api::{ApiError, ApiResult};
use chrono::{DateTime, Utc};
use sqlx::{Postgres, Transaction};
use std::{future::Future, time::Duration};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum ClaimPolicy {
    RetryExpired,
    QueuedOnly,
}

pub(crate) struct Lease {
    policy: ClaimPolicy,
    pub job: Job,
    pub token: Uuid,
}

impl Lease {
    pub async fn claim(svc: &Service, kind: &str, policy: ClaimPolicy) -> ApiResult<Option<Self>> {
        let token = Uuid::new_v4();
        let job=sqlx::query_as::<_,Job>(
            "WITH next AS (
                 SELECT id FROM labtrack.job
                 WHERE kind=$1 AND (status='queued' OR ($4 AND status='running' AND lease_until<=clock_timestamp()))
                 ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
             )
             UPDATE labtrack.job j SET status='running', attempts=j.attempts+1, lease_token=$2,
                 lease_until=clock_timestamp()+make_interval(secs=>$3), updated_at=clock_timestamp()
             FROM next WHERE j.id=next.id RETURNING j.*"
        ).bind(kind).bind(token).bind(svc.settings.lease_seconds as f64).bind(policy == ClaimPolicy::RetryExpired)
         .fetch_optional(&svc.app.pool).await?;
        Ok(job.map(|job| Self { job, token, policy }))
    }

    pub async fn work<T>(
        &self,
        svc: &Service,
        generate: impl Future<Output = ApiResult<T>>,
    ) -> ApiResult<Option<T>> {
        tokio::pin!(generate);
        let interval = Duration::from_millis(svc.settings.lease_seconds as u64 * 1000 / 3);
        loop {
            tokio::select! {
                result = &mut generate => return result.map(Some),
                _ = tokio::time::sleep(interval) => {
                    let renewed = sqlx::query(
                        "UPDATE labtrack.job SET lease_until=clock_timestamp()+make_interval(secs=>$3)
                         WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp()"
                    )
                    .bind(self.job.id)
                    .bind(self.token)
                    .bind(svc.settings.lease_seconds as f64)
                    .execute(&svc.app.pool).await?;
                    if renewed.rows_affected()!=1 {return Ok(None);}
                }
            }
        }
    }

    /// Hold this transaction through domain checks, atomic publication and the status transition.
    pub async fn publication<'a>(
        &self,
        svc: &'a Service,
    ) -> ApiResult<Option<Transaction<'a, Postgres>>> {
        let mut tx = svc.app.pool.begin().await?;
        let owned:Option<Uuid>=sqlx::query_scalar(
            "SELECT id FROM labtrack.job WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp() FOR UPDATE"
        ).bind(self.job.id).bind(self.token).fetch_optional(&mut *tx).await?;
        Ok(owned.map(|_| tx))
    }

    /// A restore publishes its recovery archive mid-job. The publication lock fences other
    /// claimants even when this transaction outlives the original lease deadline.
    pub async fn continue_after_publication(
        &self,
        svc: &Service,
        mut tx: Transaction<'_, Postgres>,
    ) -> ApiResult<()> {
        let renewed = sqlx::query(
            "UPDATE labtrack.job SET lease_until=clock_timestamp()+make_interval(secs=>$3)
             WHERE id=$1 AND lease_token=$2",
        )
        .bind(self.job.id)
        .bind(self.token)
        .bind(svc.settings.lease_seconds as f64)
        .execute(&mut *tx)
        .await?;
        if renewed.rows_affected() != 1 {
            return Err(ApiError::internal());
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn succeed(
        &self,
        mut tx: Transaction<'_, Postgres>,
        expiry: Option<DateTime<Utc>>,
    ) -> ApiResult<()> {
        let saved = sqlx::query(
            "UPDATE labtrack.job SET status='succeeded',lease_token=NULL,lease_until=NULL,
             updated_at=clock_timestamp(), result_expires_at=$3 WHERE id=$1 AND lease_token=$2",
        )
        .bind(self.job.id)
        .bind(self.token)
        .bind(expiry)
        .execute(&mut *tx)
        .await?;
        if saved.rows_affected() != 1 {
            return Err(ApiError::internal());
        }
        tx.commit().await?;
        Ok(())
    }

    /// A queued-only job can still record its terminal failure after expiry. The same
    /// token and running status are required; neither success nor another claim can be overwritten.
    pub async fn fail(&self, svc: &Service, error: ApiError) -> ApiResult<()> {
        sqlx::query(
            "UPDATE labtrack.job SET status='failed',error=$3,lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp()
             WHERE id=$1 AND status='running' AND lease_token=$2 AND ($4 OR lease_until>clock_timestamp())"
        ).bind(self.job.id).bind(self.token).bind(serde_json::to_value(error).map_err(|_|ApiError::internal())?)
         .bind(self.policy == ClaimPolicy::QueuedOnly)
         .execute(&svc.app.pool).await?;
        Ok(())
    }
}
