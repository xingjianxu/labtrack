CREATE TABLE labtrack.task (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_by uuid NOT NULL REFERENCES labtrack.person(id),
    assignee_id uuid NOT NULL REFERENCES labtrack.person(id),
    title text NOT NULL CHECK (btrim(title) <> ''),
    description text NOT NULL DEFAULT '',
    priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
    due_date date,
    status text NOT NULL DEFAULT 'not_started'
        CHECK (status IN ('not_started', 'in_progress', 'pending_review', 'returned', 'completed')),
    completed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

CREATE INDEX task_assignee_updated ON labtrack.task (assignee_id, updated_at DESC, id);
CREATE INDEX task_updated ON labtrack.task (updated_at DESC, id);

CREATE TABLE labtrack.task_event (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    position bigint GENERATED ALWAYS AS IDENTITY UNIQUE NOT NULL,
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    kind text NOT NULL CHECK (btrim(kind) <> ''),
    actor_id uuid NOT NULL REFERENCES labtrack.person(id),
    assignee_id uuid NOT NULL REFERENCES labtrack.person(id),
    occurred_at timestamptz NOT NULL,
    before_status text,
    after_status text NOT NULL,
    changed_fields text[] NOT NULL DEFAULT '{}',
    note text,
    CHECK (before_status IN ('not_started', 'in_progress', 'pending_review', 'returned', 'completed')),
    CHECK (after_status IN ('not_started', 'in_progress', 'pending_review', 'returned', 'completed')),
    CHECK ((kind = 'created') = (before_status IS NULL))
);

CREATE INDEX task_event_timeline ON labtrack.task_event (task_id, position);
CREATE INDEX task_event_activity ON labtrack.task_event (assignee_id, occurred_at);

CREATE TABLE labtrack.notification (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL,
    recipient_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    source_kind text NOT NULL CHECK (btrim(source_kind) <> ''),
    source_id uuid NOT NULL,
    message text NOT NULL CHECK (btrim(message) <> ''),
    created_at timestamptz NOT NULL,
    read_at timestamptz,
    UNIQUE (event_id, recipient_account_id)
);

CREATE INDEX notification_inbox ON labtrack.notification (recipient_account_id, created_at DESC, id);
CREATE INDEX notification_unread ON labtrack.notification (recipient_account_id) WHERE read_at IS NULL;
