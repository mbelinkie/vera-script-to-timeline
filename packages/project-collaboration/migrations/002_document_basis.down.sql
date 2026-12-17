-- Offline rollback after reverting the writer and reader. This intentionally
-- forgets ordering evidence, preserving the original immutable update bytes.
BEGIN;
SELECT pg_advisory_xact_lock(38000005);
ALTER TABLE stt_live_updates DROP COLUMN document_basis;
DELETE FROM vera_schema_migrations WHERE migration_name = 'stt_project_collaboration_002';
COMMIT;
