use super::*;
use crate::{api::Body, audit, people::month};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AuthorInput {
    person_id: Uuid,
    corresponding: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    title: String,
    authors: Vec<AuthorInput>,
    #[serde(deserialize_with = "Option::deserialize")]
    venue: Option<Venue>,
    #[serde(deserialize_with = "Option::deserialize")]
    publication_month: Option<String>,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    volume: Option<String>,
    #[serde(default)]
    issue: Option<String>,
    #[serde(default)]
    pages: Option<String>,
    #[serde(default)]
    doi: Option<String>,
    project_ids: Vec<Uuid>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    version: i64,
    #[serde(flatten)]
    input: Input,
}

fn state_conflict() -> ApiError {
    ApiError::conflict("PUBLICATION_STATE_CONFLICT", "当前论文状态不允许此操作")
}

fn publication_language(value: Option<&str>) -> ApiResult<Option<&str>> {
    match value {
        None => Ok(None),
        Some("zh") => Ok(Some("zh")),
        Some("en") => Ok(Some("en")),
        Some(_) => Err(ApiError::invalid()),
    }
}

fn optional_text(value: Option<&str>) -> ApiResult<Option<&str>> {
    Ok(value
        .map(bounded_text)
        .transpose()?
        .map(str::trim)
        .filter(|value| !value.is_empty()))
}

impl Input {
    async fn save(
        &self,
        db: &mut PgConnection,
        actor: &Principal,
        id: Option<Uuid>,
        status: &str,
    ) -> ApiResult<Uuid> {
        let title = bounded_text(&self.title)?.trim();
        let author_ids: Vec<_> = self.authors.iter().map(|a| a.person_id).collect();
        let corresponding: Vec<_> = self.authors.iter().map(|a| a.corresponding).collect();
        let first = author_ids.first().ok_or_else(ApiError::invalid)?;
        if !can_manage(actor)
            && !(actor.effective.kind == "student" && *first == actor.effective.person_id)
        {
            return Err(ApiError::forbidden());
        }
        if title.is_empty()
            || author_ids.iter().collect::<HashSet<_>>().len() != author_ids.len()
            || self.project_ids.iter().collect::<HashSet<_>>().len() != self.project_ids.len()
        {
            return Err(ApiError::invalid());
        }
        let month = self.publication_month.as_deref().map(month).transpose()?;
        let language = publication_language(self.language.as_deref())?;
        let volume = optional_text(self.volume.as_deref())?;
        let issue = optional_text(self.issue.as_deref())?;
        let pages = optional_text(self.pages.as_deref())?;
        let doi = optional_text(self.doi.as_deref())?;
        if (status != "draft" && self.venue.is_none()) || (status == "published" && month.is_none())
        {
            return Err(ApiError::invalid());
        }
        let (journal, edition) = match self.venue {
            Some(Venue::Journal { id }) => (Some(id), None),
            Some(Venue::Edition { id }) => (None, Some(id)),
            None => (None, None),
        };
        let people: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM labtrack.person WHERE id=ANY($1) ORDER BY id FOR KEY SHARE",
        )
        .bind(&author_ids)
        .fetch_all(&mut *db)
        .await?;
        if people.len() != author_ids.len() {
            return Err(ApiError::invalid());
        }
        // Serialize membership edits for both requested and already linked projects. Check visibility
        // under the next statement's snapshot so a membership edit that won the lock takes effect.
        let projects: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM labtrack.project
             WHERE id=ANY($1) OR id IN (
                 SELECT project_id FROM labtrack.publication_project WHERE publication_id=$2
             ) ORDER BY id FOR SHARE",
        )
        .bind(&self.project_ids)
        .bind(id)
        .fetch_all(&mut *db)
        .await?;
        let visible: Vec<Uuid> = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT project.id FROM labtrack.project
            WHERE {PROJECT_VISIBLE} AND project.id=ANY($3)"
        )))
        .bind(can_manage(actor))
        .bind(actor.effective.person_id)
        .bind(projects)
        .fetch_all(&mut *db)
        .await?;
        if !self
            .project_ids
            .iter()
            .all(|project| visible.contains(project))
        {
            return Err(ApiError::invalid());
        }
        let statement = if id.is_some() {
            "UPDATE labtrack.publication
             SET title=$1,journal_id=$2,edition_id=$3,publication_month=$4,
                 language=$5,volume=$6,issue=$7,pages=$8,doi=$9,version=version+1
             WHERE id=$10 RETURNING id"
        } else {
            "INSERT INTO labtrack.publication(title,journal_id,edition_id,publication_month,language,volume,issue,pages,doi)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id"
        };
        let mut query = sqlx::query_scalar(statement)
            .bind(title)
            .bind(journal)
            .bind(edition)
            .bind(month)
            .bind(language)
            .bind(volume)
            .bind(issue)
            .bind(pages)
            .bind(doi);
        if let Some(id) = id {
            query = query.bind(id);
        }
        let result = query.fetch_one(&mut *db).await;
        let id: Uuid = result.map_err(|e| {
            if e.as_database_error()
                .is_some_and(|db| db.is_foreign_key_violation())
            {
                ApiError::invalid()
            } else {
                e.into()
            }
        })?;
        sqlx::query("DELETE FROM labtrack.publication_author WHERE publication_id=$1")
            .bind(id)
            .execute(&mut *db)
            .await?;
        sqlx::query(
            "INSERT INTO labtrack.publication_author(publication_id,person_id,position,corresponding)
             SELECT $1,person_id,position,corresponding FROM unnest($2::uuid[],$3::boolean[])
             WITH ORDINALITY AS a(person_id,corresponding,position)",
        )
            .bind(id).bind(author_ids).bind(corresponding).execute(&mut *db).await?;
        sqlx::query("DELETE FROM labtrack.publication_project WHERE publication_id=$1 AND project_id=ANY($2)")
            .bind(id).bind(visible).execute(&mut *db).await?;
        sqlx::query("INSERT INTO labtrack.publication_project(publication_id,project_id) SELECT $1,unnest($2::uuid[])")
            .bind(id).bind(&self.project_ids).execute(db).await?;
        Ok(id)
    }
}

