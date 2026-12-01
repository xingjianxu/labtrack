use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Filter {
    person_id: Option<Uuid>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Issue {
    person_id: Uuid,
    person_version: i64,
    email: String,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(super) struct Invitation {
    id: Uuid,
    person_id: Uuid,
    email: String,
    status: String,
    expires_at: DateTime<Utc>,
}

pub(super) async fn list(
    State(app): State<App>,
    h: HeaderMap,
    Search(f): Search<Filter>,
) -> ApiResult<Json<Vec<Invitation>>> {
    let (mut tx, _) = admin(&app, &h, false).await?;
    let rows = sqlx::query_as("SELECT * FROM labtrack.invitation_status WHERE ($1::uuid IS NULL OR person_id=$1) ORDER BY expires_at DESC,id")
        .bind(f.person_id).fetch_all(&mut *tx).await?;
    Ok(Json(rows))
}

async fn eligible(db: &mut PgConnection, person: Uuid, email: &str) -> ApiResult<i64> {
    let (active, version, bound, used): (bool,i64,bool,bool) = sqlx::query_as(
        "SELECT in_group AND kind<>'external',version,EXISTS(SELECT FROM labtrack.account WHERE person_id=p.id),
        EXISTS(SELECT FROM labtrack.account WHERE login_email=$2) FROM labtrack.person p WHERE p.id=$1")
        .bind(person).bind(email).fetch_optional(db).await?.ok_or_else(ApiError::missing)?;
    if !active {
        return Err(ApiError::conflict("PERSON_INELIGIBLE", "仅可邀请在组成员"));
    }
    if bound {
        return Err(ApiError::conflict("PERSON_ACCOUNT_EXISTS", "此档案已开户"));
    }
    if used {
        return Err(ApiError::conflict("EMAIL_ALREADY_EXISTS", "登录邮箱已占用"));
    }
    Ok(version)
}

async fn issue_link(
    app: &App,
    db: &mut PgConnection,
    person: Uuid,
    email: &str,
    id: Uuid,
) -> ApiResult<Json<Value>> {
    let active:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.invitation_status WHERE person_id=$1 AND status='active' AND id<>$2)")
        .bind(person).bind(id).fetch_one(&mut *db).await?;
    if active {
        return Err(ApiError::conflict(
            "INVITATION_EXISTS",
            "此档案已有待用邀请",
        ));
    }
    let token = credentials::token()?;
    let invite:Invitation=sqlx::query_as("INSERT INTO labtrack.invitation(id,person_id,email,token_hash,expires_at)
        VALUES ($1,$2,$3,$4,clock_timestamp()+make_interval(secs=>$5::int)) ON CONFLICT(id) DO UPDATE
        SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,revoked_at=NULL
        RETURNING id,person_id,email,expires_at,'active' AS status")
        .bind(id).bind(person).bind(email).bind(credentials::digest(&token)).bind(app.settings.setup_seconds)
        .fetch_one(db).await?;
    let mut url = app
        .settings
        .base
        .join("accept-invitation")
        .map_err(|_| ApiError::internal())?;
    url.set_fragment(Some(&format!("personId={person}&token={token}")));
    Ok(Json(
        json!({"invitation":invite,"invitationUrl":url.as_str()}),
    ))
}

pub(super) async fn issue(
    State(app): State<App>,
    h: HeaderMap,
    Body(input): Body<Issue>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let (mut tx, actor) = admin(&app, &h, true).await?;
    let email = credentials::email(&input.email)?;
    if input.person_version < 1 {
        return Err(ApiError::invalid());
    }
    if eligible(&mut tx, input.person_id, &email).await? != input.person_version {
        return Err(ApiError::stale());
    }
    let id = Uuid::new_v4();
    let link = issue_link(&app, &mut tx, input.person_id, &email, id).await?;
    record(&mut tx, actor, "issue_invitation", id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, link))
}

async fn by_id(db: &mut PgConnection, id: Uuid) -> ApiResult<Invitation> {
    sqlx::query_as("SELECT * FROM labtrack.invitation_status WHERE id=$1")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
}
fn consumed() -> ApiError {
    ApiError::conflict("INVITATION_CONSUMED", "邀请已使用")
}
pub(super) async fn reissue(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Value>> {
    let (mut tx, actor) = admin(&app, &h, true).await?;
    let prior = by_id(&mut tx, id).await?;
    if prior.status == "consumed" {
        return Err(consumed());
    }
    eligible(&mut tx, prior.person_id, &prior.email).await?;
    let link = issue_link(&app, &mut tx, prior.person_id, &prior.email, id).await?;
    record(&mut tx, actor, "reissue_invitation", id).await?;
    tx.commit().await?;
    Ok(link)
}
pub(super) async fn revoke(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<StatusCode> {
    let (mut tx, actor) = admin(&app, &h, true).await?;
    if by_id(&mut tx, id).await?.status == "consumed" {
        return Err(consumed());
    }
    sqlx::query("UPDATE labtrack.invitation SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL")
        .bind(id).execute(&mut *tx).await?;
    record(&mut tx, actor, "revoke_invitation", id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Acceptance {
    person_id: Uuid,
    token: String,
    password: String,
}

async fn pending(db: &mut PgConnection, person: Uuid, digest: &[u8]) -> ApiResult<Invitation> {
    let invite: Invitation = sqlx::query_as(
        "SELECT s.* FROM labtrack.invitation_status s JOIN labtrack.invitation i USING(id)
        WHERE i.token_hash=$1 AND i.person_id=$2",
    )
    .bind(digest)
    .bind(person)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(|| ApiError::conflict("INVITATION_UNAVAILABLE", "邀请不可用或已失效"))?;
    match invite.status.as_str() {
        "active" => Ok(invite),
        "expired" => Err(ApiError::conflict("INVITATION_EXPIRED", "邀请已过期")),
        "consumed" => Err(consumed()),
        "revoked" => Err(ApiError::conflict("INVITATION_REVOKED", "邀请已作废")),
        _ => {
            eligible(db, person, &invite.email).await?;
            Err(ApiError::conflict(
                "INVITATION_UNAVAILABLE",
                "邀请不可用或已失效",
            ))
        }
    }
}
pub(super) async fn accept(
    State(app): State<App>,
    h: HeaderMap,
    Body(input): Body<Acceptance>,
) -> ApiResult<StatusCode> {
    if input.token.is_empty() {
        return Err(ApiError::invalid());
    }
    let digest = credentials::digest(&input.token);
    let mut read = app.pool.begin().await?;
    passwords::allow_link(&mut read, &h).await?;
    pending(&mut read, input.person_id, &digest).await?;
    read.commit().await?;
    let hash = credentials::hash(input.password).await?;
    let mut tx = app.write().await?;
    passwords::allow_link(&mut tx, &h).await?;
    let invite = pending(&mut tx, input.person_id, &digest).await?;
    let used=sqlx::query("UPDATE labtrack.invitation SET consumed_at=clock_timestamp() WHERE id=$1 AND expires_at>clock_timestamp()")
        .bind(invite.id).execute(&mut *tx).await?;
    if used.rows_affected() != 1 {
        return Err(ApiError::conflict("INVITATION_EXPIRED", "邀请已过期"));
    }
    let id:Uuid=sqlx::query_scalar("INSERT INTO labtrack.account(person_id,login_email,password_hash) VALUES($1,$2,$3) RETURNING id")
        .bind(invite.person_id).bind(invite.email).bind(hash).fetch_one(&mut *tx).await?;
    record(
        &mut tx,
        Actors {
            real: id,
            effective: id,
        },
        "accept_invitation",
        invite.id,
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
