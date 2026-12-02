CREATE TABLE labtrack.degree_subtype (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    degree text NOT NULL CHECK (degree IN ('bachelor', 'master', 'phd')),
    sort_order integer NOT NULL CHECK (sort_order >= 0),
    study_years integer NOT NULL CHECK (study_years > 0),
    created_at timestamptz,
    updated_at timestamptz
);

CREATE TABLE labtrack.funding_program (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (btrim(name) <> ''),
    name_en text,
    funder text,
    created_at timestamptz,
    updated_at timestamptz
);

CREATE TABLE labtrack.funding_category (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    funding_program_id uuid NOT NULL REFERENCES labtrack.funding_program(id),
    code text NOT NULL UNIQUE CHECK (btrim(code) <> ''),
    name text,
    name_en text,
    for_students boolean NOT NULL,
    educational boolean NOT NULL,
    default_project_kind text NOT NULL CHECK (default_project_kind IN ('vertical', 'horizontal')),
    sort_order integer NOT NULL CHECK (sort_order >= 0),
    created_at timestamptz,
    updated_at timestamptz
);

ALTER TABLE labtrack.person
    ADD COLUMN name_en text,
    ADD COLUMN legacy_code text UNIQUE,
    ADD COLUMN title text,
    ADD COLUMN gender text CHECK (gender IN ('male', 'female')),
    ADD COLUMN contact_email text,
    ADD COLUMN member_affiliation text,
    ADD COLUMN affiliation_en text,
    ADD COLUMN home_province text,
    ADD COLUMN home_city text,
    ADD COLUMN home_county text,
    ADD COLUMN degree_subtype_id uuid REFERENCES labtrack.degree_subtype(id),
    ADD COLUMN external_kind text CHECK (
        external_kind IS NULL OR (kind = 'external' AND external_kind IN ('student', 'advisor'))
    ),
    ADD COLUMN external_advisor_id uuid REFERENCES labtrack.person(id)
        CHECK (external_advisor_id IS NULL OR (kind = 'external' AND id <> external_advisor_id)),
    ADD COLUMN external_active boolean CHECK (external_active IS NULL OR kind = 'external'),
    ADD COLUMN display_order integer,
    ADD COLUMN joined_at timestamptz,
    ADD COLUMN left_at timestamptz,
    ADD COLUMN enrolled_at timestamptz,
    ADD COLUMN expected_graduation_at timestamptz,
    ADD COLUMN graduated_at timestamptz,
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz,
    ADD COLUMN portrait_file_id uuid,
    ADD COLUMN portrait_updated_at timestamptz,
    ADD COLUMN portrait_domain text GENERATED ALWAYS AS ('person'::text) STORED,
    ADD COLUMN portrait_purpose text GENERATED ALWAYS AS ('portrait'::text) STORED,
    ADD CONSTRAINT person_portrait_owner_fkey
        FOREIGN KEY (portrait_file_id, portrait_domain, id, portrait_purpose)
        REFERENCES labtrack.file(id, domain, owner_id, purpose)
        DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE labtrack.direction
    ADD COLUMN description text,
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz;

ALTER TABLE labtrack.project
    ADD COLUMN legacy_code text UNIQUE,
    ADD COLUMN funding_category_id uuid REFERENCES labtrack.funding_category(id),
    ADD COLUMN kind text CHECK (kind IN ('vertical', 'horizontal')),
    ADD COLUMN status text CHECK (status IN ('in_progress', 'submitting', 'completed', 'delayed')),
    ADD COLUMN funding_amount_in_ten_thousands numeric(12, 2),
    ADD COLUMN started_at timestamptz,
    ADD COLUMN ended_at timestamptz,
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz;

ALTER TABLE labtrack.book
    ADD COLUMN isbn text,
    ADD COLUMN pages integer CHECK (pages > 0),
    ADD COLUMN word_count integer CHECK (word_count >= 0),
    ADD COLUMN published_at timestamptz,
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz;

ALTER TABLE labtrack.venue
    ADD COLUMN abbreviation text,
    ADD COLUMN issn text,
    ADD COLUMN cn text,
    ADD COLUMN publisher text,
    ADD COLUMN conference_level text CHECK (
        conference_level IS NULL OR
        (kind = 'conference' AND conference_level IN ('ccf_a', 'ccf_b', 'ccf_c', 'other'))
    ),
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz;

CREATE TABLE labtrack.journal_level (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    journal_id uuid NOT NULL,
    journal_kind text GENERATED ALWAYS AS ('journal'::text) STORED,
    level text NOT NULL CHECK (level IN (
        'CCF_A', 'CCF_B', 'CCF_C', 'SCI_I', 'SCI_II', 'SCI_III', 'SCI_IV',
        'CSCD_CORE', 'CSCD_EXTEND', 'CORE', 'EI', 'OTHER'
    )),
    created_at timestamptz,
    UNIQUE (journal_id, level),
    FOREIGN KEY (journal_id, journal_kind) REFERENCES labtrack.venue(id, kind) ON DELETE CASCADE
);

ALTER TABLE labtrack.conference_edition
    ADD COLUMN host_city text,
    ADD COLUMN session_number integer CHECK (session_number > 0),
    ADD COLUMN country text,
    ADD COLUMN publisher text,
    ADD COLUMN isbn text,
    ADD COLUMN issn text,
    ADD COLUMN started_at timestamptz,
    ADD COLUMN ended_at timestamptz,
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz;

ALTER TABLE labtrack.publication
    ADD COLUMN doi text,
    ADD COLUMN volume text,
    ADD COLUMN issue text,
    ADD COLUMN pages text,
    ADD COLUMN language text,
    ADD COLUMN published_at timestamptz,
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz;

ALTER TABLE labtrack.meeting
    ADD COLUMN held_at timestamptz,
    ADD COLUMN location text;

ALTER TABLE labtrack.wiki_page
    ADD COLUMN is_homepage boolean NOT NULL DEFAULT false,
    ADD COLUMN created_by_person_id uuid REFERENCES labtrack.person(id),
    ADD COLUMN updated_by_person_id uuid REFERENCES labtrack.person(id),
    ADD COLUMN created_at timestamptz,
    ADD COLUMN updated_at timestamptz;

CREATE UNIQUE INDEX wiki_one_homepage
    ON labtrack.wiki_page (is_homepage) WHERE is_homepage AND NOT deleted;

ALTER TABLE labtrack.wiki_version
    ADD COLUMN version_number integer CHECK (version_number > 0),
    ADD COLUMN legacy_status text CHECK (legacy_status IN ('draft', 'published', 'archived')),
    ADD COLUMN created_by_person_id uuid REFERENCES labtrack.person(id),
    ADD CONSTRAINT wiki_version_number_unique UNIQUE (page_id, version_number);
