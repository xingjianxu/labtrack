mod materials;
mod writes;

use super::{
    bounded_text, can_manage,
    ledger::{CountedRow, ListResponse, Window},
    projects::PROJECT_VISIBLE,
};
use crate::{
    api::{ApiError, ApiResult, Params, Search},
    files::Metadata,
    identity::{App, Principal, protected},
    people::month,
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
pub(crate) use materials::register as register_files;
use serde::{Deserialize, Serialize};
use sqlx::{AssertSqlSafe, PgConnection};
use uuid::Uuid;

pub(super) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/publications", get(list).post(writes::create))
            .route(
                "/publications/{publicationId}",
                get(get_paper).put(writes::update).delete(writes::delete),
            )
            .route(
                "/publications/{publicationId}/status",
                post(writes::transition),
            )
            .with_state(app.clone()),
        app,
    )
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Author {
    person_id: Uuid,
    name: String,
    kind: String,
    corresponding: bool,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: Uuid,
    title: String,
    status: String,
    publication_month: Option<String>,
    venue_label: Option<String>,
    venue_label_is_abbreviation: bool,
    #[sqlx(json)]
    authors: Vec<Author>,
}

const SUMMARY: &str = "p.id,p.title,p.status,p.publication_month,
    coalesce(nullif(btrim(v.abbreviation, E' \t\n\r'), ''), v.name) AS venue_label,
    nullif(btrim(v.abbreviation, E' \t\n\r'), '') IS NOT NULL AS venue_label_is_abbreviation,
    (SELECT jsonb_agg(jsonb_build_object('personId',a.person_id,'name',person.name,'kind',person.kind,
        'corresponding',a.corresponding) ORDER BY a.position)
     FROM labtrack.publication_author a JOIN labtrack.person ON person.id=a.person_id
     WHERE a.publication_id=p.id) authors
    FROM labtrack.publication p
    LEFT JOIN labtrack.conference_edition e ON e.id=p.edition_id
    LEFT JOIN labtrack.venue v ON v.id=coalesce(p.journal_id,e.conference_id)";

#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum AuthorMode {
    #[default]
    All,
    FirstOrCorresponding,
}

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum View {
    #[default]
    Ledger,
    Drafts,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filters {
    #[serde(default)]
    view: View,
    author_id: Option<Uuid>,
    #[serde(default)]
    author_mode: AuthorMode,
    month_from: Option<String>,
    month_to: Option<String>,
    venue_id: Option<Uuid>,
    q: Option<String>,
    limit: Option<i64>,
    offset: Option<i32>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(filters): Search<Filters>,
) -> ApiResult<ListResponse<Summary>> {
    let mut tx = app.pool.begin().await?;
    let actor = Principal::load(&mut tx, &headers).await?;
    let drafts = filters.view == View::Drafts;
    let me = actor.effective.person_id;
    let mut author = filters.author_id;
    if actor.access() == "departed_read_only" {
        if drafts || author.is_some_and(|id| id != me) {
            return Err(ApiError::forbidden());
        }
        author = Some(me);
    } else {
        actor.full()?;
    }
    let month_from = filters.month_from.as_deref().map(month).transpose()?;
    let month_to = filters.month_to.as_deref().map(month).transpose()?;
    if month_from.zip(month_to).is_some_and(|(from, to)| from > to) {
        return Err(ApiError::invalid());
    }
    let window = Window::parse(filters.limit, filters.offset)?;
    let status = if drafts {
        "p.status='draft'"
    } else {
        "p.status IN ('accepted','published')"
    };
    let order = if drafts && window.limit.is_none() {
        "title, id"
    } else {
        "publication_month DESC NULLS LAST, title, id"
    };
    let own_drafts = (drafts && !can_manage(&actor)).then_some(me);
    let statement = format!(
        "WITH matching AS MATERIALIZED (
           SELECT p.id, p.title, p.publication_month
           FROM labtrack.publication p
           LEFT JOIN labtrack.conference_edition e ON e.id=p.edition_id
           WHERE {status} AND strpos(lower(p.title),lower($1))>0
             AND ($2::uuid IS NULL OR EXISTS(
                 SELECT FROM labtrack.publication_author a WHERE a.publication_id=p.id AND a.person_id=$2
                 AND (NOT $3 OR a.position=1 OR a.corresponding)
             ))
             AND ($4::uuid IS NULL OR EXISTS(
                 SELECT FROM labtrack.publication_author a WHERE a.publication_id=p.id AND a.person_id=$4 AND a.position=1
             ))
             AND ($5::text IS NULL OR p.publication_month >= $5)
             AND ($6::text IS NULL OR p.publication_month <= $6)
             AND ($7::uuid IS NULL OR coalesce(p.journal_id,e.conference_id)=$7)
         ), selected AS MATERIALIZED (
           SELECT id FROM matching ORDER BY {order} LIMIT $8 OFFSET $9
         ), totals AS (
           SELECT CASE WHEN $8 IS NOT NULL THEN (SELECT count(*) FROM matching) END AS total
         )
         SELECT totals.total, page_rows.* FROM totals LEFT JOIN (
           SELECT {SUMMARY} JOIN selected ON selected.id=p.id
         ) page_rows ON true ORDER BY {order}"
    );
    let result = sqlx::query_as(AssertSqlSafe(statement))
        .bind(bounded_text(filters.q.as_deref().unwrap_or(""))?)
        .bind(author)
        .bind(matches!(
            filters.author_mode,
            AuthorMode::FirstOrCorresponding
        ))
        .bind(own_drafts)
        .bind(month_from)
        .bind(month_to)
        .bind(filters.venue_id)
        .bind(window.limit)
        .bind(window.offset)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    CountedRow::response(result)
}

