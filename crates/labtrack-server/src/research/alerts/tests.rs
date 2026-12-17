use chrono::{DateTime, NaiveDate, Utc};
use uuid::Uuid;

use super::{AlertReason, AlertScope, WeekFact, evaluate_weeks};
use crate::research::calendar::{latest_due_weeks, week_due_at};

const STUDENT: Uuid = Uuid::from_u128(1);
const MAIN: Uuid = Uuid::from_u128(2);
const NEW_MAIN: Uuid = Uuid::from_u128(3);
const COLLABORATION: Uuid = Uuid::from_u128(4);
const FIRST_RESULT: Uuid = Uuid::from_u128(5);
const SECOND_RESULT: Uuid = Uuid::from_u128(6);

const PREVIOUS: (i32, u32, u32) = (2026, 12, 14);
const OLDER: (i32, u32, u32) = (2026, 12, 21);
const NEWER: (i32, u32, u32) = (2026, 12, 28);
const CURRENT: (i32, u32, u32) = (2027, 1, 4);

fn date((year, month, day): (i32, u32, u32)) -> NaiveDate {
    NaiveDate::from_ymd_opt(year, month, day).unwrap()
}

fn instant(value: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value)
        .unwrap()
        .with_timezone(&Utc)
}

fn fact(topic: Option<Uuid>, week: (i32, u32, u32), progress: &[Uuid]) -> WeekFact {
    let week_start = date(week);
    WeekFact {
        student_id: STUDENT,
        topic_id: topic,
        week_start,
        due_at: week_due_at(week_start),
        required: true,
        exempt: false,
        submitted: true,
        progress_ids: progress.to_vec(),
    }
}

fn assert_main_only(facts: &[WeekFact]) {
    let decisions = evaluate_weeks(instant("2027-01-04T00:00:00+08:00"), facts);
    assert_eq!(decisions.len(), 1);
    let alert = &decisions[0];
    assert_eq!(alert.student_id, STUDENT);
    assert_eq!(alert.scope, AlertScope::Main);
    assert_eq!(alert.topic_id, Some(MAIN));
    assert_eq!(alert.reason, AlertReason::NoProgress);
    assert_eq!(alert.weeks, [date(OLDER), date(NEWER)]);
}

#[test]
fn latest_due_pair_shifts_at_beijing_monday_midnight_across_the_year() {
    let facts = [
        fact(None, PREVIOUS, &[FIRST_RESULT]),
        fact(Some(MAIN), PREVIOUS, &[FIRST_RESULT]),
        fact(None, OLDER, &[COLLABORATION]),
        fact(Some(MAIN), OLDER, &[]),
        fact(None, NEWER, &[COLLABORATION]),
        fact(Some(MAIN), NEWER, &[]),
        fact(None, CURRENT, &[SECOND_RESULT]),
        fact(Some(MAIN), CURRENT, &[SECOND_RESULT]),
    ];
    let before = instant("2027-01-03T23:59:59.999+08:00");
    let boundary = instant("2027-01-03T16:00:00Z");
    assert_eq!(week_due_at(date(NEWER)), boundary);
    assert_eq!(latest_due_weeks(before), [date(PREVIOUS), date(OLDER)]);
    assert_eq!(latest_due_weeks(boundary), [date(OLDER), date(NEWER)]);
    assert!(evaluate_weeks(before, &facts).is_empty());
    assert_main_only(&facts);
}

#[test]
fn exemptions_pause_and_partial_weeks_break_continuity() {
    let at = instant("2027-01-04T00:00:00+08:00");
    for topic in [None, Some(MAIN)] {
        let mut facts = [
            fact(topic, PREVIOUS, &[]),
            fact(topic, OLDER, &[]),
            fact(topic, NEWER, &[]),
        ];
        // A later required week cannot borrow the previous week across an interruption.
        facts[1].exempt = true;
        assert!(evaluate_weeks(at, &facts).is_empty());
        facts[1].exempt = false;
        facts[1].required = false;
        assert!(evaluate_weeks(at, &facts).is_empty());
        assert!(
            evaluate_weeks(at, &[fact(topic, PREVIOUS, &[]), fact(topic, NEWER, &[])]).is_empty()
        );
    }
}

#[test]
fn changing_main_topic_cannot_borrow_weeks_from_the_previous_topic() {
    let facts = [
        fact(None, OLDER, &[FIRST_RESULT]),
        fact(None, NEWER, &[SECOND_RESULT]),
        fact(Some(MAIN), OLDER, &[]),
        fact(Some(NEW_MAIN), NEWER, &[]),
    ];
    assert!(evaluate_weeks(instant("2027-01-04T00:00:00+08:00"), &facts).is_empty());
}

#[test]
fn missing_report_requires_verification_only_where_both_weeks_lack_evidence() {
    let mut facts = [
        fact(None, OLDER, &[]),
        fact(Some(MAIN), OLDER, &[]),
        fact(None, NEWER, &[]),
        fact(Some(MAIN), NEWER, &[]),
    ];
    facts[0].submitted = false;
    facts[1].submitted = false;

    let at = instant("2027-01-04T00:00:00+08:00");
    let decisions = evaluate_weeks(at, &facts);
    assert_eq!(decisions.len(), 3);
    for (scope, reason) in [
        (AlertScope::Student, AlertReason::MissingReport),
        (AlertScope::Student, AlertReason::VerifyProgress),
        (AlertScope::Main, AlertReason::VerifyProgress),
    ] {
        assert!(decisions.iter().any(|alert| {
            alert.scope == scope
                && alert.reason == reason
                && alert.weeks == [date(OLDER), date(NEWER)]
        }));
    }

    facts[2].progress_ids.push(COLLABORATION);
    let decisions = evaluate_weeks(at, &facts);
    assert_eq!(decisions.len(), 2);
    assert!(decisions.iter().any(|alert| {
        alert.scope == AlertScope::Student && alert.reason == AlertReason::MissingReport
    }));
    assert!(decisions.iter().any(|alert| {
        alert.scope == AlertScope::Main && alert.reason == AlertReason::VerifyProgress
    }));
}

#[test]
fn a_week_still_has_evidence_until_all_its_effective_results_are_corrected() {
    let mut facts = [
        fact(None, OLDER, &[COLLABORATION]),
        fact(None, NEWER, &[FIRST_RESULT, SECOND_RESULT, COLLABORATION]),
        fact(Some(MAIN), OLDER, &[]),
        fact(Some(MAIN), NEWER, &[FIRST_RESULT, SECOND_RESULT]),
    ];
    let at = instant("2027-01-04T00:00:00+08:00");
    assert!(evaluate_weeks(at, &facts).is_empty());

    facts[3].progress_ids.remove(0);
    facts[1].progress_ids.remove(0);
    assert!(evaluate_weeks(at, &facts).is_empty());

    facts[3].progress_ids.clear();
    facts[1].progress_ids.remove(0);
    assert_main_only(&facts);
    assert_main_only(&facts);

    facts[3].progress_ids.push(FIRST_RESULT);
    facts[1].progress_ids.push(FIRST_RESULT);
    assert!(evaluate_weeks(at, &facts).is_empty());
}
