-- Shared-only, after 003_shared_catalog.sql and the project dictionary table.
-- 003 lists its guarded tables by name, so a later table brings its own guards.
-- A new database already has the truncate guard from 003; an updated one does not.
CREATE OR REPLACE TRIGGER vera_shared_project_archive_guard BEFORE INSERT OR UPDATE OR DELETE
  ON stt_authoring.stt_project_dictionary_words FOR EACH ROW
  EXECUTE FUNCTION stt_authoring.vera_shared_project_archive_guard('project_id');
CREATE OR REPLACE TRIGGER vera_shared_no_truncate BEFORE TRUNCATE
  ON stt_authoring.stt_project_dictionary_words FOR EACH STATEMENT
  EXECUTE FUNCTION stt_authoring.vera_shared_archive_immutable();
