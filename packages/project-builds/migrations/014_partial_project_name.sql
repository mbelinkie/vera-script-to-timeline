ALTER TABLE stt_build_dispatches ADD COLUMN partial_project_name text;
ALTER TABLE stt_build_dispatches ADD CONSTRAINT stt_partial_project_name_matches_job CHECK (
  partial_project_name IS NULL OR (
    reason_code IS NOT DISTINCT FROM 'stopped_partway'
    AND partial_project_name ~ '^VERA Delivery [0-9a-f-]{36} [0-9a-f]{12}$'
    AND substring(partial_project_name FROM 15 FOR 36) = job_id::text
  )
);
