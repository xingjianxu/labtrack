mod files;
use crate::{
    api::{ApiError, ApiResult, Body, Params, Search},
    audit,
    identity::{App, Principal, protected},
    meetings::blocks,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
};
pub use files::register as register_files;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

pub fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/wiki/pages", get(list).post(create))
            .route("/wiki/pages/{id}", get(detail).delete(remove))
            .route("/wiki/pages/{id}/draft", put(save))
            .route("/wiki/pages/{id}/publish", post(publish))
            .route("/wiki/pages/{id}/placement", put(place))
            .route("/wiki/pages/{id}/archive", put(archive).delete(unarchive))
            .route("/wiki/pages/{id}/versions", get(versions))
            .route("/wiki/pages/{id}/versions/{version}", get(version))
            .route("/wiki/pages/{id}/versions/{version}/restore", post(restore))
            .with_state(app.clone()),
        app,
    )
}

type Tx = Transaction<'static, Postgres>;
async fn access(app: &App, h: &HeaderMap, write: bool) -> ApiResult<(Tx, Principal)> {
    let mut tx = app.pool.begin().await?;
    let p = Principal::load(&mut tx, h).await?;
    p.full()?;
    if write {
        p.advisor_or_admin()?;
        // Serialize tree mutations before reading ancestry, siblings or publication state.
        sqlx::query("LOCK TABLE labtrack.wiki_page IN SHARE ROW EXCLUSIVE MODE")
            .execute(&mut *tx)
            .await?;
    }
    Ok((tx, p))
}

#[derive(sqlx::FromRow)]
struct Page {
    id: Uuid,
    parent_id: Option<Uuid>,
    position: i32,
    revision: i64,
    archived: bool,
    deleted: bool,
    draft: Uuid,
    published: Option<Uuid>,
}
impl Page {
    fn state(&self) -> &str {
        if self.archived {
            "archived"
        } else if self.published.is_some() {
            "published"
        } else {
            "draft"
        }
    }
}
async fn row(db: &mut PgConnection, id: Uuid) -> ApiResult<Page> {
    sqlx::query_as("SELECT * FROM labtrack.wiki_page WHERE id=$1 FOR SHARE")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::missing)
}