pub(super) async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Input>,
) -> ApiResult<(StatusCode, Json<Detail>)> {
    let mut tx = app.pool.begin().await?;
    let actor = Principal::load(&mut tx, &headers).await?;
    actor.full()?;
    let id = input.save(&mut tx, &actor, None, "draft").await?;
    audit::record(
        &mut tx,
        Some(actor.actors()),
        "create_publication",
        Some(id),
        "success",
        json!({"version":1}),
    )
    .await?;
    let result = detail(&mut tx, id, &actor).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

fn check_version(record: &Record, version: i64) -> ApiResult<()> {
    if version < 1 {
        return Err(ApiError::invalid());
    }
    if record.version != version {
        return Err(ApiError::stale());
    }
    Ok(())
}
async fn locked(db: &mut PgConnection, id: Uuid, actor: &Principal) -> ApiResult<Record> {
    actor.full()?;
    let record = Record::load(db, id, actor, true).await?;
    if !record.visible(actor) {
        return Err(ApiError::missing());
    }
    Ok(record)
}

pub(super) async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(update): Body<Update>,
) -> ApiResult<Json<Detail>> {
    let mut tx = app.pool.begin().await?;
    let actor = Principal::load(&mut tx, &headers).await?;
    let record = locked(&mut tx, id, &actor).await?;
    if record.status == "withdrawn" {
        return Err(state_conflict());
    }
    if !record.editable(&actor) {
        return Err(ApiError::forbidden());
    }
    check_version(&record, update.version)?;
    update
        .input
        .save(&mut tx, &actor, Some(id), &record.status)
        .await?;
    audit::record(
        &mut tx,
        Some(actor.actors()),
        "update_publication",
        Some(id),
        "success",
        json!({"version":record.version+1}),
    )
    .await?;
    let result = detail(&mut tx, id, &actor).await?;
    tx.commit().await?;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Revision {
    version: i64,
}

pub(super) async fn delete(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Search(input): Search<Revision>,
) -> ApiResult<StatusCode> {
    let mut tx = app.pool.begin().await?;
    let actor = Principal::load(&mut tx, &headers).await?;
    let record = locked(&mut tx, id, &actor).await?;
    if record.first_author != actor.effective.person_id {
        return Err(ApiError::forbidden());
    }
    check_version(&record, input.version)?;
    if record.status != "draft" {
        return Err(state_conflict());
    }
    sqlx::query("DELETE FROM labtrack.publication WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        Some(actor.actors()),
        "delete_publication_draft",
        Some(id),
        "success",
        json!({"version":record.version}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Accept,
    Publish,
    Withdraw,
    Restore,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Transition {
    version: i64,
    action: Action,
}

pub(super) async fn transition(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
    Body(input): Body<Transition>,
) -> ApiResult<Response> {
    let mut tx = app.pool.begin().await?;
    let actor = Principal::load(&mut tx, &headers).await?;
    let record = locked(&mut tx, id, &actor).await?;
    let authorized = match input.action {
        Action::Accept | Action::Publish => {
            can_manage(&actor)
                || (actor.effective.kind == "student"
                    && record.first_author == actor.effective.person_id)
        }
        Action::Withdraw => record.first_author == actor.effective.person_id,
        Action::Restore => can_manage(&actor),
    };
    if !authorized {
        return Err(ApiError::forbidden());
    }
    check_version(&record, input.version)?;
    let next = match (&input.action, record.status.as_str()) {
        (Action::Accept, "draft") => "accepted",
        (Action::Publish, "draft" | "accepted") => "published",
        (Action::Withdraw, "accepted" | "published") => "withdrawn",
        (Action::Restore, "withdrawn") => record
            .withdrawn_from
            .as_deref()
            .ok_or_else(ApiError::internal)?,
        _ => return Err(state_conflict()),
    };
    if (record.journal_id.is_none() && record.edition_id.is_none())
        || (next == "published" && record.publication_month.is_none())
    {
        return Err(ApiError::invalid());
    }
    sqlx::query(
        "UPDATE labtrack.publication SET withdrawn_from=CASE WHEN $2='withdrawn' THEN status END,
         status=$2, version=version+1 WHERE id=$1",
    )
    .bind(id)
    .bind(next)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        Some(actor.actors()),
        "publication_status",
        Some(id),
        "success",
        json!({"from":record.status,"to":next,"version":record.version+1}),
    )
    .await?;
    let response = if next == "withdrawn" && !can_manage(&actor) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        Json(detail(&mut tx, id, &actor).await?).into_response()
    };
    tx.commit().await?;
    Ok(response)
}
