CREATE TABLE labtrack.task_topic_request (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id uuid NOT NULL REFERENCES labtrack.research_topic(id),
    requested_by uuid NOT NULL REFERENCES labtrack.person(id),
    requested_as_student boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'cancelled')),
    decided_by uuid REFERENCES labtrack.person(id),
    decided_at timestamptz,
    CHECK (
        (state = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
        OR (state <> 'pending' AND decided_by IS NOT NULL AND decided_at >= created_at AND decided_at IS NOT NULL)
    )
);

CREATE INDEX task_topic_request_pending_created ON labtrack.task_topic_request(created_at DESC, id)
    WHERE state = 'pending';
CREATE INDEX task_topic_request_pending_requester ON labtrack.task_topic_request(requested_by, created_at DESC, id)
    WHERE state = 'pending';

CREATE TABLE labtrack.task_topic_request_item (
    request_id uuid NOT NULL REFERENCES labtrack.task_topic_request(id),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    PRIMARY KEY (request_id, task_id)
);

CREATE TABLE labtrack.task_topic_request_preview (
    request_id uuid NOT NULL REFERENCES labtrack.task_topic_request(id),
    real_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    effective_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    token_hash bytea NOT NULL,
    fingerprint bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (request_id, real_account_id, effective_account_id)
);
