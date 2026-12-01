CREATE TABLE labtrack.meeting (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    held_date date NOT NULL,
    title text NOT NULL CHECK (btrim(title) <> ''),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by uuid NOT NULL REFERENCES labtrack.account(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX meeting_held_date ON labtrack.meeting(held_date DESC, created_at DESC);

CREATE TABLE labtrack.meeting_attendee (
    meeting_id uuid NOT NULL REFERENCES labtrack.meeting(id) ON DELETE CASCADE,
    person_id uuid NOT NULL REFERENCES labtrack.person(id),
    attended boolean NOT NULL DEFAULT false,
    PRIMARY KEY (meeting_id, person_id)
);

CREATE TABLE labtrack.presentation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    meeting_id uuid NOT NULL REFERENCES labtrack.meeting(id) ON DELETE CASCADE,
    presenter_id uuid NOT NULL REFERENCES labtrack.person(id),
    kind text NOT NULL CHECK (kind IN ('work', 'literature')),
    position integer NOT NULL CHECK (position >= 1),
    score smallint NOT NULL DEFAULT 3 CHECK (score BETWEEN 1 AND 5),
    score_updated_by uuid REFERENCES labtrack.account(id),
    score_updated_at timestamptz,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by uuid NOT NULL REFERENCES labtrack.account(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (meeting_id, presenter_id),
    CONSTRAINT presentation_meeting_position_unique UNIQUE (meeting_id, position) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX presentation_presenter ON labtrack.presentation(presenter_id);
