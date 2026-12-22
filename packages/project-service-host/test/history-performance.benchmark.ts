// Opt-in #1821 measurement. Run from the pinned, disposable managed checkout:
// npm exec --offline -- tsx packages/project-service-host/test/history-performance.benchmark.ts
// The only production delta is the History reader. Serve the exact pinned main
// reader or the actual candidate asset in alternating fresh Chromium contexts,
// against the same persisted fixture. No application/server state is mocked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser } from "playwright";
import type { CheckpointCreateReceipt } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";

const baseline = "7110b7fac0224f6be05ba0b97ec7663a1f9edd12";
const modulePath = "packages/project-service-host/browser/next/z62-history-data.js";
const baseModule = execFileSync("git", ["show", baseline + ":" + modulePath]);
const candidateModule = readFileSync(new URL("../browser/next/z62-history-data.js", import.meta.url));
const candidate = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const samples = 5;
const wait = { timeout: 30_000 };
type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Mode = "main-reader" | "candidate-reader";
type Read = { path: string; bytes: number; status: number; body: Record<string, unknown> };
const percentile = (values: number[], p: number) => Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]!);
const stats = (reads: Read[]) => ({ requests: reads.length, bytes: reads.reduce((n, read) => n + read.bytes, 0) });
const stamp = (n: number) => "cut" + String(n).padStart(4, "0");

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
  try {
    await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11),
      url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    const errors: string[] = [];
    const reads: Read[] = [];
    let assetLoads = 0;
    const path = "/authoring/projects/" + h.projectId;
    const head = fixture.head.revision;
    const cp = fixture.checkpoints.at(-1)!;
    page.on("pageerror", error => errors.push(error.message));
    await page.route(h.origin + "/next/z62-history-data.js", async route => {
      const real = await route.fetch();
      assert.equal(real.status(), 200);
      assert.deepEqual(await real.body(), candidateModule, "candidate asset matches tracked checkout");
      assetLoads++;
      await route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8",
        body: mode === "main-reader" ? baseModule : candidateModule });
    });
    await page.route(url => url.origin === h.origin && (url.pathname === path + "/history" ||
      url.pathname.startsWith(path + "/history/") || url.pathname === path + "/checkpoints" ||
      url.pathname.startsWith(path + "/checkpoints/")), async route => {
      const request = route.request();
      assert.equal(request.method(), "GET");
      if (latency) await delay(latency);
      // Real fixture authorization and DB reads; route.fetch is not Chromium's
      // Fetch Metadata implementation, so forward the verified same-origin context.
      const response = await route.fetch({ headers: { ...await request.allHeaders(), "sec-fetch-site": "same-origin" } });
      const body = await response.body();
      const url = new URL(request.url());
      reads.push({ path: url.pathname.slice(path.length) + url.search, bytes: body.length,
        status: response.status(), body: JSON.parse(body.toString("utf8")) as Record<string, unknown> });
      await route.fulfill({ response, body });
    });
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor(wait);
    assert.equal(reads.length, 0, "closed History does not read");
    const root = page.locator('[data-z62-history="available"]');
    const revisionRows = root.locator("[data-z62-revision]");
    const checkpointRows = root.locator("[data-r32cp]");
    const start = performance.now();
    await page.locator("button[data-r32hist-btn]").click(wait);
    await root.waitFor(wait);
    await revisionRows.first().waitFor(wait);
    const openMs = performance.now() - start;
    const revisions = (n: number) => Array.from({ length: n }, (_, i) => String(head - i));
    const checkRevisions = async (n: number) =>
      assert.deepEqual(await revisionRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-z62-revision"))), revisions(n));
    await checkRevisions(100);
    assert.deepEqual(await checkpointRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-r32cp"))),
      fixture.checkpoints.map(row => row.checkpointId));
    assert.ok(assetLoads > 0, "actual reader module loaded");
    const opening = reads.splice(0);
    assert.equal(opening.length, 7);
    const historyReads = opening.filter(read => read.path.startsWith("/history?"));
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

    const nextCount = Math.min(head + 1, 120);
    const moreStart = performance.now();
    await root.locator('[data-z62-more="revisions"]').click(wait);
    await root.locator('[data-z62-revision="' + (head - nextCount + 1) + '"]').waitFor({ ...wait, state: "attached" });
    const continuationMs = performance.now() - moreStart;
    await checkRevisions(nextCount);
    const continuation = reads.splice(0);
    assert.deepEqual(continuation.map(read => read.path), ["/history?limit=20&beforeRevision=" + (head - 99)]);
    assert.equal(continuation[0]!.status, 200);
    assert.equal(continuation[0]!.body.projectId, h.projectId);
    for (const row of continuation[0]!.body.revisions as { revision: number; digest: string }[])
      assert.equal(row.digest, fixture.digests.get(row.revision));

    // The supported /next/ checkpoint selection is Compare with now. Measure
    // immutable detail arrival separately from the completed rendered comparison.
    const detailResponse = page.waitForResponse(response => response.url() === h.origin + path + "/checkpoints/" + cp.checkpointId, wait);
    const compareStart = performance.now();
    await root.locator('[data-r32cp="' + cp.checkpointId + '"] [data-r32cp-compare]').click(wait);
    const detail = await detailResponse;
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
    const compared = reads.splice(0);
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
    assert.equal(reads.length, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(await h.documents.getDocument(h.projectId, h.actors.owner!), fixture.head);
    return { openMs, continuationMs, selectionMs, comparisonMs, opening: stats(opening),
      continuation: stats(continuation), selection: stats(selectedReads), comparison: stats(compared),
      latest: head, oldestVisible: head - nextCount + 1, headDigest: fixture.head.digest,
      checkpointId: cp.checkpointId, checkpointRevision: cp.sourceRevision, checkpointDigest: cp.sourceDigest };
  } finally { await context.close(); }
}

