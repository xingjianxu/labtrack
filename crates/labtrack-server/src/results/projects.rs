mod materials;

use super::{
    bounded_text, can_manage,
    ledger::{CountedRow, ListResponse, Window},
    require_manager,
};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    files::Metadata,
    identity::{App, Principal, protected},
    people::month,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{AssertSqlSafe, PgConnection};
use std::collections::HashSet;
use uuid::Uuid;

pub(crate) use materials::register as register_files;

pub(super) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/projects", get(list).post(create))
            .route("/projects/start-years", get(start_years))
            .route("/projects/{projectId}", get(get_project).put(update))
            .with_state(app.clone()),
        app,
    )
}

#[derive(Deserialize, Serialize, sqlx::FromRow)]
struct PersonRef {
    id: Uuid,
    name: String,
    kind: String,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Project {
    id: Uuid,
    title: String,
    #[sqlx(json)]
    leader: PersonRef,
    funding_source: Option<String>,
    funding_number: Option<String>,
    start_month: Option<String>,
    end_month: Option<String>,
    version: i64,
    can_manage: bool,
}

#[derive(Serialize, sqlx::FromRow)]
struct FundedPublication {
    id: Uuid,
    title: String,
    status: String,
}

#[derive(Serialize)]
struct ProjectDetail {
    #[serde(flatten)]
    project: Project,
    members: Vec<PersonRef>,
    publications: Vec<FundedPublication>,
    #[serde(skip_serializing_if = "Option::is_none")]
    materials: Option<Vec<Metadata>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSearch {
    q: Option<String>,
    leader_id: Option<Uuid>,
    start_month_from: Option<String>,
    start_month_to: Option<String>,
    funding_source: Option<String>,
    start_years: Option<String>,
    limit: Option<i64>,
    offset: Option<i32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    title: String,
    leader_id: Uuid,
    member_ids: Vec<Uuid>,
    funding_source: Option<String>,
    funding_number: Option<String>,
    start_month: Option<String>,
    end_month: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    version: i64,
    #[serde(flatten)]
    input: Create,
}

fn optional_text(value: Option<&str>) -> ApiResult<Option<&str>> {
    Ok(value
        .map(bounded_text)
        .transpose()?
        .map(str::trim)
        .filter(|value| !value.is_empty()))
}

struct ProjectInput<'a> {
    title: &'a str,
    leader_id: Uuid,
    member_ids: Vec<Uuid>,
    funding_source: Option<&'a str>,
    funding_number: Option<&'a str>,
    start_month: Option<&'a str>,
    end_month: Option<&'a str>,
}

impl<'a> ProjectInput<'a> {
    fn parse(input: &'a Create) -> ApiResult<Self> {
        let title = bounded_text(&input.title)?.trim();
        let start_month = input.start_month.as_deref().map(month).transpose()?;
        let end_month = input.end_month.as_deref().map(month).transpose()?;
        if title.is_empty()
            || start_month
                .zip(end_month)
                .is_some_and(|(start, end)| start > end)
        {
            return Err(ApiError::invalid());
        }
        let mut seen = HashSet::from([input.leader_id]);
        let member_ids = input
            .member_ids
            .iter()
            .copied()
            .filter(|id| seen.insert(*id))
            .collect();
        Ok(Self {
            title,
            leader_id: input.leader_id,
            member_ids,
            funding_source: optional_text(input.funding_source.as_deref())?,
            funding_number: optional_text(input.funding_number.as_deref())?,
            start_month,
            end_month,
        })
    }

    async fn validate_people(&self, db: &mut PgConnection) -> ApiResult<()> {
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM labtrack.person WHERE id=$1 OR id=ANY($2)")
                .bind(self.leader_id)
                .bind(&self.member_ids)
                .fetch_one(db)
                .await?;
        if count as usize != self.member_ids.len() + 1 {
            return Err(ApiError::invalid());
        }
        Ok(())
    }

