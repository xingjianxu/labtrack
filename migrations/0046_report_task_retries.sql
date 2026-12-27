-- Legacy assignments have no command identity and remain distinct.
ALTER TABLE labtrack.weekly_report_task
    ADD COLUMN request_id uuid,
    ADD COLUMN request_hash bytea,
    ADD CONSTRAINT report_task_request_pair CHECK (
        (request_id IS NULL) = (request_hash IS NULL)
        AND (request_hash IS NULL OR octet_length(request_hash) = 32)
    );

CREATE UNIQUE INDEX report_task_request
    ON labtrack.weekly_report_task (report_id, version, advisor_id, request_id)
    WHERE request_id IS NOT NULL;
