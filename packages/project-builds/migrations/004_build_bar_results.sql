-- Agent projection, hidden until its exact package receipt is independently verified.
CREATE TABLE stt_build_bar_results (
  project_id uuid NOT NULL,
  job_id uuid NOT NULL,
  lease_epoch bigint NOT NULL CHECK (lease_epoch > 0),
  receipt_digest text NOT NULL CHECK (receipt_digest ~ '^sha256:[a-f0-9]{64}$'),
  changed jsonb NOT NULL CHECK (jsonb_typeof(changed) = 'array' AND jsonb_array_length(changed) <= 1000),
  skipped jsonb NOT NULL CHECK (jsonb_typeof(skipped) = 'array' AND jsonb_array_length(skipped) <= 1000),
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, job_id),
  FOREIGN KEY (project_id, job_id) REFERENCES stt_build_submissions(project_id, id)
);
CREATE TRIGGER tr_stt_build_bar_results_immutable
  BEFORE UPDATE OR DELETE ON stt_build_bar_results
  FOR EACH ROW EXECUTE FUNCTION stt_build_record_immutable();
