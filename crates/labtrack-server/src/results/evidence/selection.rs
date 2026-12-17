use crate::{
    api::{ApiError, ApiResult},
    identity::Actor,
    tasks::business_time_zone,
};
use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::{AssertSqlSafe, PgConnection};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Period {
    OneYear,
    #[default]
    ThreeYears,
    FiveYears,
    All,
}

impl Period {
    fn bounds(self, today: NaiveDate) -> (Option<String>, Option<String>) {
        let years = match self {
            Self::OneYear => 1,
            Self::ThreeYears => 3,
            Self::FiveYears => 5,
            Self::All => return (None, None),
        };
        (
            Some(format!("{:04}-{:02}", today.year() - years, today.month())),
            Some(today.format("%Y-%m").to_string()),
        )
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    pub subject_id: Uuid,
    pub period: Period,
    pub publication_ids: Vec<Uuid>,
    pub publication_materials: Vec<String>,
    pub book_ids: Vec<Uuid>,
    pub book_materials: Vec<String>,
    pub project_ids: Vec<Uuid>,
    pub include_projects: bool,
}

impl Selection {
    pub fn validate(&self) -> ApiResult<()> {
        fn unique<T: std::hash::Hash + Eq>(values: &[T]) -> bool {
            values.iter().collect::<HashSet<_>>().len() == values.len()
        }
        if !unique(&self.publication_ids)
            || !unique(&self.book_ids)
            || !unique(&self.project_ids)
            || !unique(&self.publication_materials)
            || !unique(&self.book_materials)
            || !self
                .publication_materials
                .iter()
                .all(|s| PUBLICATION.iter().any(|(key, _)| key == s))
            || !self
                .book_materials
                .iter()
                .all(|s| BOOK.iter().any(|(key, _)| key == s))
        {
            return Err(ApiError::invalid());
        }
        Ok(())
    }

    pub async fn lock(&self, db: &mut PgConnection) -> ApiResult<()> {
        // Every material/author change takes the same parent lock in its domain.
        for (table, ids) in [
            ("publication", &self.publication_ids),
            ("book", &self.book_ids),
            ("project", &self.project_ids),
        ] {
            if !ids.is_empty() {
                sqlx::query(AssertSqlSafe(format!(
                    "SELECT id FROM labtrack.{table} WHERE id=ANY($1) ORDER BY id FOR SHARE"
                )))
                .bind(ids)
                .fetch_all(&mut *db)
                .await?;
            }
        }
        Ok(())
    }
}

pub(super) const PUBLICATION: &[(&str, &str)] = &[
    ("full_text", "论文全文"),
    ("front_cover", "刊物封面"),
    ("back_cover", "封底"),
    ("copyright_page", "版权页"),
    ("contents", "目录"),
];
pub(super) const BOOK: &[(&str, &str)] = &[
    ("cover", "封面"),
    ("back_cover", "封底"),
    ("copyright_page", "版权页"),
    ("contents", "目录"),
    ("first_page", "正文第一页"),
];
pub(super) const PROJECT_COMPLETED: &[(&str, &str)] = &[
    ("approval_notice", "立项通知"),
    ("completion_certificate", "结题证明"),
];
pub(super) const PROJECT_OPEN: &[(&str, &str)] = &[
    ("approval_notice", "立项通知"),
    ("task_statement", "任务书"),
    ("contract", "合同"),
];

pub(crate) async fn subject(db: &mut PgConnection, actor: &Actor, id: Uuid) -> ApiResult<String> {
    let access = actor.business_access();
    if access == "complete_profile" {
        return Err(ApiError::new(
            axum::http::StatusCode::FORBIDDEN,
            "PROFILE_REQUIRED",
            "请先补齐本人资料",
        ));
    }
    if actor.person_id != id
        && !(access == "full"
            && (actor.kind == "advisor"
                || actor.roles.iter().any(|r| r == "admin" || r == "secretary")))
    {
        return Err(ApiError::forbidden());
    }
    sqlx::query_scalar(
        "SELECT name FROM labtrack.person WHERE id=$1 AND kind <> 'external' FOR SHARE",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::missing)
}

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct Candidate {
    pub id: Uuid,
    pub title: String,
    pub month: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Candidates {
    subject_id: Uuid,
    period: Period,
    pub publications: Vec<Candidate>,
    pub books: Vec<Candidate>,
    pub projects: Vec<Candidate>,
}

pub(super) async fn candidates(
    db: &mut PgConnection,
    id: Uuid,
    period: Period,
) -> ApiResult<Candidates> {
    let today = sqlx::query_scalar("SELECT (clock_timestamp() AT TIME ZONE $1)::date")
        .bind(business_time_zone())
        .fetch_one(&mut *db)
        .await?;
    let (start, end) = period.bounds(today);
    async fn rows(
        db: &mut PgConnection,
        relation: &'static str,
        id: Uuid,
        start: &Option<String>,
        end: &Option<String>,
    ) -> ApiResult<Vec<Candidate>> {
        let sql = format!(
            "SELECT id,title,month FROM ({relation}) c WHERE ($2::text IS NULL OR month BETWEEN $2 AND $3) ORDER BY month DESC NULLS LAST,id"
        );
        Ok(sqlx::query_as(AssertSqlSafe(sql))
            .bind(id)
            .bind(start)
            .bind(end)
            .fetch_all(db)
            .await?)
    }
    let publications = rows(
        db,
        "SELECT publication_id AS id,title,publication_month AS month
         FROM labtrack.published_publication_author WHERE person_id=$1",
        id,
        &start,
        &end,
    )
    .await?;
    let books = rows(
        db,
        "SELECT b.id,b.title,b.publication_month AS month FROM labtrack.book b
         JOIN labtrack.book_author a ON a.book_id=b.id WHERE a.person_id=$1",
        id,
        &start,
        &end,
    )
    .await?;
    let projects = rows(
        db,
        "SELECT id,title,start_month AS month FROM labtrack.project WHERE leader_id=$1",
        id,
        &start,
        &end,
    )
    .await?;
    Ok(Candidates {
        subject_id: id,
        period,
        publications,
        books,
        projects,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn three_year_month_bounds_are_inclusive() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 2).unwrap();
        assert_eq!(
            Period::ThreeYears.bounds(today),
            (Some("2023-12".into()), Some("2026-12".into()))
        );
        assert_eq!(Period::All.bounds(today), (None, None));
    }
}
