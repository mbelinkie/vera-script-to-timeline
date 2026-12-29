ALTER TABLE stt_build_submissions ADD COLUMN job_kind text NOT NULL DEFAULT 'build'
  CHECK (job_kind = 'build' OR (job_kind = 'update_plan' AND build_class = 'preview' AND mode = 'studio'));

ALTER TABLE stt_build_dispatches DROP CONSTRAINT stt_build_dispatches_status_check;
ALTER TABLE stt_build_dispatches ADD CONSTRAINT stt_build_dispatches_status_check CHECK (
  status IN ('blocked','queued','leased','running','needs_action',
    'stale_snapshot','waiting_reconcile','ready_to_import','import_confirmed',
    'verified_package','verified_native','refused','failed','cancelled','plan_ready'));

ALTER TABLE stt_build_events DROP CONSTRAINT stt_build_events_status_check;
ALTER TABLE stt_build_events ADD CONSTRAINT stt_build_events_status_check CHECK (
  status IN ('accepted','blocked','queued','leased','running','needs_action',
    'stale_snapshot','waiting_reconcile','ready_to_import','import_confirmed',
    'verified_package','verified_native','refused','failed','cancelled','plan_ready'));

CREATE TABLE stt_update_plans (
  project_id uuid NOT NULL,
  job_id uuid PRIMARY KEY,
  result jsonb NOT NULL,
  FOREIGN KEY (project_id, job_id) REFERENCES stt_build_submissions(project_id, id)
);

CREATE TABLE stt_update_plan_observations (
  project_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  document_id uuid NOT NULL,
  baseline_id uuid,
  timeline_name text,
  timeline_digest text,
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, agent_id, document_id),
  FOREIGN KEY (project_id, agent_id) REFERENCES stt_project_build_agents(project_id, id)
);
