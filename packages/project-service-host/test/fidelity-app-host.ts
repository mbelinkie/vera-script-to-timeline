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
// ordinary comment API. Each person's bearer and actor id go to the 0600 file named by
// VERA_FIDELITY_PEOPLE_FILE (required with VERA_FIDELITY_PEOPLE); stdout never carries them.
//
// Optional: VERA_FIDELITY_CLOCK=1 is the DF-03 timed seed path (plan flag F11). This
// disposable database then stamps new document revisions and comment events with a fixture
// clock instead of now(); a stdin line `CLOCK <ISO time>` sets it (`CLOCK now` clears it) and
// is answered `CLOCK_OK`. No row is ever rewritten, and production hosts have no such clock.
//
// Optional: VERA_FIDELITY_PAGE_CAPTURE=1 adds disposable public capture infrastructure.
// PAGE_CAPTURE_COMPLETE <jobId> on stdin stages and commits generated observation bytes
// through the real worker/service contract; no public website is contacted.
//
// Prints one line `FIDELITY_APP_READY {"origin":…,"launchCode":…}` and runs
// until it receives SIGTERM or SIGINT, or its stdin closes.

import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import { applyProjectBuildsMigration } from "@vera/project-builds";
import { applyProjectCollaborationMigration } from "@vera/project-collaboration";
import {
  ProjectDocumentService,
  applyProjectCommentsMigration,
  applyProjectDocumentsMigration,
  applyProjectHistoryMigration,
  applyProjectIdeasMigration,
  applyProjectPresenterRecordingsMigration,
  applyProjectSubtitleCopiesMigration, applyProjectDictionaryMigration,
} from "@vera/project-documents";

import { createResearchClient } from "@vera/contracts/research-clip-client";

import type { AuthoringResearchCatalog } from "../src/authoring.js";
import type { QaPgPool } from "../src/pg-pool.js";
import type { QaConfig } from "../src/qa-config.js";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import { readRetainedResearchQuotePicture, retainResearchQuotePicture } from "../src/research-quote-picture-cache.js";
import { startQaServer, type QaHostInfrastructure } from "../src/serve.js";
import { createPresentationSeed, presentationSeedHighlights } from "./youtube-presentation-seed-fixture.js";
import { createPageCaptureSeed } from "./page-capture-seed-fixture.js";
import { seedClipBreakerFixtures } from "./clip-breaker-fidelity-fixture.js";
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

/* DF-03, test-only: the research-media worker (footage binding, music), configured as serve.ts
   configures it from VERA_RESEARCH_MEDIA_PROJECT, _ROOT, _PYTHON and VERA_RESEARCH_EXPORT_ROOT. */
function researchMediaFromEnvironment(env: NodeJS.ProcessEnv): ResearchMediaConfig | undefined {
  const { VERA_RESEARCH_MEDIA_PROJECT: projectId, VERA_RESEARCH_MEDIA_ROOT: mediaRoot,
    VERA_RESEARCH_MEDIA_PYTHON: python, VERA_RESEARCH_EXPORT_ROOT: exportRoot } = env;
  if (!projectId && !mediaRoot && !python) return undefined;
  if (!projectId || !mediaRoot || !isAbsolute(mediaRoot) || !python || !isAbsolute(python) ||
      (exportRoot !== undefined && !isAbsolute(exportRoot))) {
    throw new Error("VERA_RESEARCH_MEDIA_* needs a project id and absolute media root, Python and export root");
  }
  return { projectId, mediaRoot, python, cwd: resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
    ...(exportRoot ? { exportRoot } : {}) };
}

/* F11, test-only: new revisions and comment events take the fixture clock when it is set.
   Column defaults only; the immutable-row triggers stay as they are. */
