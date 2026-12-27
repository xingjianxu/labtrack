mod activity;
mod directions;
mod membership;
mod portrait;
mod research;

use crate::{
    api::{ApiError, ApiResult, Body, Params, Search, present},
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

pub use portrait::register as register_files;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/people", get(list).post(create))
        .route("/people/student-candidates", get(candidates))
        .route("/people/contributor-candidates", get(contributors))
        .route(
            "/people/{personId}",
            get(detail).patch(update).delete(remove),
        )
        .route("/people/{personId}/activity", get(activity::list))
        .route("/people/{personId}/research", get(research::list))
        .merge(directions::routes())
        .merge(membership::routes())
        .route("/me/student-profile", get(profile).put(complete))
        .route("/me/contact", patch(contact))
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct PersonView {
    id: Uuid,
    version: i64,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name_en: Option<String>,
    kind: String,
    in_group: bool,
    advisor_id: Option<Uuid>,
    direction_id: Option<Uuid>,
    degree: Option<String>,
    enrollment_month: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    affiliation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    portrait_file_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    private: Option<DbJson<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    departure: Option<DbJson<Value>>,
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
    filter: &Filter,
) -> ApiResult<Vec<PersonView>> {
    let admin = !filter.public_only && p.is_admin();
    let privileged = !filter.public_only && p.advisor_or_admin().is_ok();
    let manages_external = privileged || is_secretary(p);
    // Select private and account fields only for the viewers entitled to their respective projections.
    let mut rows: Vec<PersonView> = sqlx::query_as("SELECT p.id,p.name,nullif(btrim(p.name_en),'') AS name_en,p.version,p.kind,p.in_group,p.advisor_id,p.direction_id,
        p.degree,p.enrollment_month,p.profile_complete,p.affiliation,
        CASE WHEN $11 THEN p.portrait_file_id END AS portrait_file_id,
        CASE WHEN $2 AND NOT p.in_group THEN
            (SELECT jsonb_strip_nulls(jsonb_build_object('kind',d.kind,'recordedAt',d.recorded_at,'note',d.note))
             FROM labtrack.member_departure d WHERE d.person_id=p.id ORDER BY d.person_version DESC LIMIT 1)
        END AS departure,
        CASE WHEN NOT $12 AND ($2 OR p.id=$3) THEN jsonb_build_object('loginEmail',a.login_email,'studentNumber',p.student_number,
            'phone',p.phone,'homeAddress',p.home_address) END AS private,
        CASE WHEN $4 THEN CASE WHEN a.id IS NULL THEN 'null'::jsonb ELSE jsonb_build_object('id',a.id,'version',a.version,
            'enabled',a.enabled,'roles',ARRAY(SELECT role FROM labtrack.account_role WHERE account_id=a.id ORDER BY role)) END END AS account
        FROM labtrack.person p LEFT JOIN labtrack.account a ON a.person_id=p.id AND NOT $12 AND ($2 OR p.id=$3)
        WHERE ($1::uuid IS NULL OR p.id=$1) AND ($5::text IS NULL OR strpos(p.name,$5)>0)
        AND ($6::text IS NULL OR p.kind=$6) AND ($7::bool IS NULL OR p.in_group=$7)
        AND ($8::uuid IS NULL OR p.advisor_id=$8) AND ($9::uuid IS NULL OR p.direction_id=$9)
        AND ($10::text IS NULL OR p.degree=$10)
        ORDER BY p.name,p.id")
        .bind(id).bind(privileged).bind(p.effective.person_id).bind(admin).bind(&filter.name)
        .bind(&filter.kind).bind(filter.in_group).bind(filter.advisor_id).bind(filter.direction_id)
        .bind(&filter.degree).bind(p.full().is_ok()).bind(filter.public_only).fetch_all(db).await?;
    for row in rows.iter_mut().filter(|_| !filter.public_only) {
        if privileged || (row.kind == "external" && manages_external) {
            row.actions.extend(["edit_person", "delete_person"]);
        }
        if row.kind != "external" {
            if privileged && row.in_group {
                row.actions.push("record_departure");
            } else if admin && !row.in_group {
                row.actions.push("reinstate_member");
            }
        }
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
    views(db, p, Some(id), &Filter::default())
        .await?
        .pop()
        .map(Json)
        .ok_or_else(ApiError::missing)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    name: Option<String>,
    kind: Option<String>,
    in_group: Option<bool>,
    advisor_id: Option<Uuid>,
    direction_id: Option<Uuid>,
    degree: Option<String>,
    #[serde(default)]
    public_only: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NameFilter {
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
    if filter.kind.as_deref().is_some_and(|kind| !is_kind(kind)) {
        return Err(ApiError::invalid());
    }
    filter.degree.as_deref().map(degree).transpose()?;
    Ok(Json(views(&mut tx, &p, None, &filter).await?))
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

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Contributor {
    id: Uuid,
    name: String,
    kind: String,
    in_group: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    affiliation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    advisor_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    enrollment_year: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ContributorScope {
    AdvisorsAndStudents,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ContributorFilter {
    name: Option<String>,
    scope: Option<ContributorScope>,
}

async fn contributors(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filter): Search<ContributorFilter>,
) -> ApiResult<Json<Vec<Contributor>>> {
    let mut tx = app.pool.begin().await?;
    Principal::load(&mut tx, &headers).await?.full()?;
    let advisors_and_students = matches!(filter.scope, Some(ContributorScope::AdvisorsAndStudents));
    let rows = sqlx::query_as(
        "SELECT p.id,p.name,p.kind,p.in_group,p.affiliation,
                CASE WHEN p.kind='student' THEN advisor.name END AS advisor_name,
                CASE WHEN p.kind='student' THEN left(p.enrollment_month,4) END AS enrollment_year
        FROM labtrack.person p LEFT JOIN labtrack.person advisor ON advisor.id=p.advisor_id
        WHERE ($1::text IS NULL OR strpos(p.name,$1)>0)
        AND (NOT $2 OR p.kind IN ('advisor','student'))
        ORDER BY CASE WHEN $2 THEN p.kind END,
                 CASE WHEN $2 AND p.kind='student' THEN left(p.enrollment_month,4) END DESC NULLS LAST,
                 p.name,p.id",
    )
    .bind(filter.name)
    .bind(advisors_and_students)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

fn is_secretary(p: &Principal) -> bool {
    p.access() == "full" && p.effective.roles.iter().any(|role| role == "secretary")
}

fn is_kind(kind: &str) -> bool {
    matches!(kind, "student" | "advisor" | "staff" | "external")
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
    if matches!(
        v,
        "bachelor" | "academic_master" | "professional_master" | "phd"
    ) {
        Ok(v)
    } else {
        Err(ApiError::invalid())
    }
}

pub(crate) fn month(v: &str) -> ApiResult<&str> {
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
    #[serde(default, deserialize_with = "present")]
    name_en: Option<String>,
    kind: String,
    #[serde(default, deserialize_with = "present")]
    advisor_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    direction_id: Option<Uuid>,
    #[serde(default, deserialize_with = "present")]
    affiliation: Option<String>,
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

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Create>,
) -> ApiResult<(StatusCode, Json<PersonView>)> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    p.full()?;
    let group_manager = p.advisor_or_admin().is_ok();
    if !group_manager && (!is_secretary(&p) || input.kind != "external") {
        return Err(ApiError::forbidden());
    }
    let school_fields = input.advisor_id.is_some()
        || input.direction_id.is_some()
        || input.student_number.is_some()
        || input.degree.is_some()
        || input.enrollment_month.is_some();
    validate_kind_fields(&input.kind, school_fields, input.affiliation.is_some())?;
    if !group_manager && (input.phone.is_some() || input.home_address.is_some()) {
        return Err(ApiError::forbidden());
    }
    validate_references(&mut tx, input.advisor_id, input.direction_id).await?;
    let validated_degree = input.degree.as_deref().map(degree).transpose()?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO labtrack.person(name,name_en,kind,in_group,advisor_id,direction_id,affiliation,
        student_number,degree,degree_subtype_id,enrollment_month,phone,home_address)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,
        (SELECT id FROM labtrack.degree_subtype WHERE degree=$9 ORDER BY sort_order, id LIMIT 1),
        $10,$11,$12) RETURNING id",
    )
    .bind(text(&input.name)?)
    .bind(input.name_en.as_deref().map(text).transpose()?)
    .bind(&input.kind)
    .bind(input.kind != "external")
    .bind(input.advisor_id)
    .bind(input.direction_id)
    .bind(input.affiliation.as_deref().map(text).transpose()?)
    .bind(input.student_number.as_deref().map(text).transpose()?)
    .bind(validated_degree)
    .bind(input.enrollment_month.as_deref().map(month).transpose()?)
    .bind(input.phone.as_deref().map(text).transpose()?)
    .bind(input.home_address.as_deref().map(text).transpose()?)
    .fetch_one(&mut *tx)
    .await?;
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

fn validate_kind_fields(kind: &str, school_fields: bool, affiliation: bool) -> ApiResult<()> {
    if !is_kind(kind) || (kind != "student" && school_fields) || (kind != "external" && affiliation)
    {
        return Err(ApiError::invalid());
    }
    Ok(())
}

async fn validate_references(
    db: &mut PgConnection,
    advisor: Option<Uuid>,
    direction: Option<Uuid>,
) -> ApiResult<()> {
    if advisor.is_none() && direction.is_none() {
        return Ok(());
    }
    let valid: bool = sqlx::query_scalar("SELECT
        ($1::uuid IS NULL OR EXISTS(SELECT FROM labtrack.person WHERE id=$1 AND kind='advisor' AND in_group))
        AND ($2::uuid IS NULL OR EXISTS(SELECT FROM labtrack.direction WHERE id=$2))")
        .bind(advisor).bind(direction).fetch_one(db).await?;
    if !valid {
        return Err(ApiError::invalid());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    version: i64,
    #[serde(default, deserialize_with = "present")]
    name: Option<String>,
    #[serde(default, deserialize_with = "present")]
    name_en: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    advisor_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "present")]
    direction_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "present")]
    affiliation: Option<Option<String>>,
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

async fn editable_person(
    db: &mut PgConnection,
    p: &Principal,
    id: Uuid,
    version: i64,
) -> ApiResult<String> {
    p.full()?;
    let group_manager = p.advisor_or_admin().is_ok();
    if !group_manager && !is_secretary(p) {
        return Err(ApiError::forbidden());
    }
    let (kind, current): (String, i64) =
        sqlx::query_as("SELECT kind,version FROM labtrack.person WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(db)
            .await?
            .ok_or_else(ApiError::missing)?;
    if !group_manager && kind != "external" {
        return Err(ApiError::forbidden());
    }
    if version < 1 {
        return Err(ApiError::invalid());
    }
    if version != current {
        return Err(ApiError::stale());
    }
    Ok(kind)
}

async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Update>,
) -> ApiResult<Json<PersonView>> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    let kind = editable_person(&mut tx, &p, id, input.version).await?;
    let school_fields = input.advisor_id.is_some()
        || input.direction_id.is_some()
        || input.student_number.is_some()
        || input.degree.is_some()
        || input.enrollment_month.is_some();
    let contact_fields = input.phone.is_some() || input.home_address.is_some();
    if !school_fields
        && !contact_fields
        && input.name.is_none()
        && input.name_en.is_none()
        && input.affiliation.is_none()
    {
        return Err(ApiError::invalid());
    }
    validate_kind_fields(&kind, school_fields, input.affiliation.is_some())?;
    if contact_fields {
        p.advisor_or_admin()?;
    }
    validate_references(
        &mut tx,
        input.advisor_id.flatten(),
        input.direction_id.flatten(),
    )
    .await?;
    if let Some(new_advisor) = input.advisor_id {
        let previous: Option<Uuid> =
            sqlx::query_scalar("SELECT advisor_id FROM labtrack.person WHERE id=$1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
        crate::thesis::transfer(&mut tx, &p, id, previous, new_advisor).await?;
    }
    let validated_degree = input.degree.as_deref().map(degree).transpose()?;
    sqlx::query(
        "UPDATE labtrack.person SET name=COALESCE($1,name),
        name_en=CASE WHEN $2 THEN $3 ELSE name_en END,
        advisor_id=CASE WHEN $4 THEN $5 ELSE advisor_id END,
        direction_id=CASE WHEN $6 THEN $7 ELSE direction_id END,
        affiliation=CASE WHEN $8 THEN $9 ELSE affiliation END,
        student_number=COALESCE($10,student_number),degree=COALESCE($11,degree),
        degree_subtype_id=CASE WHEN $11::text IS NOT NULL AND ($11 IS DISTINCT FROM degree OR degree_subtype_id IS NULL) THEN
            (SELECT id FROM labtrack.degree_subtype WHERE degree=$11 ORDER BY sort_order, id LIMIT 1)
        ELSE degree_subtype_id END,
        enrollment_month=COALESCE($12,enrollment_month),phone=COALESCE($13,phone),
        home_address=COALESCE($14,home_address),version=version+1 WHERE id=$15",
    )
    .bind(input.name.as_deref().map(text).transpose()?)
    .bind(input.name_en.is_some())
    .bind(
        input
            .name_en
            .as_ref()
            .and_then(|value| value.as_deref())
            .map(text)
            .transpose()?,
    )
    .bind(input.advisor_id.is_some())
    .bind(input.advisor_id.flatten())
    .bind(input.direction_id.is_some())
    .bind(input.direction_id.flatten())
    .bind(input.affiliation.is_some())
    .bind(
        input
            .affiliation
            .as_ref()
            .and_then(|value| value.as_deref())
            .map(text)
            .transpose()?,
    )
    .bind(input.student_number.as_deref().map(text).transpose()?)
    .bind(validated_degree)
    .bind(input.enrollment_month.as_deref().map(month).transpose()?)
    .bind(input.phone.as_deref().map(text).transpose()?)
    .bind(input.home_address.as_deref().map(text).transpose()?)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if input.advisor_id.is_some() {
        crate::research::schedule::transfer(&mut tx, id).await?;
    }
    audit::record(&mut tx, Some(p.actors()), "update_person", Some(id), "success",
        json!({"version":input.version+1,"advisorChanged":input.advisor_id.is_some(),"directionChanged":input.direction_id.is_some()})).await?;
    let row = view(&mut tx, &p, id).await?;
    tx.commit().await?;
    Ok(row)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Version {
    version: i64,
}

async fn remove(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Search(input): Search<Version>,
) -> ApiResult<StatusCode> {
    let mut tx = app.write().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    editable_person(&mut tx, &p, id, input.version).await?;
    sqlx::query("DELETE FROM labtrack.person WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            if error
                .as_database_error()
                .is_some_and(|error| error.is_foreign_key_violation())
            {
                ApiError::conflict("PERSON_REFERENCED", "档案仍被引用，不可删除")
            } else {
                error.into()
            }
        })?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "delete_person",
        Some(id),
        "success",
        json!({"version":input.version}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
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
    let validated_degree = degree(&input.degree)?;
    let rows = sqlx::query(
        "UPDATE labtrack.person SET name=$1,student_number=$2,degree=$3,
        degree_subtype_id=(SELECT id FROM labtrack.degree_subtype WHERE degree=$3 ORDER BY sort_order, id LIMIT 1),
        enrollment_month=$4,phone=$5,home_address=$6,version=version+1
        WHERE id=$7 AND version=$8 AND NOT profile_complete AND in_group AND kind='student'",
    )
    .bind(text(&input.name)?)
    .bind(text(&input.student_number)?)
    .bind(validated_degree)
    .bind(month(&input.enrollment_month)?)
    .bind(text(&input.phone)?)
    .bind(text(&input.home_address)?)
    .bind(id)
    .bind(input.version)
    .execute(&mut *tx)
    .await?;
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
