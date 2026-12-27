mod achievements;
mod books;
pub(crate) mod evidence;
mod ledger;
mod materials;
pub(crate) mod projects;
pub(crate) mod publications;
mod venues;

use crate::{
    api::{ApiError, ApiResult},
    identity::{App, Principal},
};
use axum::Router;

pub(crate) fn register_files(registry: crate::files::Registry) -> crate::files::Registry {
    let registry = projects::register_files(registry);
    let registry = publications::register_files(registry);
    books::register_files(registry)
}

pub(crate) fn routes(app: App) -> Router {
    venues::routes(app.clone())
        .merge(publications::routes(app.clone()))
        .merge(projects::routes(app.clone()))
        .merge(books::routes(app.clone()))
        .merge(achievements::routes(app))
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
