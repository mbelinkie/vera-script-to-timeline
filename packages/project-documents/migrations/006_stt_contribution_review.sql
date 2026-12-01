-- Personal state only: never update shared document, comment or build heads.
CREATE TABLE stt_contribution_review (
  project_id uuid NOT NULL REFERENCES stt_projects(id),
  actor_id uuid NOT NULL REFERENCES vera_identity_actors(id),
  reviewed_live bigint CHECK (reviewed_live >= 0),
  reviewed_document bigint NOT NULL CHECK (reviewed_document >= 0),
  reviewed_comment bigint CHECK (reviewed_comment >= 0),
  visit_live bigint CHECK (visit_live >= 0),
  visit_document bigint NOT NULL CHECK (visit_document >= 0),
  visit_comment bigint CHECK (visit_comment >= 0),
  PRIMARY KEY (project_id, actor_id)
);

CREATE TABLE stt_contribution_review_requests (
  project_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  token_digest text NOT NULL CHECK (token_digest ~ '^sha256:[a-f0-9]{64}$'),
  PRIMARY KEY (project_id, actor_id, client_mutation_id),
  FOREIGN KEY (project_id, actor_id) REFERENCES stt_contribution_review(project_id, actor_id)
);
