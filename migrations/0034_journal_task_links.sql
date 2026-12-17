CREATE TABLE labtrack.journal_task_link (
    journal_id uuid NOT NULL REFERENCES labtrack.journal(id),
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    PRIMARY KEY (journal_id, task_id)
);

CREATE INDEX journal_task_link_by_task ON labtrack.journal_task_link (task_id, journal_id);

ALTER TABLE labtrack.journal_version
    ADD COLUMN task_ids uuid[] NOT NULL DEFAULT '{}';
