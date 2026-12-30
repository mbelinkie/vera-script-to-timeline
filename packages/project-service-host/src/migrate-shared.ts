import { pathToFileURL } from "node:url";

import pg from "pg";

import { applySharedAuthoringMigrations, SharedDatabaseRefusal, type QaMigrationReceipt } from "./migrate.js";

/** This release's Authoring migrations and grants, run by an offline update on
 * a restored copy. It needs the maintenance login and one exact database. */
export async function migrateSharedAuthoring(maintenanceUrl: string,
  database: { readonly databaseName: string; readonly databaseOid: string }): Promise<readonly QaMigrationReceipt[]> {
  const url = new URL(maintenanceUrl);
  if (url.hostname !== "127.0.0.1" || url.username !== "vera_authority_maintenance" ||
      url.pathname !== "/" + database.databaseName || url.search !== "") throw new SharedDatabaseRefusal();
  const client = new pg.Client({ connectionString: maintenanceUrl, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const { rows } = await client.query<{ exact: boolean }>(
      "SELECT oid::text=$1 AS exact FROM pg_catalog.pg_database WHERE datname=current_database()", [database.databaseOid]);
    if (rows[0]?.exact !== true) throw new SharedDatabaseRefusal();
    await client.query("SET ROLE vera_authoring_owner");
    await client.query("SET search_path TO stt_authoring,pg_catalog,pg_temp");
    return await applySharedAuthoringMigrations({
      query: async <R>(sql: string, parameters?: readonly unknown[]) =>
        ({ rows: (await client.query(sql, parameters ? [...parameters] : undefined)).rows as R[] }),
    });
  } finally { await client.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await migrateSharedAuthoring(process.env.VERA_SHARED_MAINTENANCE_URL ?? "",
    JSON.parse(process.env.VERA_SHARED_DATABASE ?? "{}") as { databaseName: string; databaseOid: string });
}
