CREATE TABLE labtrack.topic_membership (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id uuid NOT NULL REFERENCES labtrack.research_topic(id),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    joined_by uuid NOT NULL REFERENCES labtrack.person(id),
    ended_at timestamptz CHECK (ended_at >= joined_at),
    ended_by uuid REFERENCES labtrack.person(id),
    CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);

CREATE UNIQUE INDEX topic_membership_current ON labtrack.topic_membership(topic_id, student_id)
    WHERE ended_at IS NULL;
CREATE INDEX topic_membership_history ON labtrack.topic_membership(topic_id);
CREATE INDEX topic_membership_student_current ON labtrack.topic_membership(student_id, topic_id)
    WHERE ended_at IS NULL;

CREATE TABLE labtrack.topic_membership_preview (
    topic_id uuid NOT NULL REFERENCES labtrack.research_topic(id),
    student_id uuid NOT NULL REFERENCES labtrack.person(id),
    real_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    effective_account_id uuid NOT NULL REFERENCES labtrack.account(id),
    action text NOT NULL CHECK (action IN ('add', 'remove')),
    token_hash bytea NOT NULL,
    fingerprint bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (topic_id, student_id, real_account_id, effective_account_id, action)
);
CREATE INDEX topic_membership_preview_expiry ON labtrack.topic_membership_preview(topic_id, expires_at);

CREATE FUNCTION labtrack.active_task_student(target_student uuid) RETURNS boolean
LANGUAGE sql STABLE STRICT
RETURN EXISTS (
    SELECT 1 FROM labtrack.person p JOIN labtrack.account a ON a.person_id = p.id
    WHERE p.id = target_student AND p.kind = 'student' AND p.in_group AND a.enabled
);

CREATE FUNCTION labtrack.topic_has_membership(target_topic uuid, target_student uuid) RETURNS boolean
LANGUAGE sql STABLE STRICT
RETURN EXISTS (
    SELECT 1 FROM labtrack.research_topic WHERE id = target_topic AND owner_id = target_student
    UNION ALL
    SELECT 1 FROM labtrack.topic_membership
    WHERE topic_id = target_topic AND student_id = target_student AND ended_at IS NULL
);

CREATE FUNCTION labtrack.topic_has_member(target_topic uuid, target_student uuid) RETURNS boolean
LANGUAGE sql STABLE
RETURN COALESCE(labtrack.topic_has_membership(target_topic, target_student)
                AND labtrack.active_task_student(target_student), FALSE);

CREATE FUNCTION labtrack.task_student_can_read(target_topic uuid, assigned_student uuid, current_student uuid)
RETURNS boolean LANGUAGE sql STABLE
RETURN CASE WHEN target_topic IS NULL THEN COALESCE(assigned_student = current_student, FALSE)
            ELSE labtrack.topic_has_member(target_topic, current_student)
       END;
