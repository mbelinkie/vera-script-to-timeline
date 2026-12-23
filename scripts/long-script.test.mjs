import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { longScript, createPayload, savePayload, seedLongScript, metrics, check, WORDS_PER_ROW, LEGACY_WORDS_PER_ROW, firstPaintSummary, loadOptions } from "./long-script.mjs";

test("all fixtures have exact sizes, unique tokens, correct offsets and bounded save envelopes", () => {
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const defaultCap = 512 * 1024;
  // The stored-document design limit is stricter than the new save ceiling;
  // keep both whole-document envelopes comfortably within even that bound.
  const storageBound = 8 * 1024 * 1024;
  assert.deepEqual(WORDS_PER_ROW, { 300: 15, 600: 2 });
  assert.deepEqual(LEGACY_WORDS_PER_ROW, { 300: 11, 600: 2 });
  assert.notEqual(longScript(300).projectId, longScript(300, 11).projectId);
  assert.deepEqual(longScript(300), longScript(300, 15));
  for (const [size, words] of [[300, 11], [300, 15], [40, 130], [600, 2]]) {
    const script = longScript(size, words);
    const rows = script.activeDraft.blocks;
    const create = createPayload(script);
    assert.equal(create.document.id, script.id);
    assert.equal(create.document.projectId, script.projectId);
    assert.equal(create.document.activeDraft.blocks.length, 1);
    assert.ok(bytes(create) < defaultCap, "create route must retain the default cap");
    const save = savePayload(script, 0);
    const row = rows[size / 2];
    const command = { document: script, command: { kind: "edit_narration_text", rowId: row.id,
      startOffset: row.text.length, endOffset: row.text.length, insertedText: "testing", editId: save.clientMutationId } };
    for (const envelope of [save, command]) {
      const length = bytes(envelope);
      assert.ok(length < storageBound);
      if (words === LEGACY_WORDS_PER_ROW[size]) assert.ok(length < defaultCap, "preserve the original benchmark load");
      else assert.ok(length > defaultCap, "dense fixture must actually exceed the former save cap");
    }
    const ids = new Set();
    for (const row of rows) {
      assert.equal(row.tokens.length, words);
      assert.deepEqual(row.tokens.map(token => token.value), row.text.split(" "));
      for (const token of row.tokens) {
        assert.equal(row.text.slice(token.startOffset, token.endOffset), token.value);
        ids.add(token.id);
      }
    }
    assert.equal(rows.length, size);
    assert.equal(new Set(rows.map(row => row.id)).size, size);
    assert.equal(ids.size, size * words);
  }
});

test("seed uses small create, full PUT and verifies the saved head", async () => {
  const script = longScript(40, 130);
  const route = `/authoring/projects/${script.projectId}/document`;
  const receipt = { revision: 1, digest: `sha256:${"a".repeat(64)}` };
  const calls = [];
  const session = { async request(path, method = "GET", body) {
    calls.push({ path, method, body });
    if (method === "POST") return { documentRevision: 0 };
    if (method === "PUT") return receipt;
    return { ...receipt, document: script };
  } };
  assert.deepEqual(await seedLongScript(session, script), receipt);
  assert.deepEqual(calls, [
    { path: "/authoring/projects", method: "POST", body: createPayload(script) },
    { path: route, method: "PUT", body: savePayload(script, 0) },
    { path: route, method: "GET", body: undefined },
  ]);
  const stale = { async request(path, method, body) {
    if (method === undefined) return { ...receipt, revision: 0, document: script };
    return session.request(path, method, body);
  } };
  await assert.rejects(seedLongScript(stale, script));
});

function trace(gaps) {
  // One edit and its paint, `gaps.length` scroll passes of three frames, then Undo and its paint.
  const names = [["start", 0], ["Paint", 20]];
  let ts = 100;
  for (const gap of gaps) for (let i = 0; i < 3; i++) names.push(["frame", ts += (i ? gap : 16)]);
  names.push(["undo", ts += 50], ["Paint", ts + 10]);
  return names.map(([name, at]) => ({ name: name === "Paint" ? name : "df-" + name, ts: at * 1000, pid: 1, tid: 2 }));
}

