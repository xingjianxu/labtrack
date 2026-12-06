ALTER TABLE labtrack.book
    DROP CONSTRAINT book_kind_check;

UPDATE labtrack.book
SET kind = 'monograph'
WHERE kind = 'book';

ALTER TABLE labtrack.book
    ADD CONSTRAINT book_kind_check
    CHECK (kind IN ('monograph', 'textbook'));
