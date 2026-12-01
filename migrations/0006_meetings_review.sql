ALTER TABLE labtrack.presentation
    ADD COLUMN score_version bigint NOT NULL DEFAULT 1 CHECK (score_version > 0);

CREATE TABLE labtrack.advisor_note (
    presentation_id uuid NOT NULL REFERENCES labtrack.presentation(id) ON DELETE CASCADE,
    author_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    content text NOT NULL CHECK (btrim(content) <> ''),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (presentation_id, author_account_id)
);
