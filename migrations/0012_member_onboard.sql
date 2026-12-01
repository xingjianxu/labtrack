ALTER TABLE labtrack.password_setup ADD COLUMN revoked_at timestamptz;

CREATE TABLE labtrack.invitation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    person_id uuid NOT NULL REFERENCES labtrack.person(id) ON DELETE CASCADE,
    email text NOT NULL CHECK (email = lower(btrim(email))),
    token_hash bytea UNIQUE NOT NULL CHECK (octet_length(token_hash) = 32),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    revoked_at timestamptz,
    CHECK (consumed_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX invitation_person ON labtrack.invitation(person_id);

CREATE VIEW labtrack.invitation_status AS
SELECT i.id, i.person_id, i.email, i.expires_at,
    CASE WHEN i.consumed_at IS NOT NULL THEN 'consumed'
         WHEN i.revoked_at IS NOT NULL THEN 'revoked'
         WHEN i.expires_at <= clock_timestamp() THEN 'expired'
         WHEN NOT p.in_group OR p.kind='external' OR EXISTS (
             SELECT FROM labtrack.account a WHERE a.person_id=p.id OR a.login_email=i.email
         ) THEN 'unavailable'
         ELSE 'active' END AS status
FROM labtrack.invitation i JOIN labtrack.person p ON p.id=i.person_id;