const browser = await chromium.launch();
try {
  console.log("HISTORY_BENCH_CONFIG", JSON.stringify({ baseline, candidate, samples, words: 600,
    method: "pinned main reader vs actual candidate reader, same service, same saved DB, alternating fresh Chromium contexts; decoded JSON bytes" }));
  for (const count of [100, 500]) {
    const h = await accountFixture();
    try {
      const fixture = await seed(h, count);
      for (const latency of [0, 50, 150]) {
        const results = { "main-reader": [] as Awaited<ReturnType<typeof measure>>[],
          "candidate-reader": [] as Awaited<ReturnType<typeof measure>>[] };
        for (let i = 0; i < samples; i++) {
          const modes: Mode[] = i % 2 ? ["candidate-reader", "main-reader"] : ["main-reader", "candidate-reader"];
          for (const mode of modes) {
            const value = await measure(browser, h, fixture, mode, latency);
            results[mode].push(value);
            console.log("HISTORY_BENCH_SAMPLE", JSON.stringify({ count, latency, mode, sample: i + 1, ...value }));
          }
        }
        const evidence = (row: Awaited<ReturnType<typeof measure>>) => [row.opening, row.continuation,
          row.selection, row.comparison, row.latest, row.oldestVisible, row.headDigest, row.checkpointId,
          row.checkpointRevision, row.checkpointDigest];
        const expected = evidence(results["main-reader"][0]!);
        for (const row of [...results["main-reader"], ...results["candidate-reader"]])
          assert.deepEqual(evidence(row), expected, "same requests, decoded response bytes and immutable identities in every sample");
        for (const mode of ["main-reader", "candidate-reader"] as const) {
          const rows = results[mode];
          const timings = Object.fromEntries((["openMs", "continuationMs", "selectionMs", "comparisonMs"] as const)
            .map(key => [key, { p50: percentile(rows.map(row => row[key]), .5), p95: percentile(rows.map(row => row[key]), .95) }]));
          console.log("HISTORY_BENCH_REPORT", JSON.stringify({ count, latency, mode, samples, timings,
            requestCountsAndBytes: rows.map(row => [row.opening, row.continuation, row.selection, row.comparison]) }));
        }
      }
    } finally { await h.stop(); }
  }
} finally { await browser.close(); }
