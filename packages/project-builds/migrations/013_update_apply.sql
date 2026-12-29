ALTER TABLE stt_build_submissions DROP CONSTRAINT stt_build_submissions_check;
ALTER TABLE stt_build_submissions ADD COLUMN update_request jsonb;
ALTER TABLE stt_build_submissions ADD CONSTRAINT stt_build_submissions_job_kind_check CHECK (
  (job_kind = 'build' OR (job_kind IN ('update_plan', 'update_apply') AND build_class = 'preview' AND mode = 'studio'))
  AND ((job_kind = 'update_apply') = (update_request IS NOT NULL)));

ALTER TABLE stt_build_dispatches DROP CONSTRAINT stt_build_dispatches_status_check;
ALTER TABLE stt_build_dispatches ADD CONSTRAINT stt_build_dispatches_status_check CHECK (
  status IN ('blocked','queued','leased','running','needs_action',
    'stale_snapshot','waiting_reconcile','ready_to_import','import_confirmed',
    'verified_package','verified_native','refused','failed','cancelled','plan_ready','update_finished'));

ALTER TABLE stt_build_events DROP CONSTRAINT stt_build_events_status_check;
ALTER TABLE stt_build_events ADD CONSTRAINT stt_build_events_status_check CHECK (
  status IN ('accepted','blocked','queued','leased','running','needs_action',
    'stale_snapshot','waiting_reconcile','ready_to_import','import_confirmed',
    'verified_package','verified_native','refused','failed','cancelled','plan_ready','update_finished'));
