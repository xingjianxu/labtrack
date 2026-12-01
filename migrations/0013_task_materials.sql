ALTER TABLE labtrack.task_event
    ADD COLUMN material jsonb CHECK (material IS NULL OR jsonb_typeof(material) = 'object');

CREATE TABLE labtrack.task_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    author_id uuid NOT NULL REFERENCES labtrack.person(id),
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    blocks jsonb NOT NULL CHECK (jsonb_typeof(blocks) = 'array')
);

CREATE INDEX task_log_latest ON labtrack.task_log(task_id, created_at DESC, id);
CREATE INDEX task_log_author_activity ON labtrack.task_log(author_id, created_at, id);

CREATE TABLE labtrack.task_log_version (
    log_id uuid NOT NULL REFERENCES labtrack.task_log(id) ON DELETE CASCADE,
    version bigint NOT NULL CHECK (version > 0),
    saved_at timestamptz NOT NULL,
    blocks jsonb NOT NULL CHECK (jsonb_typeof(blocks) = 'array'),
    PRIMARY KEY (log_id, version)
);

CREATE TABLE labtrack.task_attachment (
    file_id uuid PRIMARY KEY REFERENCES labtrack.file(id),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    attached_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX task_attachment_latest ON labtrack.task_attachment(task_id, attached_at DESC, file_id);

-- Current blocks outlive deletion of their matching historical snapshot.
CREATE TABLE labtrack.task_log_file (
    log_id uuid NOT NULL REFERENCES labtrack.task_log(id) ON DELETE CASCADE,
    file_id uuid NOT NULL REFERENCES labtrack.file(id),
    PRIMARY KEY (log_id, file_id)
);

CREATE INDEX task_log_file_download ON labtrack.task_log_file(file_id);

CREATE TABLE labtrack.task_log_version_file (
    log_id uuid NOT NULL,
    version bigint NOT NULL,
    file_id uuid NOT NULL REFERENCES labtrack.file(id),
    PRIMARY KEY (log_id, version, file_id),
    FOREIGN KEY (log_id, version) REFERENCES labtrack.task_log_version(log_id, version) ON DELETE CASCADE
);

CREATE INDEX task_log_version_file_download ON labtrack.task_log_version_file(file_id);
