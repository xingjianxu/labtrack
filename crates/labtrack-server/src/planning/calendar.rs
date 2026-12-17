use crate::api::{ApiError, ApiResult};
use chrono::{Datelike, Days, NaiveDate};

pub(crate) fn week_start(day: NaiveDate) -> NaiveDate {
    day - Days::new(day.weekday().num_days_from_monday().into())
}

pub(super) fn date(value: &str) -> ApiResult<NaiveDate> {
    let day: NaiveDate = value.parse().map_err(|_| ApiError::invalid())?;
    if value.len() != 10 || day.year() < 1 || day.to_string() != value {
        return Err(ApiError::invalid());
    }
    Ok(day)
}

pub(super) fn monday(value: &str) -> ApiResult<NaiveDate> {
    let day = date(value)?;
    (day == week_start(day))
        .then_some(day)
        .ok_or_else(ApiError::invalid)
}

pub(super) fn next_week(monday: NaiveDate) -> ApiResult<NaiveDate> {
    monday
        .checked_add_days(Days::new(7))
        .filter(|day| day.year() <= 9999)
        .ok_or_else(ApiError::invalid)
}
