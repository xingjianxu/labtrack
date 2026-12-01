-- in_group remains the authority, including for older departures without a recorded detail.
CREATE TABLE labtrack.member_departure (
    person_id uuid NOT NULL REFERENCES labtrack.person(id) ON DELETE CASCADE,
    person_version bigint NOT NULL CHECK (person_version > 0),
    kind text NOT NULL CHECK (kind IN ('departed', 'graduated')),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    note text CHECK (btrim(note) <> ''),
    PRIMARY KEY (person_id, person_version)
);
