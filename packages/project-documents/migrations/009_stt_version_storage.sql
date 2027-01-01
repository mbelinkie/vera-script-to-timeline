-- A saved version may be stored as its difference from an earlier full copy (#2031).
-- Catalog changes only: no saved row is rewritten, and full copies keep this form.
ALTER TABLE stt_document_revisions
  ALTER COLUMN document_json DROP NOT NULL,
  -- A zstd frame whose dictionary is the UTF-8 text of base_revision.
  ADD COLUMN document_delta bytea,
  ADD COLUMN base_revision bigint,
  -- NULL never passes a comparison as false, so every presence is spelled out.
  ADD CONSTRAINT stt_document_revision_form CHECK (
    (document_json IS NOT NULL AND document_delta IS NULL AND base_revision IS NULL) OR
    (document_json IS NULL AND document_delta IS NOT NULL AND base_revision IS NOT NULL AND
      base_revision < revision)),
  ADD CONSTRAINT stt_document_revision_base FOREIGN KEY (project_id, base_revision)
    REFERENCES stt_document_revisions(project_id, revision);
