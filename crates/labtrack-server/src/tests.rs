use super::*;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use tower::ServiceExt;

#[test]
fn restricts_test_ports_and_shared_tls() {
    for port in 15102..=15109 {
        assert!(validate_listener(([127, 0, 0, 1], port).into(), false, "").is_ok());
        assert!(validate_listener(([0, 0, 0, 0], port).into(), false, "").is_err());
    }
    for port in [0, 8080, 15100, 15110] {
        assert!(validate_listener(([127, 0, 0, 1], port).into(), true, PUBLIC_URL).is_err());
    }
    let shared = ([0, 0, 0, 0], 15101).into();
    assert!(validate_listener(shared, true, PUBLIC_URL).is_ok());
    assert!(validate_listener(shared, false, PUBLIC_URL).is_err());
    assert!(validate_listener(shared, true, "https://localhost/").is_err());
}

#[tokio::test]
async fn database_failure_is_bounded_and_version_stays_available() {
    let pool = PgPoolOptions::new()
        .connect_lazy("postgresql://localhost/labtrack_test")
        .unwrap();
    pool.close().await;
    let root = tempfile::tempdir().unwrap();
    let app = router(
        pool,
        PathBuf::from("missing-test-assets"),
        identity::Settings::new(PUBLIC_URL).unwrap(),
        files::Store::empty(root.path()).unwrap(),
        Router::new(),
    );
    for (path, status, expected) in [
        (
            "/api/health",
            503,
            json!({"code":"DATABASE_UNAVAILABLE","message":"数据库暂不可用"}),
        ),
        ("/api/version", 200, json!({"sha": BUILD_SHA})),
    ] {
        let request = Request::get(path).body(Body::empty()).unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), status);
        let body = to_bytes(response.into_body(), 1024).await.unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), expected);
    }
}

#[tokio::test]
async fn spa_routes_fall_back_to_index_while_api_returns_not_found() {
    let pool = PgPoolOptions::new()
        .connect_lazy("postgresql://localhost/labtrack_test")
        .unwrap();
    let root = tempfile::tempdir().unwrap();
    let web = tempfile::tempdir().unwrap();
    std::fs::write(
        web.path().join("index.html"),
        b"<!doctype html><div id=root></div>",
    )
    .unwrap();
    let app = router(
        pool,
        web.path().to_path_buf(),
        identity::Settings::new(PUBLIC_URL).unwrap(),
        files::Store::empty(root.path()).unwrap(),
        Router::new(),
    );
    let page = app
        .clone()
        .oneshot(Request::get("/set-password").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(page.status(), StatusCode::OK);
    let body = to_bytes(page.into_body(), 1024).await.unwrap();
    assert_eq!(&body[..], b"<!doctype html><div id=root></div>");

    let missing_api = app
        .oneshot(
            Request::get("/api/does-not-exist")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_api.status(), StatusCode::NOT_FOUND);
}
