CREATE TABLE labtrack.person (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (btrim(name) <> ''),
    kind text NOT NULL CHECK (kind IN ('student', 'advisor', 'staff', 'external')),
    in_group boolean NOT NULL,
    advisor_id uuid REFERENCES labtrack.person(id),
    direction_id uuid,
    degree text CHECK (degree IN ('bachelor', 'master', 'phd')),
    enrollment_month text CHECK (enrollment_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    student_number text,
    phone text,
    home_address text,
    profile_complete boolean GENERATED ALWAYS AS (
        kind <> 'student' OR (student_number IS NOT NULL AND degree IS NOT NULL
        AND enrollment_month IS NOT NULL AND phone IS NOT NULL AND home_address IS NOT NULL)
    ) STORED,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    CHECK (kind <> 'external' OR NOT in_group)
);

CREATE TABLE labtrack.account (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    person_id uuid NOT NULL UNIQUE REFERENCES labtrack.person(id),
    login_email text CONSTRAINT identity_email_unique UNIQUE NOT NULL
        CHECK (login_email = lower(btrim(login_email))),
    password_hash text,
    enabled boolean NOT NULL DEFAULT true,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE labtrack.account_role (
    account_id uuid NOT NULL REFERENCES labtrack.account(id),
    role text NOT NULL CHECK (role IN ('admin', 'secretary')),
    PRIMARY KEY (account_id, role)
);

CREATE TABLE labtrack.password_setup (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    account_id uuid NOT NULL UNIQUE REFERENCES labtrack.account(id),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);

CREATE TABLE labtrack.identity_session (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    account_id uuid NOT NULL REFERENCES labtrack.account(id),
    expires_at timestamptz NOT NULL
);

CREATE INDEX identity_session_account ON labtrack.identity_session(account_id);

CREATE TABLE labtrack.audit_event (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    real_account_id uuid REFERENCES labtrack.account(id),
    effective_account_id uuid REFERENCES labtrack.account(id),
    action text NOT NULL,
    target_id uuid,
    result text NOT NULL CHECK (result IN ('success', 'denied')),
    details jsonb NOT NULL DEFAULT '{}'
);