#[derive(sqlx::FromRow)]
struct Record {
    status: String,
    title: String,
    journal_id: Option<Uuid>,
    edition_id: Option<Uuid>,
    publication_month: Option<String>,
    language: Option<String>,
    volume: Option<String>,
    issue: Option<String>,
    pages: Option<String>,
    doi: Option<String>,
    version: i64,
    first_author: Uuid,
    signed: bool,
}

const AUTHOR_ACCESS: &str = "
    (SELECT person_id FROM labtrack.publication_author WHERE publication_id=p.id AND position=1) first_author,
    EXISTS(SELECT FROM labtrack.publication_author WHERE publication_id=p.id AND person_id=$2) signed";

fn visible_to(actor: &Principal, status: &str, first_author: Uuid, signed: bool) -> bool {
    if actor.access() == "departed_read_only" {
        return signed && matches!(status, "accepted" | "published");
    }
    actor.access() == "full"
        && match status {
            "draft" => first_author == actor.effective.person_id || can_manage(actor),
            "accepted" | "published" => true,
            _ => false,
        }
}

impl Record {
    async fn load(
        db: &mut PgConnection,
        id: Uuid,
        actor: &Principal,
        write: bool,
    ) -> ApiResult<Self> {
        // Acquire the parent lock first, then read authors under a fresh READ COMMITTED snapshot.
        let lock = if write { "FOR UPDATE" } else { "FOR SHARE" };
        sqlx::query_scalar::<_, Uuid>(AssertSqlSafe(format!(
            "SELECT id FROM labtrack.publication WHERE id=$1 {lock}"
        )))
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(ApiError::missing)?;
        Ok(sqlx::query_as(AssertSqlSafe(format!(
            "SELECT p.status,p.title,p.journal_id,p.edition_id,p.publication_month,
               CASE WHEN lower(btrim(p.language)) IN ('zh', 'en') THEN lower(btrim(p.language)) END AS language,
               nullif(btrim(p.volume),'') AS volume,
               nullif(btrim(p.issue),'') AS issue,
               nullif(btrim(p.pages),'') AS pages,
               nullif(btrim(p.doi),'') AS doi,
               p.version,{AUTHOR_ACCESS}
             FROM labtrack.publication p WHERE p.id=$1"
        )))
        .bind(id)
        .bind(actor.effective.person_id)
        .fetch_one(db)
        .await?)
    }

    fn visible(&self, actor: &Principal) -> bool {
        visible_to(actor, &self.status, self.first_author, self.signed)
    }

    fn editable(&self, actor: &Principal) -> bool {
        actor.access() == "full"
            && matches!(self.status.as_str(), "draft" | "accepted" | "published")
            && (can_manage(actor)
                || (actor.effective.kind == "student"
                    && actor.effective.person_id == self.first_author))
    }

