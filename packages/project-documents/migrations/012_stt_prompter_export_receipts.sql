-- Existing snapshots remain valid. New exports carry the author's retry receipt.
ALTER TABLE stt_prompter_exports
  ADD COLUMN created_by uuid REFERENCES vera_identity_actors(id),
  ADD COLUMN creation_id uuid,
  ADD COLUMN export_result jsonb,
  ADD CONSTRAINT stt_prompter_export_receipt_complete
    CHECK (num_nonnulls(created_by, creation_id, export_result) IN (0, 3)),
  ADD CONSTRAINT stt_prompter_export_creation_unique UNIQUE (project_id, created_by, creation_id);
