import pg from "pg";

import type { SqlClient, SqlPool } from "@vera/project-authorization";

import type { QaConfig, SharedCatalogConfig } from "./qa-config.js";

/** A bounded pool, shared by authorization and document services. */
export interface QaPgPool extends SqlPool {
  close(): Promise<void>;
}

/** The size report has only an address; everything else about a development database is checked elsewhere. */
type QaPoolTarget = Pick<QaConfig, "databaseUrl"> & Partial<Pick<QaConfig, "deploymentMode">>;

function createPgPool(
  config: QaPoolTarget | SharedCatalogConfig,
  onIdleError: () => void = () => undefined,
  options?: string,
): QaPgPool {
  const backend = new pg.Pool({
    connectionString: config.databaseUrl,
    ssl: false, // QA DB is explicitly restricted to local loopback.
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000,
    ...(options !== undefined && { options }),
  });
  // A disconnected idle client otherwise becomes an unhandled EventEmitter
  // error. The outer server can choose to stop/reconcile on this signal.
  backend.on("error", () => { onIdleError(); });
  return {
    connect: async (): Promise<SqlClient> => {
      const client = await backend.connect();
      if (config.deploymentMode === "shared-catalog") {
        try {
          // Never consult the login default, public, or an attacker-chosen schema.
          await client.query("SET search_path TO pg_catalog, stt_authoring, pg_temp");
          const result = await client.query<{ db: string; role: string; login: string; oid: string; systemIdentifier: string }>(
            `SELECT d.datname::text AS db, current_user::text AS role, session_user::text AS login,
               d.oid::text AS oid, c.system_identifier::text AS "systemIdentifier"
             FROM pg_catalog.pg_database d CROSS JOIN pg_catalog.pg_control_system() c
             WHERE d.datname=pg_catalog.current_database()`);
          const row = result.rows[0];
          if (result.rows.length !== 1 || !row || row.db !== config.databaseName || row.role !== config.databaseUser ||
              row.login !== config.databaseUser || row.oid !== config.databaseOid ||
              row.systemIdentifier !== config.systemIdentifier) throw new Error("shared database connection refused");
        } catch (error) { client.release(true); throw error; }
      }
      return {
        query: async <R>(sql: string, parameters?: readonly unknown[]) => {
          const result = await client.query(sql, parameters ? [...parameters] : []);
          return { rows: result.rows as R[] };
        },
        release: () => { client.release(); },
      };
    },
    close: async () => { await backend.end(); },
  };
}

export function createQaPgPool(config: QaPoolTarget, onIdleError?: () => void): QaPgPool {
  return createPgPool(config, onIdleError);
}

export function createSharedCatalogPgPool(config: SharedCatalogConfig, onIdleError?: () => void): QaPgPool {
  return createPgPool(config, onIdleError);
}

/** For the size report only: it has the service's address but not the pinned database identity, so
 * PostgreSQL holds every connection to reading. Same schema order as the service. */
export function createSharedReportPgPool(databaseUrl: string): QaPgPool {
  return createPgPool({ databaseUrl }, undefined,
    "-c search_path=pg_catalog,stt_authoring,pg_temp -c default_transaction_read_only=on");
}
