use super::{books::serialize_isbn, can_manage};
use crate::{
    api::{ApiError, ApiResult, Params},
    identity::{App, Principal, protected},
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::get};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(super) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/people/{personId}/achievements", get(get_achievements))
            .with_state(app.clone()),
        app,
    )
}

#[derive(Deserialize, Serialize)]
struct PersonRef {
    id: Uuid,
    name: String,
    kind: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicationAuthor {
    person_id: Uuid,
    name: String,
    name_en: Option<String>,
    kind: String,
    corresponding: bool,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AcademicProfilePerson {
    id: Uuid,
    name: String,
    kind: String,
    in_group: bool,
    degree: Option<String>,
    enrollment_month: Option<String>,
    affiliation: Option<String>,
    advisor_name: Option<String>,
    direction_name: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AcademicPublication {
    id: Uuid,
    title: String,
    status: String,
    language: Option<String>,
    publication_month: Option<String>,
    venue_kind: Option<String>,
    venue_name: Option<String>,
    edition_year: Option<i32>,
    publisher: Option<String>,
    volume: Option<String>,
    issue: Option<String>,
    pages: Option<String>,
    doi: Option<String>,
    venue_label: Option<String>,
    venue_label_is_abbreviation: bool,
    #[sqlx(json)]
    authors: Vec<PublicationAuthor>,
    is_first_or_corresponding: bool,
    can_view_detail: bool,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AcademicProject {
    id: Uuid,
    title: String,
    #[sqlx(json)]
    leader: PersonRef,
    funding_source: Option<String>,
    funding_number: Option<String>,
    start_month: Option<String>,
    end_month: Option<String>,
    is_completed: bool,
    is_leader: bool,
    can_view_detail: bool,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AcademicBook {
    id: Uuid,
    kind: String,
    title: String,
    publisher: String,
    publication_month: Option<String>,
    #[serde(serialize_with = "serialize_isbn")]
    isbn: Option<String>,
    #[sqlx(json)]
    authors: Vec<PersonRef>,
    can_view_detail: bool,
}

#[derive(Serialize)]
struct PersonAchievements {
    person: AcademicProfilePerson,
    publications: Vec<AcademicPublication>,
    projects: Vec<AcademicProject>,
    books: Vec<AcademicBook>,
}

async fn get_achievements(
    State(app): State<App>,
    headers: HeaderMap,
    Params(person_id): Params<Uuid>,
) -> ApiResult<Json<PersonAchievements>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    let is_full = principal.access() == "full";
    if principal.access() != "departed_read_only" {
        principal.full()?;
    }
    let viewer_id = principal.effective.person_id;
    let viewer_can_manage = can_manage(&principal);

    let person: AcademicProfilePerson = sqlx::query_as(
        "SELECT p.id, p.name, p.kind, p.in_group, p.degree, p.enrollment_month, p.affiliation,
                adv.name AS advisor_name, dir.name AS direction_name
         FROM labtrack.person p
         LEFT JOIN labtrack.person adv ON adv.id = p.advisor_id
         LEFT JOIN labtrack.direction dir ON dir.id = p.direction_id
         WHERE p.id = $1",
    )
    .bind(person_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::missing)?;

    let publications: Vec<AcademicPublication> = sqlx::query_as(
        "SELECT p.id, p.title, p.status,
                CASE WHEN lower(btrim(p.language)) IN ('zh', 'en') THEN lower(btrim(p.language)) END AS language,
                p.publication_month,
                v.kind AS venue_kind,
                nullif(btrim(v.name), '') AS venue_name,
                e.year AS edition_year,
                coalesce(nullif(btrim(e.publisher), ''), nullif(btrim(v.publisher), '')) AS publisher,
                nullif(btrim(p.volume), '') AS volume,
                nullif(btrim(p.issue), '') AS issue,
                nullif(btrim(p.pages), '') AS pages,
                nullif(btrim(p.doi), '') AS doi,
                coalesce(nullif(btrim(v.abbreviation, E' \t\n\r'), ''), v.name) AS venue_label,
                nullif(btrim(v.abbreviation, E' \t\n\r'), '') IS NOT NULL AS venue_label_is_abbreviation,
                coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'personId', a.person_id,
                    'name', person.name,
                    'nameEn', nullif(btrim(person.name_en), ''),
                    'kind', person.kind,
                    'corresponding', a.corresponding
                ) ORDER BY a.position)
                 FROM labtrack.publication_author a
                 JOIN labtrack.person ON person.id = a.person_id
                 WHERE a.publication_id = p.id), '[]'::jsonb) AS authors,
                (target.position = 1 OR target.corresponding) AS is_first_or_corresponding,
                ($2::boolean OR EXISTS (
                    SELECT FROM labtrack.publication_author viewer
                    WHERE viewer.publication_id = p.id AND viewer.person_id = $3
                )) AS can_view_detail
         FROM labtrack.publication p
         JOIN labtrack.publication_author target
           ON target.publication_id = p.id AND target.person_id = $1
         LEFT JOIN labtrack.conference_edition e ON e.id = p.edition_id
         LEFT JOIN labtrack.venue v ON v.id = coalesce(p.journal_id, e.conference_id)
         WHERE p.status IN ('accepted', 'published')
         ORDER BY p.publication_month DESC NULLS LAST, p.title, p.id",
    )
    .bind(person_id)
    .bind(is_full)
    .bind(viewer_id)
    .fetch_all(&mut *tx)
    .await?;

