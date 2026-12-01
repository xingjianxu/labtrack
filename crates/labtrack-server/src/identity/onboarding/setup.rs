use super::*;

pub(super) async fn status(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Value>> {
    let (mut tx, _) = admin(&app, &h, false).await?;
    let (status,expiry):(String,Option<DateTime<Utc>>)=sqlx::query_as(
        "SELECT CASE WHEN s.account_id IS NULL THEN 'none' WHEN s.consumed_at IS NOT NULL THEN 'consumed'
         WHEN s.revoked_at IS NOT NULL THEN 'revoked' WHEN s.expires_at<=clock_timestamp() THEN 'expired'
         ELSE 'active' END,s.expires_at FROM labtrack.account a LEFT JOIN labtrack.password_setup s ON s.account_id=a.id WHERE a.id=$1")
        .bind(id).fetch_optional(&mut *tx).await?.ok_or_else(ApiError::missing)?;
    Ok(Json(json!({"status":status,"expiresAt":expiry})))
}
pub(super) async fn reissue(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Value>> {
    let (mut tx, actor) = admin(&app, &h, true).await?;
    let (person, eligible): (Uuid, bool) = sqlx::query_as(
        "SELECT p.id,p.in_group AND p.kind<>'external' AND a.enabled AND a.password_hash IS NULL
        FROM labtrack.account a JOIN labtrack.person p ON p.id=a.person_id WHERE a.id=$1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;
    if !eligible {
        return Err(ApiError::conflict(
            "SETUP_UNAVAILABLE",
            "账号无法重新签发设密链接",
        ));
    }
    let (url, expires) = accounts::issue_link(&app, &mut tx, id, person).await?;
    record(&mut tx, actor, "reissue_password_setup", id).await?;
    tx.commit().await?;
    Ok(Json(json!({"setupUrl":url,"expiresAt":expires})))
}
pub(super) async fn revoke(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<StatusCode> {
    let (mut tx, actor) = admin(&app, &h, true).await?;
    let configured: bool =
        sqlx::query_scalar("SELECT password_hash IS NOT NULL FROM labtrack.account WHERE id=$1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
    if configured {
        return Err(ApiError::conflict("SETUP_UNAVAILABLE", "账号已经设密"));
    }
    sqlx::query("UPDATE labtrack.password_setup SET revoked_at=clock_timestamp() WHERE account_id=$1 AND revoked_at IS NULL AND consumed_at IS NULL")
        .bind(id).execute(&mut *tx).await?;
    record(&mut tx, actor, "revoke_password_setup", id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
