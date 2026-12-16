CREATE TABLE labtrack.journal (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    journal_date date NOT NULL,
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    blocks jsonb NOT NULL CHECK (jsonb_typeof(blocks) = 'array'),
    body_text text NOT NULL DEFAULT '',
    filled boolean NOT NULL DEFAULT false,
    updated_at timestamptz,
    initial_finalized boolean NOT NULL DEFAULT false,
    UNIQUE (student_id, journal_date)
);

CREATE INDEX journal_by_date ON labtrack.journal (journal_date DESC, student_id);

CREATE TABLE labtrack.journal_request (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    journal_id uuid NOT NULL REFERENCES labtrack.journal(id),
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
    requested_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    decided_by uuid REFERENCES labtrack.person(id),
    decided_at timestamptz,
    expires_at timestamptz,
    ended_at timestamptz,
    end_kind text CHECK (end_kind IN ('early', 'expired')),
    UNIQUE (journal_id, id),
    CHECK ((status = 'pending') = (decided_by IS NULL)),
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    CHECK ((status = 'approved') = (expires_at IS NOT NULL)),
    CHECK ((ended_at IS NULL) = (end_kind IS NULL)),
    CHECK (requested_at <= decided_at),
    CHECK (decided_at < expires_at),
    CHECK (end_kind IS NULL OR (
        status = 'approved' AND decided_at <= ended_at
        AND ((end_kind = 'early' AND ended_at < expires_at)
             OR (end_kind = 'expired' AND ended_at = expires_at))
    ))
);

CREATE UNIQUE INDEX journal_one_live_request ON labtrack.journal_request (journal_id)
    WHERE status IN ('pending', 'approved') AND ended_at IS NULL;
CREATE INDEX journal_pending_requests ON labtrack.journal_request (requested_at, id)
    WHERE status = 'pending';
CREATE INDEX journal_request_history ON labtrack.journal_request (journal_id, requested_at, id);

CREATE TABLE labtrack.journal_version (
    journal_id uuid NOT NULL REFERENCES labtrack.journal(id),
    number bigint NOT NULL CHECK (number > 0),
    created_at timestamptz NOT NULL,
    blocks jsonb NOT NULL CHECK (jsonb_typeof(blocks) = 'array'),
    request_id uuid,
    PRIMARY KEY (journal_id, number),
    UNIQUE NULLS NOT DISTINCT (journal_id, request_id),
    FOREIGN KEY (journal_id, request_id) REFERENCES labtrack.journal_request(journal_id, id)
);

CREATE TABLE labtrack.journal_comment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    journal_id uuid NOT NULL REFERENCES labtrack.journal(id),
    author_id uuid NOT NULL REFERENCES labtrack.person(id),
    created_at timestamptz NOT NULL,
    text text NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
    reply_to uuid,
    UNIQUE (journal_id, id),
    FOREIGN KEY (journal_id, reply_to) REFERENCES labtrack.journal_comment(journal_id, id)
);

CREATE INDEX journal_comment_history ON labtrack.journal_comment (journal_id, created_at, id);