async fn snapshot(db: &mut PgConnection, id: Uuid, version: Uuid) -> ApiResult<Value> {
    sqlx::query_scalar(
        "SELECT jsonb_build_object('id',v.id,'title',v.title,'createdAt',v.created_at,'blocks',v.blocks,'attachments',
        (SELECT COALESCE(jsonb_agg(f.metadata ORDER BY f.file_id),'[]') FROM labtrack.wiki_version_file r
          JOIN labtrack.wiki_file_metadata f USING(page_id,file_id) WHERE r.version_id=v.id))
        FROM labtrack.wiki_version v WHERE page_id=$1 AND id=$2",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(db).await?.ok_or_else(ApiError::missing)
}
async fn render(db: &mut PgConnection, p: &Page, edit: bool) -> ApiResult<Value> {
    if p.deleted || (!edit && p.archived) {
        return Err(ApiError::missing());
    }
    let version = if edit {
        p.draft
    } else {
        p.published.ok_or_else(ApiError::missing)?
    };
    let mut v = json!({
        "id": p.id,
        "parentId": p.parent_id,
        "position": p.position,
        "view": if edit { "draft" } else { "published" },
        "snapshot": snapshot(db,p.id,version).await?,
    });
    if edit {
        v["state"] = json!(p.state());
        v["revision"] = json!(p.revision);
        v["publishedVersionId"] = json!(p.published);
        v["draftAttachments"] = json!(sqlx::query_scalar::<_,Value>(
        "SELECT metadata FROM labtrack.wiki_file_metadata WHERE page_id=$1 AND available ORDER BY file_id",
    )
    .bind(p.id)
    .fetch_all(db).await?);
    }
    Ok(v)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    q: Option<String>,
    #[serde(default)]
    include_archived: bool,
}
async fn list(
    State(app): State<App>,
    h: HeaderMap,
    Search(f): Search<Filter>,
) -> ApiResult<Json<Vec<Value>>> {
    let (mut tx, p) = access(&app, &h, false).await?;
    let editor = p.advisor_or_admin().is_ok();
    let q = f.q.unwrap_or_default();
    if q.chars().count() > 200 {
        return Err(ApiError::invalid());
    }
    let results = sqlx::query_scalar(
        "SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',p.id,'position',p.position,'title',v.title,'state', CASE WHEN p.archived THEN 'archived' WHEN p.published IS NULL THEN 'draft' ELSE 'published' END,
        'snippet',CASE WHEN $3<>'' THEN substring(v.body_text FROM greatest(1,strpos(lower(v.body_text),lower($3))-30) FOR greatest(140,char_length($3)+30)) END))
        ||jsonb_build_object('parentId',p.parent_id)
        FROM labtrack.wiki_page p JOIN labtrack.wiki_version v ON v.id=CASE WHEN $1 THEN p.draft ELSE p.published END
        WHERE NOT p.deleted AND (NOT p.archived OR ($1 AND $2))
        AND (strpos(lower(v.title),lower($3))>0 OR strpos(lower(v.body_text),lower($3))>0)
        ORDER BY p.parent_id NULLS FIRST,p.position,p.id",
    )
    .bind(editor)
    .bind(f.include_archived)
    .bind(q.trim())
    .fetch_all(&mut *tx).await?;
    Ok(Json(results))
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum View {
    Draft,
    Published,
}
#[derive(Deserialize)]
struct ViewQuery {
    view: Option<View>,
}
async fn detail(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Search(q): Search<ViewQuery>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p) = access(&app, &h, false).await?;
    let editor = p.advisor_or_admin().is_ok();
    if !editor && matches!(q.view, Some(View::Draft)) {
        return Err(ApiError::forbidden());
    }
    let page = row(&mut tx, id).await?;
    Ok(Json(
        render(
            &mut tx,
            &page,
            editor && !matches!(q.view, Some(View::Published)),
        )
        .await?,
    ))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    title: String,
    parent_id: Option<Uuid>,
}
fn title(s: &str) -> ApiResult<&str> {
    let s = s.trim();
    if s.is_empty() || s.chars().count() > 200 {
        return Err(ApiError::invalid());
    }
    Ok(s)
}
fn state_conflict() -> ApiError {
    ApiError::conflict("WIKI_STATE_CONFLICT", "当前页面状态不允许此操作")
}
async fn parent(db: &mut PgConnection, id: Option<Uuid>, published: bool) -> ApiResult<()> {
    if let Some(id) = id {
        let p = row(db, id).await?;
        if p.deleted {
            return Err(ApiError::missing());
        }
        if p.archived || (published && p.published.is_none()) {
            return Err(state_conflict());
        }
    }
    Ok(())
}
async fn create(
    State(app): State<App>,
    h: HeaderMap,
    Body(b): Body<Create>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let (mut tx, p) = access(&app, &h, true).await?;
    let t = title(&b.title)?;
    parent(&mut tx, b.parent_id, false).await?;
    let id = Uuid::new_v4();
    let v = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO labtrack.wiki_page(id,parent_id,position,draft) SELECT $1,$2,coalesce(max(position)+1,0),$3 FROM labtrack.wiki_page WHERE parent_id IS NOT DISTINCT FROM $2 AND NOT deleted",
)
        .bind(id)
    .bind(b.parent_id)
    .bind(v)
    .execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO labtrack.wiki_version(id,page_id,title,blocks,body_text) VALUES($1,$2,$3,'[]','')",
    )
    .bind(v)
    .bind(id)
    .bind(t)
    .execute(&mut *tx).await?;
    Ok((StatusCode::CREATED, finish(tx, p, id, "wiki_create").await?))
}
async fn finish(mut tx: Tx, p: Principal, id: Uuid, action: &str) -> ApiResult<Json<Value>> {
    let page = row(&mut tx, id).await?;
    audit::record(&mut tx,Some(p.actors()),action,Some(id),"success",json!({"revision":page.revision,"draft":page.draft,"published":page.published,"archived":page.archived,"deleted":page.deleted})).await?;
    let value = if page.deleted {
        Value::Null
    } else {
        render(&mut tx, &page, true).await?
    };
    tx.commit().await?;
    Ok(Json(value))
}
async fn edit(app: &App, h: &HeaderMap, id: Uuid, rev: i64) -> ApiResult<(Tx, Principal, Page)> {
    let (mut tx, p) = access(app, h, true).await?;
    let page = row(&mut tx, id).await?;
    if page.deleted {
        return Err(ApiError::missing());
    }
    if rev < 1 {
        return Err(ApiError::invalid());
    }
    if page.revision != rev {
        return Err(ApiError::stale());
    }
    Ok((tx, p, page))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    revision: i64,
    title: String,
    blocks: Value,
}
async fn save(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Body(b): Body<Draft>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p, page) = edit(&app, &h, id, b.revision).await?;
    if page.archived {
        return Err(state_conflict());
    }
    let v = insert_version(&mut tx, id, page.draft, &b).await?;
    set_draft(&mut tx, id, v).await?;
    finish(tx, p, id, "wiki_save").await
}

