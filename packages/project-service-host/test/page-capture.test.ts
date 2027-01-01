// #1179: the capture service an ordinary host runs for itself. Real Chromium, queue, database
// and private folder; only the sockets are replaced, so no website is contacted.
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { chromium } from "playwright";
import { afterEach, beforeEach, expect, it } from "vitest";
import { acquireAuthoringCapture, FileImmutableObjectStore, previewAuthoringCapture, PublicEgressGuard, readPinnedLocalCapture,
  stageAuthoringCapture } from "@vera/public-page-capture";
import { loadPageCaptureConfig, openPageCapture, setUpPageCapture, type PageCaptureParts } from "../src/page-capture.js";
import type { QaPgPool } from "../src/pg-pool.js";
import { accountFixture } from "./account-fixture.js";

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "vera-page-capture-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

const secret = randomBytes(32).toString("hex");
const good = () => ({ version: 1, databaseUrl: "postgresql://capture:synthetic@127.0.0.1:5432/vera_page_capture",
  objectRoot: join(directory, "objects"), secret });
async function configFile(value: unknown, mode = 0o600) {
  const path = join(directory, randomUUID() + ".json");
  await writeFile(path, JSON.stringify(value));
  await chmod(path, mode);
  return path;
}

it("takes only a private, complete file for a separate local capture database and a private folder", async () => {
  await mkdir(join(directory, "objects"), { mode: 0o700 });
  const defaults = await loadPageCaptureConfig(await configFile(good()), []);
  expect(defaults.objectRoot).toBe(good().objectRoot);
  expect(defaults.youtubeWatchCaptureEnabled).toBe(false);
  expect((await loadPageCaptureConfig(await configFile({ ...good(), youtubeWatchCaptureEnabled: true }), [])).youtubeWatchCaptureEnabled).toBe(true);
  await mkdir(join(directory, "open"), { mode: 0o755 });
  await chmod(join(directory, "open"), 0o755);
  for (const [value, mode] of [
    [good(), 0o644], [{ ...good(), secret: "short" }, 0o600], [{ ...good(), extra: 1 }, 0o600], [{ ...good(), youtubeWatchCaptureEnabled: "true" }, 0o600],
    [{ ...good(), databaseUrl: "postgresql://capture:synthetic@db.example.org:5432/vera_page_capture" }, 0o600],
    [{ ...good(), databaseUrl: "postgresql://capture:synthetic@127.0.0.1:5432/vera_stt_qa_account" }, 0o600],
    [{ ...good(), objectRoot: join(directory, "open") }, 0o600], [{ ...good(), objectRoot: join(directory, "missing") }, 0o600],
  ] as const) await expect(loadPageCaptureConfig(await configFile(value, mode), [])).rejects.toThrow("unsafe page capture configuration");
  await expect(loadPageCaptureConfig(await configFile(good()), [directory])).rejects.toThrow("unsafe page capture configuration");
  expect(() => new FileImmutableObjectStore(good().objectRoot, [directory])).toThrow();
});

