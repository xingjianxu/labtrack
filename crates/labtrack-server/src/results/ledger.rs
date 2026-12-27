use crate::api::{ApiError, ApiResult};
use axum::{
    Json,
    http::{HeaderMap, HeaderValue},
};
use sqlx::{FromRow, Row, postgres::PgRow};
use uuid::Uuid;

pub(super) struct Window {
    pub limit: Option<i64>,
    pub offset: i64,
}

impl Window {
    pub fn parse(limit: Option<i64>, offset: Option<i32>) -> ApiResult<Self> {
        if limit.is_some_and(|value| !(1..=100).contains(&value))
            || offset.is_some_and(|value| value < 0 || limit.is_none())
        {
            return Err(ApiError::invalid());
        }
        Ok(Self {
            limit,
            offset: i64::from(offset.unwrap_or(0)),
        })
    }
}

pub(super) type ListResponse<T> = (HeaderMap, Json<Vec<T>>);

pub(super) struct CountedRow<T> {
    total: Option<i64>,
    row: Option<T>,
}

impl<'r, T: FromRow<'r, PgRow>> FromRow<'r, PgRow> for CountedRow<T> {
    fn from_row(row: &'r PgRow) -> Result<Self, sqlx::Error> {
        let id: Option<Uuid> = row.try_get("id")?;
        Ok(Self {
            total: row.try_get("total")?,
            row: id.map(|_| T::from_row(row)).transpose()?,
        })
    }
}

impl<T> CountedRow<T> {
    pub fn response(rows: Vec<Self>) -> ApiResult<ListResponse<T>> {
        let mut headers = HeaderMap::new();
        if let Some(count) = rows.first().and_then(|row| row.total) {
            let value =
                HeaderValue::from_str(&count.to_string()).map_err(|_| ApiError::internal())?;
            headers.insert("x-total-count", value);
        }
        Ok((
            headers,
            Json(rows.into_iter().filter_map(|row| row.row).collect()),
        ))
    }
}