test("trace needs a paint after each edit and rejects a slow frame", () => {
  const events = trace([16]);
  const result = metrics(events, 1, 3);
  assert.equal(result.typing, 20);
  assert.equal(result.undo, 10);
  assert.equal(result.scroll, 16);
  check({ ...result, preserved: true, first: 200 });
  assert.throws(() => metrics(events.slice(0, -1), 1, 3));
  for (const regression of [{ preserved: false }, { first: 3000 }, { scroll: 500 }, { typing: 500 }, { undo: 500 }]) {
    assert.throws(() => check({ ...result, preserved: true, first: 200, ...regression }));
  }
});

test("scroll is the median pass, so one hiccup passes and a real regression fails", () => {
  const hiccup = metrics(trace([16, 16, 400, 16, 16]), 1, 3, 5);
  assert.equal(hiccup.scroll, 16);
  check({ ...hiccup, preserved: true, first: 200 });
  const slow = metrics(trace([16, 90, 90, 16, 90]), 1, 3, 5);
  assert.equal(slow.scroll, 90);
  assert.throws(() => check({ ...slow, preserved: true, first: 200 }));
  assert.throws(() => metrics(trace([16, 16]), 1, 3, 5), "every pass must be traced");
});

test("loaded script paint must be at most 2000 ms for both sizes", () => {
  for (const size of [300, 600]) {
    const healthy = { size, preserved: true, typing: 20, scroll: 16, undo: 10 };
    check({ ...healthy, first: 2000 });
    assert.throws(() => check({ ...healthy, first: 2001 }), /first exceeded 2000 ms/);
  }
});

test("first-paint distribution reports all misses without relaxing the best-of-three budget", () => {
  const summary = firstPaintSummary([2001, 2100, 2500, 999, 1000, 1001]);
  assert.deepEqual(summary, { first: 2001, count: 6, p50: 1001, p95: 2500, max: 2500, over1000: 4, over2000: 3 });
  assert.throws(() => check({ size: 300, preserved: true, typing: 20, scroll: 16, undo: 10, first: summary.first }), /first exceeded 2000 ms/);
  for (const invalid of [[], [1, 2], [1, 2, NaN], [1, 2, -1]]) assert.throws(() => firstPaintSummary(invalid));
});

test("load comparison options preserve defaults and explicitly pin both viewport and density", () => {
  assert.deepEqual(loadOptions({}), { samples: 3, density: 15, selectorStats: true });
  assert.deepEqual(loadOptions({ DF80_LOAD_SAMPLES: "20", DF80_VIEWPORT: "1024x768", DF80_WORDS_300: "11" }),
    { samples: 20, density: 11, selectorStats: true, viewport: { width: 1024, height: 768 } });
  assert.deepEqual(loadOptions({ DF80_VIEWPORT: "1280x800", DF80_SELECTOR_STATS: "0" }), { samples: 3, density: 15, selectorStats: false, viewport: { width: 1280, height: 800 } });
  for (const invalid of [{ DF80_LOAD_SAMPLES: "2" }, { DF80_LOAD_SAMPLES: "101" }, { DF80_LOAD_SAMPLES: "3.5" },
    { DF80_VIEWPORT: "1000x700" }, { DF80_WORDS_300: "12" }, { DF80_SELECTOR_STATS: "false" }]) assert.throws(() => loadOptions(invalid));
});

test("report mode lists an over-budget timing instead of failing, and still enforces Undo", () => {
  const healthy = { size: 600, preserved: true, typing: 20, scroll: 16, undo: 10 };
  assert.deepEqual(check({ ...healthy, first: 2000 }, "report"), []);
  assert.deepEqual(check({ ...healthy, first: 2283 }, "report"), ["first exceeded 2000 ms at 600 rows (2283 ms)"]);
  assert.throws(() => check({ ...healthy, first: 2283 }), /first exceeded 2000 ms/);
  assert.throws(() => check({ ...healthy, preserved: false, first: 200 }, "report"), /Undo replaced an unchanged row/);
});

test("network diagnostic uses nearest-rank p50/p95 and rejects missing measurements", async () => {
  const { percentiles, NETWORK_DELAYS, SCRIPT_SIZES, NETWORK_WORDS_PER_ROW } = await import("./long-script-network.mjs");
  assert.deepEqual(NETWORK_DELAYS, [0, 50, 150]);
  assert.deepEqual(SCRIPT_SIZES, [300, 600]);
  assert.deepEqual(NETWORK_WORDS_PER_ROW, LEGACY_WORDS_PER_ROW);
  assert.deepEqual(percentiles([9, 1, 4, 2]), { count: 4, p50: 2, p95: 9, max: 9 });
  assert.throws(() => percentiles([]));
  assert.throws(() => percentiles([NaN]));
});

