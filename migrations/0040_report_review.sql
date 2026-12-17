CREATE TABLE labtrack.weekly_report_read (
    report_id uuid NOT NULL,
    version bigint NOT NULL,
    advisor_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (report_id, version, advisor_account_id),
    FOREIGN KEY (report_id, version) REFERENCES labtrack.weekly_report_revision(report_id, version)
);

CREATE TABLE labtrack.weekly_report_feedback (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL,
    version bigint NOT NULL,
    advisor_id uuid NOT NULL REFERENCES labtrack.person(id),
    body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (report_id, version) REFERENCES labtrack.weekly_report_revision(report_id, version)
);
CREATE INDEX weekly_report_feedback_revision
    ON labtrack.weekly_report_feedback (report_id, version, created_at, id);

CREATE TABLE labtrack.weekly_report_task (
    task_id uuid PRIMARY KEY REFERENCES labtrack.task(id),
    report_id uuid NOT NULL,
    version bigint NOT NULL,
    advisor_id uuid NOT NULL REFERENCES labtrack.person(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (report_id, version) REFERENCES labtrack.weekly_report_revision(report_id, version)
);
CREATE INDEX weekly_report_task_revision
    ON labtrack.weekly_report_task (report_id, version, created_at, task_id);

ALTER TABLE labtrack.weekly_report_progress
    ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    ADD COLUMN corrected boolean NOT NULL DEFAULT false,
    ADD COLUMN corrected_topic_id uuid REFERENCES labtrack.research_topic(id),
    ADD COLUMN effective_topic_id uuid GENERATED ALWAYS AS (
        CASE WHEN corrected THEN corrected_topic_id ELSE topic_id END
    ) STORED,
    ADD CONSTRAINT weekly_report_progress_corrected_topic CHECK (corrected OR corrected_topic_id IS NULL);

CREATE INDEX weekly_report_progress_effective_topic_week
    ON labtrack.weekly_report_progress (effective_topic_id, week_start, student_id)
    WHERE valid AND withdrawn_at IS NULL;
CREATE UNIQUE INDEX weekly_report_progress_report_task
    ON labtrack.weekly_report_progress (origin_report_id, task_id, conclusion_hash)
    WHERE source_kind = 'report' AND task_id IS NOT NULL;

CREATE TABLE labtrack.weekly_progress_correction (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    progress_id uuid NOT NULL REFERENCES labtrack.weekly_report_progress(id),
    version bigint NOT NULL CHECK (version > 1),
    advisor_id uuid NOT NULL REFERENCES labtrack.person(id),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 4000),
    previous_valid boolean NOT NULL,
    valid boolean NOT NULL,
    previous_topic_id uuid REFERENCES labtrack.research_topic(id),
    topic_id uuid REFERENCES labtrack.research_topic(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (progress_id, version)
);

CREATE VIEW labtrack.weekly_report_effective_progress AS
SELECT p.*, r.week_start AS report_week_start
FROM labtrack.weekly_report_progress p
JOIN labtrack.weekly_report r ON r.id = p.origin_report_id
WHERE p.valid AND p.withdrawn_at IS NULL;

CREATE TABLE labtrack.weekly_report_progress_change (
    progress_id uuid NOT NULL REFERENCES labtrack.weekly_report_progress(id),
    version bigint NOT NULL CHECK (version > 0),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    week_start date NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    kind text NOT NULL CHECK (kind IN ('submitted', 'withdrawn', 'restored', 'corrected')),
    previous_topic_id uuid REFERENCES labtrack.research_topic(id),
    topic_id uuid REFERENCES labtrack.research_topic(id),
    previous_valid boolean NOT NULL,
    valid boolean NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (progress_id, version)
);
CREATE INDEX weekly_report_progress_change_student_week
    ON labtrack.weekly_report_progress_change (student_id, week_start, occurred_at);

CREATE FUNCTION labtrack.record_weekly_report_progress_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    old_topic uuid;
    old_valid boolean := false;
    event_kind text := 'submitted';
BEGIN
    IF TG_OP = 'UPDATE' THEN
        old_topic := OLD.effective_topic_id;
        old_valid := OLD.valid AND OLD.withdrawn_at IS NULL;
        event_kind := CASE
            WHEN NEW.withdrawn_at IS NOT NULL AND OLD.withdrawn_at IS NULL THEN 'withdrawn'
            WHEN NEW.withdrawn_at IS NULL AND OLD.withdrawn_at IS NOT NULL THEN 'restored'
            ELSE 'corrected'
        END;
    END IF;
    INSERT INTO labtrack.weekly_report_progress_change
        (progress_id, version, student_id, week_start, kind, previous_topic_id, topic_id, previous_valid, valid)
    VALUES
        (NEW.id, NEW.version, NEW.student_id, NEW.week_start, event_kind, old_topic,
         NEW.effective_topic_id, old_valid, NEW.valid AND NEW.withdrawn_at IS NULL);
    RETURN NEW;
END;
$$;

CREATE TRIGGER weekly_report_progress_change_insert
    AFTER INSERT ON labtrack.weekly_report_progress
    FOR EACH ROW EXECUTE FUNCTION labtrack.record_weekly_report_progress_change();

CREATE TRIGGER weekly_report_progress_change_update
    AFTER UPDATE ON labtrack.weekly_report_progress
    FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version)
    EXECUTE FUNCTION labtrack.record_weekly_report_progress_change();
