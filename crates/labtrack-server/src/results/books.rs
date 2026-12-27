mod materials;

use super::{
    bounded_text, can_manage,
    ledger::{CountedRow, ListResponse, Window},
    require_manager,
};
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search, present},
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
use serde::{Deserialize, Serialize, Serializer};
use serde_json::json;
use sqlx::{AssertSqlSafe, PgConnection};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) use materials::register as register_files;

pub(super) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/books", get(list).post(create))
            .route("/books/{bookId}", get(get_book).put(update))
            .with_state(app.clone()),
        app,
    )
}

#[derive(Deserialize, Serialize)]
struct Author {
    id: Uuid,
    name: String,
    kind: String,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Book {
    id: Uuid,
    kind: String,
    title: String,
    publisher: String,
    publication_month: Option<String>,
    #[serde(serialize_with = "serialize_isbn")]
    isbn: Option<String>,
    #[sqlx(json)]
    authors: Vec<Author>,
    version: i64,
    can_manage: bool,
}

#[derive(Serialize)]
struct BookDetail {
    #[serde(flatten)]
    book: Book,
    #[serde(skip_serializing_if = "Option::is_none")]
    materials: Option<Vec<Metadata>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BookSearch {
    author_id: Option<Uuid>,
    kind: Option<Kind>,
    q: Option<String>,
    limit: Option<i64>,
    offset: Option<i32>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Monograph,
    Textbook,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Monograph => "monograph",
            Self::Textbook => "textbook",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    kind: Kind,
    title: String,
    publisher: String,
    publication_month: Option<String>,
    #[serde(default, deserialize_with = "present")]
    isbn: Option<Option<String>>,
    author_ids: Vec<Uuid>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    version: i64,
    #[serde(flatten)]
    input: Create,
}

struct BookInput<'a> {
    kind: &'static str,
    title: &'a str,
    publisher: &'a str,
    publication_month: Option<&'a str>,
    isbn: Option<Option<&'a str>>,
    author_ids: &'a [Uuid],
}

fn required_text(value: &str) -> ApiResult<&str> {
    let value = bounded_text(value)?.trim();
    if value.is_empty() {
        return Err(ApiError::invalid());
    }
    Ok(value)
}

fn parse_isbn(value: Option<&str>) -> ApiResult<Option<&str>> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.chars().count() > 32 {
        return Err(ApiError::invalid());
    }
    let value = bounded_text(value)?.trim();
    Ok((!value.is_empty()).then_some(value))
}

pub(super) fn serialize_isbn<S: Serializer>(
    isbn: &Option<String>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    isbn.as_deref()
        .filter(|value| !value.trim().is_empty())
        .serialize(serializer)
}

impl<'a> BookInput<'a> {
    fn parse(input: &'a Create) -> ApiResult<Self> {
        let author_ids = &input.author_ids;
        let mut authors = HashSet::with_capacity(author_ids.len());
        if author_ids.is_empty() || !author_ids.iter().all(|id| authors.insert(id)) {
            return Err(ApiError::invalid());
        }
        Ok(Self {
            kind: input.kind.as_str(),
            title: required_text(&input.title)?,
            publisher: required_text(&input.publisher)?,
            publication_month: input.publication_month.as_deref().map(month).transpose()?,
            isbn: input
                .isbn
                .as_ref()
                .map(|value| parse_isbn(value.as_deref()))
                .transpose()?,
            author_ids,
        })
    }

    async fn insert_authors(&self, db: &mut PgConnection, id: Uuid) -> ApiResult<()> {
        sqlx::query(
            "INSERT INTO labtrack.book_author (book_id, person_id, position)
             SELECT $1, person_id, position
             FROM unnest($2::uuid[]) WITH ORDINALITY AS credit(person_id, position)",
        )
        .bind(id)
        .bind(self.author_ids)
        .execute(db)
        .await
        .map_err(|error| {
            if error
                .as_database_error()
                .is_some_and(|cause| cause.constraint() == Some("book_author_person_id_fkey"))
            {
                ApiError::invalid()
            } else {
                error.into()
            }
        })?;
        Ok(())
    }
}

fn write_error(error: sqlx::Error) -> ApiError {
    if error
        .as_database_error()
        .is_some_and(|cause| cause.constraint() == Some("book_publication_key"))
    {
        ApiError::conflict("BOOK_EXISTS", "同一出版记录已存在")
    } else {
        error.into()
    }
}

const BOOK_FIELDS: &str = "book.id, book.kind, book.title, book.publisher, book.publication_month,
    book.isbn, book.version, $1::boolean AS can_manage,
    (SELECT jsonb_agg(jsonb_build_object('id',person.id,'name',person.name,'kind',person.kind)
                      ORDER BY credit.position)
     FROM labtrack.book_author credit JOIN labtrack.person person ON person.id=credit.person_id
     WHERE credit.book_id=book.id) AS authors
    FROM labtrack.book";
