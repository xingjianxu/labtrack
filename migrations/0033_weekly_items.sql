CREATE TABLE labtrack.weekly_item (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    week_start date NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    goal text NOT NULL CHECK (length(goal) BETWEEN 1 AND 4000),
    due_date date,
    original_goal text NOT NULL CHECK (length(original_goal) BETWEEN 1 AND 4000),
    original_due_date date,
    task_id uuid REFERENCES labtrack.task(id),
    previous_id uuid UNIQUE,
    carry_count integer NOT NULL DEFAULT 0 CHECK (carry_count >= 0),
    carry_source_version bigint CHECK (carry_source_version > 0),
    carry_source_goal text CHECK (length(carry_source_goal) BETWEEN 1 AND 4000),
    carry_source_reason text CHECK (length(carry_source_reason) <= 4000),
    carry_reason text CHECK (length(carry_reason) <= 4000),
    result text CHECK (result IN ('completed', 'partial', 'incomplete', 'cancelled')),
    reason text CHECK (length(reason) <= 4000),
    deferred boolean NOT NULL DEFAULT false,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (student_id, id),
    FOREIGN KEY (student_id, previous_id) REFERENCES labtrack.weekly_item(student_id, id),
    CHECK (previous_id <> id),
    CHECK ((previous_id IS NULL) = (carry_count = 0)),
    CHECK ((previous_id IS NULL) = (carry_source_version IS NULL)),
    CHECK ((previous_id IS NULL) = (carry_source_goal IS NULL)),
    CHECK (previous_id IS NOT NULL OR (carry_reason IS NULL AND carry_source_reason IS NULL))
);

CREATE INDEX weekly_item_student_week
    ON labtrack.weekly_item (student_id, week_start, created_at, id);

CREATE TABLE labtrack.weekly_item_adjustment (
    item_id uuid NOT NULL REFERENCES labtrack.weekly_item(id),
    version bigint NOT NULL CHECK (version > 1),
    goal text NOT NULL CHECK (length(goal) BETWEEN 1 AND 4000),
    due_date date,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (item_id, version)
);
