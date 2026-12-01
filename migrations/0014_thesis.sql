CREATE TABLE labtrack.thesis_record (
    student_id uuid PRIMARY KEY REFERENCES labtrack.person(id),
    current_title text CHECK (length(current_title) BETWEEN 1 AND 300),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    final_file_id uuid UNIQUE REFERENCES labtrack.file(id)
);

CREATE TABLE labtrack.thesis_change (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    previous_title text,
    proposed_title text NOT NULL CHECK (length(proposed_title) BETWEEN 1 AND 300),
    requested_by uuid NOT NULL REFERENCES labtrack.person(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    outcome text NOT NULL CHECK (outcome IN ('pending','approved','rejected','withdrawn','direct')),
    decided_at timestamptz,
    decided_by uuid REFERENCES labtrack.person(id),
    note text CHECK (length(note) <= 1000),
    CHECK ((decided_at IS NULL) = (outcome = 'pending')),
    CHECK ((decided_by IS NULL) = (outcome = 'pending'))
);
CREATE UNIQUE INDEX thesis_one_pending ON labtrack.thesis_change(student_id) WHERE outcome='pending';
CREATE INDEX thesis_history ON labtrack.thesis_change(student_id, created_at DESC, id);

CREATE TABLE labtrack.thesis_event (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    change_id uuid NOT NULL REFERENCES labtrack.thesis_change(id),
    kind text NOT NULL CHECK (kind IN ('pending','transferred','approved','rejected','withdrawn','direct')),
    real_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    effective_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    previous_advisor uuid REFERENCES labtrack.person(id),
    current_advisor uuid REFERENCES labtrack.person(id),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX thesis_change_events ON labtrack.thesis_event(change_id, occurred_at);
