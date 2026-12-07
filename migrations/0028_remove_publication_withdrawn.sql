ALTER TABLE labtrack.publication
    DROP COLUMN withdrawn_from,
    DROP CONSTRAINT publication_status_check;

UPDATE labtrack.publication
SET status = 'draft', version = version + 1
WHERE status = 'withdrawn';

ALTER TABLE labtrack.publication
    ADD CONSTRAINT publication_status_check CHECK (status IN ('draft', 'accepted', 'published')),
    ADD CONSTRAINT publication_published_month_check CHECK (status <> 'published' OR publication_month IS NOT NULL);
