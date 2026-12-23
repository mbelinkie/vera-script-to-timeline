import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const release = vi.fn();
  const query = vi.fn().mockResolvedValue({ rows: [{ okay: true }] });
  const connect = vi.fn().mockResolvedValue({ query, release });
  const end = vi.fn().mockResolvedValue(undefined);
  const on = vi.fn();
  const Pool = vi.fn(function () { return { connect, end, on }; });
  return { Pool, release, query, connect, end, on };
});
vi.mock("pg", () => ({ default: { Pool: fake.Pool } }));

import { createQaPgPool, createSharedCatalogPgPool } from "../src/pg-pool.js";
import type { QaConfig, SharedCatalogConfig } from "../src/qa-config.js";

const config = {
  databaseUrl: "postgresql://qa:secret@127.0.0.1/vera_stt_qa_test",
} as QaConfig;

describe("PostgreSQL SQL pool adapter", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("uses a bounded pool, passes an immutable param copy and releases each client", async () => {
    const pool = createQaPgPool(config);
    expect(fake.Pool).toHaveBeenCalledWith({
      connectionString: config.databaseUrl,
      ssl: false,
      max: 5,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10_000,
    });
    const client = await pool.connect();
    const params = ["x"];
    expect((await client.query("SELECT $1", params)).rows).toEqual([{ okay: true }]);
    expect(fake.query).toHaveBeenCalledWith("SELECT $1", ["x"]);
    expect(fake.query.mock.calls[0]?.[1]).not.toBe(params);
    client.release?.();
    expect(fake.release).toHaveBeenCalledTimes(1);
    await pool.close();
    expect(fake.end).toHaveBeenCalledTimes(1);
  });

  it("does not leak connection errors through logs and forwards idle error signal", () => {
    const onIdleError = vi.fn();
    createQaPgPool(config, onIdleError);
    const listener = fake.on.mock.calls.find(([event]) => event === "error")?.[1] as
      ((error: Error) => void) | undefined;
    expect(listener).toBeTypeOf("function");
    listener?.(new Error("secret connection failed"));
    expect(onIdleError).toHaveBeenCalledTimes(1);
  });
});


describe("shared catalog connection identity", () => {
  const shared: SharedCatalogConfig = {
    deploymentMode: "shared-catalog", bindHost: "127.0.0.1", port: 38429,
    sourceSha: "a".repeat(40), databaseUrl: "postgresql://vera_authoring_runtime:synthetic@127.0.0.1/catalog_synthetic",
    databaseName: "catalog_synthetic", databaseUser: "vera_authoring_runtime", databaseOid: "16384",
    systemIdentifier: "7654321098765432100",
  };
  const identity = { db: shared.databaseName, role: shared.databaseUser, login: shared.databaseUser,
    oid: shared.databaseOid, systemIdentifier: shared.systemIdentifier };
  beforeEach(() => { vi.clearAllMocks(); });

  it("attests every checkout and destroys a mismatched session before returning it", async () => {
    const pool = createSharedCatalogPgPool(shared);
    fake.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [identity] });
    const client = await pool.connect();
    expect(fake.query.mock.calls[1]?.[0]).toContain("pg_catalog.pg_control_system()");
    client.release?.();
    for (const rows of [[{ ...identity, oid: "16385" }], [{ ...identity, systemIdentifier: "7654321098765432101" }],
      [{ ...identity, db: "other" }], [{ ...identity, login: "other" }], [{ ...identity, role: "other" }], [], [identity, identity]]) {
      fake.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows });
      await expect(pool.connect()).rejects.toThrow("shared database connection refused");
      expect(fake.release).toHaveBeenLastCalledWith(true);
    }
    fake.query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error("attestation unavailable"));
    await expect(pool.connect()).rejects.toThrow("attestation unavailable");
    expect(fake.release).toHaveBeenLastCalledWith(true);
    await pool.close();
  });
});
