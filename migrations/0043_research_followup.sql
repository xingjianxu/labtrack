CREATE TABLE labtrack.research_alert_followup (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    alert_id uuid NOT NULL REFERENCES labtrack.research_progress_alert(id),
    version bigint NOT NULL CHECK (version > 1),
    sequence bigint NOT NULL CHECK (sequence > 0),
    action text NOT NULL CHECK (action IN ('snooze', 'review', 'resolve')),
    advisor_id uuid NOT NULL REFERENCES labtrack.person(id),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    review_on date,
    note text CHECK (length(note) BETWEEN 1 AND 1000),
    UNIQUE (alert_id, sequence),
    UNIQUE (alert_id, version),
    CHECK (action <> 'snooze' OR review_on IS NOT NULL),
    CHECK (action <> 'resolve' OR review_on IS NULL)
);

CREATE TABLE labtrack.research_alert_read (
    alert_id uuid NOT NULL REFERENCES labtrack.research_progress_alert(id),
    account_id uuid NOT NULL REFERENCES labtrack.account(id),
    read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (alert_id, account_id)
);

CREATE VIEW labtrack.research_advising AS
SELECT student.id AS student_id, advisor.id AS advisor_id
FROM labtrack.person student
LEFT JOIN labtrack.person advisor ON advisor.id = student.advisor_id
     AND advisor.in_group AND advisor.kind = 'advisor'
     AND EXISTS (SELECT FROM labtrack.account a WHERE a.person_id = advisor.id AND a.enabled)
WHERE student.kind = 'student' AND student.in_group;

CREATE VIEW labtrack.research_inbox_alert AS
SELECT a.id, a.student_id, a.topic_id, a.reason, a.state AS assessment,
       decision.activated_at,
       jsonb_build_array(snapshot.evidence->0->'week_start', snapshot.evidence->1->'week_start') AS weeks,
       a.version + COALESCE(f.sequence, 0) AS version,
       COALESCE(f.sequence, 0) AS sequence,
       CASE
           WHEN a.state = 'resolved' OR f.action = 'resolve' THEN 'resolved'
           WHEN f.review_on > (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date THEN 'snoozed'
           ELSE 'active'
       END AS state,
       f.review_on, f.id AS followup_id
FROM labtrack.research_progress_alert a
JOIN labtrack.research_progress_alert_event snapshot ON snapshot.alert_id = a.id AND snapshot.version = a.version
JOIN LATERAL (
    SELECT occurred_at AS activated_at
    FROM labtrack.research_progress_alert_event WHERE alert_id = a.id AND version = 1
) decision ON true
LEFT JOIN LATERAL (
    SELECT id, sequence, action, review_on
    FROM labtrack.research_alert_followup WHERE alert_id = a.id ORDER BY sequence DESC LIMIT 1
) f ON true;

CREATE TABLE labtrack.research_schedule_event (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('report_due', 'report_unsubmitted', 'report_missing_digest')),
    student_id uuid REFERENCES labtrack.person(id),
    week_start date NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    CHECK ((kind = 'report_missing_digest') = (student_id IS NULL)),
    UNIQUE NULLS NOT DISTINCT (kind, student_id, week_start)
);

CREATE VIEW labtrack.research_required_report AS
SELECT m.student_id, w.starts_on::date AS week_start, r.id, r.version, COALESCE(r.submitted, false) AS submitted
FROM labtrack.weekly_report_membership m
JOIN labtrack.research_advising a ON a.student_id = m.student_id
CROSS JOIN labtrack.weekly_report_settings settings
CROSS JOIN LATERAL (
    SELECT GREATEST(m.started_at, settings.enabled_at) AT TIME ZONE 'Asia/Shanghai' AS eligible_at
) eligibility
CROSS JOIN LATERAL generate_series(
    date_trunc('week', eligibility.eligible_at),
    LEAST(
        date_trunc('week', transaction_timestamp() AT TIME ZONE 'Asia/Shanghai'),
        (m.ended_at AT TIME ZONE 'Asia/Shanghai') - interval '7 days'
    ),
    interval '7 days'
) AS w(starts_on)
LEFT JOIN labtrack.weekly_report r ON r.student_id = m.student_id AND r.week_start = w.starts_on::date
WHERE w.starts_on >= eligibility.eligible_at;
