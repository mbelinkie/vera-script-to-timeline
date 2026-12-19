-- Nullable for development QA and pre-cutover archives; never backfill an
-- existing credential. Shared runtime only accepts exact non-null stamps.
ALTER TABLE stt_build_pairing_offers
  ADD COLUMN catalog_generation integer,
  ADD COLUMN admission_generation bigint,
  ADD CONSTRAINT stt_offer_catalog_stamp CHECK (
    (catalog_generation IS NULL AND admission_generation IS NULL) OR
    (catalog_generation IS NOT NULL AND catalog_generation > 0 AND
      admission_generation IS NOT NULL AND admission_generation >= 0));
ALTER TABLE stt_project_build_agents
  ADD COLUMN catalog_generation integer,
  ADD COLUMN admission_generation bigint,
  ADD CONSTRAINT stt_agent_catalog_stamp CHECK (
    (catalog_generation IS NULL AND admission_generation IS NULL) OR
    (catalog_generation IS NOT NULL AND catalog_generation > 0 AND
      admission_generation IS NOT NULL AND admission_generation >= 0));

CREATE FUNCTION stt_build_credential_binding_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF OLD.id IS DISTINCT FROM NEW.id OR OLD.project_id IS DISTINCT FROM NEW.project_id
      OR OLD.catalog_generation IS DISTINCT FROM NEW.catalog_generation
      OR OLD.admission_generation IS DISTINCT FROM NEW.admission_generation
      OR (to_jsonb(OLD)->>'created_by') IS DISTINCT FROM (to_jsonb(NEW)->>'created_by')
      OR (to_jsonb(OLD)->>'pairing_offer_id') IS DISTINCT FROM (to_jsonb(NEW)->>'pairing_offer_id') THEN
    RAISE EXCEPTION 'Build credential binding is immutable';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER stt_offer_binding_immutable BEFORE UPDATE ON stt_build_pairing_offers
  FOR EACH ROW EXECUTE FUNCTION stt_build_credential_binding_immutable();
CREATE TRIGGER stt_agent_binding_immutable BEFORE UPDATE ON stt_project_build_agents
  FOR EACH ROW EXECUTE FUNCTION stt_build_credential_binding_immutable();
REVOKE ALL ON FUNCTION stt_build_credential_binding_immutable() FROM PUBLIC;