test("coalesced save acknowledges prefixes but failed and stale saves do not", async () => {
  const { ackLatencies, maxUnacknowledged } = await import("./long-script-network.mjs");
  const receipt = { revision: 2, digest: "sha256:" + "a".repeat(64) };
  const inputs = [{ at: 100, text: "ab" }, { at: 110, text: "abc" }];
  const requests = [
    { kind: "save", status: 200, ackAt: 90, text: "abc" },
    { kind: "command", status: 200, ackAt: 120, text: "abc" },
    { kind: "save", status: 503, ackAt: 130, text: "abc" },
    { kind: "save", status: 200, ackAt: 150, text: "abc", ...receipt },
  ];
  assert.deepEqual(ackLatencies(inputs, requests), [50, 40]);
  assert.equal(maxUnacknowledged(inputs, requests), 2);
  assert.throws(() => ackLatencies(inputs, [{ ...requests.at(-1), digest: "invalid" }]), /no successful save/);
  assert.throws(() => ackLatencies(inputs, requests.slice(0, -1)), /no successful save/);
  assert.throws(() => ackLatencies(inputs, [{ ...requests.at(-1), text: "ab" }]), /no successful save/);
});

test("browser receipt clock observes parsed successes and unread conflicts on one timeline", async () => {
  const { attachBrowserReceipts, installReceiptClock } = await import("./long-script-network.mjs");
  const route = "/authoring/projects/p/document";
  const digest = `sha256:${"a".repeat(64)}`;
  let now = 10, reads = 0;
  const responses = [
    { status: 200, ok: true, async json() { reads++; now = 40; return { revision: 2, digest }; } },
    { status: 409, ok: false, async json() { throw new Error("conflict body should not be read"); } },
  ];
  const sandbox = { performance: { now: () => now }, fetch: async () => { now += 5; return responses.shift(); } };
  runInNewContext(`(${installReceiptClock.toString()})(${JSON.stringify(route)})`, sandbox);
  const success = await sandbox.fetch(route, { method: "PUT" });
  assert.equal(sandbox.networkReceipts[0].ackAt, null, "headers alone are not a valid save ack");
  assert.deepEqual(await success.json(), { revision: 2, digest });
  now = 50;
  await sandbox.fetch(route, { method: "PUT" });
  assert.equal(reads, 1);
  const observed = Array.from(sandbox.networkReceipts, r => ({ ...r }));
  assert.deepEqual(observed, [
    { kind: "save", status: 200, startedAt: 10, ackAt: 40, revision: 2, digest },
    { kind: "save", status: 409, startedAt: 50, ackAt: 55 },
  ]);
  const records = [{ kind: "save", status: 200, revision: 2, digest }, { kind: "save", status: 409 }];
  attachBrowserReceipts(records, observed);
  assert.deepEqual(records, observed);
  assert.throws(() => attachBrowserReceipts(records, observed.slice(0, 1)), /missing browser save/);
  for (const [change, error] of [[{ status: 201 }, /status mismatch/], [{ revision: 3 }, /revision mismatch/],
    [{ digest: "bad" }, /digest mismatch/], [{ ackAt: null }, /invalid browser receipt/], [{ ackAt: 5 }, /invalid browser receipt/]]) {
    assert.throws(() => attachBrowserReceipts(records, [{ ...observed[0], ...change }, observed[1]]), error);
  }
});

test("network request metrics separate bytes, real service and injected waits", async () => {
  const { summarizeRequests, requestKind } = await import("./long-script-network.mjs");
  assert.equal(requestKind("http://localhost/authoring/command", "POST", "p"), "command");
  assert.equal(requestKind("http://localhost/authoring/projects/p/document", "PUT", "p"), "save");
  assert.equal(requestKind("http://localhost/authoring/projects/p/document", "GET", "p"), null);
  assert.equal(requestKind("http://localhost/authoring/projects/q/document", "PUT", "p"), null);
  const metrics = summarizeRequests([
    { kind: "save", status: 503, requestBytes: 10, responseBytes: 2, serviceMs: null, injectedWaitMs: 50 },
    { kind: "save", status: 200, requestBytes: 10, responseBytes: 5, serviceMs: 12, serverHandlerMs: 8, injectedWaitMs: 51 },
  ]);
  assert.equal(metrics.save.count, 2);
  assert.equal(metrics.save.requestBytes, 20);
  assert.equal(metrics.save.responseBytes, 7);
  assert.deepEqual(metrics.save.statuses, [503, 200]);
  assert.equal(metrics.save.serviceRoundTripMs.p95, 12);
  assert.equal(metrics.save.serverHandlerMs.p95, 8);
  assert.equal(metrics.save.injectedWaitMs.p95, 51);
  assert.equal(metrics.command.serviceRoundTripMs, null);
});

