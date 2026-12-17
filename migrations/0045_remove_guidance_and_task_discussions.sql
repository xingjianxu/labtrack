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
