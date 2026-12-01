CREATE TABLE labtrack.direction (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE CHECK (name = btrim(name) AND name <> ''),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);

ALTER TABLE labtrack.person
    ADD COLUMN affiliation text CHECK (
        affiliation IS NULL OR (kind = 'external' AND btrim(affiliation) <> '')
    ),
    ADD CONSTRAINT person_direction_id_fkey FOREIGN KEY (direction_id) REFERENCES labtrack.direction(id),
    ADD CONSTRAINT person_student_organization CHECK (
        kind = 'student' OR (advisor_id IS NULL AND direction_id IS NULL AND degree IS NULL
        AND enrollment_month IS NULL AND student_number IS NULL)
    );

CREATE INDEX person_direction ON labtrack.person(direction_id) WHERE direction_id IS NOT NULL;
CREATE INDEX person_advisor ON labtrack.person(advisor_id) WHERE advisor_id IS NOT NULL;
