// Opt-in #1821 measurement; never part of a test run.
//   VERA_BENCH_DATABASE_URL=postgresql://user@127.0.0.1:5432/postgres \
//     npx tsx packages/project-service-host/test/history-performance.benchmark.ts [--samples=20] [--revisions=100,500] [--latency=0,50,150]
// With the URL it creates its own database on that loopback server, reads it
// through the host's own connection pool as the product does, and drops it at
// the end. Without it, the fixture's PGlite answers one connection at a time.
// The only production delta is the History reader. Serve the pinned main reader
// or this checkout's reader in alternating fresh Chromium contexts, against the
// same persisted fixture. No application/server state is mocked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { chromium, type Browser } from "playwright";
import type { CheckpointCreateReceipt } from "@vera/project-documents";
import { createQaPgPool } from "../src/pg-pool.js";
import { accountFixture } from "./account-fixture.js";

const baseline = "7110b7fac0224f6be05ba0b97ec7663a1f9edd12";
const modulePath = "packages/project-service-host/browser/next/z62-history-data.js";
const baseModule = execFileSync("git", ["show", baseline + ":" + modulePath]);
const candidateModule = readFileSync(new URL("../browser/next/z62-history-data.js", import.meta.url));
const candidate = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const flags = new Map(process.argv.slice(2).map(flag => {
  const [, name, value] = /^--(samples|revisions|latency)=([\d,]+)$/u.exec(flag) ?? [];
  assert.ok(name && value, "Unknown option " + flag);
  return [name, value.split(",").map(Number)] as const;
}));
const samples = flags.get("samples")?.[0] ?? 20;
const revisionCounts = flags.get("revisions") ?? [100, 500];
const latencies = flags.get("latency") ?? [0, 50, 150];
const server = process.env.VERA_BENCH_DATABASE_URL;
const wait = { timeout: 30_000 };
type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Mode = "main-reader" | "candidate-reader";
type Read = { path: string; bytes: number; status: number; responseAt: number; body: Record<string, unknown> };
const percentile = (values: number[], p: number) => Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]!);
const stats = (reads: Read[]) => ({ requests: reads.length, bytes: reads.reduce((n, read) => n + read.bytes, 0) });
const stamp = (n: number) => "cut" + String(n).padStart(4, "0");

/** A new database on the given loopback server, read through the host's own pool. */
async function postgres(serverUrl: string) {
  const url = new URL(serverUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "a loopback server only");
  const name = "vera_history_bench_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  await admin.query("CREATE DATABASE " + name);
  url.pathname = "/" + name;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  // The fixture asks its database only for migrations.
  const db = { waitReady: Promise.resolve(), query: (sql: string, values?: unknown[]) => client.query(sql, values),
    exec: async (sql: string) => { await client.query(sql); return []; } } as unknown as PGlite;
  const pool = createQaPgPool({ databaseUrl: url.href } as Parameters<typeof createQaPgPool>[0]);
  return { db, pool: { ...pool, close: async () => {
    await pool.close();
    await client.end();
    await admin.query("DROP DATABASE " + name);
    await admin.end();
  } } };
}

