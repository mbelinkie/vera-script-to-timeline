-- Record which immutable source a build froze. Requires project history (003).
-- Rows written before this migration keep NULL: their source was never
-- recorded, so it is not guessed here. They stay readable, and the service
-- refuses to claim or resume such a Release.
ALTER TABLE stt_build_submissions
  ADD COLUMN source_kind text,
  ADD COLUMN checkpoint_id uuid,
  ADD CONSTRAINT stt_build_source_kind CHECK (
    (source_kind IS NULL AND checkpoint_id IS NULL) OR
    (source_kind IS NOT NULL AND source_kind = 'saved_head' AND
      build_class = 'preview' AND checkpoint_id IS NULL) OR
    (source_kind IS NOT NULL AND source_kind = 'approved_checkpoint' AND
      build_class = 'release' AND checkpoint_id IS NOT NULL)),
  -- The frozen revision and digest are the checkpoint's own, in this project.
  ADD CONSTRAINT stt_build_checkpoint_source FOREIGN KEY
    (project_id, checkpoint_id, expected_revision, document_digest)
    REFERENCES stt_document_checkpoints(project_id, checkpoint_id, source_revision, source_digest),
  -- Approvals are append-only, so a stored reference stays provable.
  ADD CONSTRAINT stt_build_checkpoint_approval FOREIGN KEY (project_id, checkpoint_id)
    REFERENCES stt_checkpoint_approvals(project_id, checkpoint_id);