    async fn insert_members(&self, db: &mut PgConnection, id: Uuid) -> ApiResult<()> {
        sqlx::query(
            "INSERT INTO labtrack.project_member (project_id, leader_id, person_id, position)
             SELECT $1, $2, member.person_id, member.position
             FROM unnest($3::uuid[]) WITH ORDINALITY AS member(person_id, position)",
        )
        .bind(id)
        .bind(self.leader_id)
        .bind(&self.member_ids)
        .execute(db)
        .await?;
        Ok(())
    }
}

const PROJECT_FIELDS: &str = "project.id, project.title,
    jsonb_build_object('id', leader.id, 'name', leader.name, 'kind', leader.kind) AS leader,
    project.funding_source, project.funding_number, project.start_month, project.end_month,
    project.version, $1::boolean AS can_manage
    FROM labtrack.project JOIN labtrack.person leader ON leader.id=project.leader_id";
pub(super) const PROJECT_VISIBLE: &str = "($1 OR project.leader_id=$2 OR EXISTS (
    SELECT FROM labtrack.project_member WHERE project_id=project.id AND person_id=$2))";

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(search): Search<ProjectSearch>,
) -> ApiResult<ListResponse<Project>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    let month_from = search.start_month_from.as_deref().map(month).transpose()?;
    let month_to = search.start_month_to.as_deref().map(month).transpose()?;
    if month_from.zip(month_to).is_some_and(|(from, to)| from > to) {
        return Err(ApiError::invalid());
    }
    let window = Window::parse(search.limit, search.offset)?;
    let years = search
        .start_years
        .as_deref()
        .map(parse_start_years)
        .transpose()?;
    let projects = sqlx::query_as(AssertSqlSafe(format!(
        "WITH matching AS MATERIALIZED (
           SELECT project.id, project.title, project.start_month FROM labtrack.project
           WHERE {PROJECT_VISIBLE}
             AND (strpos(lower(project.title), lower($3)) > 0
                  OR strpos(lower(project.funding_number), lower($3)) > 0)
             AND ($4::uuid IS NULL OR project.leader_id = $4)
             AND ($5::text IS NULL OR project.start_month >= $5)
             AND ($6::text IS NULL OR project.start_month <= $6)
             AND ($7::text IS NULL OR strpos(lower(project.funding_source), lower($7)) > 0)
             AND ($8::text[] IS NULL OR left(project.start_month, 4) = ANY($8))
         ), selected AS MATERIALIZED (
           SELECT id FROM matching ORDER BY start_month DESC NULLS LAST, title, id LIMIT $9 OFFSET $10
         ), totals AS (
           SELECT CASE WHEN $9 IS NOT NULL THEN (SELECT count(*) FROM matching) END AS total
         )
         SELECT totals.total, page_rows.* FROM totals LEFT JOIN (
           SELECT {PROJECT_FIELDS} JOIN selected ON selected.id=project.id
         ) page_rows ON true ORDER BY start_month DESC NULLS LAST, title, id"
    )))
    .bind(can_manage(&principal))
    .bind(principal.effective.person_id)
    .bind(bounded_text(search.q.as_deref().unwrap_or_default())?)
    .bind(search.leader_id)
    .bind(month_from)
    .bind(month_to)
    .bind(optional_text(search.funding_source.as_deref())?)
    .bind(years)
    .bind(window.limit)
    .bind(window.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    CountedRow::response(projects)
}

fn parse_start_years(input: &str) -> ApiResult<Vec<&str>> {
    if input.len() > 1000 {
        return Err(ApiError::invalid());
    }
    let years: Vec<_> = input.split(',').collect();
    if years
        .iter()
        .any(|year| year.len() != 4 || !year.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return Err(ApiError::invalid());
    }
    Ok(years)
}

async fn start_years(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<Vec<String>>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    let years = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT DISTINCT left(project.start_month, 4) AS year FROM labtrack.project
         WHERE {PROJECT_VISIBLE} AND project.start_month IS NOT NULL
         ORDER BY year DESC"
    )))
    .bind(can_manage(&principal))
    .bind(principal.effective.person_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(years))
}

async fn lock_project(db: &mut PgConnection, id: Uuid) -> ApiResult<()> {
    // Lock the project before checking memberships or reading its current attachments.
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM labtrack.project WHERE id=$1 FOR SHARE")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)?;
    Ok(())
}

