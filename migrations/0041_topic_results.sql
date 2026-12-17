CREATE TABLE labtrack.topic_result (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id uuid NOT NULL REFERENCES labtrack.research_topic(id) ON DELETE CASCADE,
    publication_id uuid REFERENCES labtrack.publication(id) ON DELETE CASCADE,
    project_id uuid REFERENCES labtrack.project(id) ON DELETE CASCADE,
    CHECK (num_nonnulls(publication_id, project_id) = 1),
    UNIQUE (topic_id, publication_id),
    UNIQUE (topic_id, project_id)
);

CREATE INDEX topic_result_publication ON labtrack.topic_result(publication_id)
    WHERE publication_id IS NOT NULL;
CREATE INDEX topic_result_project ON labtrack.topic_result(project_id)
    WHERE project_id IS NOT NULL;
