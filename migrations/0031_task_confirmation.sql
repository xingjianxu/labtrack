ALTER TABLE labtrack.task
    ADD COLUMN expected_outcome text NOT NULL DEFAULT '',
    ADD COLUMN confirmation text NOT NULL DEFAULT 'confirmed'
        CHECK (confirmation IN ('pending', 'confirmed', 'declined')),
    ADD COLUMN original_due_date date;

-- Direct edits only recorded that the deadline changed. An approved extension
-- recorded the previous date and can establish the original value.
UPDATE labtrack.task AS target
SET original_due_date = CASE
    WHEN first_change.kind IS NULL THEN task.due_date
    WHEN first_change.kind = 'deadline_approved' THEN (first_change.handoff->'deadline'->>'beforeDueDate')::date
END
FROM labtrack.task AS task
LEFT JOIN LATERAL (
    SELECT kind, handoff
    FROM labtrack.task_event
    WHERE task_id = task.id
      AND (kind = 'deadline_approved' OR (kind = 'updated' AND 'dueDate' = ANY(changed_fields)))
    ORDER BY position LIMIT 1
) AS first_change ON true
WHERE target.id = task.id;

CREATE TABLE labtrack.task_submission (
    submitted_event_id uuid PRIMARY KEY REFERENCES labtrack.task_event(id),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    due_at_submission date,
    submitted_at timestamptz NOT NULL,
    accepted_at timestamptz,
    on_time boolean,
    closed_at timestamptz,
    CHECK (on_time IS NULL OR due_at_submission IS NOT NULL),
    CHECK (accepted_at IS NULL OR closed_at IS NOT DISTINCT FROM accepted_at)
);

CREATE INDEX task_submission_history ON labtrack.task_submission (task_id);
CREATE UNIQUE INDEX task_submission_open ON labtrack.task_submission (task_id) WHERE closed_at IS NULL;

-- An assignee's event provides the submission time. Past changes did not
-- capture the deadline and business time zone in effect at submission.
WITH status_history AS (
    SELECT id, task_id, actor_id, assignee_id, occurred_at, after_status,
           lead(occurred_at) OVER task_order AS next_at,
           lead(after_status) OVER task_order AS next_status
    FROM labtrack.task_event
    WHERE kind = 'status_changed'
    WINDOW task_order AS (PARTITION BY task_id ORDER BY position)
)
INSERT INTO labtrack.task_submission (submitted_event_id, task_id, submitted_at, accepted_at, closed_at)
SELECT id, task_id, occurred_at, CASE WHEN next_status = 'completed' THEN next_at END, next_at
FROM status_history
WHERE after_status = 'pending_review' AND actor_id = assignee_id;
