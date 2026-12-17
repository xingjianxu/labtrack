ALTER TABLE labtrack.task
    ADD COLUMN expected_outcome text NOT NULL DEFAULT '',
    ADD COLUMN confirmation text NOT NULL DEFAULT 'confirmed'
        CHECK (confirmation IN ('pending', 'confirmed', 'declined')),
    ADD COLUMN original_due_date date;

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

-- A deadline change starts a new period. Request and decision events give
-- deadline values for the periods on either side of the event. The task's
-- current deadline establishes the final period. Direct edits recorded no values.
WITH deadline_history AS (
    SELECT id, task_id, position, kind, actor_id, assignee_id, occurred_at, after_status,
           handoff->'deadline' AS deadline,
           count(*) FILTER (WHERE kind IN ('updated', 'deadline_approved')) OVER task_order AS deadline_period
    FROM labtrack.task_event
    WHERE kind IN ('status_changed', 'deadline_requested', 'deadline_approved', 'deadline_rejected')
       OR (kind = 'updated' AND 'dueDate' = ANY(changed_fields))
    WINDOW task_order AS (PARTITION BY task_id ORDER BY position)
), last_period AS (
    SELECT task_id, max(deadline_period) AS deadline_period
    FROM deadline_history GROUP BY task_id
), observations AS (
    SELECT task_id, deadline_period, (deadline->>'afterDueDate')::date AS due_date
    FROM deadline_history WHERE deadline ? 'afterDueDate'
    UNION ALL
    SELECT task_id, deadline_period - CASE WHEN kind = 'deadline_approved' THEN 1 ELSE 0 END,
           (deadline->>'beforeDueDate')::date
    FROM deadline_history WHERE deadline ? 'beforeDueDate'
    UNION ALL
    SELECT t.id, COALESCE(p.deadline_period, 0), t.due_date
    FROM labtrack.task t LEFT JOIN last_period p ON p.task_id = t.id
), known_dates AS (
    SELECT task_id, deadline_period, min(due_date) AS due_date
    FROM observations
    GROUP BY task_id, deadline_period
    HAVING min(due_date) IS NOT DISTINCT FROM max(due_date)
       AND (count(due_date) = 0 OR count(due_date) = count(*))
), save_original_dates AS (
    UPDATE labtrack.task t SET original_due_date = d.due_date
    FROM known_dates d
    WHERE d.task_id = t.id AND d.deadline_period = 0 AND d.due_date IS NOT NULL
), status_history AS (
    SELECT id, task_id, actor_id, assignee_id, occurred_at, after_status, deadline_period,
           lead(occurred_at) OVER task_order AS next_at,
           lead(after_status) OVER task_order AS next_status
    FROM deadline_history
    WHERE kind = 'status_changed'
    WINDOW task_order AS (PARTITION BY task_id ORDER BY position)
)
-- Historical business time zones were not captured, so leave on_time empty.
INSERT INTO labtrack.task_submission (submitted_event_id, task_id, due_at_submission, submitted_at, accepted_at, closed_at)
SELECT s.id, s.task_id, d.due_date, s.occurred_at, CASE WHEN s.next_status = 'completed' THEN s.next_at END, s.next_at
FROM status_history s
LEFT JOIN known_dates d ON d.task_id = s.task_id AND d.deadline_period = s.deadline_period
WHERE s.after_status = 'pending_review' AND s.actor_id = s.assignee_id;
