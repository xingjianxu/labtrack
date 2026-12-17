use super::{TopicState, insert_period};
use crate::{
    api::{ApiError, ApiResult},
    audit,
    identity::Principal,
};
use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

pub(crate) async fn current(db: &mut PgConnection, student: Uuid) -> ApiResult<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "SELECT topic_id FROM labtrack.research_topic_main WHERE student_id = $1 AND ended_at IS NULL",
    )
    .bind(student)
    .fetch_optional(db)
    .await?)
}

/// Called in the authorized thesis write transaction after updating the effective title.
pub(crate) async fn sync(
    db: &mut PgConnection,
    p: &Principal,
    student: Uuid,
    title: &str,
    selected: Option<Uuid>,
) -> ApiResult<()> {
    let previous = current(db, student).await?;
    if let Some(topic_id) = selected {
        let eligible: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM labtrack.research_topic
             WHERE id = $1 AND owner_id = $2 AND state IN ('active', 'paused'))",
        )
        .bind(topic_id)
        .bind(student)
        .fetch_one(&mut *db)
        .await?;
        if !eligible {
            return Err(ApiError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "TOPIC_MAIN_INELIGIBLE",
                "请选择该学生已开展或暂停的课题",
            ));
        }
    }
    let topic = if let Some(id) = selected.or(previous) {
        sqlx::query(
            "UPDATE labtrack.research_topic SET title = $2, version = version + 1
             WHERE id = $1 AND (title <> $2 OR $3)",
        )
        .bind(id)
        .bind(title)
        .bind(previous != Some(id))
        .execute(&mut *db)
        .await?;
        id
    } else {
        let id = sqlx::query_scalar(
            "INSERT INTO labtrack.research_topic(owner_id, title, state) VALUES ($1, $2, 'active') RETURNING id",
        )
        .bind(student)
        .bind(title)
        .fetch_one(&mut *db)
        .await?;
        insert_period(db, id, TopicState::Active, p.effective.person_id, None).await?;
        id
    };
    if previous != Some(topic) {
        let ended_at: Option<DateTime<Utc>> = sqlx::query_scalar(
            "UPDATE labtrack.research_topic_main SET ended_at = GREATEST(clock_timestamp(), started_at)
             WHERE student_id = $1 AND ended_at IS NULL RETURNING ended_at",
        )
        .bind(student)
        .fetch_optional(&mut *db)
        .await?;
        sqlx::query("UPDATE labtrack.research_topic SET version = version + 1 WHERE id = $1")
            .bind(previous)
            .execute(&mut *db)
            .await?;
        sqlx::query(
            "INSERT INTO labtrack.research_topic_main(student_id, topic_id, started_at)
             VALUES ($1, $2, COALESCE($3, clock_timestamp()))",
        )
        .bind(student)
        .bind(topic)
        .bind(ended_at)
        .execute(&mut *db)
        .await?;
        audit::record(
            db,
            Some(p.actors()),
            "topic_main_change",
            Some(topic),
            "success",
            json!({"studentId": student, "previousTopicId": previous}),
        )
        .await?;
        crate::research::alerts::refresh_student(db, student).await?;
    }
    Ok(())
}
