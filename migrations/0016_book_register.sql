CREATE TABLE labtrack.book (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('book', 'textbook')),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
    publisher text NOT NULL CHECK (char_length(publisher) BETWEEN 1 AND 200),
    publication_month text CHECK (publication_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE UNIQUE INDEX book_publication_key
    ON labtrack.book (lower(title), lower(publisher), publication_month) NULLS NOT DISTINCT;

CREATE TABLE labtrack.book_author (
    book_id uuid NOT NULL REFERENCES labtrack.book(id) ON DELETE CASCADE,
    person_id uuid NOT NULL REFERENCES labtrack.person(id),
    position bigint NOT NULL CHECK (position > 0),
    PRIMARY KEY (book_id, person_id),
    UNIQUE (book_id, position)
);

CREATE INDEX book_author_person ON labtrack.book_author(person_id, book_id);

CREATE TABLE labtrack.book_material (
    book_id uuid NOT NULL REFERENCES labtrack.book(id) ON DELETE CASCADE,
    domain text GENERATED ALWAYS AS ('book'::text) STORED,
    purpose text NOT NULL CHECK (purpose IN ('cover', 'back_cover', 'copyright_page', 'contents', 'first_page')),
    file_id uuid NOT NULL UNIQUE,
    PRIMARY KEY (book_id, purpose),
    FOREIGN KEY (file_id, domain, book_id, purpose)
        REFERENCES labtrack.file(id, domain, owner_id, purpose)
);
