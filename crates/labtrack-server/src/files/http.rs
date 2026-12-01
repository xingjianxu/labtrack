use super::{Access, FileDomain, Metadata, Owner, Store, too_large, unsupported};
use crate::{
    api::{ApiError, ApiResult, Params, Search},
    audit,
    identity::{self, App, Principal},
};
use axum::{
    Json, Router,
    body::Body,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::Response,
    routing::{get, post, put},
};
use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgConnection, Postgres, Transaction};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

#[derive(Clone)]
struct FileApp {
    app: App,
    store: Store,
}

pub fn routes(app: App, store: Store) -> Router {
    let routes = Router::new()
        .route("/files/{fileId}", get(download))
        .route(
            "/file-owners/{domain}/{ownerId}/{purpose}/files",
            post(upload),
        )
        .route(
            "/file-owners/{domain}/{ownerId}/{purpose}/files/{fileId}",
            put(replace).delete(unlink),
        )
        .with_state(FileApp {
            app: app.clone(),
            store,
        });
    identity::protected(routes, app)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UploadName {
    filename: String,
}

async fn upload(
    State(state): State<FileApp>,
    Params((domain, id, purpose)): Params<(String, Uuid, String)>,
    Search(name): Search<UploadName>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<(StatusCode, Json<Metadata>)> {
    let file = write_file(
        &state,
        Owner {
            domain,
            id,
            purpose,
        },
        None,
        name.filename,
        headers,
        body,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(file)))
}

async fn replace(
    State(state): State<FileApp>,
    Params((domain, id, purpose, previous)): Params<(String, Uuid, String, Uuid)>,
    Search(name): Search<UploadName>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Json<Metadata>> {
    write_file(
        &state,
        Owner {
            domain,
            id,
            purpose,
        },
        Some(previous),
        name.filename,
        headers,
        body,
    )
    .await
    .map(Json)
}

async fn authorized<'a>(
    store: &'a Store,
    db: &mut PgConnection,
    p: &Principal,
    owner: &Owner,
    access: Access,
) -> ApiResult<&'a dyn FileDomain> {
    let adapter = store.registry().adapter(owner)?;
    if let Access::Replace(old) | Access::Unlink(old) = access {
        let matches:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM labtrack.file WHERE id=$1 AND domain=$2 AND owner_id=$3 AND purpose=$4)")
            .bind(old).bind(&owner.domain).bind(owner.id).bind(&owner.purpose).fetch_one(&mut *db).await?;
        if !matches {
            return Err(ApiError::missing());
        }
    }
    if !adapter.authorize(db, p, owner, access).await? {
        return Err(ApiError::missing());
    }
    Ok(adapter)
}

async fn writer(tx: &mut Transaction<'_, Postgres>, headers: &HeaderMap) -> ApiResult<Principal> {
    let p = Principal::load(tx, headers).await?;
    p.full()?;
    Ok(p)
}

fn filename_valid(name: &str) -> bool {
    !name.trim().is_empty()
        && !matches!(name, "." | "..")
        && name.chars().count() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
}

fn length(headers: &HeaderMap) -> ApiResult<Option<u64>> {
    let mut values = headers.get_all(header::CONTENT_LENGTH).iter();
    let Some(first) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(ApiError::invalid());
    }
    first
        .to_str()
        .ok()
        .and_then(|s| s.parse().ok())
        .map(Some)
        .ok_or_else(ApiError::invalid)
}

