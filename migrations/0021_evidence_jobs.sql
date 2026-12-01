CREATE TABLE labtrack.evidence_preview (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_id uuid NOT NULL REFERENCES labtrack.account(id),
    subject_id uuid NOT NULL REFERENCES labtrack.person(id),
    selection jsonb NOT NULL,
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
    expires_at timestamptz NOT NULL
);
CREATE INDEX evidence_preview_expiry ON labtrack.evidence_preview(expires_at);

CREATE TABLE labtrack.job (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL,
    requester_id uuid REFERENCES labtrack.account(id),
    subject_id uuid REFERENCES labtrack.person(id),
    request_key uuid NOT NULL,
    input jsonb NOT NULL,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_token uuid,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    result_expires_at timestamptz,
    error jsonb,
    UNIQUE (kind, request_key),
    CHECK ((lease_token IS NOT NULL) = (status = 'running')),
    CHECK ((lease_until IS NOT NULL) = (status = 'running')),
    CHECK ((error IS NOT NULL) = (status = 'failed')),
    CHECK (result_expires_at IS NULL OR status = 'succeeded'),
    CHECK (kind <> 'evidence' OR (subject_id IS NOT NULL AND requester_id IS NOT NULL))
);
CREATE INDEX job_claim ON labtrack.job(kind, created_at) WHERE status IN ('queued', 'running');
