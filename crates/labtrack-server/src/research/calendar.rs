use chrono::{DateTime, Days, FixedOffset, NaiveDate, Utc};

use crate::planning::week_start;

const BEIJING: FixedOffset = FixedOffset::east_opt(8 * 60 * 60).unwrap();

fn starts_at(week: NaiveDate) -> DateTime<Utc> {
    week.and_hms_opt(0, 0, 0)
        .unwrap()
        .and_local_timezone(BEIJING)
        .unwrap()
        .to_utc()
}

pub(crate) fn week_due_at(week: NaiveDate) -> DateTime<Utc> {
    starts_at(week + Days::new(7))
}

pub(super) fn latest_due_weeks(as_of: DateTime<Utc>) -> [NaiveDate; 2] {
    let current = week_start(as_of.with_timezone(&BEIJING).date_naive());
    [current - Days::new(14), current - Days::new(7)]
}
