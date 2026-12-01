ALTER TABLE labtrack.identity_session
    ADD COLUMN target_account_id uuid REFERENCES labtrack.account(id),
    ADD COLUMN switch_invalid boolean NOT NULL DEFAULT false,
    ADD CHECK (target_account_id IS DISTINCT FROM account_id),
    ADD CHECK (NOT switch_invalid OR target_account_id IS NOT NULL);

CREATE INDEX identity_session_switch_target ON labtrack.identity_session(target_account_id)
    WHERE target_account_id IS NOT NULL;

CREATE TABLE labtrack.password_reset (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    account_id uuid NOT NULL UNIQUE REFERENCES labtrack.account(id),
    expires_at timestamptz NOT NULL
);

-- A later restoration of privileges must not revive a switch invalidated earlier.
CREATE FUNCTION labtrack.invalidate_switch_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.role = 'admin' THEN
            UPDATE labtrack.identity_session SET switch_invalid=true
                WHERE account_id=OLD.account_id AND target_account_id IS NOT NULL;
        END IF;
    ELSIF NEW.role = 'admin' THEN
        UPDATE labtrack.identity_session SET switch_invalid=true WHERE target_account_id=NEW.account_id;
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER switch_admin_role AFTER INSERT OR DELETE ON labtrack.account_role
    FOR EACH ROW EXECUTE FUNCTION labtrack.invalidate_switch_role();

CREATE FUNCTION labtrack.invalidate_departing_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE labtrack.identity_session SET switch_invalid=true
        WHERE account_id=(SELECT id FROM labtrack.account WHERE person_id=NEW.id)
        AND target_account_id IS NOT NULL;
    RETURN NULL;
END $$;
CREATE TRIGGER switch_admin_departed AFTER UPDATE ON labtrack.person
    FOR EACH ROW WHEN (OLD.in_group AND NOT NEW.in_group)
    EXECUTE FUNCTION labtrack.invalidate_departing_admin();