    fn actions(&self, actor: &Principal) -> Vec<&'static str> {
        let mut actions = Vec::new();
        if actor.access() != "full" {
            return actions;
        }
        if self.editable(actor) {
            actions.extend(["edit", "manageMaterials"]);
            if self.status == "draft" {
                actions.push("accept");
            }
            if self.status == "draft" || self.status == "accepted" {
                actions.push("publish");
            }
        }
        if self.first_author == actor.effective.person_id && self.status == "draft" {
            actions.push("deleteDraft");
        }
        actions
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Venue {
    Journal { id: Uuid },
    Edition { id: Uuid },
}

#[derive(Serialize, sqlx::FromRow)]
struct ProjectRef {
    id: Uuid,
    title: String,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct VenueDisplay {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    conference_id: Option<Uuid>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Detail {
    #[serde(flatten)]
    summary: Summary,
    language: Option<String>,
    volume: Option<String>,
    issue: Option<String>,
    pages: Option<String>,
    doi: Option<String>,
    venue: Option<Venue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    venue_display: Option<VenueDisplay>,
    projects: Vec<ProjectRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    materials: Option<Vec<Metadata>>,
    version: i64,
    actions: Vec<&'static str>,
}

async fn readable_record(db: &mut PgConnection, id: Uuid, actor: &Principal) -> ApiResult<Record> {
    if actor.access() != "departed_read_only" {
        actor.full()?;
    }
    let record = Record::load(db, id, actor, false).await?;
    if !record.visible(actor) {
        return Err(ApiError::missing());
    }
    Ok(record)
}

pub(crate) async fn readable_title(
    db: &mut PgConnection,
    id: Uuid,
    actor: &Principal,
) -> ApiResult<String> {
    Ok(readable_record(db, id, actor).await?.title)
}

pub(crate) async fn readable_titles(
    db: &mut PgConnection,
    ids: &[Uuid],
    actor: &Principal,
) -> ApiResult<Vec<(Uuid, String)>> {
    let rows: Vec<(Uuid, String, String, Uuid, bool)> = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT p.id,p.title,p.status,{AUTHOR_ACCESS}
         FROM labtrack.publication p WHERE p.id=ANY($1)"
    )))
    .bind(ids)
    .bind(actor.effective.person_id)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, title, status, first_author, signed)| {
            visible_to(actor, &status, first_author, signed).then_some((id, title))
        })
        .collect())
}

async fn detail(db: &mut PgConnection, id: Uuid, actor: &Principal) -> ApiResult<Detail> {
    let record = readable_record(db, id, actor).await?;
    let summary = sqlx::query_as(AssertSqlSafe(format!("SELECT {SUMMARY} WHERE p.id=$1")))
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    let (projects, materials) = if actor.access() == "full" {
        let projects = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT project.id,project.title FROM labtrack.project
            JOIN labtrack.publication_project link ON link.project_id=project.id
            WHERE {PROJECT_VISIBLE} AND link.publication_id=$3 ORDER BY project.title,project.id"
        )))
        .bind(can_manage(actor))
        .bind(actor.effective.person_id)
        .bind(id)
        .fetch_all(&mut *db)
        .await?;
        (projects, Some(materials::current(db, id).await?))
    } else {
        (vec![], None)
    };
    let venue = record
        .journal_id
        .map(|id| Venue::Journal { id })
        .or_else(|| record.edition_id.map(|id| Venue::Edition { id }));
    let venue_display = match venue {
        Some(Venue::Journal { id }) => {
            sqlx::query_as(
                "SELECT name,NULL::uuid AS conference_id FROM labtrack.venue WHERE id=$1",
            )
            .bind(id)
            .fetch_optional(&mut *db)
            .await?
        }
        Some(Venue::Edition { id }) => {
            sqlx::query_as(
                "SELECT concat_ws(' · ',v.name,e.year,e.name) AS name,e.conference_id
                 FROM labtrack.conference_edition e JOIN labtrack.venue v ON v.id=e.conference_id
                 WHERE e.id=$1",
            )
            .bind(id)
            .fetch_optional(&mut *db)
            .await?
        }
        None => None,
    };
    let actions = record.actions(actor);
    Ok(Detail {
        venue_display,
        summary,
        language: record.language,
        volume: record.volume,
        issue: record.issue,
        pages: record.pages,
        doi: record.doi,
        venue,
        projects,
        materials,
        version: record.version,
        actions,
    })
}

async fn get_paper(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Detail>> {
    let mut tx = app.pool.begin().await?;
    let actor = Principal::load(&mut tx, &headers).await?;
    let paper = detail(&mut tx, id, &actor).await?;
    tx.commit().await?;
    Ok(Json(paper))
}
