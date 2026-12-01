CREATE TABLE labtrack.backup_archive (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('manual','scheduled','pre_restore')),
    snapshot_at timestamptz NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes > 0),
    removed boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX one_instance_job ON labtrack.job ((true))
    WHERE kind IN ('backup','restore') AND status IN ('queued','running');
