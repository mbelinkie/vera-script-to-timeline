-- The production-note comments a build froze, as canonical JSON.
-- NULL means the script never had one, an empty array that none is left. Rows written before this migration keep NULL.
ALTER TABLE stt_build_submissions
  ADD COLUMN production_notes_json text
    CHECK (octet_length(production_notes_json) BETWEEN 2 AND 524288);
