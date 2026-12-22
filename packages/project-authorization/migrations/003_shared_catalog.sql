-- Shared-only, after the checksum-pinned Authoring migrations have run in
-- stt_authoring. The immutable snapshots classify every pre-cutover record,
-- including a legacy actor whose issuer already happens to be vera-catalog.
CREATE TABLE stt_authoring.vera_archived_actors (
  actor_id uuid PRIMARY KEY REFERENCES stt_authoring.vera_identity_actors(id)
);
INSERT INTO stt_authoring.vera_archived_actors SELECT id FROM stt_authoring.vera_identity_actors;
CREATE TABLE stt_authoring.vera_archived_projects (
  project_id uuid PRIMARY KEY REFERENCES stt_authoring.stt_projects(id)
);
INSERT INTO stt_authoring.vera_archived_projects SELECT id FROM stt_authoring.stt_projects;

-- The old FK must not require a local member row or hold catalog removal
-- hostage. Legacy rows stay byte-for-byte unchanged and have NULL stamps.
ALTER TABLE stt_authoring.vera_project_write_sessions
  DROP CONSTRAINT vera_project_write_sessions_project_id_actor_id_fkey,
  ADD COLUMN catalog_generation integer,
  ADD COLUMN admission_generation bigint,
  ADD CONSTRAINT vera_shared_session_stamp CHECK (
    (catalog_generation IS NULL AND admission_generation IS NULL) OR
    (catalog_generation IS NOT NULL AND catalog_generation > 0
      AND catalog_generation = membership_version AND admission_generation IS NOT NULL
      AND admission_generation >= 0)
  );

CREATE FUNCTION stt_authoring.vera_shared_archive_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  RAISE EXCEPTION 'Authoring archive is immutable';
END
$guard$;
CREATE FUNCTION stt_authoring.vera_shared_actor_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Actor attribution is immutable'; END IF;
  IF NEW.issuer <> 'vera-catalog' OR NEW.subject <> NEW.id::text OR NEW.disabled_at IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=NEW.id AND u.admission_disabled=false) THEN
    RAISE EXCEPTION 'Invalid catalog actor';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE FUNCTION stt_authoring.vera_shared_session_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD.catalog_generation IS NULL OR TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'Write session stamp is immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.catalog_generation IS NULL OR NEW.admission_generation IS NULL
      OR NOT EXISTS (SELECT 1 FROM stt_authoring.vera_identity_actors a
        WHERE a.id=NEW.actor_id AND a.issuer='vera-catalog' AND a.subject=a.id::text
          AND a.disabled_at IS NULL)
      OR EXISTS (SELECT 1 FROM stt_authoring.vera_archived_actors a WHERE a.actor_id=NEW.actor_id)
      OR EXISTS (SELECT 1 FROM stt_authoring.vera_archived_projects p WHERE p.project_id=NEW.project_id) THEN
    RAISE EXCEPTION 'Invalid shared write session';
  END IF;
  RETURN NEW;
END
$guard$;

CREATE FUNCTION stt_authoring.vera_shared_project_archive_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
DECLARE prior_id uuid; next_id uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN prior_id := (to_jsonb(OLD)->>TG_ARGV[0])::uuid; END IF;
  IF TG_OP <> 'DELETE' THEN next_id := (to_jsonb(NEW)->>TG_ARGV[0])::uuid; END IF;
  IF EXISTS (SELECT 1 FROM stt_authoring.vera_archived_projects p
      WHERE p.project_id IN (prior_id,next_id)) THEN
    RAISE EXCEPTION 'Archived project is read only';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$guard$;

CREATE TRIGGER vera_shared_actor_guard BEFORE INSERT OR UPDATE OR DELETE
  ON stt_authoring.vera_identity_actors FOR EACH ROW EXECUTE FUNCTION stt_authoring.vera_shared_actor_guard();
CREATE TRIGGER vera_shared_session_guard BEFORE INSERT OR UPDATE OR DELETE
  ON stt_authoring.vera_project_write_sessions FOR EACH ROW EXECUTE FUNCTION stt_authoring.vera_shared_session_guard();
DO $install$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['vera_archived_actors','vera_archived_projects','vera_project_members','vera_project_membership_audit'] LOOP
    EXECUTE format('CREATE TRIGGER vera_shared_archive_immutable BEFORE INSERT OR UPDATE OR DELETE ON stt_authoring.%I FOR EACH ROW EXECUTE FUNCTION stt_authoring.vera_shared_archive_immutable()',t);
  END LOOP;
  CREATE TRIGGER vera_shared_project_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON stt_authoring.stt_projects
    FOR EACH ROW EXECUTE FUNCTION stt_authoring.vera_shared_project_archive_guard('id');
  FOREACH t IN ARRAY ARRAY[
    'stt_document_heads','stt_document_revisions','stt_project_settings','stt_settings_revisions',
    'stt_project_title_mutations','stt_comment_heads','stt_comment_events','stt_document_checkpoints',
    'stt_checkpoint_approvals','stt_document_restores','stt_idea_heads','stt_idea_revisions',
    'stt_ideas_mutation_receipts','stt_subtitle_copy_heads','stt_subtitle_copy_revisions',
    'stt_presenter_recordings','stt_presenter_analyses','stt_presenter_analysis_recordings',
    'stt_presenter_takes','stt_presenter_readings',
    'stt_build_pairing_offers','stt_project_build_agents','stt_build_submissions','stt_build_source_pins',
    'stt_build_dispatches','stt_build_events','stt_build_evidence','stt_build_preflight_refusals',
    'stt_project_latest_music_warnings','stt_build_bar_results','stt_live_heads','stt_live_updates',
    'stt_live_clients','stt_live_materializations'
  ] LOOP
    EXECUTE format('CREATE TRIGGER vera_shared_project_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON stt_authoring.%I FOR EACH ROW EXECUTE FUNCTION stt_authoring.vera_shared_project_archive_guard(''project_id'')',t);
  END LOOP;
  -- No runtime role may TRUNCATE; keep the guard even if a grant is misapplied.
  FOR t IN SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='stt_authoring' LOOP
    EXECUTE format('CREATE TRIGGER vera_shared_no_truncate BEFORE TRUNCATE ON stt_authoring.%I FOR EACH STATEMENT EXECUTE FUNCTION stt_authoring.vera_shared_archive_immutable()',t);
  END LOOP;
END
$install$;
REVOKE ALL ON FUNCTION stt_authoring.vera_shared_archive_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION stt_authoring.vera_shared_actor_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION stt_authoring.vera_shared_session_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION stt_authoring.vera_shared_project_archive_guard() FROM PUBLIC;
