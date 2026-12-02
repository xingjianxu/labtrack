ALTER TABLE labtrack.account
    ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT account_initial_password_configured CHECK (
        NOT must_change_password OR password_hash IS NOT NULL
    );
