pub(crate) mod alerts;
mod board;
mod calendar;
mod inbox;
pub(crate) mod schedule;

use crate::identity::{App, protected};
use axum::{
    Router,
    routing::{get, post, put},
};

pub(crate) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/research/board", get(board::list))
            .route("/research/board/{studentId}", get(board::detail))
            .route("/research/alerts", get(alerts::list))
            .route("/research/alerts/exemptions", post(alerts::exempt))
            .route(
                "/research/alerts/{id}/follow-up",
                get(inbox::get).post(inbox::follow_up),
            )
            .route("/research/alerts/{id}/read", put(inbox::read))
            .with_state(app.clone()),
        app,
    )
}
