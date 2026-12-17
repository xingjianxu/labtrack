mod board;

use crate::identity::{App, protected};
use axum::{Router, routing::get};

pub(crate) fn routes(app: App) -> Router {
    protected(
        Router::new()
            .route("/research/board", get(board::list))
            .route("/research/board/{studentId}", get(board::detail))
            .with_state(app.clone()),
        app,
    )
}
