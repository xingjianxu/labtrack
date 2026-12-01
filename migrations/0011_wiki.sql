CREATE TABLE labtrack.wiki_page (
    id uuid PRIMARY KEY,
    parent_id uuid REFERENCES labtrack.wiki_page,
    position integer NOT NULL CHECK (position >= 0),
    revision bigint NOT NULL DEFAULT 1,
    archived boolean NOT NULL DEFAULT false,
    deleted boolean NOT NULL DEFAULT false,
    draft uuid NOT NULL,
    published uuid
);
CREATE INDEX wiki_siblings ON labtrack.wiki_page(parent_id, position) WHERE NOT deleted;

CREATE TABLE labtrack.wiki_version (
    id uuid PRIMARY KEY,
    page_id uuid NOT NULL REFERENCES labtrack.wiki_page,
    title text NOT NULL,
    blocks jsonb NOT NULL,
    body_text text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (page_id, id)
);
ALTER TABLE labtrack.wiki_page
    ADD FOREIGN KEY (id,draft) REFERENCES labtrack.wiki_version(page_id,id) DEFERRABLE INITIALLY DEFERRED,
    ADD FOREIGN KEY (id,published) REFERENCES labtrack.wiki_version(page_id,id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE labtrack.wiki_resource (
    page_id uuid NOT NULL REFERENCES labtrack.wiki_page,
    file_id uuid NOT NULL REFERENCES labtrack.file,
    available boolean NOT NULL DEFAULT true,
    PRIMARY KEY(page_id,file_id)
);
CREATE TABLE labtrack.wiki_version_file (
    page_id uuid NOT NULL,
    version_id uuid NOT NULL,
    file_id uuid NOT NULL,
    PRIMARY KEY(version_id,file_id),
    FOREIGN KEY(page_id,file_id) REFERENCES labtrack.wiki_resource,
    FOREIGN KEY(page_id,version_id) REFERENCES labtrack.wiki_version(page_id,id)
);

CREATE VIEW labtrack.wiki_file_metadata AS
SELECT r.*, jsonb_build_object('id', f.id, 'owner', jsonb_build_object(
    'domain', f.domain, 'id', f.owner_id, 'purpose', f.purpose),
    'filename', f.filename, 'mediaType', f.media_type, 'byteLength', f.byte_length,
    'sha256', f.sha256, 'uploaderId', f.uploader_id) AS metadata
FROM labtrack.wiki_resource r JOIN labtrack.file f ON f.id=r.file_id;
