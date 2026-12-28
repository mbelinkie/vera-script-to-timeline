-- Server-issued evidence for row commands whose result is submitted through Yjs.
CREATE TABLE stt_stash_word_placements (
  project_id uuid NOT NULL REFERENCES stt_projects(id),
  first_token_id uuid NOT NULL,
  placement_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, first_token_id)
);
