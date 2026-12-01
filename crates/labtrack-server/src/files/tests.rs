//! Real owner and reference tables for the leased HTTP acceptance test.
//! The shared binary registers only adapters supplied by business domains.
use super::{Access, FileDomain, Owner, Registry, Store};
use crate::{
    api::{ApiError, ApiResult},
    identity::{Principal, Settings},
};
use anyhow::{Result, ensure};
use sqlx::{PgConnection, PgPool};
use std::{env, net::SocketAddr, path::PathBuf, sync::Arc};
use uuid::Uuid;

struct Fixture;

#[async_trait::async_trait]
impl FileDomain for Fixture {
    async fn authorize(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool> {
        let grantee: Option<Uuid> =
            sqlx::query_scalar("SELECT account_id FROM file_fixture.owner WHERE id=$1 FOR UPDATE")
                .bind(owner.id)
                .fetch_optional(&mut *db)
                .await?;
        if grantee != Some(actor.effective.account_id) {
            return Ok(false);
        }
        match action {
            Access::Add => Ok(true),
            Access::Read(file) | Access::Replace(file) | Access::Unlink(file) => {
                Ok(sqlx::query_scalar(
                    "SELECT EXISTS (SELECT FROM file_fixture.reference WHERE owner_id=$1 AND file_id=$2)",
                )
                .bind(owner.id)
                .bind(file)
                .fetch_one(db)
                .await?)
            }
        }
    }

    async fn change(
        &self,
        db: &mut PgConnection,
        _actor: &Principal,
        owner: &Owner,
        previous: Option<Uuid>,
        next: Option<Uuid>,
    ) -> ApiResult<()> {
        if let Some(old) = previous {
            let deleted =
                sqlx::query("DELETE FROM file_fixture.reference WHERE owner_id=$1 AND file_id=$2")
                    .bind(owner.id)
                    .bind(old)
                    .execute(&mut *db)
                    .await?;
            if deleted.rows_affected() != 1 {
                return Err(ApiError::conflict(
                    "FILE_REFERENCE_CONFLICT",
                    "文件引用已改变",
                ));
            }
        }
        if let Some(new) = next {
            sqlx::query("INSERT INTO file_fixture.reference(owner_id,file_id) VALUES ($1,$2)")
                .bind(owner.id)
                .bind(new)
                .execute(db)
                .await?;
        }
        Ok(())
    }
}

#[tokio::test]
#[ignore = "tools/test-run tools/test-files starts and stops this leased HTTP fixture"]
async fn lease_server() -> Result<()> {
    let run_id = env::var("LABTRACK_RUN_ID")?;
    ensure!(run_id.len() == 32 && run_id.bytes().all(|b| b.is_ascii_hexdigit()));
    let root = PathBuf::from("/data/labtrack/test").join(&run_id);
    let uploads = PathBuf::from(env::var("LABTRACK_UPLOAD_DIR")?).canonicalize()?;
    let mismatched = env::var_os("LABTRACK_TEST_MISMATCHED_STORE").is_some();
    let expected = if mismatched {
        root.join("output/pair-check")
    } else {
        root.join("uploads")
    };
    ensure!(uploads == expected);
    let bind: SocketAddr = env::var("LABTRACK_BIND")?.parse()?;
    ensure!(bind.ip().is_loopback() && (15102..=15109).contains(&bind.port()));
    let public = env::var("LABTRACK_PUBLIC_URL")?;
    ensure!(public == format!("http://{bind}/"));

    let pool = PgPool::connect(&env::var("LABTRACK_DATABASE_URL")?).await?;
    let identity: (String, Option<String>) = sqlx::query_as(
        "SELECT datname, shobj_description(oid,'pg_database') FROM pg_database
         WHERE datname=current_database() AND pg_get_userbyid(datdba)=current_user",
    )
    .fetch_one(&pool)
    .await?;
    ensure!(
        identity
            == (
                format!("labtrack_test_{run_id}"),
                Some(format!("labtrack-test:{run_id}"))
            )
    );

    sqlx::migrate!("../../migrations").run(&pool).await?;
    sqlx::raw_sql(
        "CREATE SCHEMA IF NOT EXISTS file_fixture;
         CREATE TABLE IF NOT EXISTS file_fixture.owner (
            id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES labtrack.account
         );
         CREATE TABLE IF NOT EXISTS file_fixture.reference (
            owner_id uuid NOT NULL REFERENCES file_fixture.owner,
            file_id uuid NOT NULL REFERENCES labtrack.file,
            PRIMARY KEY (owner_id,file_id)
         )",
    )
    .execute(&pool)
    .await?;
    let registry = Registry::default().with("fixture", "material", Arc::new(Fixture));
    let store = Store::from_env(registry)?;
    if mismatched {
        ensure!(
            store.recover(&pool).await.is_err(),
            "recovery accepted a mismatched root"
        );
    } else {
        store.recover(&pool).await?;
    }
    let web = PathBuf::from(env::var("LABTRACK_WEB_DIR")?);
    let app = crate::router(
        pool,
        web,
        Settings::new(&public)?,
        store,
        axum::Router::new(),
    );
    axum::serve(tokio::net::TcpListener::bind(bind).await?, app).await?;
    Ok(())
}
