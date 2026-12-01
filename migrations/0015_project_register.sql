CREATE TABLE labtrack.project (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
    leader_id uuid NOT NULL REFERENCES labtrack.person(id),
    funding_source text CHECK (char_length(funding_source) BETWEEN 1 AND 200),
    funding_number text CHECK (char_length(funding_number) BETWEEN 1 AND 200),
    start_month text CHECK (start_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    end_month text CHECK (end_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    CHECK (start_month <= end_month),
    UNIQUE (id, leader_id)
);

CREATE INDEX project_leader ON labtrack.project(leader_id, start_month);

CREATE TABLE labtrack.project_member (
    project_id uuid NOT NULL,
    leader_id uuid NOT NULL,
    person_id uuid NOT NULL REFERENCES labtrack.person(id),
    position bigint NOT NULL CHECK (position > 0),
    PRIMARY KEY (project_id, person_id),
    UNIQUE (project_id, position),
    CHECK (person_id <> leader_id),
    FOREIGN KEY (project_id, leader_id)
        REFERENCES labtrack.project(id, leader_id) ON DELETE CASCADE
);

CREATE INDEX project_member_person ON labtrack.project_member(person_id, project_id);

ALTER TABLE labtrack.file ADD CONSTRAINT file_owner_reference
    UNIQUE (id, domain, owner_id, purpose);

CREATE TABLE labtrack.project_material (
    project_id uuid NOT NULL REFERENCES labtrack.project(id) ON DELETE CASCADE,
    domain text GENERATED ALWAYS AS ('project'::text) STORED,
    purpose text NOT NULL CHECK (purpose IN ('approval_notice', 'completion_certificate', 'task_statement', 'contract')),
    file_id uuid NOT NULL UNIQUE,
    PRIMARY KEY (project_id, purpose),
    FOREIGN KEY (file_id, domain, project_id, purpose)
        REFERENCES labtrack.file(id, domain, owner_id, purpose)
);