async fn write_file(
    state: &FileApp,
    owner: Owner,
    previous: Option<Uuid>,
    filename: String,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Metadata> {
    let access = previous.map_or(Access::Add, Access::Replace);
    let (originating_actors, adapter) = {
        let mut tx = state.app.pool.begin().await?;
        let p = writer(&mut tx, &headers).await?;
        let adapter = authorized(&state.store, &mut tx, &p, &owner, access).await?;
        tx.commit().await?;
        (p.actors(), adapter)
    };
    if !filename_valid(&filename) {
        return Err(ApiError::invalid());
    }
    let mut types = headers.get_all(header::CONTENT_TYPE).iter();
    let mime = types
        .next()
        .and_then(|h| h.to_str().ok())
        .ok_or_else(unsupported)?
        .to_ascii_lowercase();
    let policy = state.store.policy(&owner)?;
    if types.next().is_some()
        || !policy.media_types.contains(&mime)
        || !adapter.accepts_media_type(&mime)
    {
        return Err(unsupported());
    }
    let declared = length(&headers)?;
    if declared.is_some_and(|n| n > policy.max_bytes as u64) {
        return Err(too_large());
    }
    let mut staged = state
        .store
        .receive(&state.app.pool, body, policy.max_bytes, &mime, declared)
        .await?;
    state.store.publish(&mut staged)?;
    let mut tx = state.app.pool.begin().await?;
    Store::publishing(&mut tx).await?;
    state.store.verify(&mut tx).await?;
    let p = writer(&mut tx, &headers).await?;
    if p.actors() != originating_actors {
        return Err(ApiError::forbidden());
    }
    let adapter = authorized(&state.store, &mut tx, &p, &owner, access).await?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO labtrack.file(id,storage_key,domain,owner_id,purpose,filename,media_type,byte_length,sha256,uploader_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)")
        .bind(id).bind(staged.key).bind(&owner.domain).bind(owner.id).bind(&owner.purpose).bind(&filename)
        .bind(&mime).bind(staged.byte_length).bind(&staged.sha256).bind(p.effective.account_id).execute(&mut *tx).await?;
    adapter
        .change(&mut tx, &p, &owner, previous, Some(id))
        .await?;
    let action = if previous.is_some() {
        "file_replace"
    } else {
        "file_upload"
    };
    audit::record(
        &mut tx,
        Some(p.actors()),
        action,
        Some(id),
        "success",
        json!({"owner":owner,"previous":previous}),
    )
    .await?;
    staged.submitting_commit();
    tx.commit().await?;
    Ok(Metadata {
        id,
        owner,
        filename,
        media_type: mime,
        byte_length: staged.byte_length,
        sha256: staged.sha256.clone(),
        uploader_id: p.effective.account_id,
    })
}

async fn unlink(
    State(state): State<FileApp>,
    Params((domain, id, purpose, file)): Params<(String, Uuid, String, Uuid)>,
    headers: HeaderMap,
) -> ApiResult<StatusCode> {
    let owner = Owner {
        domain,
        id,
        purpose,
    };
    let mut tx = state.app.pool.begin().await?;
    let p = writer(&mut tx, &headers).await?;
    let adapter = authorized(&state.store, &mut tx, &p, &owner, Access::Unlink(file)).await?;
    state.store.verify(&mut tx).await?;
    adapter
        .change(&mut tx, &p, &owner, Some(file), None)
        .await?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "file_unlink",
        Some(file),
        "success",
        json!({"owner":owner}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow)]
struct Stored {
    domain: String,
    owner_id: Uuid,
    purpose: String,
    filename: String,
    media_type: String,
    byte_length: i64,
    sha256: String,
    storage_key: Uuid,
}

fn disposition(name: &str, mime: &str) -> ApiResult<HeaderValue> {
    const UNSAFE: &AsciiSet = &CONTROLS
        .add(b' ')
        .add(b'"')
        .add(b'%')
        .add(b'\'')
        .add(b'(')
        .add(b')')
        .add(b'*')
        .add(b',')
        .add(b'/')
        .add(b':')
        .add(b';')
        .add(b'<')
        .add(b'=')
        .add(b'>')
        .add(b'?')
        .add(b'@')
        .add(b'[')
        .add(b'\\')
        .add(b']')
        .add(b'{')
        .add(b'}');
    let ext = match mime {
        "application/pdf" => "pdf",
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "application/zip" => "zip",
        m if m.ends_with(".presentation") => "pptx",
        m if m.ends_with(".document") => "docx",
        m if m.ends_with(".sheet") => "xlsx",
        _ => "bin",
    };
    format!(
        "attachment; filename=\"download.{ext}\"; filename*=UTF-8''{}",
        utf8_percent_encode(name, UNSAFE)
    )
    .parse()
    .map_err(|_| ApiError::internal())
}

async fn download(
    State(state): State<FileApp>,
    Params(id): Params<Uuid>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let mut tx = state.app.pool.begin().await?;
    let p = Principal::load(&mut tx, &headers).await?;
    // A departed member may be entitled to an own final thesis. Its actual domain decides.
    if p.access() == "complete_profile" {
        p.full()?;
    }
    let stored:Stored=sqlx::query_as("SELECT domain,owner_id,purpose,filename,media_type,byte_length,sha256,storage_key FROM labtrack.file WHERE id=$1")
        .bind(id).fetch_optional(&mut *tx).await?.ok_or_else(ApiError::missing)?;
    let owner = Owner {
        domain: stored.domain,
        id: stored.owner_id,
        purpose: stored.purpose,
    };
    authorized(&state.store, &mut tx, &p, &owner, Access::Read(id)).await?;
    state.store.verify(&mut tx).await?;
    let file = state
        .store
        .open(stored.storage_key, stored.byte_length)
        .await?;
    let response = Response::builder()
        .header(
            header::CONTENT_DISPOSITION,
            disposition(&stored.filename, &stored.media_type)?,
        )
        .header(header::CONTENT_TYPE, &stored.media_type)
        .header(header::CONTENT_LENGTH, stored.byte_length)
        .header("X-Content-SHA256", &stored.sha256)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from_stream(ReaderStream::new(file)))
        .map_err(|_| ApiError::internal())?;
    audit::record(
        &mut tx,
        Some(p.actors()),
        "file_download",
        Some(id),
        "success",
        json!({"owner":owner}),
    )
    .await?;
    tx.commit().await?;
    Ok(response)
}