const FIXTURE_CLOCK_SQL = `
CREATE TABLE vera_fixture_clock (at timestamptz);
INSERT INTO vera_fixture_clock VALUES (NULL);
CREATE FUNCTION vera_fixture_now() RETURNS timestamptz LANGUAGE sql STABLE
  AS 'SELECT coalesce((SELECT at FROM vera_fixture_clock LIMIT 1), now())';
ALTER TABLE stt_document_revisions ALTER COLUMN created_at SET DEFAULT vera_fixture_now();
ALTER TABLE stt_comment_events ALTER COLUMN created_at SET DEFAULT vera_fixture_now();
`;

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
    await applyProjectPresenterRecordingsMigration(db);
    await applyProjectDictionaryMigration(db);
    await applyProjectBuildsMigration(db);
    await applyProjectCollaborationMigration(db);
    return [];
  } finally {
    db.release?.();
  }
};

// F19's saved and changed ranges come from the real-host browser fixture. This
// opt-in host has its own disposable project and synthetic Research read port;
// it never enables Research readers on the ordinary Harbor Lights seed.
async function runF19Host(): Promise<void> {
  const { researchRangeFixture } = await import("./research-range-fixture.js");
  const fixture = await researchRangeFixture({ singleUse: true });
  fixture.change();
  const launchCode = fixture.host.host.authoringLaunchCode;
  if (!launchCode) {
    await fixture.stop();
    throw new Error("F19 fixture did not issue a launch code");
  }
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await fixture.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => { void stop(); });
  process.on("SIGINT", () => { void stop(); });
  process.stdin.on("end", () => { void stop(); });
  process.stdin.resume();
  process.stdout.write(`FIDELITY_APP_READY ${JSON.stringify({
    origin: fixture.host.origin, launchCode, projectId: fixture.host.projectId,
  })}\n`);
}

