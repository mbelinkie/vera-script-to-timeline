import { randomUUID } from "node:crypto";
import pg from "pg";
import type { SqlClient } from "@vera/project-authorization";
import type { SharedDatabaseIdentity } from "../src/shared-admission-fence.js";
import { applySharedAuthoringMigrations } from "../src/migrate.js";
import type { DisposablePostgres } from "./disposable-postgres.js";

/** The catalog objects Authoring reads. The two lock functions are the reviewed
 * bodies from Research migrations 0091 and 0092; Research's own combined
 * recovery test runs this service against the complete real catalog. */
const CATALOG = `
CREATE TABLE public.users(id uuid PRIMARY KEY,handle text NOT NULL,display_name text NOT NULL DEFAULT '',
  external_subject text,admission_disabled boolean NOT NULL DEFAULT false,admission_generation bigint NOT NULL DEFAULT 0);
CREATE TABLE public.projects(id uuid PRIMARY KEY,name text NOT NULL);
CREATE TABLE public.project_members(project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,role text NOT NULL,version integer NOT NULL,PRIMARY KEY(project_id,user_id));
CREATE TABLE public.verified_member_emails(user_id uuid PRIMARY KEY,email text NOT NULL);
CREATE FUNCTION public.lock_authoring_membership(p_project uuid, p_user uuid)
RETURNS TABLE(stored_role text, generation integer, admission_generation bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $lock$
DECLARE
  a_disabled boolean;
  a_gen bigint;
BEGIN
  SELECT u.admission_disabled, u.admission_generation INTO a_disabled, a_gen
    FROM public.users AS u WHERE u.id = p_user FOR SHARE OF u;
  IF NOT FOUND OR a_disabled IS DISTINCT FROM false THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.role, m.version, a_gen
    FROM public.project_members AS m
    JOIN public.projects AS p ON p.id = m.project_id
    WHERE m.project_id = p_project AND m.user_id = p_user FOR SHARE OF m;
END;
$lock$;
CREATE FUNCTION public.lock_authoring_memberships(p_project uuid, p_users uuid[])
RETURNS TABLE(user_id uuid, stored_role text, generation integer, admission_generation bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $lock$
BEGIN
  IF p_project IS NULL OR p_users IS NULL OR cardinality(p_users) < 1
      OR cardinality(p_users) > 101 OR array_position(p_users, NULL::uuid) IS NOT NULL
      OR (SELECT count(DISTINCT id) FROM unnest(p_users) AS t(id)) <> cardinality(p_users) THEN
    RAISE EXCEPTION 'Invalid authority participant set';
  END IF;
  -- Lock every requested user before any membership, including disabled ones.
  PERFORM u.id FROM public.users u WHERE u.id=ANY(p_users)
    ORDER BY u.id FOR SHARE OF u;
  RETURN QUERY SELECT m.user_id, m.role, m.version, u.admission_generation
    FROM public.project_members m
    JOIN public.users u ON u.id=m.user_id
    JOIN public.projects p ON p.id=m.project_id
    WHERE m.project_id=p_project AND m.user_id=ANY(p_users) AND u.admission_disabled=false
    ORDER BY m.user_id FOR SHARE OF m;
END;
$lock$;
`;

const ROLES = ["vera_catalog_owner", "vera_authoring_owner", "vera_catalog_lock_owner", "vera_authoring_runtime", "vera_authority_maintenance"];

