ALTER TABLE labtrack.task
    ADD COLUMN disposition_state text NOT NULL DEFAULT 'active'
        CHECK (disposition_state IN ('active', 'paused', 'stopped', 'merged', 'planned')),
    ADD COLUMN disposition_review_on date,
    ADD COLUMN disposition_target_id uuid REFERENCES labtrack.task(id),
    ADD COLUMN disposition_item_id uuid UNIQUE REFERENCES labtrack.weekly_item(id),
    ADD COLUMN disposition_request_version bigint CHECK (disposition_request_version > 0),
    ADD CHECK ((disposition_state = 'paused') = (disposition_review_on IS NOT NULL)),
    ADD CHECK ((disposition_state = 'merged') = (disposition_target_id IS NOT NULL)),
    ADD CHECK ((disposition_state = 'planned') = (disposition_item_id IS NOT NULL)),
    ADD CHECK ((disposition_state = 'planned') = (disposition_request_version IS NOT NULL)),
    ADD CHECK (disposition_target_id <> id),
    ADD CHECK (disposition_state = 'active' OR status <> 'completed');

CREATE INDEX task_disposition_merge_sources ON labtrack.task (disposition_target_id, updated_at DESC, id)
    WHERE disposition_target_id IS NOT NULL;

ALTER TABLE labtrack.task_event
    ADD COLUMN disposition jsonb,
    ADD CHECK ((kind = 'disposition_changed') = (disposition IS NOT NULL));
