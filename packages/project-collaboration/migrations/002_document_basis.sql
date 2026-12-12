-- The saved revision already incorporated at acceptance, or the revision folded by a save.
-- Older log rows have no such evidence. Never infer it from timestamps.
ALTER TABLE stt_live_updates ADD COLUMN document_basis bigint
  CHECK (document_basis IS NULL OR (origin IN ('client', 'document_save') AND document_basis >= 0));