/** Same roles, owners and column grants as the design's principal manifest. */
export async function provisionCatalog(admin: pg.Client, database: string): Promise<SharedDatabaseIdentity> {
  for (const role of ROLES) await admin.query(`CREATE ROLE ${role} NOINHERIT ${/runtime|maintenance/u.test(role) ? "LOGIN" : "NOLOGIN"}`);
  await admin.query("GRANT vera_catalog_owner,vera_authoring_owner TO vera_authority_maintenance WITH INHERIT FALSE, SET TRUE");
  await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC;
    GRANT CONNECT ON DATABASE ${database} TO vera_authoring_runtime,vera_authority_maintenance;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;`);
  await admin.query(CATALOG);
  await admin.query(`ALTER SCHEMA public OWNER TO vera_catalog_owner;
    ALTER TABLE public.users OWNER TO vera_catalog_owner; ALTER TABLE public.projects OWNER TO vera_catalog_owner;
    ALTER TABLE public.project_members OWNER TO vera_catalog_owner; ALTER TABLE public.verified_member_emails OWNER TO vera_catalog_owner;
    ALTER FUNCTION public.lock_authoring_membership(uuid,uuid) OWNER TO vera_catalog_lock_owner;
    ALTER FUNCTION public.lock_authoring_memberships(uuid,uuid[]) OWNER TO vera_catalog_lock_owner;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO vera_authoring_runtime,vera_authoring_owner,vera_catalog_lock_owner;
    GRANT SELECT(id,admission_disabled,admission_generation,handle,display_name) ON public.users TO vera_authoring_runtime;
    GRANT SELECT(id) ON public.projects TO vera_authoring_runtime;
    GRANT SELECT(project_id,user_id,role,version) ON public.project_members TO vera_authoring_runtime;
    GRANT SELECT(id,admission_disabled,admission_generation),UPDATE(id) ON public.users TO vera_catalog_lock_owner;
    GRANT SELECT(id) ON public.projects TO vera_catalog_lock_owner;
    GRANT SELECT(project_id,user_id,role,version),UPDATE(user_id) ON public.project_members TO vera_catalog_lock_owner;
    GRANT EXECUTE ON FUNCTION public.lock_authoring_membership(uuid,uuid),public.lock_authoring_memberships(uuid,uuid[]) TO vera_authoring_runtime;`);
  const { rows } = await admin.query<SharedDatabaseIdentity>(`SELECT system_identifier::text AS "systemIdentifier",
    current_database() AS "databaseName",(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS "databaseOid" FROM pg_control_system()`);
  return rows[0]!;
}

/** Give the restored (or new) Authoring schema to its owner. */
export async function ownAuthoringSchema(admin: pg.Client): Promise<void> {
  await admin.query("CREATE SCHEMA IF NOT EXISTS stt_authoring");
  await admin.query("ALTER SCHEMA stt_authoring OWNER TO vera_authoring_owner");
  const { rows } = await admin.query<{ sql: string }>(`
    SELECT format('ALTER TABLE stt_authoring.%I OWNER TO vera_authoring_owner',relname) AS sql FROM pg_class
      WHERE relnamespace='stt_authoring'::regnamespace AND relkind='r'
    UNION ALL SELECT format('ALTER FUNCTION %s OWNER TO vera_authoring_owner',oid::regprocedure) FROM pg_proc
      WHERE pronamespace='stt_authoring'::regnamespace`);
  for (const { sql } of rows) await admin.query(sql);
}

export async function migrateShared(postgres: DisposablePostgres, database: string): Promise<void> {
  const client = new pg.Client({ connectionString: postgres.url("vera_authority_maintenance", database) });
  await client.connect();
  try {
    await client.query("SET ROLE vera_authoring_owner");
    await client.query("SET search_path TO stt_authoring,pg_catalog,pg_temp");
    await applySharedAuthoringMigrations(sqlClient(client));
  } finally { await client.end(); }
}

export function sqlClient(client: pg.Client): SqlClient {
  return { query: async <R>(sql: string, parameters?: readonly unknown[]) =>
    ({ rows: (await client.query(sql, parameters ? [...parameters] : undefined)).rows as R[] }) };
}

export async function seedPerson(admin: pg.Client, name: string): Promise<string> {
  const id = randomUUID();
  await admin.query("INSERT INTO public.users(id,handle,display_name) VALUES($1,$2,$3)", [id, name.toLowerCase(), "Synthetic " + name]);
  return id;
}
