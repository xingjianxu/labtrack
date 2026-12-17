pub(crate) mod alerts;
mod board;
mod calendar;

use crate::identity::{App, protected};
use axum::{
    Router,
    routing::{get, post},
};

pub(crate) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/research/board", get(board::list))
            .route("/research/board/{studentId}", get(board::detail))
            .route("/research/alerts", get(alerts::list))
            .route("/research/alerts/exemptions", post(alerts::exempt))
            .with_state(app.clone()),
        app,
    )
}
