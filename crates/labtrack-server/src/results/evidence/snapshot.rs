use super::{pdf, selection::*};
use crate::{
    api::{ApiError, ApiResult},
    jobs::Service,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, PgConnection};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Material {
    chapter: &'static str,
    item_id: Uuid,
    title: String,
    purpose: &'static str,
    pages: &'static str,
    availability: &'static str,
}

pub(super) struct Snapshot {
    pub rows: Vec<Material>,
    pub files: Vec<pdf::PdfMaterial>,
    pub fingerprint: Vec<u8>,
    available: usize,
}
impl Snapshot {
    pub fn readiness(&self) -> &'static str {
        if self.available == 0 {
            "all_missing"
        } else if self.available == self.rows.len() {
            "ready"
        } else {
            "partial"
        }
    }
}

#[derive(sqlx::FromRow)]
struct Reference {
    purpose: String,
    id: Uuid,
    storage_key: Uuid,
    byte_length: i64,
    sha256: String,
}

pub(super) async fn inspect(
    db: &mut PgConnection,
    svc: &Service,
    selection: &Selection,
    name: &str,
    keep_bytes: bool,
) -> ApiResult<Snapshot> {
    selection.lock(db).await?;
    let found = candidates(db, selection.subject_id, selection.period).await?;
    let mut rows = Vec::new();
    let mut files = Vec::new();
    let mut available = 0;
    let mut input_bytes: u64 = 0;
    let mut source_keys = Vec::new();
    for (chapter, heading, ids, candidates, choices) in [
        (
            "publication",
            "论文",
            &selection.publication_ids,
            found.publications,
            PUBLICATION,
        ),
        ("book", "著作／教材", &selection.book_ids, found.books, BOOK),
        (
            "project",
            "主持项目",
            &selection.project_ids,
            found.projects,
            PROJECT_OPEN,
        ),
    ] {
        let ids: HashSet<_> = ids.iter().copied().collect();
        let chosen: Vec<_> = candidates
            .into_iter()
            .filter(|c| ids.contains(&c.id))
            .collect();
        if chosen.len() != ids.len() {
            return Err(ApiError::missing());
        }
        if (chapter == "project" && !selection.include_projects)
            || (chapter == "publication" && selection.publication_materials.is_empty())
            || (chapter == "book" && selection.book_materials.is_empty())
        {
            continue;
        }
        for item in chosen {
            let sql = format!(
                "SELECT m.purpose,f.id,f.storage_key,f.byte_length,f.sha256 FROM labtrack.{chapter}_material m JOIN labtrack.file f ON f.id=m.file_id WHERE m.{chapter}_id=$1"
            );
            let references: HashMap<_, _> = sqlx::query_as::<_, Reference>(AssertSqlSafe(sql))
                .bind(item.id)
                .fetch_all(&mut *db)
                .await?
                .into_iter()
                .map(|r| (r.purpose.clone(), r))
                .collect();
            let choices =
                if chapter == "project" && references.contains_key("completion_certificate") {
                    PROJECT_COMPLETED
                } else {
                    choices
                };
            for &(purpose, label) in choices {
                if (chapter == "publication"
                    && !selection.publication_materials.iter().any(|p| p == purpose))
                    || (chapter == "book" && !selection.book_materials.iter().any(|p| p == purpose))
                {
                    continue;
                }
                let first_page_only =
                    matches!(purpose, "first_page" | "task_statement" | "contract");
                let reference = references.get(purpose);
                let mut observed_digest = None;
                let availability = if let Some(r) = reference {
                    input_bytes = input_bytes.saturating_add(r.byte_length as u64);
                    if input_bytes > svc.settings.source_limit {
                        return Err(ApiError::new(
                            axum::http::StatusCode::SERVICE_UNAVAILABLE,
                            "EVIDENCE_RESOURCE_LIMIT",
                            "所选材料超过当前服务处理容量",
                        ));
                    }
                    svc.store.verify(db).await?;
                    let bytes = svc.store.evidence_bytes(r.storage_key, r.byte_length).await;
                    let valid = match bytes {
                        Some(bytes) => {
                            let permit = svc
                                .pdf_work
                                .clone()
                                .acquire_owned()
                                .await
                                .map_err(|_| ApiError::internal())?;
                            let expected = r.sha256.clone();
                            let (digest, valid) = tokio::task::spawn_blocking(move || {
                                let _permit = permit;
                                let digest = hex::encode(Sha256::digest(&bytes));
                                let valid =
                                    digest == expected && pdf::validate_source(&bytes).is_ok();
                                (digest, valid.then_some(bytes))
                            })
                            .await
                            .map_err(|_| ApiError::internal())?;
                            observed_digest = Some(digest);
                            valid
                        }
                        None => None,
                    };
                    if let Some(bytes) = valid {
                        available += 1;
                        if keep_bytes {
                            files.push(pdf::PdfMaterial {
                                chapter: heading.to_owned(),
                                title: item.title.clone(),
                                label: label.to_owned(),
                                first_page_only,
                                bytes,
                            });
                        }
                        "available"
                    } else {
                        "unreadable"
                    }
                } else {
                    "not_uploaded"
                };
                source_keys.push((
                    item.month.clone(),
                    reference.map(|r| (r.id, r.sha256.clone())),
                    observed_digest,
                ));
                rows.push(Material {
                    chapter,
                    item_id: item.id,
                    title: item.title.clone(),
                    purpose,
                    pages: if first_page_only { "first" } else { "all" },
                    availability,
                });
            }
        }
    }
    if rows.is_empty() {
        return Err(ApiError::invalid());
    }
    let fingerprint = Sha256::digest(
        serde_json::to_vec(&(selection, name, &rows, source_keys))
            .map_err(|_| ApiError::internal())?,
    )
    .to_vec();
    Ok(Snapshot {
        rows,
        files,
        fingerprint,
        available,
    })
}