async function main(): Promise<void> {
  if (process.env.VERA_FIDELITY_F19_COMPARE === "1") {
    await runF19Host();
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), "vera-fidelity-app-"));
  const authoringToken = randomBytes(32).toString("hex");
  const identityFile = join(directory, "identity.json");
  const issuer = "urn:vera:stt:development-qa";
  const people = (process.env.VERA_FIDELITY_PEOPLE ?? "").split(",").map((key) => key.trim()).filter(Boolean)
    .map((key) => ({ key, subject: `fidelity-person-${key}`, token: randomBytes(32).toString("hex") }));
  const viewerFile = process.env.VERA_FIDELITY_VIEWER_FILE;
  const viewer = viewerFile ? { subject: "fidelity-gate-viewer", token: randomBytes(32).toString("hex") } : undefined;
  const researcherFile = process.env.VERA_FIDELITY_RESEARCHER_FILE;
  const researcher = researcherFile ? { subject: "fidelity-gate-researcher", token: randomBytes(32).toString("hex") } : undefined;
  await writeFile(identityFile, JSON.stringify({ version: 1, credentials: [{
    tokenSha256: createHash("sha256").update(authoringToken).digest("hex"),
    issuer,
    subject: "fidelity-gate-owner",
  }, ...people.map((person) => ({
    tokenSha256: createHash("sha256").update(person.token).digest("hex"), issuer, subject: person.subject,
  })), ...(viewer ? [{ tokenSha256: createHash("sha256").update(viewer.token).digest("hex"), issuer, subject: viewer.subject }] : []),
  ...(researcher ? [{ tokenSha256: createHash("sha256").update(researcher.token).digest("hex"), issuer, subject: researcher.subject }] : [])] }), { mode: 0o600 });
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
  const pageCapture = process.env.VERA_FIDELITY_PAGE_CAPTURE === "1" ? createPageCaptureSeed(pool) : undefined;
  const fixtureClock = process.env.VERA_FIDELITY_CLOCK === "1";
  const migrate: typeof migratePGlite = fixtureClock || pageCapture ? async (target, qaConfig) => {
    const applied = await migratePGlite(target, qaConfig);
    const db = await target.connect();
    try {
      if (pageCapture) await pageCapture.migrate(db);
      if (fixtureClock) {
        if (!db.exec) throw new Error("the fixture clock needs a pool that runs SQL scripts");
        await db.exec(FIXTURE_CLOCK_SQL);
      }
    } finally {
      db.release?.();
    }
    return applied;
  } : migratePGlite;
  const researchMedia = researchMediaFromEnvironment(process.env);
  // The YouTube seed runs a separate host, not the shared Harbor Lights project.
  const presentationMode = process.env.VERA_FIDELITY_YOUTUBE_PRESENTATION;
  const presentationSeed = presentationMode === "1" || presentationMode === "highlights"
    ? await createPresentationSeed(directory, undefined, presentationMode === "highlights") : undefined;
  // Only the canonical synthetic seed project gets its verified fixture identities.
  const historyProject = process.env.VERA_FIDELITY_HISTORY_PROJECT;
  if (presentationSeed && (researchMedia || researchCatalog || people.length || viewer || researcher || fixtureClock || historyProject || pageCapture)) {
    throw new Error("YouTube presentation seed requires an isolated host");
  }
  const historyNames = new Map<string, string>();
  const historyAuthorNames: NonNullable<QaHostInfrastructure["historyAuthorNames"]> = (projectId, actorIds) =>
    new Map(projectId === historyProject ? actorIds.flatMap(id => {
      const name = historyNames.get(id);
      return name ? [[id, name] as const] : [];
    }) : []);
  const host = await startQaServer(config, { createPool: () => pool, migrate, historyAuthorNames, ...(researchCatalog ? { researchCatalog } : {}),
    ...(researchMedia ? { researchMedia } : {}), ...presentationSeed?.infrastructure, ...(pageCapture ? { pageAuthoring: pageCapture.infrastructure } : {}) });
  if (!host.authoringLaunchCode) throw new Error("the host did not issue an authoring launch code");
  const auth = new ProjectAuthorizationService(pool);
  const clipBreakerFixtures = process.env.VERA_FIDELITY_CLIP_BREAKER === "1"
    ? await seedClipBreakerFixtures(new ProjectDocumentService(pool, auth),
      await auth.resolveActor({ issuer, subject: "fidelity-gate-owner" })) : undefined;
  const fixtureNames: Record<string, string> = historyProject ?
    JSON.parse(process.env.VERA_FIDELITY_HISTORY_NAMES ?? "{}") as Record<string, string> : {};
  if (historyProject && fixtureNames.owner) {
    const owner = await auth.resolveActor({ issuer, subject: "fidelity-gate-owner" });
    historyNames.set(owner.principalId, fixtureNames.owner);
  }
  const peopleOut: Record<string, { bearer: string; actorId: string }> = {};
  for (const person of people) {
    const actor = await auth.resolveActor({ issuer, subject: person.subject });
    if (fixtureNames[person.key]) historyNames.set(actor.principalId, fixtureNames[person.key]!);
    peopleOut[person.key] = { bearer: `Bearer ${person.token}`, actorId: actor.principalId };
  }
  if (people.length) {
    const peopleFile = process.env.VERA_FIDELITY_PEOPLE_FILE;
    if (!peopleFile) throw new Error("VERA_FIDELITY_PEOPLE needs VERA_FIDELITY_PEOPLE_FILE");
    await writeFile(peopleFile, JSON.stringify(peopleOut), { mode: 0o600, flag: "wx" });
    await chmod(peopleFile, 0o600);
  }

  // Use the same saved data with independent browser gateways. Only
  // the original host migrates and closes the shared database.
  const accountFile = process.env.VERA_FIDELITY_ACCOUNT_FILE;
  const accountHosts: Awaited<ReturnType<typeof startQaServer>>[] = [];
  async function accountGateway(file: string, subject: string, token: string, actorId?: string) {
    const port = await unusedLoopbackPort();
    const cookie = randomBytes(32).toString("hex");
    const authorization = `Bearer ${token}`;
    const session = { authorization, sessionId: cookie, csrfToken: randomBytes(32).toString("hex") };
    let active = true;
    const accountHost = await startQaServer({ ...config, port }, {
      createPool: () => ({ ...pool, close: async () => {} }),
      migrate: () => Promise.resolve([]), historyAuthorNames,
      ...(researchMedia ? { researchMedia } : {}),
      ...(pageCapture ? { pageAuthoring: pageCapture.infrastructure } : {}),
      accountMode: {
        // Each screenshot gateway is its own server. Keep its snapshot GET-only.
        scriptPresence: false,
        identity: { authenticate: request => {
          if (request.headers.get("authorization") !== authorization) return Promise.reject(new Error("unverified"));
          return Promise.resolve({ issuer, subject });
        } },
        sessions: {
          session: request => Promise.resolve(active && request.headers.get("cookie") === "qa_account=" + cookie ? session : null),
          signIn: () => Promise.resolve(new Response(null, { status: 403 })),
          signOut: () => { active = false; return Promise.resolve(Response.json({ signedOut: true })); },
        },
      },
    });
    accountHosts.push(accountHost);
    await writeFile(file, JSON.stringify({ origin: `http://127.0.0.1:${port}`, cookie, ...(actorId ? { actorId } : {}) }),
      { mode: 0o600, flag: "wx" });
  }
  if (accountFile) await accountGateway(accountFile, "fidelity-gate-owner", authoringToken);
  if (viewerFile && viewer) {
    const actor = await auth.resolveActor({ issuer, subject: viewer.subject });
    await accountGateway(viewerFile, viewer.subject, viewer.token, actor.principalId);
  }
  if (researcher && researcherFile) {
    const actor = await auth.resolveActor({ issuer, subject: researcher.subject });
    await accountGateway(researcherFile, researcher.subject, researcher.token, actor.principalId);
  }
  // One of the design's people, already an ordinary Editor member of the seed.
  const editorFile = process.env.VERA_FIDELITY_EDITOR_FILE;
  if (editorFile) {
    const person = people[0];
    if (!person) throw new Error("VERA_FIDELITY_EDITOR_FILE needs VERA_FIDELITY_PEOPLE");
    await accountGateway(editorFile, person.subject, person.token, peopleOut[person.key]!.actorId);
  }

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    for (const accountHost of accountHosts) await accountHost.stop();
    await host.stop();
    await rm(directory, { recursive: true, force: true });
    process.exit(0);
  };
  process.on("SIGTERM", () => { void stop(); });
  process.on("SIGINT", () => { void stop(); });
  process.stdin.on("end", () => { void stop(); });
  if (fixtureClock || pageCapture) {
    createInterface({ input: process.stdin }).on("line", (line) => {
      const capture = /^PAGE_CAPTURE_COMPLETE ([0-9a-f-]{36})$/u.exec(line.trim());
      if (pageCapture && capture) {
        void pageCapture.complete(capture[1]!).then(() => process.stdout.write(`PAGE_CAPTURE_OK ${capture[1]}\n`),
          () => process.stdout.write(`PAGE_CAPTURE_FAILED ${capture[1]}\n`));
        return;
      }
      if (!fixtureClock) return;
      const match = /^CLOCK (now|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?Z)$/u.exec(line.trim());
      if (!match) return;
      void (async () => {
        const db = await pool.connect();
        try {
          await db.query("UPDATE vera_fixture_clock SET at=$1", [match[1] === "now" ? null : match[1]]);
          process.stdout.write(`CLOCK_OK ${match[1]}\n`);
        } catch (error) {
          // Answer every request, so the seed reports the real error rather than a timeout.
          process.stdout.write(`CLOCK_FAILED ${match[1]} ${String(error instanceof Error ? error.message : error).replace(/\s+/gu, " ")}\n`);
        } finally {
          db.release?.();
        }
      })();
    });
  }
  process.stdin.resume();
  process.stdout.write(`FIDELITY_APP_READY ${JSON.stringify({
    origin: `http://127.0.0.1:${config.port}`,
    launchCode: host.authoringLaunchCode,
    ...(clipBreakerFixtures ? { clipBreakerFixtures } : {}),
    ...(presentationSeed ? { presentationDocument: presentationSeed.document } : {}),
    ...(presentationMode === "highlights" ? { presentationHighlights: presentationSeedHighlights() } : {}),
  })}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
