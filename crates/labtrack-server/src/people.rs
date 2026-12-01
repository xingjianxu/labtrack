use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    identity::{App, Principal},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, patch},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as DbJson};
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/people", get(list).post(create))
        .route("/people/student-candidates", get(candidates))
        .route("/people/{personId}", get(detail))
        .route("/me/student-profile", get(profile).put(complete))
        .route("/me/contact", patch(contact))
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct PersonView {
    id: Uuid,
    version: i64,
    name: String,
    kind: String,
    in_group: bool,
    advisor_id: Option<Uuid>,
    direction_id: Option<Uuid>,
    degree: Option<String>,
    enrollment_month: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    private: Option<DbJson<Value>>,
    // Some(JSON null) indicates an administrator is viewing an unopened record.
    #[serde(skip_serializing_if = "Option::is_none")]
    account: Option<DbJson<Value>>,
    #[sqlx(skip)]
    actions: Vec<&'static str>,
    #[serde(skip)]
    profile_complete: bool,
}

async fn views(
    db: &mut PgConnection,
    p: &Principal,
    id: Option<Uuid>,
    name: Option<&str>,
) -> ApiResult<Vec<PersonView>> {
    let admin = p.is_admin();
    let privileged = admin || (p.effective.in_group && p.effective.kind == "advisor");
    // Select private and account fields only for the viewers entitled to their respective projections.
    let mut rows: Vec<PersonView> = sqlx::query_as("SELECT p.id,p.name,p.version,p.kind,p.in_group,p.advisor_id,p.direction_id,
        p.degree,p.enrollment_month,p.profile_complete,
        CASE WHEN $2 OR p.id=$3 THEN jsonb_build_object('loginEmail',a.login_email,'studentNumber',p.student_number,
            'phone',p.phone,'homeAddress',p.home_address) END AS private,
        CASE WHEN $4 THEN CASE WHEN a.id IS NULL THEN 'null'::jsonb ELSE jsonb_build_object('id',a.id,'version',a.version,
            'enabled',a.enabled,'roles',ARRAY(SELECT role FROM labtrack.account_role WHERE account_id=a.id ORDER BY role)) END END AS account
        FROM labtrack.person p LEFT JOIN labtrack.account a ON a.person_id=p.id AND ($2 OR p.id=$3)
        WHERE ($1::uuid IS NULL OR p.id=$1) AND ($5::text IS NULL OR strpos(p.name,$5)>0)
        ORDER BY p.name,p.id")
        .bind(id).bind(privileged).bind(p.effective.person_id).bind(admin).bind(name).fetch_all(db).await?;
    for row in &mut rows {
        if let Some(account) = &row.account {
            if !account.0.is_null() {
                row.actions.push("manage_roles");
            } else if row.in_group && row.kind != "external" {
                row.actions.push("open_account");
            }
        }
        if row.id == p.effective.person_id && row.in_group && row.kind == "student" {
            row.actions.push(if row.profile_complete {
                "edit_contact"
            } else {
                "complete_profile"
            });
        }
    }
    Ok(rows)
}

async fn view(db: &mut PgConnection, p: &Principal, id: Uuid) -> ApiResult<Json<PersonView>> {
    views(db, p, Some(id), None)
        .await?
        .pop()
        .map(Json)
        .ok_or_else(ApiError::missing)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    name: Option<String>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<Filter>,
) -> ApiResult<Json<Vec<PersonView>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    Ok(Json(
        views(&mut tx, &p, None, filter.name.as_deref()).await?,
    ))
}

async fn detail(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<PersonView>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    view(&mut tx, &p, id).await
}

async fn profile(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<PersonView>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.own_student()?;
    view(&mut tx, &p, p.effective.person_id).await
}

#[derive(sqlx::FromRow, Serialize)]
struct PersonRef {
    id: Uuid,
    name: String,
}

