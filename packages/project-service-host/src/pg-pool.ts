import pg from "pg";

import type { SqlClient, SqlPool } from "@vera/project-authorization";

import type { QaConfig, SharedCatalogConfig } from "./qa-config.js";

/** A bounded pool, shared by authorization and document services. */
export interface QaPgPool extends SqlPool {
  close(): Promise<void>;
}

function createPgPool(
  config: QaConfig | SharedCatalogConfig,
  onIdleError: () => void = () => undefined,
): QaPgPool {
  const backend = new pg.Pool({
    connectionString: config.databaseUrl,
    ssl: false, // QA DB is explicitly restricted to local loopback.
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000,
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
          const result = await client.query("SELECT current_database() AS db, current_user AS role, session_user AS login");
          const row = result.rows[0] as { db: string; role: string; login: string } | undefined;
          if (!row || row.db !== config.databaseName || row.role !== config.databaseUser ||
              row.login !== config.databaseUser) throw new Error("shared database connection refused");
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

export function createQaPgPool(config: QaConfig, onIdleError?: () => void): QaPgPool {
  return createPgPool(config, onIdleError);
}

export function createSharedCatalogPgPool(config: SharedCatalogConfig, onIdleError?: () => void): QaPgPool {
  return createPgPool(config, onIdleError);
}