async function seed(h: Fixture, count: number) {
  const actor = h.actors.owner!;
  const row = h.document.activeDraft.blocks[0];
  assert.ok(row?.type === "narration" && row.tokens[0]);
  // Fixed-width first token changes on each save; stable word IDs and anchors.
  // 600 generated words (~4.2k characters), retained in every saved revision.
  const words = Array.from({ length: 600 }, (_, i) => i === 0 ? stamp(1) : "word" + String(i).padStart(3, "0"));
  const tokens = words.map((value, i) => ({ id: i === 0 ? row.tokens[0]!.id : randomUUID(), value,
    startOffset: i * 8, endOffset: i * 8 + 7 }));
  const digests = new Map<number, string>();
  const checkpoints: CheckpointCreateReceipt[] = [];
  const checkpointAt = new Set(Array.from({ length: 30 }, (_, i) => 1 + Math.floor(i * (count - 2) / 29)));
  for (let revision = 1; revision <= count; revision++) {
    const text = [stamp(revision), ...words.slice(1)].join(" ");
    const receipt = await h.documents.putDocument(h.projectId, actor, {
      expectedRevision: revision - 1, clientMutationId: randomUUID(),
      document: { ...h.document, activeDraft: { ...h.document.activeDraft, blocks: [
        { ...row, version: revision + 1, text, tokens: [{ ...tokens[0]!, value: stamp(revision) }, ...tokens.slice(1)] },
      ] } },
    });
    assert.equal(receipt.revision, revision);
    digests.set(revision, receipt.digest);
    if (checkpointAt.has(revision)) {
      const checkpoint = await h.documents.createCheckpoint(h.projectId, actor, {
        checkpointId: randomUUID(), clientMutationId: randomUUID(), name: "Generated cut " + revision, sourceRevision: revision,
      });
      assert.equal(checkpoint.sourceDigest, receipt.digest);
      checkpoints.push(checkpoint);
    }
  }
  const head = await h.documents.getDocument(h.projectId, actor);
  assert.equal(head.revision, count);
  assert.equal(head.digest, digests.get(count));
  digests.set(0, (await h.documents.getDocumentRevision(h.projectId, actor, 0)).digest);
  checkpoints.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.checkpointId.localeCompare(a.checkpointId));
  assert.equal(checkpoints.length, 30);
  return { head, digests, checkpoints };
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function measure(browser: Browser, h: Fixture, fixture: Seed, mode: Mode, latency: number) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  let stage = "setup";
  const pendingReads: Promise<Read | null>[] = [];
  const requests: { path: string; startedAt: number }[] = [];
  const instrumentationErrors: unknown[] = [];
  try {
    await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11),
      url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    const errors: string[] = [];
    let assetLoads = 0;
    const path = "/authoring/projects/" + h.projectId;
    const head = fixture.head.revision;
    const cp = fixture.checkpoints.at(-1)!;
    page.on("pageerror", error => errors.push(error.message));
    await page.route(h.origin + "/next/z62-history-data.js", async route => {
      try {
        const real = await route.fetch();
        try {
          assert.equal(real.status(), 200);
          assert.deepEqual(await real.body(), candidateModule, "candidate asset matches tracked checkout");
          assetLoads++;
          await route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8",
            body: mode === "main-reader" ? baseModule : candidateModule });
        } finally { await real.dispose(); }
      } catch (error) {
        instrumentationErrors.push(error);
        await route.abort().catch(() => {});
      }
    });
    const isHistory = (url: URL) => url.origin === h.origin && (url.pathname === path + "/history" ||
      url.pathname.startsWith(path + "/history/") || url.pathname === path + "/checkpoints" ||
      url.pathname.startsWith(path + "/checkpoints/"));
    const relative = (url: URL) => url.pathname.slice(path.length) + url.search;
    page.on("request", request => {
      const url = new URL(request.url());
      if (isHistory(url)) requests.push({ path: relative(url), startedAt: performance.now() });
    });
    page.on("requestfailed", request => {
      if (isHistory(new URL(request.url()))) instrumentationErrors.push(new Error(request.failure()?.errorText ?? "History GET failed"));
    });
    await page.route(isHistory, async route => {
      try {
        assert.equal(route.request().method(), "GET");
        if (latency) await delay(latency);
        // Keep the real Chromium request, including native Fetch Metadata.
        // Do not replay each GET through Playwright's APIRequestContext.
        await route.continue();
      } catch (error) {
        instrumentationErrors.push(error);
        await route.abort().catch(() => {});
      }
    });
    page.on("response", response => {
      const url = new URL(response.url());
      if (!isHistory(url)) return;
      // Record arrival order synchronously; await each decoded body before
      // checking that stage. A rejected observer must never crash the process
      // during context teardown or hide the original assertion/timeout.
      const responseAt = performance.now();
      pendingReads.push(response.body().then(body => ({ path: relative(url), responseAt,
        bytes: body.length, status: response.status(), body: JSON.parse(body.toString("utf8")) as Record<string, unknown> }))
        .catch((error: unknown) => { instrumentationErrors.push(error); return null; }));
    });
    const drainReads = async () => {
      const batch = await Promise.all(pendingReads.splice(0));
      assert.deepEqual(instrumentationErrors, [], "browser measurement instrumentation");
      const reads = batch.filter((read): read is Read => read !== null);
      assert.deepEqual(reads.map(read => read.path).sort(), requests.splice(0).map(request => request.path).sort(),
        "every issued History GET has exactly one observed response");
      return reads;
    };
    stage = "page ready";
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor(wait);
    assert.equal(pendingReads.length, 0, "closed History does not read");
    assert.equal(requests.length, 0, "closed History does not issue requests");
    const root = page.locator('[data-z62-history="available"]');
    const revisionRows = root.locator("[data-z62-revision]");
    const checkpointRows = root.locator("[data-r32cp]");
    // Check on every frame. A locator's own retries back off to 500 ms, which
    // would round these times by more than the difference being measured.
    const shown = (selector: string) => page.waitForFunction(one => !!document.querySelector(one), selector, { ...wait, polling: "raf" });
    stage = "open History";
    const start = performance.now();
    await page.locator("button[data-r32hist-btn]").click(wait);
    await shown('[data-z62-history="available"] [data-z62-revision]');
    const openMs = performance.now() - start;
    const revisions = (n: number) => Array.from({ length: n }, (_, i) => String(head - i));
    const checkRevisions = async (n: number) =>
      assert.deepEqual(await revisionRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-z62-revision"))), revisions(n));
    await checkRevisions(100);
    assert.deepEqual(await checkpointRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-r32cp"))),
      fixture.checkpoints.map(row => row.checkpointId));
    assert.ok(assetLoads > 0, "actual reader module loaded");
    const openRequests = [...requests];
    const opening = await drainReads();
    assert.equal(opening.length, 7);
    // A page read early may answer before the one above it; the set is exact either way.
    const cursor = (read: { path: string }) => Number(/=(\d+)$/u.exec(read.path.split("&")[1] ?? "")?.[1] ?? Infinity);
    const historyReads = opening.filter(read => read.path.startsWith("/history?")).sort((a, b) => cursor(b) - cursor(a));
    assert.deepEqual(historyReads.map(read => read.path), Array.from({ length: 5 }, (_, i) =>
      "/history?limit=20" + (i ? "&beforeRevision=" + (head - 20 * i + 1) : "")));
    for (const read of historyReads) {
      assert.equal(read.status, 200);
      assert.equal(read.body.projectId, h.projectId);
      for (const row of read.body.revisions as { revision: number; digest: string }[]) assert.equal(row.digest, fixture.digests.get(row.revision));
    }
    const checkpointReads = opening.filter(read => read.path.startsWith("/checkpoints?"));
    assert.equal(checkpointReads.length, 2);
    assert.deepEqual(checkpointReads.flatMap(read => (read.body.checkpoints as CheckpointCreateReceipt[]).map(row =>
      [row.checkpointId, row.sourceRevision, row.sourceDigest])),
    fixture.checkpoints.map(row => [row.checkpointId, row.sourceRevision, row.sourceDigest]));
    assert.ok(checkpointReads.every(read => read.status === 200 && read.body.projectId === h.projectId));
    const lastRevisionResponse = Math.max(...historyReads.map(read => read.responseAt));
    const firstCheckpointStart = openRequests.find(request => request.path === "/checkpoints?limit=20")!.startedAt;
    // Separate navigation/render cost from the actual request interval. This
    // is diagnostic evidence, not a replacement for the visible-open metric.
    const openBeforeFirstRequestMs = Math.min(...openRequests.map(request => request.startedAt)) - start;
    const openRequestSpanMs = Math.max(...opening.map(read => read.responseAt)) - start - openBeforeFirstRequestMs;
    const openAfterLastResponseMs = openMs - openBeforeFirstRequestMs - openRequestSpanMs;
    const checkpointLeadMs = lastRevisionResponse - firstCheckpointStart;
    const firstPageMs = opening.find(read => read.path === "/history?limit=20")!.responseAt - openRequests[0]!.startedAt;
    assert.equal(checkpointLeadMs > 0, mode === "candidate-reader",
      "only the candidate reads checkpoints before the last opening revision response");

    stage = "continue revisions";
    const nextCount = Math.min(head + 1, 120);
    const moreStart = performance.now();
    await root.locator('[data-z62-more="revisions"]').click(wait);
    await shown('[data-z62-revision="' + (head - nextCount + 1) + '"]');
    const continuationMs = performance.now() - moreStart;
    await checkRevisions(nextCount);
    const continuation = await drainReads();
    assert.deepEqual(continuation.map(read => read.path), ["/history?limit=20&beforeRevision=" + (head - 99)]);
    assert.equal(continuation[0]!.status, 200);
    assert.equal(continuation[0]!.body.projectId, h.projectId);
    for (const row of continuation[0]!.body.revisions as { revision: number; digest: string }[])
      assert.equal(row.digest, fixture.digests.get(row.revision));

    // The supported /next/ checkpoint selection is Compare with now. Measure
    // immutable detail arrival separately from the completed rendered comparison.
    stage = "select checkpoint and compare";
    const compareStart = performance.now();
    const [detail] = await Promise.all([
      page.waitForResponse(response => response.url() === h.origin + path + "/checkpoints/" + cp.checkpointId, wait),
      root.locator('[data-r32cp="' + cp.checkpointId + '"] [data-r32cp-compare]').click(wait),
    ]);
    assert.equal(detail.status(), 200);
    const selected = await detail.json() as CheckpointCreateReceipt;
    const selectionMs = performance.now() - compareStart;
    assert.equal(selected.checkpointId, cp.checkpointId);
    assert.equal(selected.sourceRevision, cp.sourceRevision);
    assert.equal(selected.sourceDigest, cp.sourceDigest);
    const comparison = root.locator("[data-z62-comparison]");
    await comparison.getByText("Compare saved revision " + cp.sourceRevision + " with saved revision " + head, { exact: true }).waitFor(wait);
    await comparison.getByText("Before: " + stamp(cp.sourceRevision), { exact: false }).waitFor(wait);
    await comparison.getByText("After: " + stamp(head), { exact: false }).waitFor(wait);
    const comparisonMs = performance.now() - compareStart;
    const compared = await drainReads();
    const selectedReads = compared.filter(read => read.path === "/checkpoints/" + cp.checkpointId);
    const comparisonReads = compared.filter(read => read.path !== "/checkpoints/" + cp.checkpointId);
    assert.equal(selectedReads.length, 1);
    assert.deepEqual(comparisonReads.map(read => read.path).sort(), [
      "/history/" + cp.sourceRevision, "/history/" + head, "/history/compare?fromRevision=" + cp.sourceRevision + "&toRevision=" + head,
    ].sort());
    assert.ok(compared.every(read => read.status === 200));
    const diff = comparisonReads.find(read => read.path.startsWith("/history/compare?"))!;
    assert.deepEqual([diff.body.from, diff.body.to].map(value => {
      const item = value as { revision: number; digest: string }; return [item.revision, item.digest];
    }), [[cp.sourceRevision, cp.sourceDigest], [head, fixture.head.digest]]);
    assert.equal(pendingReads.length, 0);
    assert.equal(requests.length, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(await h.documents.getDocument(h.projectId, h.actors.owner!), fixture.head);
    return { openMs, continuationMs, selectionMs, comparisonMs, openBeforeFirstRequestMs, openRequestSpanMs,
      openAfterLastResponseMs, checkpointLeadMs, firstPageMs, opening: stats(opening),
      continuation: stats(continuation), selection: stats(selectedReads), comparison: stats(compared),
      latest: head, oldestVisible: head - nextCount + 1, headDigest: fixture.head.digest,
      checkpointId: cp.checkpointId, checkpointRevision: cp.sourceRevision, checkpointDigest: cp.sourceDigest };
  } catch (error) {
    console.error("HISTORY_BENCH_FAILURE", { count: fixture.head.revision, mode, latency, stage, instrumentationErrors, error });
    throw error;
  } finally {
    // Let in-flight route callbacks finish before disposing their context.
    // Observer promises always settle, including on cancellation.
    try { await Promise.all(context.pages().map(page => page.unrouteAll({ behavior: "wait" }))); }
    finally { await context.close(); await Promise.all(pendingReads); }
  }
}