async fn candidates(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<Vec<PersonRef>>> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.advisor_or_admin()?;
    let rows = sqlx::query_as(
        "SELECT p.id,p.name FROM labtrack.person p JOIN labtrack.account a ON a.person_id=p.id
        WHERE p.in_group AND p.kind='student' AND a.enabled ORDER BY p.name,p.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

fn text(v: &str) -> ApiResult<&str> {
    let v = v.trim();
    if v.is_empty() {
        Err(ApiError::invalid())
    } else {
        Ok(v)
    }
}

fn degree(v: &str) -> ApiResult<&str> {
    if matches!(v, "bachelor" | "master" | "phd") {
        Ok(v)
    } else {
        Err(ApiError::invalid())
    }
}

fn month(v: &str) -> ApiResult<&str> {
    let b = v.as_bytes();
    if b.len() == 7
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && (b[5] == b'0' && matches!(b[6], b'1'..=b'9')
            || b[5] == b'1' && matches!(b[6], b'0'..=b'2'))
    {
        Ok(v)
    } else {
        Err(ApiError::invalid())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    name: String,
    kind: String,
    #[serde(default, deserialize_with = "present")]
    advisor_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    student_number: Option<String>,
    #[serde(default, deserialize_with = "present")]
    degree: Option<String>,
    #[serde(default, deserialize_with = "present")]
    enrollment_month: Option<String>,
    #[serde(default, deserialize_with = "present")]
    phone: Option<String>,
    #[serde(default, deserialize_with = "present")]
    home_address: Option<String>,
}

// Optional request properties may be absent, but the contract does not allow explicit null.
fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Create>,
) -> ApiResult<(StatusCode, Json<PersonView>)> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.admin()?;
    if !matches!(
        input.kind.as_str(),
        "student" | "advisor" | "staff" | "external"
    ) || (input.kind != "student"
        && (input.advisor_id.is_some()
            || input.student_number.is_some()
            || input.degree.is_some()
            || input.enrollment_month.is_some()))
    {
        return Err(ApiError::invalid());
    }
    if let Some(advisor) = input.advisor_id {
        let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.person WHERE id=$1 AND kind='advisor' AND in_group)")
            .bind(advisor).fetch_one(&mut *tx).await?;
        if !valid {
            return Err(ApiError::invalid());
        }
    }
    let id:Uuid=sqlx::query_scalar("INSERT INTO labtrack.person(name,kind,in_group,advisor_id,student_number,degree,enrollment_month,phone,home_address)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id")
        .bind(text(&input.name)?).bind(&input.kind).bind(input.kind!="external").bind(input.advisor_id)
        .bind(input.student_number.as_deref().map(text).transpose()?).bind(input.degree.as_deref().map(degree).transpose()?)
        .bind(input.enrollment_month.as_deref().map(month).transpose()?).bind(input.phone.as_deref().map(text).transpose()?)
        .bind(input.home_address.as_deref().map(text).transpose()?).fetch_one(&mut *tx).await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "create_person",
        Some(id),
        "success",
        json!({"kind":input.kind}),
    )
    .await?;
    let row = view(&mut tx, &p, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, row))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Complete {
    version: i64,
    name: String,
    student_number: String,
    degree: String,
    enrollment_month: String,
    phone: String,
    home_address: String,
}

async fn complete(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Complete>,
) -> ApiResult<Json<PersonView>> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.own_student()?;
    if p.access() == "full" {
        return Err(ApiError::conflict(
            "PROFILE_ALREADY_COMPLETE",
            "资料已补齐，仅可修改联系方式",
        ));
    }
    if input.version < 1 {
        return Err(ApiError::invalid());
    }
    let id = p.effective.person_id;
    let rows=sqlx::query("UPDATE labtrack.person SET name=$1,student_number=$2,degree=$3,enrollment_month=$4,phone=$5,home_address=$6,version=version+1
        WHERE id=$7 AND version=$8 AND NOT profile_complete AND in_group AND kind='student'")
        .bind(text(&input.name)?).bind(text(&input.student_number)?).bind(degree(&input.degree)?).bind(month(&input.enrollment_month)?)
        .bind(text(&input.phone)?).bind(text(&input.home_address)?).bind(id).bind(input.version).execute(&mut *tx).await?;
    if rows.rows_affected() != 1 {
        return Err(ApiError::stale());
    }
    audit::record(
        &mut tx,
        Some(p.actors()),
        "complete_profile",
        Some(id),
        "success",
        json!({"version":input.version+1}),
    )
    .await?;
    let updated = Principal::load(&mut tx, &headers).await?;
    let result = view(&mut tx, &updated, id).await?;
    tx.commit().await?;
    Ok(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Contact {
    version: i64,
    #[serde(default, deserialize_with = "present")]
    phone: Option<String>,
    #[serde(default, deserialize_with = "present")]
    home_address: Option<String>,
}

async fn contact(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Contact>,
) -> ApiResult<Json<PersonView>> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.own_student()?;
    p.full()?;
    if input.version < 1 || (input.phone.is_none() && input.home_address.is_none()) {
        return Err(ApiError::invalid());
    }
    let id = p.effective.person_id;
    let rows=sqlx::query("UPDATE labtrack.person SET phone=COALESCE($1,phone),home_address=COALESCE($2,home_address),version=version+1
        WHERE id=$3 AND version=$4 AND profile_complete AND in_group AND kind='student'")
        .bind(input.phone.as_deref().map(text).transpose()?).bind(input.home_address.as_deref().map(text).transpose()?)
        .bind(id).bind(input.version).execute(&mut *tx).await?;
    if rows.rows_affected() != 1 {
        return Err(ApiError::stale());
    }
    audit::record(&mut tx,Some(p.actors()),"update_contact",Some(id),"success",json!({"version":input.version+1,"phoneChanged":input.phone.is_some(),"addressChanged":input.home_address.is_some()})).await?;
    let result = view(&mut tx, &p, id).await?;
    tx.commit().await?;
    Ok(result)
}
