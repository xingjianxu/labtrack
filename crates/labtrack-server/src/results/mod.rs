mod projects;
mod venues;

use crate::{
    api::{ApiError, ApiResult},
    identity::{App, Principal},
};
use axum::Router;

pub(crate) use projects::register_files;

pub(crate) fn routes(app: App) -> Router {
    venues::routes(app.clone()).merge(projects::routes(app))
}

fn can_manage(principal: &Principal) -> bool {
    let actor = &principal.effective;
    principal.access() == "full"
        && (actor.kind == "advisor"
            || actor
                .roles
                .iter()
                .any(|role| matches!(role.as_str(), "admin" | "secretary")))
}

fn require_manager(principal: &Principal) -> ApiResult<()> {
    principal.full()?;
    can_manage(principal)
        .then_some(())
        .ok_or_else(ApiError::forbidden)
}

fn bounded_text(value: &str) -> ApiResult<&str> {
    if value.chars().count() > 200 || value.contains('\0') {
        return Err(ApiError::invalid());
    }
    Ok(value)
}
