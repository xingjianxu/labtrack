CREATE TABLE labtrack.weekly_report_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO labtrack.weekly_report_settings DEFAULT VALUES;

CREATE TABLE labtrack.weekly_report_membership (
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    started_at timestamptz NOT NULL,
    ended_at timestamptz CHECK (ended_at >= started_at),
    PRIMARY KEY (student_id, started_at)
);

CREATE UNIQUE INDEX weekly_report_open_membership
    ON labtrack.weekly_report_membership (student_id) WHERE ended_at IS NULL;

INSERT INTO labtrack.weekly_report_membership (student_id, started_at)
SELECT p.id, s.enabled_at
FROM labtrack.person p CROSS JOIN labtrack.weekly_report_settings s
WHERE p.kind = 'student' AND p.in_group;

CREATE FUNCTION labtrack.track_weekly_report_membership() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    was_student boolean := false;
    is_student boolean := NEW.kind = 'student' AND NEW.in_group;
    changed_at timestamptz := clock_timestamp();
BEGIN
    IF TG_OP = 'UPDATE' THEN
        was_student := OLD.kind = 'student' AND OLD.in_group;
    END IF;
    IF is_student AND NOT was_student THEN
        INSERT INTO labtrack.weekly_report_membership (student_id, started_at)
        VALUES (NEW.id, changed_at);
    ELSIF was_student AND NOT is_student THEN
        UPDATE labtrack.weekly_report_membership
        SET ended_at = GREATEST(changed_at, started_at)
        WHERE student_id = NEW.id AND ended_at IS NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER track_weekly_report_membership
AFTER INSERT OR UPDATE OF kind, in_group ON labtrack.person
FOR EACH ROW EXECUTE FUNCTION labtrack.track_weekly_report_membership();

CREATE TABLE labtrack.weekly_report (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    week_start date NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    submitted boolean NOT NULL DEFAULT false,
    draft jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(draft) = 'object'),
    UNIQUE (student_id, week_start),
    UNIQUE (student_id, id)
);
CREATE INDEX weekly_report_week ON labtrack.weekly_report (week_start, student_id);

CREATE TABLE labtrack.weekly_report_revision (
    report_id uuid NOT NULL REFERENCES labtrack.weekly_report(id),
    version bigint NOT NULL CHECK (version > 1),
    is_revision boolean NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    PRIMARY KEY (report_id, version)
);

CREATE TABLE labtrack.weekly_report_progress (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    origin_report_id uuid NOT NULL,
    week_start date NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    topic_id uuid REFERENCES labtrack.research_topic(id),
    task_id uuid REFERENCES labtrack.task(id),
    conclusion text NOT NULL CHECK (length(btrim(conclusion)) BETWEEN 1 AND 4000),
    conclusion_hash bytea NOT NULL CHECK (octet_length(conclusion_hash) = 32),
    source_id uuid NOT NULL,
    source_kind text NOT NULL CHECK (source_kind IN ('report', 'journal', 'task_event', 'task_log')),
    valid boolean NOT NULL DEFAULT true,
    withdrawn_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (student_id, origin_report_id) REFERENCES labtrack.weekly_report(student_id, id),
    -- Explicit source identity is stable across multiple reports and revisions.
    UNIQUE (student_id, source_kind, source_id, conclusion_hash)
);

CREATE INDEX weekly_report_progress_student_week ON labtrack.weekly_report_progress (student_id, week_start);
CREATE INDEX weekly_report_progress_topic_week ON labtrack.weekly_report_progress (topic_id, week_start);
