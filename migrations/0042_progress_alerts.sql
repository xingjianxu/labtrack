CREATE TABLE labtrack.research_progress_exemption (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    topic_id uuid,
    starts_on date NOT NULL,
    ends_on date NOT NULL CHECK (ends_on >= starts_on),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    FOREIGN KEY (topic_id, student_id) REFERENCES labtrack.research_topic(id, owner_id)
);

CREATE INDEX research_progress_exemption_scope
    ON labtrack.research_progress_exemption (student_id, topic_id, starts_on, ends_on);

CREATE TABLE labtrack.research_progress_alert (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    topic_id uuid,
    reason text NOT NULL CHECK (reason IN ('no_progress', 'missing_report', 'verify_progress')),
    state text NOT NULL CHECK (state IN ('active', 'resolved')),
    version bigint NOT NULL CHECK (version > 0),
    FOREIGN KEY (topic_id, student_id) REFERENCES labtrack.research_topic(id, owner_id),
    CHECK (topic_id IS NULL OR reason <> 'missing_report')
);

CREATE INDEX research_progress_alert_history ON labtrack.research_progress_alert (student_id);
CREATE UNIQUE INDEX research_progress_active_alert
    ON labtrack.research_progress_alert (student_id, topic_id, reason) NULLS NOT DISTINCT
    WHERE state = 'active';

CREATE TABLE labtrack.research_progress_alert_event (
    alert_id uuid NOT NULL REFERENCES labtrack.research_progress_alert(id),
    version bigint NOT NULL CHECK (version > 0),
    state text NOT NULL CHECK (state IN ('active', 'resolved')),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array' AND jsonb_array_length(evidence) = 2),
    PRIMARY KEY (alert_id, version)
);
