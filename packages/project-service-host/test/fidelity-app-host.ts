// Starts the real Authoring app for the design-fidelity gate (DF-01, #1109):
// the production host and its SQL migrations on an in-memory PGlite database,
// exactly as the browser tests run it. Test-only; never part of the product.
//
//   node --import tsx packages/project-service-host/test/fidelity-app-host.ts
//
// Optional: VERA_RESEARCH_BEARER (and VERA_RESEARCH_URL) connect a loopback Research
// service exactly as serve.ts does, for the DF-03 design seed (#1111).
//
// Optional: VERA_FIDELITY_PEOPLE (comma-separated keys, e.g. mira,dana) adds one disposable
// QA credential per person, so the DF-03 seed can comment as the design's people through the
// ordinary comment API. The READY line then carries each person's bearer and actor id.
//
// Prints one line `FIDELITY_APP_READY {"origin":…,"launchCode":…}` and runs
// until it receives SIGTERM or SIGINT, or its stdin closes.

import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import { applyProjectBuildsMigration } from "@vera/project-builds";
import { applyProjectCollaborationMigration } from "@vera/project-collaboration";
import {
  applyProjectCommentsMigration,
  applyProjectDocumentsMigration,
  applyProjectHistoryMigration,
  applyProjectIdeasMigration,
  applyProjectSubtitleCopiesMigration,
} from "@vera/project-documents";

import { createResearchClient } from "@vera/contracts/research-clip-client";

import type { AuthoringResearchCatalog } from "../src/authoring.js";
import type { QaPgPool } from "../src/pg-pool.js";
import type { QaConfig } from "../src/qa-config.js";
import { readRetainedResearchQuotePicture, retainResearchQuotePicture } from "../src/research-quote-picture-cache.js";
import { startQaServer, type QaHostInfrastructure } from "../src/serve.js";
import { unusedLoopbackPort } from "./loopback-port.js";

/* The host speaks PostgreSQL through this pool port; serialize PGlite's single session. */
function pglitePool(database: PGlite): QaPgPool {
  let previous = Promise.resolve();
  return {
    connect: async () => {
      const waiting = previous;
      let unlock: () => void = () => undefined;
      previous = new Promise<void>((resolve) => { unlock = resolve; });
      await waiting;
      let released = false;
      const client: SqlClient = {
        query: async <R>(sql: string, parameters?: readonly unknown[]) => {
          const result = await database.query<R>(sql, parameters ? [...parameters] : []);
          return { rows: result.rows };
        },
        exec: async (sql: string) => await database.exec(sql),
        release: () => {
          if (released) return;
          released = true;
          unlock();
        },
      };
      return client;
    },
    close: async () => await database.close(),
  };
}

/* The same host-owned Research catalog serve.ts builds from its environment. */
function researchCatalogFromEnvironment(env: NodeJS.ProcessEnv): AuthoringResearchCatalog | undefined {
  if (!env.VERA_RESEARCH_BEARER) return undefined;
  const client = createResearchClient({ bearer: env.VERA_RESEARCH_BEARER,
    ...(env.VERA_RESEARCH_URL === undefined ? {} : { url: env.VERA_RESEARCH_URL }) });
  return {
    ...client,
    async quotePicture(projectId, quote) {
      const retained = await client.readQuotePicture(projectId, quote);
      if (!retained) return null;
      await retainResearchQuotePicture(retained.picture, retained.bytes);
      return retained.picture;
    },
    quoteThumbnail: (projectId, quote) => client.readQuotePicture(projectId, quote, true),
    retainedQuotePicture: readRetainedResearchQuotePicture,
  };
}

/* The production SQL migrations, omitting only Postgres role/database identity checks. */
const migratePGlite: NonNullable<QaHostInfrastructure["migrate"]> = async (pool) => {
  const db = await pool.connect();
  try {
    await applyProjectAuthorizationMigration(db);
    await applyProjectDocumentsMigration(db);
    await applyProjectCommentsMigration(db);
    await applyProjectHistoryMigration(db);
    await applyProjectIdeasMigration(db);
    await applyProjectSubtitleCopiesMigration(db);
    await applyProjectBuildsMigration(db);
    await applyProjectCollaborationMigration(db);
    return [];
  } finally {
    db.release?.();
  }
};

async function main(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "vera-fidelity-app-"));
  const authoringToken = randomBytes(32).toString("hex");
  const identityFile = join(directory, "identity.json");
  const issuer = "urn:vera:stt:development-qa";
  const people = (process.env.VERA_FIDELITY_PEOPLE ?? "").split(",").map((key) => key.trim()).filter(Boolean)
    .map((key) => ({ key, subject: `fidelity-person-${key}`, token: randomBytes(32).toString("hex") }));
  await writeFile(identityFile, JSON.stringify({ version: 1, credentials: [{
    tokenSha256: createHash("sha256").update(authoringToken).digest("hex"),
    issuer,
    subject: "fidelity-gate-owner",
  }, ...people.map((person) => ({
    tokenSha256: createHash("sha256").update(person.token).digest("hex"), issuer, subject: person.subject,
  }))] }), { mode: 0o600 });
  await chmod(identityFile, 0o600);
  const config: QaConfig = {
    deploymentMode: "development-qa",
    bindHost: "127.0.0.1",
    port: await unusedLoopbackPort(),
    sourceSha: "f".repeat(40),
    databaseUrl: `postgresql://qa_fidelity:${randomBytes(12).toString("hex")}@127.0.0.1:5432/vera_stt_qa_fidelity_gate`,
    databaseName: "vera_stt_qa_fidelity_gate",
    databaseUser: "qa_fidelity",
    identityFile,
    authoringToken,
  };
  const database = new PGlite();
  await database.waitReady;
  const pool = pglitePool(database);
  const researchCatalog = researchCatalogFromEnvironment(process.env);
  const host = await startQaServer(config, { createPool: () => pool, migrate: migratePGlite, ...(researchCatalog ? { researchCatalog } : {}) });
  if (!host.authoringLaunchCode) throw new Error("the host did not issue an authoring launch code");
  const auth = new ProjectAuthorizationService(pool);
  const peopleOut: Record<string, { bearer: string; actorId: string }> = {};
  for (const person of people) {
    const actor = await auth.resolveActor({ issuer, subject: person.subject });
    peopleOut[person.key] = { bearer: `Bearer ${person.token}`, actorId: actor.principalId };
  }

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await host.stop();
    await rm(directory, { recursive: true, force: true });
    process.exit(0);
  };
  process.on("SIGTERM", () => { void stop(); });
  process.on("SIGINT", () => { void stop(); });
  process.stdin.on("end", () => { void stop(); });
  process.stdin.resume();
  process.stdout.write(`FIDELITY_APP_READY ${JSON.stringify({
    origin: `http://127.0.0.1:${config.port}`,
    launchCode: host.authoringLaunchCode,
    ...(people.length ? { people: peopleOut } : {}),
  })}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
