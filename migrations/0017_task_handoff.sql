CREATE TABLE labtrack.task_deadline_request (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    applicant_id uuid NOT NULL REFERENCES labtrack.person(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    original_due_date date,
    requested_due_date date NOT NULL,
    note text,
    outcome text NOT NULL DEFAULT 'pending'
        CHECK (outcome IN ('pending', 'approved', 'rejected', 'reassigned')),
    closed_at timestamptz,
    closed_by uuid REFERENCES labtrack.person(id),
    CHECK (original_due_date IS DISTINCT FROM requested_due_date),
    CHECK ((outcome = 'pending') = (closed_at IS NULL)),
    CHECK ((outcome = 'pending') = (closed_by IS NULL))
);

CREATE UNIQUE INDEX task_deadline_pending ON labtrack.task_deadline_request(task_id)
    WHERE outcome = 'pending';

ALTER TABLE labtrack.task_event ADD COLUMN handoff jsonb
    CHECK (handoff IS NULL OR jsonb_typeof(handoff) = 'object');