const browser = await chromium.launch();
const timed = ["openMs", "continuationMs", "selectionMs", "comparisonMs",
  "openBeforeFirstRequestMs", "openRequestSpanMs", "openAfterLastResponseMs"] as const;
type Sample = Awaited<ReturnType<typeof measure>>;
try {
  console.log("HISTORY_BENCH_CONFIG", JSON.stringify({ baseline, candidate, samples, words: 600, database: server ? "PostgreSQL" : "PGlite" }));
  for (const count of revisionCounts) {
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      false, undefined, undefined, undefined, server ? await postgres(server) : undefined);
    try {
      const fixture = await seed(h, count);
      await measure(browser, h, fixture, "main-reader", 0); // Warm the host; not counted.
      for (const latency of latencies) {
        const pairs: Record<Mode, Sample>[] = [];
        for (let i = 0; i < samples; i++) {
          const pair = {} as Record<Mode, Sample>;
          for (const mode of (i % 2 ? ["candidate-reader", "main-reader"] : ["main-reader", "candidate-reader"]) as Mode[]) {
            pair[mode] = await measure(browser, h, fixture, mode, latency);
            console.log("HISTORY_BENCH_SAMPLE", JSON.stringify({ count, latency, mode, sample: i + 1, ...pair[mode] }));
          }
          pairs.push(pair);
        }
        const evidence = (row: Sample) => [row.opening, row.continuation,
          row.selection, row.comparison, row.latest, row.oldestVisible, row.headDigest, row.checkpointId,
          row.checkpointRevision, row.checkpointDigest];
        const expected = evidence(pairs[0]!["main-reader"]);
        for (const pair of pairs) for (const row of Object.values(pair))
          assert.deepEqual(evidence(row), expected, "same requests, decoded response bytes and immutable identities in every sample");
        // p50/p95 of each reader, and how each pair of neighbouring samples differs.
        const timings = Object.fromEntries(timed.map(key => {
          const values = (mode: Mode) => pairs.map(pair => pair[mode][key]);
          const saved = pairs.map(pair => pair["main-reader"][key] - pair["candidate-reader"][key]);
          const pair = (mode: Mode) => [percentile(values(mode), .5), percentile(values(mode), .95)];
          return [key, { main: pair("main-reader"), candidate: pair("candidate-reader"),
            savedP50: percentile(saved, .5), fasterPairs: saved.filter(ms => ms > 0).length }];
        }));
        console.log("HISTORY_BENCH_REPORT", JSON.stringify({ count, latency, samples, timings,
          requestCountsAndBytes: { opening: expected[0], continuation: expected[1], selection: expected[2], comparison: expected[3] } }));
      }
    } finally { await h.stop(); }
  }
} finally { await browser.close(); }
