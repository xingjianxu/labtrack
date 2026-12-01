ALTER TABLE labtrack.meeting
    ADD COLUMN minutes_blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN has_effective_minutes boolean NOT NULL DEFAULT false,
    ADD COLUMN minutes_version bigint NOT NULL DEFAULT 1 CHECK (minutes_version > 0),
    ADD COLUMN minutes_updated_by uuid REFERENCES labtrack.account(id),
    ADD COLUMN minutes_updated_at timestamptz;

ALTER TABLE labtrack.presentation
    ADD COLUMN body_blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN has_effective_body boolean NOT NULL DEFAULT false,
    ADD COLUMN material_updated_by uuid REFERENCES labtrack.account(id),
    ADD COLUMN material_updated_at timestamptz;

CREATE TABLE labtrack.presentation_file (
    presentation_id uuid NOT NULL REFERENCES labtrack.presentation(id) ON DELETE CASCADE,
    file_id uuid NOT NULL REFERENCES labtrack.file(id),
    purpose text NOT NULL CHECK (purpose IN ('slides', 'media')),
    attached_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (presentation_id, file_id, purpose)
);

CREATE INDEX presentation_file_lookup ON labtrack.presentation_file(presentation_id, purpose, attached_at);

CREATE TABLE labtrack.meeting_file (
    meeting_id uuid NOT NULL REFERENCES labtrack.meeting(id) ON DELETE CASCADE,
    file_id uuid NOT NULL REFERENCES labtrack.file(id),
    purpose text NOT NULL CHECK (purpose IN ('media')),
    attached_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (meeting_id, file_id, purpose)
);

CREATE TABLE labtrack.presentation_qa (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    presentation_id uuid NOT NULL REFERENCES labtrack.presentation(id) ON DELETE CASCADE,
    question text NOT NULL CHECK (btrim(question) <> ''),
    answer text,
    created_by uuid NOT NULL REFERENCES labtrack.account(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_by uuid NOT NULL REFERENCES labtrack.account(id),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX presentation_qa_list ON labtrack.presentation_qa(presentation_id, created_at ASC, id ASC);
