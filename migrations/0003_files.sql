CREATE TABLE labtrack.file_store (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    database_id uuid NOT NULL DEFAULT gen_random_uuid(),
    root_id uuid
);
INSERT INTO labtrack.file_store DEFAULT VALUES;

CREATE TABLE labtrack.file (
    id uuid PRIMARY KEY,
    storage_key uuid NOT NULL UNIQUE,
    domain text NOT NULL,
    owner_id uuid NOT NULL,
    purpose text NOT NULL,
    filename text NOT NULL,
    media_type text NOT NULL,
    byte_length bigint NOT NULL CHECK (byte_length > 0),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    uploader_id uuid NOT NULL REFERENCES labtrack.account(id)
);

-- Domain-owned reference tables have foreign keys to both their business record and this file.
CREATE INDEX file_owner ON labtrack.file(domain, owner_id, purpose);
