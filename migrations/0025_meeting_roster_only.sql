ALTER TABLE labtrack.meeting_attendee DROP COLUMN attended;

ALTER TABLE labtrack.presentation ALTER COLUMN created_by DROP NOT NULL;

ALTER TABLE labtrack.presentation_qa
    ALTER COLUMN created_by DROP NOT NULL,
    ALTER COLUMN updated_by DROP NOT NULL,
    ALTER COLUMN created_at DROP NOT NULL,
    ALTER COLUMN updated_at DROP NOT NULL;