const AUTHOR_FILTER: &str = "($2::uuid IS NULL OR EXISTS (
    SELECT FROM labtrack.book_author WHERE book_id=book.id AND person_id=$2))";

fn author_scope(principal: &Principal, requested: Option<Uuid>) -> ApiResult<Option<Uuid>> {
    if principal.access() == "departed_read_only" {
        let own = principal.effective.person_id;
        if requested.is_some_and(|id| id != own) {
            return Err(ApiError::forbidden());
        }
        return Ok(Some(own));
    }
    principal.full()?;
    Ok(requested)
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Search(search): Search<BookSearch>,
) -> ApiResult<ListResponse<Book>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    let window = Window::parse(search.limit, search.offset)?;
    let books = sqlx::query_as(AssertSqlSafe(format!(
        "WITH matching AS MATERIALIZED (
           SELECT book.id, book.title, book.publication_month FROM labtrack.book
           WHERE {AUTHOR_FILTER}
             AND ($4::text IS NULL OR book.kind = $4)
             AND (strpos(lower(book.title), lower($3)) > 0
                  OR strpos(lower(book.publisher), lower($3)) > 0)
         ), selected AS MATERIALIZED (
           SELECT id FROM matching
           ORDER BY publication_month DESC NULLS LAST, title, id LIMIT $5 OFFSET $6
         ), totals AS (
           SELECT CASE WHEN $5 IS NOT NULL THEN (SELECT count(*) FROM matching) END AS total
         )
         SELECT totals.total, page_rows.* FROM totals LEFT JOIN (
           SELECT {BOOK_FIELDS} JOIN selected ON selected.id=book.id
         ) page_rows ON true ORDER BY publication_month DESC NULLS LAST, title, id"
    )))
    .bind(can_manage(&principal))
    .bind(author_scope(&principal, search.author_id)?)
    .bind(bounded_text(search.q.as_deref().unwrap_or_default())?)
    .bind(search.kind.map(Kind::as_str))
    .bind(window.limit)
    .bind(window.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    CountedRow::response(books)
}

async fn detail(db: &mut PgConnection, id: Uuid, principal: &Principal) -> ApiResult<BookDetail> {
    let author_id = author_scope(principal, None)?;
    // Metadata and current material references must describe the same committed book.
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM labtrack.book WHERE id=$1 FOR SHARE")
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(ApiError::missing)?;
    let book = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT {BOOK_FIELDS} WHERE book.id=$3 AND {AUTHOR_FILTER}"
    )))
    .bind(can_manage(principal))
    .bind(author_id)
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(ApiError::missing)?;
    let materials = if principal.access() == "full" {
        Some(materials::current(db, id).await?)
    } else {
        None
    };
    Ok(BookDetail { book, materials })
}

async fn get_book(
    State(app): State<App>,
    headers: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<BookDetail>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    let result = detail(&mut tx, id, &principal).await?;
    tx.commit().await?;
    Ok(Json(result))
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Body(input): Body<Create>,
) -> ApiResult<(StatusCode, Json<BookDetail>)> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    let input = BookInput::parse(&input)?;
    let id = sqlx::query_scalar(
        "INSERT INTO labtrack.book (kind,title,publisher,publication_month,isbn)
         VALUES ($1,$2,$3,$4,$5) RETURNING id",
    )
    .bind(input.kind)
    .bind(input.title)
    .bind(input.publisher)
    .bind(input.publication_month)
    .bind(input.isbn.flatten())
    .fetch_one(&mut *tx)
    .await
    .map_err(write_error)?;
    input.insert_authors(&mut tx, id).await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "create_book",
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
) -> ApiResult<Json<BookDetail>> {
    let mut tx = app.pool.begin().await?;
    let principal = Principal::load(&mut tx, &headers).await?;
    require_manager(&principal)?;
    if update.version < 1 {
        return Err(ApiError::invalid());
    }
    let input = BookInput::parse(&update.input)?;
    let version: i64 =
        sqlx::query_scalar("SELECT version FROM labtrack.book WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::missing)?;
    if version != update.version {
        return Err(ApiError::stale());
    }
    sqlx::query(
        "UPDATE labtrack.book SET kind=$1,title=$2,publisher=$3,publication_month=$4,
                isbn=CASE WHEN $6 THEN $5 ELSE isbn END,version=version+1
         WHERE id=$7",
    )
    .bind(input.kind)
    .bind(input.title)
    .bind(input.publisher)
    .bind(input.publication_month)
    .bind(input.isbn.flatten())
    .bind(input.isbn.is_some())
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(write_error)?;
    sqlx::query("DELETE FROM labtrack.book_author WHERE book_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    input.insert_authors(&mut tx, id).await?;
    audit::record(
        &mut tx,
        Some(principal.actors()),
        "update_book",
        Some(id),
        "success",
        json!({"version":version+1}),
    )
    .await?;
    let result = detail(&mut tx, id, &principal).await?;
    tx.commit().await?;
    Ok(Json(result))
}
