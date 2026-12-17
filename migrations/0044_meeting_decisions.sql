CREATE TABLE labtrack.meeting_decision (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    presentation_id uuid NOT NULL REFERENCES labtrack.presentation(id),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    recorded_by uuid NOT NULL REFERENCES labtrack.account(id),
    request_id uuid NOT NULL,
    request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
    decision text NOT NULL CHECK (decision IN (
        'assign', 'link', 'confirm', 'confirm_and_accept', 'accept', 'return', 'adjust_due_date', 'follow_up'
    )),
    note text,
    review_on date,
    guidance_id uuid REFERENCES labtrack.guidance(id) ON DELETE SET NULL,
    snapshot jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (presentation_id, recorded_by, request_id)
);

CREATE INDEX meeting_decision_history ON labtrack.meeting_decision (presentation_id, recorded_at, id);
