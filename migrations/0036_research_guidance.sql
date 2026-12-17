CREATE TABLE labtrack.guidance (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    created_by uuid NOT NULL REFERENCES labtrack.person(id),
    task_id uuid REFERENCES labtrack.task(id),
    journal_date date,
    question text NOT NULL CHECK (length(question) BETWEEN 1 AND 4000),
    attempts text NOT NULL CHECK (length(attempts) <= 4000),
    need text NOT NULL CHECK (length(need) <= 4000),
    state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'following', 'resolved')),
    review_on date,
    decision text CHECK (length(decision) BETWEEN 1 AND 4000),
    result text CHECK (length(result) BETWEEN 1 AND 4000),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (state <> 'following' OR review_on IS NOT NULL),
    CHECK ((state = 'resolved') = (result IS NOT NULL))
);

CREATE INDEX guidance_student_updated ON labtrack.guidance (student_id, updated_at DESC, id);
CREATE INDEX guidance_task ON labtrack.guidance (task_id) WHERE task_id IS NOT NULL;

CREATE TABLE labtrack.guidance_history (
    guidance_id uuid NOT NULL REFERENCES labtrack.guidance(id),
    version bigint NOT NULL CHECK (version > 0),
    actor_id uuid NOT NULL REFERENCES labtrack.person(id),
    occurred_at timestamptz NOT NULL,
    state text NOT NULL CHECK (state IN ('open', 'following', 'resolved')),
    review_on date,
    decision text CHECK (length(decision) BETWEEN 1 AND 4000),
    result text CHECK (length(result) BETWEEN 1 AND 4000),
    PRIMARY KEY (guidance_id, version),
    CHECK (state <> 'following' OR review_on IS NOT NULL),
    CHECK ((state = 'resolved') = (result IS NOT NULL))
);

CREATE TABLE labtrack.guidance_reply (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    guidance_id uuid NOT NULL REFERENCES labtrack.guidance(id),
    author_id uuid NOT NULL REFERENCES labtrack.person(id),
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX guidance_reply_thread ON labtrack.guidance_reply (guidance_id, created_at, id);

CREATE TABLE labtrack.task_discussion_post (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    author_id uuid NOT NULL REFERENCES labtrack.person(id),
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX task_discussion_posts ON labtrack.task_discussion_post (task_id, created_at, id);

CREATE TABLE labtrack.task_discussion_preview (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    real_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    effective_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    journal_id uuid REFERENCES labtrack.journal(id),
    guidance_id uuid REFERENCES labtrack.guidance(id),
    source_version bigint NOT NULL CHECK (source_version > 0),
    task_version bigint NOT NULL CHECK (task_version > 0),
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '15 minutes',
    consumed_at timestamptz,
    CHECK ((journal_id IS NULL) <> (guidance_id IS NULL))
);

CREATE INDEX task_discussion_preview_cleanup
    ON labtrack.task_discussion_preview (effective_account_id, expires_at);
