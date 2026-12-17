CREATE TABLE labtrack.research_topic (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES labtrack.person(id),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
    goal text CHECK (length(goal) <= 4000),
    expected text CHECK (length(expected) <= 4000),
    due_date date,
    state text NOT NULL CHECK (state IN ('proposed','revision','active','paused','completed','terminated','rejected')),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    UNIQUE (id, owner_id)
);
CREATE INDEX research_topic_owner ON labtrack.research_topic(owner_id);

CREATE TABLE labtrack.research_topic_period (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id uuid NOT NULL REFERENCES labtrack.research_topic(id),
    state text NOT NULL CHECK (state IN ('proposed','revision','active','paused','completed','terminated','rejected')),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ended_at timestamptz CHECK (ended_at >= started_at),
    actor_id uuid REFERENCES labtrack.person(id),
    note text CHECK (length(note) <= 1000)
);
CREATE UNIQUE INDEX research_topic_open_period ON labtrack.research_topic_period(topic_id) WHERE ended_at IS NULL;
CREATE INDEX research_topic_period_history ON labtrack.research_topic_period(topic_id, started_at, id);

CREATE TABLE labtrack.research_topic_main (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id uuid NOT NULL REFERENCES labtrack.thesis_record(student_id),
    topic_id uuid NOT NULL,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ended_at timestamptz CHECK (ended_at >= started_at),
    FOREIGN KEY (topic_id, student_id) REFERENCES labtrack.research_topic(id, owner_id)
);
CREATE UNIQUE INDEX research_topic_current_main ON labtrack.research_topic_main(student_id) WHERE ended_at IS NULL;
CREATE INDEX research_topic_main_history ON labtrack.research_topic_main(topic_id, started_at);

WITH migrated AS (
    INSERT INTO labtrack.research_topic(owner_id, title, state)
    SELECT student_id, current_title, 'active'
    FROM labtrack.thesis_record
    WHERE current_title IS NOT NULL
    RETURNING id, owner_id
), periods AS (
    INSERT INTO labtrack.research_topic_period(topic_id, state)
    SELECT id, 'active' FROM migrated
    RETURNING topic_id, started_at
)
INSERT INTO labtrack.research_topic_main(student_id, topic_id, started_at)
SELECT m.owner_id, m.id, p.started_at
FROM migrated m JOIN periods p ON p.topic_id = m.id;
