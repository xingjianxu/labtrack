use super::{App, Principal, credentials};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit::{self, Actors},
};
use anyhow::{Context, Result, bail, ensure};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

#[derive(Serialize, sqlx::FromRow)]
pub(crate) struct Account {
    pub id: Uuid,
    pub version: i64,
    pub roles: Vec<String>,
    pub enabled: bool,
}

pub(crate) async fn account(db: &mut PgConnection, id: Uuid) -> ApiResult<Account> {
    sqlx::query_as("SELECT a.id,a.version,a.enabled,ARRAY(SELECT role FROM labtrack.account_role WHERE account_id=a.id ORDER BY role) AS roles
        FROM labtrack.account a WHERE a.id=$1").bind(id).fetch_optional(db).await?.ok_or_else(ApiError::missing)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    person_id: Uuid,
    account: Account,
    setup_url: Option<String>,
    expires_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Open {
    person_id: Uuid,
    person_version: i64,
    email: String,
}

pub(super) async fn issue_link(
    app: &App,
    db: &mut PgConnection,
    id: Uuid,
    person: Uuid,
) -> ApiResult<(String, DateTime<Utc>)> {
    let token = credentials::token()?;
    let expires = sqlx::query_scalar("INSERT INTO labtrack.password_setup(token_hash,account_id,expires_at)
        VALUES($1,$2,clock_timestamp()+make_interval(secs => $3::int)) ON CONFLICT (account_id)
        DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at, consumed_at=NULL, revoked_at=NULL RETURNING expires_at")
        .bind(credentials::digest(&token)).bind(id).bind(app.settings.setup_seconds).fetch_one(db).await?;
    let mut url = app
        .settings
        .base
        .join("set-password")
        .map_err(|_| ApiError::internal())?;
    url.set_fragment(Some(&format!("personId={person}&token={token}")));
    Ok((url.to_string(), expires))
}

async fn open_one(app: &App, db: &mut PgConnection, input: Open) -> ApiResult<Opened> {
    let email = credentials::email(&input.email)?;
    let (kind, in_group, version): (String, bool, i64) =
        sqlx::query_as("SELECT kind,in_group,version FROM labtrack.person WHERE id=$1 FOR UPDATE")
            .bind(input.person_id)
            .fetch_optional(&mut *db)
            .await?
            .ok_or_else(ApiError::missing)?;
    if kind == "external" || !in_group {
        return Err(ApiError::conflict(
            "PERSON_INELIGIBLE",
            "仅可为在组的学生、导师或专职人员开户",
        ));
    }
    if input.person_version < 1 {
        return Err(ApiError::invalid());
    }
    if input.person_version != version {
        return Err(ApiError::stale());
    }
    let id = sqlx::query_scalar(
        "INSERT INTO labtrack.account(person_id,login_email) VALUES ($1,$2) RETURNING id",
    )
    .bind(input.person_id)
    .bind(email)
    .fetch_one(&mut *db)
    .await
    .map_err(
        |err| match err.as_database_error().and_then(|e| e.constraint()) {
            Some("identity_email_unique") => ApiError::conflict("EMAIL_IN_USE", "登录邮箱已被使用"),
            Some("account_person_id_key") => {
                ApiError::conflict("PERSON_ALREADY_BOUND", "此档案已开户")
            }
            _ => err.into(),
        },
    )?;
    let (url, expires) = issue_link(app, db, id, input.person_id).await?;
    Ok(Opened {
        person_id: input.person_id,
        account: account(db, id).await?,
        setup_url: Some(url),
        expires_at: Some(expires),
    })
}

pub async fn open(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Open>,
) -> ApiResult<(StatusCode, Json<Opened>)> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.admin()?;
    let opened = open_one(&app, &mut tx, input).await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "open_account",
        Some(opened.account.id),
        "success",
        json!({"personId":opened.person_id}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(opened)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Setup {
    person_id: Uuid,
    token: String,
    password: String,
}

fn unavailable() -> ApiError {
    ApiError::conflict("SETUP_UNAVAILABLE", "设密链接无效或已失效")
}

pub async fn set_password(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Setup>,
) -> ApiResult<StatusCode> {
    if input.token.is_empty() {
        return Err(ApiError::invalid());
    }
    let digest = credentials::digest(&input.token);
    let mut tx = app.pool.begin().await?;
    super::passwords::allow_link(&mut tx, &headers).await?;
    // Reject dead links before running Argon2, then consume under the same transaction as the password.
    let eligible: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.password_setup s JOIN labtrack.account a ON a.id=s.account_id
        WHERE s.token_hash=$1 AND a.person_id=$2 AND a.enabled AND a.password_hash IS NULL AND s.consumed_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp())")
        .bind(&digest).bind(input.person_id).fetch_one(&mut *tx).await?;
    if !eligible {
        return Err(unavailable());
    }
    tx.commit().await?;
    let hash = credentials::hash(input.password).await?;
    let mut tx = app.write().await?;
    super::passwords::allow_link(&mut tx, &headers).await?;
    let id: Uuid = sqlx::query_scalar("UPDATE labtrack.password_setup s SET consumed_at=clock_timestamp()
        FROM labtrack.account a WHERE s.token_hash=$1 AND s.account_id=a.id AND a.person_id=$2
        AND a.enabled AND a.password_hash IS NULL AND s.consumed_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() RETURNING a.id")
        .bind(digest).bind(input.person_id).fetch_optional(&mut *tx).await?.ok_or_else(unavailable)?;
    sqlx::query("UPDATE labtrack.account SET password_hash=$1 WHERE id=$2")
        .bind(hash)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        Some(Actors {
            real: id,
            effective: id,
        }),
        "password_setup",
        Some(id),
        "success",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Version {
    version: i64,
}

pub async fn assign_role(
    State(app): State<App>,
    headers: HeaderMap,
    Params((id, role)): Params<(Uuid, String)>,
    Search(v): Search<Version>,
) -> ApiResult<Json<Account>> {
    change_role(&app, headers, id, role, v.version, true).await
}

pub async fn remove_role(
    State(app): State<App>,
    headers: HeaderMap,
    Params((id, role)): Params<(Uuid, String)>,
    Search(v): Search<Version>,
) -> ApiResult<Json<Account>> {
    change_role(&app, headers, id, role, v.version, false).await
}

async fn change_role(
    app: &App,
    headers: HeaderMap,
    id: Uuid,
    role: String,
    version: i64,
    grant: bool,
) -> ApiResult<Json<Account>> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.admin()?;
    if !matches!(role.as_str(), "admin" | "secretary") || version < 1 {
        return Err(ApiError::invalid());
    }
    let before = account(&mut tx, id).await?;
    if before.version != version {
        return Err(ApiError::stale());
    }
    let stmt = if grant {
        "INSERT INTO labtrack.account_role(account_id,role) VALUES ($1,$2) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM labtrack.account_role WHERE account_id=$1 AND role=$2"
    };
    if sqlx::query(stmt)
        .bind(id)
        .bind(&role)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        > 0
    {
        sqlx::query("UPDATE labtrack.account SET version=version+1 WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    let after = account(&mut tx, id).await?;
    let action = if grant { "assign_role" } else { "remove_role" };
    audit::record(
        &mut tx,
        Some(p.actors()),
        action,
        Some(id),
        "success",
        json!({"before":before.roles,"after":after.roles}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(after))
}

/// Host-only recovery. The transaction lock covers the effective-admin count and grant.
pub async fn bootstrap_admin(app: App, args: Vec<String>) -> Result<()> {
    let mut tx = app.write().await.map_err(cli_error)?;
    let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.account a JOIN labtrack.person p ON p.id=a.person_id
        JOIN labtrack.account_role r ON r.account_id=a.id WHERE a.enabled AND p.in_group AND p.profile_complete AND r.role='admin'
        AND (a.password_hash IS NOT NULL OR EXISTS(SELECT FROM labtrack.password_setup s WHERE s.account_id=a.id AND s.consumed_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp())))")
        .fetch_one(&mut *tx).await?;
    ensure!(!exists, "已有可用的在组管理员");
    let (person, email) = match args.as_slice() {
        [flag, name, email] if flag == "--new" && !name.trim().is_empty() => {
            let id=sqlx::query_scalar("INSERT INTO labtrack.person(name,kind,in_group) VALUES ($1,'staff',true) RETURNING id")
                .bind(name.trim()).fetch_one(&mut *tx).await?;
            (id, Some(email.as_str()))
        }
        [flag, id, rest @ ..] if flag == "--person" && rest.len() <= 1 => (
            Uuid::parse_str(id).context("人员 ID 无效")?,
            rest.first().map(String::as_str),
        ),
        _ => bail!("用法：bootstrap-admin --new 姓名 邮箱 | --person 人员ID [邮箱]"),
    };
    let (eligible, version): (bool, i64) = sqlx::query_as(
        "SELECT in_group AND kind<>'external', version FROM labtrack.person WHERE id=$1 FOR UPDATE",
    )
    .bind(person)
    .fetch_optional(&mut *tx)
    .await?
    .context("指定人员不存在")?;
    ensure!(eligible, "须指定在组成员");
    let existing:Option<(Uuid,bool,String,bool)>=sqlx::query_as("SELECT id,enabled,login_email,password_hash IS NOT NULL FROM labtrack.account WHERE person_id=$1 FOR UPDATE")
        .bind(person).fetch_optional(&mut *tx).await?;
    let mut opened = if let Some((id, enabled, existing_email, has_password)) = existing {
        ensure!(enabled, "账号已禁用");
        if let Some(email) = email {
            ensure!(
                credentials::email(email).map_err(cli_error)? == existing_email,
                "指定邮箱与账号不符"
            );
        }
        let mut existing = Opened {
            person_id: person,
            account: account(&mut tx, id).await.map_err(cli_error)?,
            setup_url: None,
            expires_at: None,
        };
        if !has_password {
            let (url, expires) = issue_link(&app, &mut tx, id, person)
                .await
                .map_err(cli_error)?;
            existing.setup_url = Some(url);
            existing.expires_at = Some(expires);
        }
        existing
    } else {
        let input = Open {
            person_id: person,
            person_version: version,
            email: email.context("新账号需要登录邮箱")?.into(),
        };
        open_one(&app, &mut tx, input).await.map_err(cli_error)?
    };
    let id = opened.account.id;
    let added=sqlx::query("INSERT INTO labtrack.account_role(account_id,role) VALUES ($1,'admin') ON CONFLICT DO NOTHING")
        .bind(id).execute(&mut *tx).await?.rows_affected();
    if added > 0 {
        sqlx::query("UPDATE labtrack.account SET version=version+1 WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    opened.account = account(&mut tx, id).await.map_err(cli_error)?;
    audit::record(
        &mut tx,
        None,
        "bootstrap_admin",
        Some(id),
        "success",
        json!({"source":"host","personId":person}),
    )
    .await
    .map_err(cli_error)?;
    tx.commit().await?;
    println!("{}", serde_json::to_string(&opened)?);
    Ok(())
}

fn cli_error(e: ApiError) -> anyhow::Error {
    anyhow::anyhow!("{}", e.message)
}