pub(crate) async fn readable_title(
    db: &mut PgConnection,
    id: Uuid,
    principal: &Principal,
) -> ApiResult<String> {
    principal.full()?;
    lock_project(db, id).await?;
    sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT project.title FROM labtrack.project WHERE project.id=$3 AND {PROJECT_VISIBLE}"
    )))
    .bind(can_manage(principal))
    .bind(principal.effective.person_id)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)
}

pub(crate) async fn readable_titles(
    db: &mut PgConnection,
    ids: &[Uuid],
    principal: &Principal,
) -> ApiResult<Vec<(Uuid, String)>> {
    principal.full()?;
    Ok(sqlx::query_as(AssertSqlSafe(format!(
        "SELECT project.id,project.title FROM labtrack.project
         WHERE project.id=ANY($3) AND {PROJECT_VISIBLE}"
    )))
    .bind(can_manage(principal))
    .bind(principal.effective.person_id)
    .bind(ids)
    .fetch_all(db)
    .await?)
}

async fn detail(
    db: &mut PgConnection,
    id: Uuid,
    principal: &Principal,
) -> ApiResult<ProjectDetail> {
    let can_manage = can_manage(principal);
    lock_project(db, id).await?;
    let project: Project = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT {PROJECT_FIELDS} WHERE project.id=$3 AND {PROJECT_VISIBLE}",
    )))
    .bind(can_manage)
    .bind(principal.effective.person_id)
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;
    let members: Vec<PersonRef> = sqlx::query_as(
        "SELECT person.id, person.name, person.kind
         FROM labtrack.project_member member JOIN labtrack.person ON person.id=member.person_id
         WHERE member.project_id=$1 ORDER BY member.position",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    let materials = if can_manage {
        Some(materials::current(&mut *db, id).await?)
    } else {
        None
    };
    Ok(ProjectDetail {
        project,
        members,
        publications: sqlx::query_as(
            "SELECT p.id,p.title,p.status FROM labtrack.publication p
             JOIN labtrack.publication_project link ON link.publication_id=p.id
             WHERE link.project_id=$1 AND p.status IN ('accepted','published') ORDER BY p.title,p.id"
        ).bind(id).fetch_all(db).await?,
        materials,
    })
}

async fn get_project(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<ProjectDetail>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    principal.full()?;
    let result = detail(&mut tx, id, &principal).await?;
    tx.commit().await?;
    Ok(Json(result))
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Create>,
) -> ApiResult<(StatusCode, Json<ProjectDetail>)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    let input = ProjectInput::parse(&input)?;
    input.validate_people(&mut tx).await?;
    let id = sqlx::query_scalar(
        "INSERT INTO labtrack.project (title,leader_id,funding_source,funding_number,start_month,end_month)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    )
    .bind(input.title)
    .bind(input.leader_id)
    .bind(input.funding_source)
    .bind(input.funding_number)
    .bind(input.start_month)
    .bind(input.end_month)
    .fetch_one(&mut *tx)
    .await?;
    input.insert_members(&mut tx, id).await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "create_project",
        Some(id),
        "success",
        json!({"version":1}),
    )
    .await?;
    let result = detail(&mut tx, id, &principal).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(update): Body<Update>,
) -> ApiResult<Json<ProjectDetail>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    if update.version < 1 {
        return Err(ApiError::invalid());
    }
    let input = ProjectInput::parse(&update.input)?;
    let version: i64 =
        sqlx::query_scalar("SELECT version FROM labtrack.project WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
    if update.version != version {
        return Err(ApiError::stale());
    }
    input.validate_people(&mut tx).await?;
    sqlx::query("DELETE FROM labtrack.project_member WHERE project_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE labtrack.project SET title=$1,leader_id=$2,funding_source=$3,funding_number=$4,
         start_month=$5,end_month=$6,version=version+1 WHERE id=$7",
    )
    .bind(input.title)
    .bind(input.leader_id)
    .bind(input.funding_source)
    .bind(input.funding_number)
    .bind(input.start_month)
    .bind(input.end_month)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    input.insert_members(&mut tx, id).await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "update_project",
        Some(id),
        "success",
        json!({"version":version+1}),
    )
    .await?;
    let result = detail(&mut tx, id, &principal).await?;
    tx.commit().await?;
    Ok(Json(result))
}
