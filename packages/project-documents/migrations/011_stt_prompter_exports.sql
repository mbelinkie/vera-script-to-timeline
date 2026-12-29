-- Each Create freezes the spoken ranges in an immutable saved revision.
CREATE TABLE stt_prompter_exports (
  project_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  script_revision bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  snapshot jsonb NOT NULL,
  PRIMARY KEY (project_id, sequence),
  FOREIGN KEY (project_id, script_revision) REFERENCES stt_document_revisions(project_id, revision)
);

CREATE TRIGGER tr_stt_prompter_export_immutable
  BEFORE UPDATE OR DELETE ON stt_prompter_exports
  FOR EACH ROW EXECUTE FUNCTION stt_revision_immutable();
