CREATE TABLE labtrack.publication (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','accepted','published','withdrawn')),
    withdrawn_from text CHECK (withdrawn_from IN ('accepted','published')),
    publication_month text CHECK (publication_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    journal_id uuid,
    journal_kind text GENERATED ALWAYS AS ('journal'::text) STORED,
    edition_id uuid REFERENCES labtrack.conference_edition(id) ON DELETE RESTRICT,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    FOREIGN KEY (journal_id, journal_kind) REFERENCES labtrack.venue(id,kind) ON DELETE RESTRICT,
    CHECK (num_nonnulls(journal_id, edition_id) <= 1),
    CHECK (status = 'draft' OR num_nonnulls(journal_id, edition_id) = 1),
    CHECK ((status = 'withdrawn') = (withdrawn_from IS NOT NULL)),
    CHECK (coalesce(withdrawn_from,status) <> 'published' OR publication_month IS NOT NULL)
);

CREATE TABLE labtrack.publication_author (
    publication_id uuid NOT NULL REFERENCES labtrack.publication(id) ON DELETE CASCADE,
    person_id uuid NOT NULL REFERENCES labtrack.person(id),
    position bigint NOT NULL CHECK (position > 0),
    corresponding boolean NOT NULL,
    PRIMARY KEY (publication_id, person_id),
    UNIQUE (publication_id, position)
);
CREATE INDEX publication_author_person ON labtrack.publication_author(person_id,publication_id);

CREATE TABLE labtrack.publication_project (
    publication_id uuid NOT NULL REFERENCES labtrack.publication(id) ON DELETE CASCADE,
    project_id uuid NOT NULL REFERENCES labtrack.project(id),
    PRIMARY KEY (publication_id,project_id)
);
CREATE INDEX publication_project_funding ON labtrack.publication_project(project_id,publication_id);

CREATE TABLE labtrack.publication_material (
    publication_id uuid NOT NULL REFERENCES labtrack.publication(id) ON DELETE CASCADE,
    domain text GENERATED ALWAYS AS ('publication'::text) STORED,
    purpose text NOT NULL CHECK (purpose IN ('full_text','front_cover','back_cover','copyright_page','contents')),
    file_id uuid NOT NULL UNIQUE,
    PRIMARY KEY (publication_id,purpose),
    FOREIGN KEY (file_id,domain,publication_id,purpose)
        REFERENCES labtrack.file(id,domain,owner_id,purpose)
);

CREATE VIEW labtrack.published_publication_author AS
SELECT p.id AS publication_id, p.title, p.publication_month, a.person_id, a.position, a.corresponding
FROM labtrack.publication p JOIN labtrack.publication_author a ON a.publication_id=p.id
WHERE p.status='published';
