CREATE TABLE labtrack.venue (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('journal', 'conference')),
    name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 200),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    UNIQUE (id, kind)
);

CREATE UNIQUE INDEX venue_unique_name ON labtrack.venue (kind, lower(name));

CREATE TABLE labtrack.conference_edition (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conference_id uuid NOT NULL,
    conference_kind text GENERATED ALWAYS AS ('conference'::text) STORED,
    name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 200),
    year integer NOT NULL CHECK (year BETWEEN 1 AND 9999),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    FOREIGN KEY (conference_id, conference_kind) REFERENCES labtrack.venue (id, kind) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX conference_edition_unique_name
    ON labtrack.conference_edition (conference_id, year, lower(name));
