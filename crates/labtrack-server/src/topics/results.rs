use super::{Viewer, require_readable};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    identity::{App, Principal},
    results::{projects, publications},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{delete, get},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use std::collections::HashMap;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/topics/{topicId}/results", get(list).post(link))
        .route("/topics/{topicId}/results/{linkId}", delete(unlink))
        .route("/research/result-topics", get(result_topics))
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
enum Kind {
    Project,
    Publication,
}

#[derive(Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Target {
    kind: Kind,
    record_id: Uuid,
}

impl Target {
    fn ids(&self) -> (Option<Uuid>, Option<Uuid>) {
        match self.kind {
            Kind::Publication => (Some(self.record_id), None),
            Kind::Project => (None, Some(self.record_id)),
        }
    }

    async fn readable_title(
        &self,
        db: &mut PgConnection,
        principal: &Principal,
    ) -> ApiResult<String> {
        match self.kind {
            Kind::Publication => publications::readable_title(db, self.record_id, principal).await,
            Kind::Project => projects::readable_title(db, self.record_id, principal).await,
        }
    }
}

#[derive(sqlx::FromRow)]
struct LinkTarget {
    id: Uuid,
    #[sqlx(flatten)]
    target: Target,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResultLink {
    id: Uuid,
    kind: Kind,
    record_id: Uuid,
    title: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct ResultTopic {
    id: Uuid,
    title: String,
}

const SELECT_TARGETS: &str = "
    SELECT id,
           CASE WHEN publication_id IS NULL THEN 'project' ELSE 'publication' END AS kind,
           COALESCE(publication_id, project_id) AS record_id
    FROM labtrack.topic_result
    WHERE topic_id = $1 AND ($2::uuid IS NULL OR id = $2)";

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Params(topic_id): Params<Uuid>,
) -> ApiResult<Json<Vec<ResultLink>>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_readable(&mut tx, &principal, topic_id).await?;
    let links: Vec<LinkTarget> = sqlx::query_as(SELECT_TARGETS)
        .bind(topic_id)
        .bind(None::<Uuid>)
        .fetch_all(&mut *tx)
        .await?;

    let mut publication_ids = Vec::new();
    let mut project_ids = Vec::new();
    for link in &links {
        match link.target.kind {
            Kind::Publication => publication_ids.push(link.target.record_id),
            Kind::Project => project_ids.push(link.target.record_id),
        }
    }
    let publications = publications::readable_titles(&mut tx, &publication_ids, &principal).await?;
    let projects = projects::readable_titles(&mut tx, &project_ids, &principal).await?;
    let mut titles: HashMap<_, _> = publications
        .into_iter()
        .map(|(id, title)| ((Kind::Publication, id), title))
        .chain(
            projects
                .into_iter()
                .map(|(id, title)| ((Kind::Project, id), title)),
        )
        .collect();
    let mut visible: Vec<_> = links
        .into_iter()
        .filter_map(
            |LinkTarget {
                 id,
                 target: Target { kind, record_id },
             }| {
                titles.remove(&(kind, record_id)).map(|title| ResultLink {
                    id,
                    kind,
                    record_id,
                    title,
                })
            },
        )
        .collect();
    visible.sort_by(|a, b| (a.kind, &a.title, a.id).cmp(&(b.kind, &b.title, b.id)));
    tx.commit().await?;
    Ok(Json(visible))
}

async fn lock_managed_topic(
    db: &mut PgConnection,
    principal: &Principal,
    topic_id: Uuid,
) -> ApiResult<()> {
    if !matches!(Viewer::load(principal)?, Viewer::Advisor) {
        return Err(ApiError::forbidden());
    }
    // Serialize both link operations before reading or changing the same topic's links.
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM labtrack.research_topic WHERE id=$1 FOR NO KEY UPDATE",
    )
    .bind(topic_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)?;
    Ok(())
}

async fn link(
    State(app): State<App>,
    headers: HeaderMap,
    Params(topic_id): Params<Uuid>,
    Body(target): Body<Target>,
) -> ApiResult<(StatusCode, Json<ResultLink>)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    lock_managed_topic(&mut tx, &principal, topic_id).await?;
    let title = target.readable_title(&mut tx, &principal).await?;
    let (publication_id, project_id) = target.ids();
    let existing = sqlx::query_scalar(
        "SELECT id FROM labtrack.topic_result
         WHERE topic_id=$1 AND (publication_id=$2 OR project_id=$3)",
    )
    .bind(topic_id)
    .bind(publication_id)
    .bind(project_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (status, id) = if let Some(id) = existing {
        (StatusCode::OK, id)
    } else {
        let id = sqlx::query_scalar(
            "INSERT INTO labtrack.topic_result (topic_id,publication_id,project_id)
             VALUES ($1,$2,$3) RETURNING id",
        )
        .bind(topic_id)
        .bind(publication_id)
        .bind(project_id)
        .fetch_one(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            Some(principal.actors()),
            "link_topic_result",
            Some(topic_id),
            "success",
            json!({"linkId": id, "kind": target.kind, "recordId": target.record_id}),
        )
        .await?;
        (StatusCode::CREATED, id)
    };
    tx.commit().await?;
    Ok((
        status,
        Json(ResultLink {
            id,
            kind: target.kind,
            record_id: target.record_id,
            title,
        }),
    ))
}

async fn unlink(
    State(app): State<App>,
    headers: HeaderMap,
    Params((topic_id, link_id)): Params<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    lock_managed_topic(&mut tx, &principal, topic_id).await?;
    let LinkTarget { target, .. } = sqlx::query_as(SELECT_TARGETS)
        .bind(topic_id)
        .bind(link_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::missing)?;
    target.readable_title(&mut tx, &principal).await?;
    sqlx::query("DELETE FROM labtrack.topic_result WHERE id=$1 AND topic_id=$2")
        .bind(link_id)
        .bind(topic_id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "unlink_topic_result",
        Some(topic_id),
        "success",
        json!({"linkId": link_id, "kind": target.kind, "recordId": target.record_id}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn result_topics(
    State(app): State<App>,
    headers: HeaderMap,
    Search(target): Search<Target>,
) -> ApiResult<Json<Vec<ResultTopic>>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    target.readable_title(&mut tx, &principal).await?;
    let Ok(viewer) = Viewer::load(&principal) else {
        return Ok(Json(Vec::new()));
    };
    let (publication_id, project_id) = target.ids();
    let topics = sqlx::query_as(
        "SELECT topic.id,COALESCE(thesis.current_title,topic.title) AS title
         FROM labtrack.topic_result link
         JOIN labtrack.research_topic topic ON topic.id=link.topic_id
         LEFT JOIN labtrack.research_topic_main main ON main.topic_id=topic.id AND main.ended_at IS NULL
         LEFT JOIN labtrack.thesis_record thesis ON thesis.student_id=main.student_id
         WHERE (link.publication_id=$1 OR link.project_id=$2)
           AND ($3::uuid IS NULL OR labtrack.topic_has_member(topic.id,$3))
         ORDER BY title,topic.id",
    )
    .bind(publication_id)
    .bind(project_id)
    .bind(viewer.student_id())
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(topics))
}
