use std::{path::PathBuf, sync::Arc};

use axum::{
    Router,
    extract::{Request, State},
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use percent_encoding::percent_decode_str;
use tower::ServiceExt;
use tower_http::services::{ServeDir, ServeFile};

struct WebFiles {
    index: ServeFile,
    assets: ServeDir,
}

pub fn routes(web_dir: PathBuf) -> Router {
    let files = WebFiles {
        index: ServeFile::new(web_dir.join("index.html")),
        assets: ServeDir::new(web_dir)
            .append_index_html_on_directories(false)
            .precompressed_br()
            .precompressed_gzip(),
    };
    Router::new().fallback(serve).with_state(Arc::new(files))
}

async fn serve(State(files): State<Arc<WebFiles>>, request: Request) -> Response {
    let Ok(path) = percent_decode_str(request.uri().path()).decode_utf8() else {
        return missing();
    };
    let name = path.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    let is_asset = path == "/assets" || path.starts_with("/assets/");
    if path == "/api" || path.starts_with("/api/") || name.ends_with(".br") || name.ends_with(".gz")
    {
        return missing();
    }

    let accepts_page = match request.headers().get("sec-fetch-dest") {
        Some(value) if value != "empty" => {
            value == "document" || value == "iframe" || value == "frame"
        }
        _ => request.headers().get(header::ACCEPT).is_none_or(|value| {
            value.to_str().is_ok_and(|value| {
                value.split(',').any(|media| {
                    matches!(
                        media.split(';').next().map(str::trim),
                        Some("text/html" | "*/*")
                    )
                })
            })
        }),
    };
    let is_page = path == "/index.html"
        || (!is_asset
            && accepts_page
            && matches!(*request.method(), Method::GET | Method::HEAD)
            && !name.contains('.'));
    let cache = if is_asset && has_content_hash(name) {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let compressed = is_asset && (name.ends_with(".js") || name.ends_with(".css"));
    let mut response = if is_page {
        files
            .index
            .clone()
            .oneshot(request)
            .await
            .unwrap()
            .into_response()
    } else {
        files
            .assets
            .clone()
            .oneshot(request)
            .await
            .unwrap()
            .into_response()
    };
    let headers = response.headers_mut();
    if compressed && !headers.contains_key(header::VARY) {
        headers.insert(header::VARY, "Accept-Encoding".parse().unwrap());
    }
    let cache = match response.status() {
        StatusCode::OK | StatusCode::NOT_MODIFIED | StatusCode::PARTIAL_CONTENT => cache,
        _ => "no-store",
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, cache.parse().unwrap());
    response
}

fn missing() -> Response {
    (StatusCode::NOT_FOUND, [(header::CACHE_CONTROL, "no-store")]).into_response()
}

fn has_content_hash(name: &str) -> bool {
    let Some((stem, _)) = name.rsplit_once('.') else {
        return false;
    };
    stem.as_bytes()
        .last_chunk::<9>()
        .is_some_and(|[separator, hash @ ..]| {
            *separator == b'-'
                && hash
                    .iter()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
}
