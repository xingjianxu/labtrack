-- The previous server can still be serving during migration. Drain its transactions
-- on identity::AUTH_LOCK before taking table locks or scrubbing derived copies.
-- Each scrub must see commits that arrive while the lock waits.
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SELECT pg_advisory_xact_lock(21484866324747336);

UPDATE labtrack.weekly_report_revision
SET snapshot = snapshot #- '{aggregate,requests}'
WHERE snapshot #> '{aggregate,requests}' IS NOT NULL;

ALTER TABLE labtrack.meeting_decision DROP COLUMN guidance_id;

DELETE FROM labtrack.notification WHERE source_kind = 'guidance';

UPDATE labtrack.audit_event
SET target_id = NULL,
    details = details - ARRAY['replyId', 'state', 'version']
WHERE action IN ('guidance.create', 'guidance.reply', 'guidance.update');

UPDATE labtrack.audit_event
SET details = details - 'postId'
WHERE action = 'task.discussion.post';

DROP TABLE labtrack.task_discussion_preview;
DROP TABLE labtrack.task_discussion_post;
DROP TABLE labtrack.guidance_reply;
DROP TABLE labtrack.guidance_history;
DROP TABLE labtrack.guidance;