it("captures a page with its own worker and keeps the exact picture across a restart", async () => {
  const objectRoot = good().objectRoot;
  await mkdir(objectRoot, { mode: 0o700 });
  const db = new PGlite();
  await db.waitReady;
  let tail = Promise.resolve();
  const pool: QaPgPool = { close: () => Promise.resolve(), connect: async () => {
    const turn = tail;
    let done = () => {};
    tail = new Promise<void>(resolve => { done = resolve; });
    await turn;
    return { query: async <R>(sql: string, parameters?: readonly unknown[]) => await db.query<R>(sql, parameters ? [...parameters] : []),
      exec: (sql: string) => db.exec(sql), release: () => { done(); } };
  } };
  const h = await accountFixture();
  const admissions = { held: 0, taken: 0 };
  // Chromium has no sandbox for root, which is who runs some build containers.
  const browserType = process.getuid?.() !== 0 ? chromium : new Proxy(chromium, { get: (target, name) => name === "launch"
    ? (options: Parameters<typeof chromium.launch>[0]) => target.launch({ ...options, chromiumSandbox: false })
    : Reflect.get(target, name) as unknown });
  const parts: PageCaptureParts = { pool, pollMs: 50, browserType, runtime: { evidenceClass: "synthetic", sandbox: "synthetic_fixture" },
    guardFactory: () => new PublicEgressGuard({ resolve: () => Promise.resolve([{ address: "93.184.216.34", family: 4 as const }]) },
      { request: request => Promise.resolve({ status: 200, headers: { "content-type": "text/html" }, remoteAddress: request.pinnedAddress,
        body: Buffer.from("<!doctype html><title>Story</title><h1>A synthetic public story</h1>"),
        tls: { availability: "unavailable" as const, protocol: null, cipher: null, peerCertificateSha256: null, unavailableReason: "No socket." } }) }) };
  const host = { auth: h.auth, documents: h.documents, sourceSha: "a".repeat(40), admit: () => {
    admissions.held++; admissions.taken++;
    return Promise.resolve({ release: () => { admissions.held--; return Promise.resolve(); } });
  } };
  const config = { databaseUrl: good().databaseUrl, objectRoot, secret: Buffer.from(secret, "hex") };
  try {
    // Nothing is made or switched on by starting a host.
    await expect(openPageCapture(config, host, parts)).rejects.toThrow("unsafe page capture configuration");
    expect((await db.query("SELECT 1 FROM pg_class WHERE relname='captures'")).rows).toEqual([]);
    await setUpPageCapture(pool);
    await setUpPageCapture(pool);
    await expect(openPageCapture({ ...config, youtubeWatchCaptureEnabled: true }, host, parts)).rejects.toThrow("unsafe page capture configuration");
    expect((await db.query("SELECT 1 FROM pg_class WHERE relname='capture_revision_pdf_representations'")).rows).toEqual([]);

    const occurrenceId = randomUUID(), document = structuredClone(h.document);
    document.activeDraft.blocks.push({ type: "visual_only", id: randomUUID(), orderKey: "zzzz", version: 1,
      payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "url", url: "https://capture.example.org/story" } },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const saved = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const editor = h.actors.editor!;
    const reference = { projectId: h.projectId, kind: "draft_occurrence" as const, resourceId: saved.id,
      resourceVersionDigest: saved.liveContentHash, occurrenceId };

    const first = await openPageCapture(config, host, parts);
    await expect(acquireAuthoringCapture(first.service, h.projectId, h.actors.outsider!, { commandId: randomUUID(),
      url: "https://capture.example.org/story", regionIntent: { kind: "full_viewport" } })).rejects.toMatchObject({ status: 403 });
    const job = await acquireAuthoringCapture(first.service, h.projectId, editor, { commandId: randomUUID(),
      url: "https://capture.example.org/story", regionIntent: { kind: "full_viewport" } });
    await expect.poll(async () => (await first.service.getJob(h.projectId, job.jobId, editor)).job.state, { timeout: 60_000 })
      .toMatch(/^committed_/u);
    const candidate = await previewAuthoringCapture(first.service, h.projectId, job.jobId, reference, editor);
    const identity = await stageAuthoringCapture(first.service, editor, reference, { commandId: randomUUID(), jobId: job.jobId,
      revisionId: candidate.identity.revisionId, rasterDigest: candidate.identity.rasterDigest,
      acknowledgeWarnings: true, expectedPreviousSelectionId: null });
    await first.close();
    expect(admissions.taken).toBeGreaterThan(0);
    expect(admissions.held).toBe(0);
    expect((await readdir(objectRoot)).some(name => name.includes("partial"))).toBe(false);

    await setUpPageCapture(pool, true);
    await setUpPageCapture(pool, true);
    const second = await openPageCapture({ ...config, youtubeWatchCaptureEnabled: true }, host, parts);
    expect(second.service.youtubeWatchCaptureEnabled).toBe(true);
    const bytes = await readPinnedLocalCapture(second.service, identity, reference, editor);
    expect(bytes.equals(candidate.bytes)).toBe(true);
    // A picture changed on disk is refused, never shown.
    for (const name of await readdir(objectRoot)) await writeFile(join(objectRoot, name), "changed");
    await expect(readPinnedLocalCapture(second.service, identity, reference, editor)).rejects.toThrow();
    await second.close();
  } finally { await h.stop(); await db.close(); }
}, 120_000);
