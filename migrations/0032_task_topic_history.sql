ALTER TABLE labtrack.task ADD COLUMN topic_id uuid REFERENCES labtrack.research_topic(id);
CREATE INDEX task_topic_updated ON labtrack.task (topic_id, updated_at DESC, id) WHERE topic_id IS NOT NULL;

ALTER TABLE labtrack.task_event ADD COLUMN topic_id uuid REFERENCES labtrack.research_topic(id);

CREATE TABLE labtrack.task_topic_period (
    task_id uuid NOT NULL REFERENCES labtrack.task(id),
    topic_id uuid NOT NULL REFERENCES labtrack.research_topic(id),
    started_at timestamptz NOT NULL,
    ended_at timestamptz CHECK (ended_at > started_at),
    started_by uuid NOT NULL REFERENCES labtrack.person(id),
    ended_by uuid REFERENCES labtrack.person(id),
    PRIMARY KEY (task_id, started_at),
    CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX task_topic_open_period ON labtrack.task_topic_period (task_id) WHERE ended_at IS NULL;