async fn insert_version(
    db: &mut PgConnection,
    id: Uuid,
    current_draft: Uuid,
    b: &Draft,
) -> ApiResult<Uuid> {
    let title = title(&b.title)?;
    let info = blocks::inspect_document(&b.blocks)?;
    let refs: Vec<_> = info.referenced_files.into_iter().collect();
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM labtrack.wiki_resource r WHERE page_id=$1 AND file_id=ANY($2)
        AND (available OR EXISTS(SELECT FROM labtrack.wiki_version_file v WHERE v.version_id=$3 AND v.file_id=r.file_id))",
)
        .bind(id)
    .bind(&refs)
    .bind(current_draft)
    .fetch_one(&mut *db)
    .await?;
    if count != refs.len() as i64 {
        return Err(ApiError::invalid());
    }
    let v = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO labtrack.wiki_version(id,page_id,title,blocks,body_text) VALUES($1,$2,$3,$4,$5)",
)
        .bind(v)
    .bind(id)
    .bind(title)
    .bind(&b.blocks)
    .bind(info.text.trim())
    .execute(&mut *db)
    .await?;
    sqlx::query("INSERT INTO labtrack.wiki_version_file SELECT $1,$2,unnest($3::uuid[])")
        .bind(id)
        .bind(v)
        .bind(refs)
        .execute(db)
        .await?;
    Ok(v)
}
async fn set_draft(db: &mut PgConnection, id: Uuid, v: Uuid) -> ApiResult<()> {
    sqlx::query("UPDATE labtrack.wiki_page SET draft=$2,revision=revision+1 WHERE id=$1")
        .bind(id)
        .bind(v)
        .execute(db)
        .await?;
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revision {
    revision: i64,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum Publish {
    Saved(Revision),
    Current(Draft),
}
async fn publish(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Body(b): Body<Publish>,
) -> ApiResult<Json<Value>> {
    let (revision, current) = match b {
        Publish::Saved(saved) => (saved.revision, None),
        Publish::Current(current) => (current.revision, Some(current)),
    };
    let (mut tx, p, page) = edit(&app, &h, id, revision).await?;
    if page.archived {
        return Err(state_conflict());
    }
    parent(&mut tx, page.parent_id, true).await?;
    let version = match current {
        Some(draft) => insert_version(&mut tx, id, page.draft, &draft).await?,
        None => page.draft,
    };
    sqlx::query(
        "UPDATE labtrack.wiki_page SET draft=$2,published=$2,revision=revision+1 WHERE id=$1",
    )
    .bind(id)
    .bind(version)
    .execute(&mut *tx)
    .await?;
    finish(tx, p, id, "wiki_publish").await
}
async fn children(db: &mut PgConnection, id: Uuid, include_archived: bool) -> ApiResult<()> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM labtrack.wiki_page WHERE parent_id=$1 AND NOT deleted AND (NOT archived OR $2))",
    )
    .bind(id)
    .bind(include_archived)
    .fetch_one(db).await?;
    if exists {
        return Err(ApiError::conflict("WIKI_HAS_CHILDREN", "请先处理子页"));
    }
    Ok(())
}
async fn archive(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Body(b): Body<Revision>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p, page) = edit(&app, &h, id, b.revision).await?;
    if page.archived {
        return Err(state_conflict());
    }
    children(&mut tx, id, false).await?;
    sqlx::query(
        "UPDATE labtrack.wiki_page SET archived=true,published=NULL,revision=revision+1 WHERE id=$1",
    )
    .bind(id)
    .execute(&mut *tx).await?;
    finish(tx, p, id, "wiki_archive").await
}
async fn unarchive(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Search(b): Search<Revision>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p, page) = edit(&app, &h, id, b.revision).await?;
    if !page.archived {
        return Err(state_conflict());
    }
    parent(&mut tx, page.parent_id, false).await?;
    sqlx::query("UPDATE labtrack.wiki_page SET archived=false,revision=revision+1 WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    finish(tx, p, id, "wiki_unarchive").await
}
async fn remove(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Search(b): Search<Revision>,
) -> ApiResult<StatusCode> {
    let (mut tx, p, _) = edit(&app, &h, id, b.revision).await?;
    children(&mut tx, id, true).await?;
    sqlx::query("UPDATE labtrack.wiki_page SET deleted=true,revision=revision+1 WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let _ = finish(tx, p, id, "wiki_delete").await?;
    Ok(StatusCode::NO_CONTENT)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Placement {
    revision: i64,
    #[serde(deserialize_with = "required_nullable")]
    parent_id: Option<Uuid>,
    #[serde(deserialize_with = "required_nullable")]
    before_id: Option<Uuid>,
}
fn required_nullable<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Uuid>, D::Error> {
    Option::deserialize(d)
}
async fn place(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
    Body(b): Body<Placement>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p, page) = edit(&app, &h, id, b.revision).await?;
    let cycle: bool = sqlx::query_scalar(
        "WITH RECURSIVE ancestors AS (SELECT id,parent_id FROM labtrack.wiki_page WHERE id=$1 UNION ALL SELECT p.id,p.parent_id FROM labtrack.wiki_page p JOIN ancestors a ON p.id=a.parent_id) SELECT EXISTS(SELECT FROM ancestors WHERE id=$2)",
)
        .bind(b.parent_id)
    .bind(id)
    .fetch_one(&mut *tx).await?;
    if cycle {
        return Err(ApiError::conflict(
            "WIKI_CYCLE",
            "不能把页面移动到自身或后代下",
        ));
    }
    parent(&mut tx, b.parent_id, page.published.is_some()).await?;
    let mut order: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM labtrack.wiki_page WHERE parent_id IS NOT DISTINCT FROM $1 AND NOT deleted AND id<>$2 ORDER BY position,id",
)
        .bind(b.parent_id)
    .bind(id)
    .fetch_all(&mut *tx).await?;
    let index = match b.before_id {
        Some(before) => order
            .iter()
            .position(|item| *item == before)
            .ok_or_else(state_conflict)?,
        None => order.len(),
    };
    order.insert(index, id);
    sqlx::query(
        "UPDATE labtrack.wiki_page p SET parent_id=$1,position=s.ord-1,revision=revision+1
        FROM unnest($2::uuid[]) WITH ORDINALITY s(id,ord) WHERE p.id=s.id AND (p.id=$3 OR p.position<>s.ord-1)",
)
        .bind(b.parent_id)
    .bind(order)
    .bind(id)
    .execute(&mut *tx).await?;
    finish(tx, p, id, "wiki_move").await
}
async fn versions(
    State(app): State<App>,
    h: HeaderMap,
    Params(id): Params<Uuid>,
) -> ApiResult<Json<Vec<Value>>> {
    let (mut tx, p) = access(&app, &h, false).await?;
    p.advisor_or_admin()?;
    row(&mut tx, id).await?;
    Ok(Json(sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'title',title,'createdAt',created_at) FROM labtrack.wiki_version WHERE page_id=$1 ORDER BY created_at DESC,id",
    )
    .bind(id)
    .fetch_all(&mut *tx).await?))
}
async fn version(
    State(app): State<App>,
    h: HeaderMap,
    Params((id, v)): Params<(Uuid, Uuid)>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p) = access(&app, &h, false).await?;
    p.advisor_or_admin()?;
    Ok(Json(snapshot(&mut tx, id, v).await?))
}
async fn restore(
    State(app): State<App>,
    h: HeaderMap,
    Params((id, source)): Params<(Uuid, Uuid)>,
    Body(b): Body<Revision>,
) -> ApiResult<Json<Value>> {
    let (mut tx, p, page) = edit(&app, &h, id, b.revision).await?;
    if page.archived {
        return Err(state_conflict());
    }
    let v = Uuid::new_v4();
    let result = sqlx::query(
        "INSERT INTO labtrack.wiki_version(id,page_id,title,blocks,body_text) SELECT $3,page_id,title,blocks,body_text FROM labtrack.wiki_version WHERE page_id=$1 AND id=$2",
)
        .bind(id)
    .bind(source)
    .bind(v)
    .execute(&mut *tx).await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::missing());
    }
    sqlx::query(
        "INSERT INTO labtrack.wiki_version_file SELECT page_id,$2,file_id FROM labtrack.wiki_version_file WHERE version_id=$1",
    )
    .bind(source)
    .bind(v)
    .execute(&mut *tx).await?;
    set_draft(&mut tx, id, v).await?;
    finish(tx, p, id, "wiki_restore").await
}