test("network paint trace stays on renderer thread and requires each mark and paint", async () => {
  const { paintLatencies } = await import("./long-script-network.mjs");
  const events = [
    { name: "network-input-0", pid: 1, tid: 2, ts: 1000 },
    { name: "Paint", pid: 1, tid: 2, ts: 1500 },
    { name: "Paint", pid: 1, tid: 3, ts: 2000 },
    { name: "network-visible-0", pid: 1, tid: 2, ts: 4000 },
    { name: "Paint", pid: 1, tid: 2, ts: 5000, dur: 1000 },
    { name: "network-input-1", pid: 1, tid: 2, ts: 10000 },
    { name: "network-visible-1", pid: 1, tid: 2, ts: 11000 },
    { name: "Paint", pid: 1, tid: 2, ts: 13000 },
  ];
  assert.deepEqual(paintLatencies(events, 2), [5, 3]);
  assert.throws(() => paintLatencies(events.slice(0, -1), 2), /no renderer paint/);
  assert.throws(() => paintLatencies(events.filter(e => e.name !== "network-visible-0"), 2), /missing visible text/);
  assert.throws(() => paintLatencies(events, 3), /missing browser input/);
});

test("network saved head oracle rejects stale receipts, false Saved and lost edits", async () => {
  const { assertHead } = await import("./long-script-network.mjs");
  const document = { activeDraft: { blocks: [{ id: "r", text: "edited" }] } };
  const head = { revision: 2, digest: "sha256:" + "a".repeat(64), document };
  const state = { ...head, save: "saved" };
  assert.doesNotThrow(() => assertHead(head, state, 1, "r", "edited"));
  assert.throws(() => assertHead(head, { ...state, revision: 1 }, 1, "r", "edited"));
  assert.throws(() => assertHead(head, { ...state, digest: "sha256:" + "b".repeat(64) }, 1, "r", "edited"));
  assert.throws(() => assertHead({ ...head, digest: "invalid" }, { ...state, digest: "invalid" }, 1, "r", "edited"));
  assert.throws(() => assertHead(head, state, 2, "r", "edited"));
  assert.throws(() => assertHead(head, { ...state, document: { ...document, title: "different" } }, 1, "r", "edited"));
  assert.throws(() => assertHead(head, { ...state, save: "saving" }, 1, "r", "edited"));
  assert.throws(() => assertHead(head, state, 1, "r", "lost"));
});

test("fixture server timing instruments only command and save and preserves response", async () => {
  const { instrumentRequest } = await import("./long-script-network-server.mjs");
  for (const [method, url, measured] of [
    ["POST", "/authoring/command", true], ["PUT", "/authoring/projects/p/document", true],
    ["GET", "/authoring/projects/p/document", false], ["POST", "/elsewhere", false],
  ]) {
    let time = 20;
    const headers = {};
    const response = { setHeader(k, v) { headers[k] = v; }, writeHead(status, originalHeaders) {
      assert.equal(this, response);
      assert.equal(status, 201);
      assert.deepEqual(originalHeaders, { original: "yes" });
      return this;
    } };
    instrumentRequest({ request: { method, url }, response }, () => time);
    time = 33.5;
    assert.equal(response.writeHead(201, { original: "yes" }), response);
    assert.equal(headers["x-vera-benchmark-handler-ms"], measured ? "13.500" : undefined);
  }
});


test("network case selector preserves the default matrix and supports targeted reproduction", async () => {
  const { selectCases } = await import("./long-script-network.mjs");
  assert.equal(selectCases([]).reduce((sum, [, , sizes]) => sum + sizes.length, 0), 8);
  assert.deepEqual(selectCases(["--case", "300:150:conflict", "--case", "600:150:normal"]),
    [[150, "normal", [600]], [150, "conflict", [300]]]);
  assert.throws(() => selectCases(["--case", "600:150:conflict"]), /unknown/);
  assert.throws(() => selectCases(["--case"]), /expected/);
  assert.throws(() => selectCases(["--case", "300:150:conflict", "--case", "300:150:conflict"]), /duplicate/);
});