    let projects: Vec<AcademicProject> = sqlx::query_as(
        "SELECT project.id, project.title,
                jsonb_build_object('id', leader.id, 'name', leader.name, 'kind', leader.kind) AS leader,
                project.funding_source, project.funding_number,
                project.start_month, project.end_month,
                EXISTS (
                    SELECT FROM labtrack.project_material material
                    WHERE material.project_id = project.id
                      AND material.purpose = 'completion_certificate'
                ) AS is_completed,
                (project.leader_id = $1) AS is_leader,
                ($2::boolean AND ($3::boolean OR project.leader_id = $4 OR EXISTS (
                    SELECT FROM labtrack.project_member pm
                    WHERE pm.project_id = project.id AND pm.person_id = $4
                ))) AS can_view_detail
         FROM labtrack.project project
         JOIN labtrack.person leader ON leader.id = project.leader_id
         WHERE project.leader_id = $1 OR EXISTS (
             SELECT FROM labtrack.project_member pm
             WHERE pm.project_id = project.id AND pm.person_id = $1
         )
         ORDER BY project.start_month DESC NULLS LAST, project.title, project.id",
    )
    .bind(person_id)
    .bind(is_full)
    .bind(viewer_can_manage)
    .bind(viewer_id)
    .fetch_all(&mut *tx)
    .await?;

    let books: Vec<AcademicBook> = sqlx::query_as(
        "SELECT book.id, book.kind, book.title, book.publisher, book.publication_month, book.isbn,
                coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'id', person.id,
                    'name', person.name,
                    'kind', person.kind
                ) ORDER BY credit.position)
                 FROM labtrack.book_author credit
                 JOIN labtrack.person person ON person.id = credit.person_id
                 WHERE credit.book_id = book.id), '[]'::jsonb) AS authors,
                ($2::boolean OR EXISTS (
                    SELECT FROM labtrack.book_author viewer
                    WHERE viewer.book_id = book.id AND viewer.person_id = $3
                )) AS can_view_detail
         FROM labtrack.book book
         JOIN labtrack.book_author target
           ON target.book_id = book.id AND target.person_id = $1
         ORDER BY book.publication_month DESC NULLS LAST, book.title, book.id",
    )
    .bind(person_id)
    .bind(is_full)
    .bind(viewer_id)
    .fetch_all(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(PersonAchievements {
        person,
        publications,
        projects,
        books,
    }))
}
