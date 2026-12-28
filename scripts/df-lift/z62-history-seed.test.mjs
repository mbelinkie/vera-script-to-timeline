/* global URL, setImmediate, structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { loadFidelityInputs, VIEWPORTS } from "../visual-fidelity.mjs";
import { discoverStateHooks, resolveState, selectPairs } from "./measure-region.mjs";
import { loadSeedChecks } from "./seed-dispatch.mjs";
import { historyRegionId, historySelector, darkSelectors } from "./z62-history.measure-state.mjs";
import { seedHistoryCheckpoints } from "../seed-design-script.mjs";
import { checkpointOracle, historyOracle, fetchRestoreForLostResponse, verifySeedCheckpoints, withHeldHistorySave,
  waitForHistorySave, waitForHistoryRemount } from "./97-z62-history.seed-check.mjs";

test("Z62 save and remount wait for resolved async readiness, not the first Promise", async () => {
  for (const [wait, expected] of [
    [waitForHistorySave, { rowId: "row", text: "Original third", revision: 127 }],
    [waitForHistoryRemount, 126],
  ]) {
    let polls = 0, delays = 0;
    const probe = async (predicate, arg) => {
      assert.deepEqual(arg, expected);
      assert.equal(predicate.constructor.name, "AsyncFunction");
      return ++polls === 3;
    };
    const page = {
      // Model Playwright's first-predicate Promise being truthy before it resolves.
      waitForFunction: async (predicate, arg) => probe(predicate, arg),
      evaluate: probe,
      waitForTimeout: async () => { delays++; },
    };
    await wait(page, expected);
    assert.equal(polls, 3, "a false async readiness result must not release the persistence assertion");
    assert.equal(delays, 2);
  }
});

test("Z62 owns the complete locked History region and the exact selected measure plan", async () => {
  const inputs = await loadFidelityInputs();
  const regions = inputs.regions.regions.filter(r => r.id.includes("dfz-z62-"));
  assert.deepEqual(regions.map(r => r.id), [historyRegionId]);
  const [region] = regions;
  assert.equal(region.status, "pending");
  assert.equal(region.authority, "s03-r36");
  assert.deepEqual(region.reference, { design: "s03-r36", entry: "default" });
  assert.equal(region.state, "s03.history");
  assert.equal(region.design.selector, "#r32-history");
  assert.equal(region.app.selector, historySelector);
  assert.equal(region.app.state, "next-project");
  const state = inputs.states.states.find(s => s.id === region.state);
  assert.equal(state.design, "s03-r36");
  assert.ok(state.setup.some(step => step.target.selector === "[data-r32hist-btn]"));
  const pairs = selectPairs(regions, VIEWPORTS, { regions: [historyRegionId] });
  assert.deepEqual(pairs.map(p => p.viewport), ["1280x800", "1024x768"]);
  const hooks = await discoverStateHooks();
  assert.equal(hooks.filter(h => h.matches(region)).length, region.app.unreachable ? 0 : 1);
  const plan = resolveState(region, hooks);
  if (region.app.unreachable) {
    assert.equal(plan, null);
  } else {
    assert.deepEqual(Object.keys(plan).sort(), ["label", "query", "verify"]);
    assert.deepEqual(plan.query, { float: "history" });
    assert.equal(resolveState({ ...region, state: "s03.default-unknown" }, hooks), null);
    for (const viewport of Object.keys(VIEWPORTS)) {
      let count = 1, dark = 0, rows = 1, form = 1, transient = 0, cards = 2, approved = 1, pending = 1;
      const attrs = { "data-df-lift": "z62-history", "data-df-variant": viewport, "data-z62-history": "available" };
      const page = { locator(selector) {
        if (selector === darkSelectors) return { count: async () => dark };
        assert.equal(selector, historySelector);
        return { count: async () => count, getAttribute: async key => attrs[key],
          locator: selector => {
            if (selector === "[data-z62-revision]") return { count: async () => rows };
            if (selector === "[data-r32cp]") return { count: async () => cards };
            if (selector === '[data-z62-approved="true"]') return { count: async () => approved };
            if (selector === '[data-z62-approved="false"]') return { count: async () => pending };
            if (selector === "[data-r32cp-form]") return { count: async () => form };
            assert.equal(selector, "[data-z62-comparison], [data-z62-restore-confirmation]");
            return { count: async () => transient };
          } };
      } };
      await plan.verify({ page, viewport });
      cards = 1;
      await assert.rejects(plan.verify({ page, viewport }), /two real checkpoint cards/);
      cards = 2; approved = 0;
      await assert.rejects(plan.verify({ page, viewport }), /one approval/);
      approved = 1; pending = 0;
      await assert.rejects(plan.verify({ page, viewport }), /one approval/);
      pending = 1; dark = 1;
      await assert.rejects(plan.verify({ page, viewport }), /only floating dialog/);
      dark = 0; form = 0;
      await assert.rejects(plan.verify({ page, viewport }), /initial History dialog/);
      form = 1; transient = 1;
      await assert.rejects(plan.verify({ page, viewport }), /initial History dialog/);
      transient = 0; rows = 0;
      await assert.rejects(plan.verify({ page, viewport }), /populated History/);
      rows = 1; attrs["data-z62-history"] = "unavailable";
      await assert.rejects(plan.verify({ page, viewport }), /populated History/);
      attrs["data-z62-history"] = "available"; attrs["data-df-lift"] = "wrong";
      await assert.rejects(plan.verify({ page, viewport }), /wrong seeded state/);
      attrs["data-df-lift"] = "z62-history"; count = 2;
      await assert.rejects(plan.verify({ page, viewport }), /matched 2 elements/);
    }
  }
  const selected = await loadSeedChecks(new URL(".", import.meta.url),
    new URL("../../packages/project-service-host/browser/next/", import.meta.url),
    { only: ["z62", "z70", "z72"] });
  assert.deepEqual(selected.map(check => check.id).sort(), ["z62-history", "z70-dark-panel", "z72-lower-third"]);
});

const projectId = "12345678-1234-1234-1234-123456789abc";
const digest = "sha256:" + "b".repeat(64);
const saved = { projectId, revision: 1, digest };
const url = "http://localhost:12345/authoring/projects/" + projectId + "/history?limit=20";
const row = revision => ({ revision, expectedRevision: revision === 0 ? null : revision - 1,
  actorId: "test-actor-" + revision, actorDisplayName: revision === 0 ? "Mira" : "Dana", changeSummary: "Created script", clientMutationId: "test-save-" + revision,
  digest, createdAt: "2026-12-09T12:00:00Z", restoreOrigin: null });
const body = () => ({ projectId, nextBeforeRevision: null, revisions: [
  { ...row(1), restoreOrigin: { checkpointId: projectId, sourceRevision: 0, sourceDigest: digest } }, row(0),
] });
const response = (payload, status = 200, target = url) => ({
  url: target, status, response: { json: async () => payload },
});

test("response oracle uses actual response content rather than product projection or design samples", async () => {
  const actual = await historyOracle([response(null, 200, "http://localhost:12345/next/app.js"), response(body())], url, saved);
  assert.deepEqual(actual, { status: "available", rows: [
    { revision: "1", text: "Revision 1 · Dana · 07:00", bar: "rgb(169, 139, 208)", detail: "Restored from revision 0" },
    { revision: "0", text: "Revision 0 · Mira · 07:00", bar: "rgb(111, 155, 209)", detail: "Created script" },
  ], nextBeforeRevision: null });
  assert.deepEqual(await historyOracle([response({ ...body(), revisions: [] })], url, saved),
    { status: "available", rows: [], nextBeforeRevision: null });
  for (const [status, reason] of [[403, "History read returned HTTP 403"], [500, "History read returned HTTP 500"]]) {
    assert.deepEqual(await historyOracle([response(null, status)], url, saved), { status: "unavailable", reason, rows: [] });
  }
  const malformed = response(null);
  malformed.response.json = async () => { throw Error("malformed"); };
  assert.deepEqual(await historyOracle([malformed], url, saved),
    { status: "unavailable", reason: "History response was not JSON", rows: [] });
  for (const [mutate, reason] of [
    [b => { b.projectId = "another"; }, "Invalid history receipt"],
    [b => { b.revisions[0].digest = "sha256:" + "a".repeat(64); }, "History does not match saved head"],
    [b => { b.revisions.reverse(); }, "Invalid or inconsistent history revision"],
    [b => { b.revisions[1].actorId = ""; }, "Invalid or inconsistent history revision"],
    [b => { b.revisions[0].restoreOrigin.sourceRevision = 1; }, "Invalid restore attribution"],
    [b => { b.nextBeforeRevision = 1; }, "Invalid history cursor"],
  ]) {
    const payload = body();
    mutate(payload);
    assert.deepEqual(await historyOracle([response(payload)], url, saved), { status: "unavailable", reason, rows: [] });
  }
  for (const responses of [[], [response(body()), response(body())],
    [response(body(), 200, url.replace("history", "checkpoints"))]]) {
    await assert.rejects(historyOracle(responses, url, saved), /one actual history response/);
  }
});

test("seed oracle proves all bounded History continuation pages and their order", async () => {
  const head = { ...saved, revision: 24 };
  const first = { projectId, nextBeforeRevision: 5, revisions: Array.from({ length: 20 }, (_, i) => row(24 - i)) };
  const last = { projectId, nextBeforeRevision: null, revisions: Array.from({ length: 5 }, (_, i) => row(4 - i)) };
  const actual = await historyOracle([response(first), response(last, 200, url + "&beforeRevision=5")], url, head);
  assert.equal(actual.status, "available");
  assert.deepEqual(actual.rows.map(r => Number(r.revision)), Array.from({ length: 25 }, (_, i) => 24 - i));
  assert.equal(actual.nextBeforeRevision, null);
  await assert.rejects(historyOracle([response(first)], url, head), /continuation pages/);
  await assert.rejects(historyOracle([response(first), response(last, 200, url + "&beforeRevision=4")], url, head), /per cursor/);
  const cpURL = url.replace("history", "checkpoints");
  assert.deepEqual(await checkpointOracle([response({ projectId, checkpoints: [], nextBeforeCheckpointId: null }, 200, cpURL)], cpURL,
    { ...head, document: { id: projectId } }), { rows: [], nextBeforeCheckpointId: null });
});

test("seed oracles accept one read of the rest of the opening, and no other page size", async () => {
  const head = { ...saved, revision: 120, document: { id: projectId } };
  const sized = (limit, cursor) => url.replace("limit=20", "limit=" + limit) + (cursor ? "&beforeRevision=" + cursor : "");
  const page = (top, n) => ({ projectId, nextBeforeRevision: top - n + 1, revisions: Array.from({ length: n }, (_, i) => row(top - i)) });
  const read = pages => historyOracle(pages.map(([limit, cursor, body]) => response(body, 200, sized(limit, cursor))), url, head);
  const actual = await read([[20, 0, page(120, 20)], [80, 101, page(100, 80)]]);
  assert.deepEqual([actual.status, actual.rows.length, actual.nextBeforeRevision], ["available", 100, 21]);
  assert.equal((await read(Array.from({ length: 5 }, (_, i) => [20, i ? 121 - i * 20 : 0, page(120 - i * 20, 20)]))).rows.length, 100);
  await assert.rejects(read([[100, 0, page(120, 100)]]), /20 rows or the rest/);
  await assert.rejects(read([[20, 0, page(120, 20)], [100, 101, page(100, 100)]]), /20 rows or the rest/);
  assert.equal((await read([[20, 0, page(120, 20)], [80, 101, page(100, 79)]])).reason, "Invalid history cursor");
  await assert.rejects(read([[20, 0, page(120, 20)], [20, 101, page(100, 20)]]), /continuation pages/);
});

test("disposable History seed passes the actual project creation document gate", () => {
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { disposableHistoryDocument } from "./scripts/df-lift/97-z62-history.seed-check.mjs";
    import { checkedDocument } from "./packages/project-documents/src/model.ts";
    const fixture = disposableHistoryDocument();
    assert.deepEqual(checkedDocument(fixture, fixture.projectId).document, fixture);
    const originalInvalidShape = structuredClone(fixture);
    delete originalInvalidShape.activeDraft.blocks[1].primaryVisualSequence;
    assert.throws(() => checkedDocument(originalInvalidShape, fixture.projectId), /Invalid typed authoring document/);
  `], { cwd: new URL("../../", import.meta.url), stdio: "pipe" });
});

test("lost-response setup forwards original enrolled browser headers and returns the real receipt", async () => {
  const origin = "http://localhost:12345";
  const headers = { "x-vera-authoring": "1", "x-vera-session": "synthetic-proof",
    "content-type": "application/json", origin };
  const receipt = { revision: 3, duplicateDelivery: false };
  const calls = [];
  const route = {
    request: () => ({ url: () => origin + "/authoring/projects/p/checkpoints/c/restore",
      method: () => "POST", allHeaders: async () => headers }),
    fetch: async options => {
      calls.push(options);
      // Model the host rejecting APIRequestContext's missing Fetch Metadata.
      const accepted = options?.headers?.["sec-fetch-site"] === "same-origin" &&
        options.headers["x-vera-session"] === headers["x-vera-session"];
      return { status: () => accepted ? 200 : 403, json: async () => accepted ? receipt : { error: "same_origin_required" } };
    },
  };
  assert.deepEqual(await fetchRestoreForLostResponse(route, origin), { status: 200, receipt });
  assert.deepEqual(calls, [{ headers: { ...headers, "sec-fetch-site": "same-origin" } }]);
  headers["sec-fetch-site"] = "cross-site";
  await assert.rejects(fetchRestoreForLostResponse(route, origin));
  assert.equal(calls.length, 1, "cross-site requests are not rewritten and sent");
});

test("independent checkpoint oracle validates time then UUID across exclusive pages", async () => {
  const cpURL = url.replace("history", "checkpoints");
  const head = { ...saved, document: { id: projectId } };
  const cp = (n, createdAt) => ({ checkpointId: "12345678-1234-4234-8234-" +
    n.toString(16).padStart(12, "0"), documentId: projectId, name: "Cut " + n,
    sourceRevision: 0, sourceDigest: digest, createdBy: projectId, createdAt, approval: null });
  const newest = "2026-12-03T00:00:00.000Z", tie = "2026-12-02T00:00:00.000Z", old = "2026-12-01T00:00:00.000Z";
  const ordered = [cp(1, newest), ...Array.from({ length: 20 }, (_, i) => cp(30 - i, tie)), cp(99, old)];
  const cursor = ordered[19].checkpointId;
  const first = { projectId, checkpoints: ordered.slice(0, 20), nextBeforeCheckpointId: cursor };
  const last = { projectId, checkpoints: ordered.slice(20), nextBeforeCheckpointId: null };
  const oracle = (a, b) => checkpointOracle([response(a, 200, cpURL),
    response(b, 200, cpURL + "&beforeCheckpointId=" + cursor)], cpURL, head);
  const actual = await oracle(first, last);
  assert.deepEqual(actual.rows.map(r => r.id), ordered.map(r => r.checkpointId));
  assert.equal(actual.nextBeforeCheckpointId, null);
  for (const checkpoints of [
    [cp(100, newest)], [cp(100, tie)], [{ ...ordered[0], createdAt: old }],
    [{ ...ordered[20], createdAt: "bad date" }], [], [...last.checkpoints].reverse(),
  ]) await assert.rejects(oracle(first, { ...last, checkpoints }));
  await assert.rejects(oracle({ ...first, checkpoints: [...first.checkpoints].reverse() }, last));
  await assert.rejects(oracle({ ...first, nextBeforeCheckpointId: ordered[0].checkpointId }, last));
  await assert.rejects(oracle(first, { ...last, projectId: "foreign" }));
});

// Model the CI route takeover and duplicate delivery without Chromium timing.
function heldSavePage({ duplicate = false, publishRequest = true, continueError = null } = {}) {
  let handler, pending, requestSeen, handled = false, failure;
  const calls = [];
  const documentURL = "http://localhost:12345/authoring/projects/p/document";
  const request = { url: () => documentURL, method: () => "PUT" };
  const route = { request: () => request, continue: async () => {
    await new Promise(resolve => setImmediate(resolve));
    if (handled) throw new Error("route.continue: Route is already handled!");
    if (continueError) throw continueError;
    handled = true;
    calls.push("continue");
  } };
  const editor = {
    route: async (url, fn) => { assert.equal(url, documentURL); handler = fn; },
    waitForRequest: () => new Promise((resolve, reject) => {
      if (publishRequest) requestSeen = resolve;
      else setImmediate(() => reject(new Error("request event not published while held")));
    }),
    unroute: async (url, fn) => {
      assert.equal(url, documentURL);
      assert.equal(fn, handler);
      calls.push("unroute");
      if (pending && !handled) handled = true;
    },
  };
  return {
    editor, documentURL, calls,
    trigger: async () => {
      calls.push("type");
      const tasks = [handler(route)];
      if (duplicate) tasks.push(handler(route));
      pending = Promise.all(tasks).catch(error => { failure = error; });
      requestSeen?.(request);
    },
    inspect: async () => {
      assert.equal(handled, false, "the actual save remains held during assertions");
      calls.push("inspect");
    },
    finished: async () => { await pending; return failure; },
  };
}

test("held History save drains its continuation before removing the route", async () => {
  const s = heldSavePage();
  await withHeldHistorySave(s.editor, s.documentURL, s.trigger, s.inspect);
  assert.equal(await s.finished(), undefined);
  assert.deepEqual(s.calls, ["type", "inspect", "continue", "unroute"]);
});

test("held History save observes interception without a separate request event and handles duplicates once", async () => {
  const s = heldSavePage({ publishRequest: false, duplicate: true });
  await withHeldHistorySave(s.editor, s.documentURL, s.trigger, s.inspect);
  assert.equal(await s.finished(), undefined);
  assert.deepEqual(s.calls, ["type", "inspect", "continue", "unroute"]);
});

test("held History save releases and drains even when a held-state assertion fails", async () => {
  const s = heldSavePage();
  const error = new Error("stale state assertion failed");
  await assert.rejects(withHeldHistorySave(s.editor, s.documentURL, s.trigger, async () => {
    await s.inspect();
    throw error;
  }), error);
  assert.equal(await s.finished(), undefined);
  assert.deepEqual(s.calls, ["type", "inspect", "continue", "unroute"]);
});

test("held History save surfaces a continuation failure", async () => {
  const error = new Error("continuation failed");
  const s = heldSavePage({ continueError: error });
  await assert.rejects(withHeldHistorySave(s.editor, s.documentURL, s.trigger, s.inspect), error);
  assert.ok(s.calls.includes("unroute"));
});

test("checkpoint oracle independently proves both real fixture approvals and names", async () => {
  const cpURL = url.replace("history", "checkpoints");
  const rows = [
    { checkpointId: "ffffffff-ffff-ffff-ffff-ffffffffffff", name: "Cut for Dana",
      sourceRevision: 1, sourceDigest: digest, documentId: projectId, createdBy: "opaque-jonah",
      createdByDisplayName: "Jonah", createdAt: "2026-12-09T12:00:00Z", approval: null },
    { checkpointId: projectId, name: "Approved review cut", sourceRevision: 0, sourceDigest: digest,
      documentId: projectId, createdBy: "opaque-dana", createdByDisplayName: "Dana",
      createdAt: "2026-12-09T04:59:00Z", approval: { approvedBy: "opaque-dana", approvedAt: "2026-12-09T13:00:00Z" },
      approvedByDisplayName: "Dana" },
  ];
  const read = async () => (await checkpointOracle([response({ projectId, checkpoints: rows, nextBeforeCheckpointId: null }, 200, cpURL)],
    cpURL, { ...saved, document: { id: projectId } }, undefined, new Date("2026-12-09T15:00:00Z"))).rows;
  const actual = await read();
  assert.deepEqual(actual.map(row => [row.name, row.attribution, row.approval]), [
    ["Cut for Dana", "Revision 1 · named by Jonah · Today, 07:00", "Not approved"],
    ["Approved review cut", "Revision 0 · named by Dana · 23:59", "Approved by Dana"],
  ]);
  verifySeedCheckpoints(actual);
  const receipts = rows.map(({ checkpointId, sourceRevision, sourceDigest, createdBy, approval }) =>
    ({ checkpointId, sourceRevision, sourceDigest, createdBy, approval }));
  const responseList = [response({ projectId, checkpoints: rows, nextBeforeCheckpointId: null }, 200, cpURL)];
  const head = { ...saved, document: { id: projectId } };
  await checkpointOracle(responseList, cpURL, head, receipts);
  await assert.rejects(checkpointOracle(responseList, cpURL, head, [{ ...receipts[0], sourceDigest: "sha256:" + "a".repeat(64) }, receipts[1]]),
    /matches immutable seed receipts/);
  assert.throws(() => verifySeedCheckpoints(actual.slice(0, 1)), /two real checkpoint/);
  delete rows[1].approvedByDisplayName;
  assert.throws(() => verifySeedCheckpoints(actual.map((row, i) => i ? { ...row, approval: "Approved by Unknown author" } : row)), /Approved by Dana/);
  assert.equal((await read())[1].approval, "Approved by Unknown author");
});

test("checkpoint fixture creates immutable cuts as real actors, grants Dana approval role only temporarily", async () => {
  const people = { jonah: { actorId: "jonah", bearer: "Bearer fixture-jonah" },
    dana: { actorId: "dana", bearer: "Bearer fixture-dana" } };
  const head = { projectId, revision: 3, digest, document: { id: projectId } };
  for (const failApproval of [false, true]) {
    const savedRows = [], changes = [];
    let role = "editor", headReads = 0;
    const session = {
      origin: "http://localhost:12345",
      async request(path, method = "GET", body) {
        assert.ok(path.startsWith("/authoring/projects/" + projectId));
        if (path.endsWith("/document")) { headReads++; return structuredClone(head); }
        if (path.includes("/history/")) {
          const revision = Number(path.split("/").at(-1));
          return { ...head, revision, attribution: { digest } };
        }
        if (path.endsWith("/members")) return { members: [{ actorId: "dana", role }] };
        if (path.endsWith("/members/dana")) {
          assert.equal(method, "PATCH");
          changes.push(body.role);
          role = body.role;
          return {};
        }
        assert.ok(path.endsWith("/checkpoints?limit=20"));
        return { projectId, checkpoints: savedRows, nextBeforeCheckpointId: null };
      },
    };
    const request = async (url, options) => {
      assert.equal(options.method, "POST");
      const input = JSON.parse(options.body);
      const actor = options.headers.Authorization === people.jonah.bearer ? "jonah" : "dana";
      if (url.endsWith("/approve")) {
        assert.equal(actor, "dana");
        assert.equal(role, "producer");
        if (failApproval) return { status: 403 };
        const approved = savedRows.find(row => row.name === "Approved review cut");
        assert.ok(url.includes(approved.checkpointId));
        approved.approval = { approvedBy: actor, approvedAt: "2026-12-09T12:00:00Z" };
        return { status: 201, json: async () => ({ projectId, checkpointId: approved.checkpointId,
          ...approved.approval, duplicateDelivery: false }) };
      }
      assert.equal(actor, savedRows.length ? "jonah" : "dana");
      assert.equal(role, "editor");
      const created = { ...input, projectId, documentId: projectId, document: head.document,
        sourceDigest: digest, createdBy: actor, approval: null, duplicateDelivery: false };
      savedRows.unshift(created);
      return { status: 201, json: async () => structuredClone(created) };
    };
    if (failApproval) {
      await assert.rejects(seedHistoryCheckpoints(session, projectId, people, request), /POST failed \(403\)/);
    } else {
      const receipts = await seedHistoryCheckpoints(session, projectId, people, request);
      assert.deepEqual(receipts.map(row => [row.sourceRevision, row.createdBy, row.approval?.approvedBy ?? null]),
        [[2, "jonah", null], [1, "dana", "dana"]]);
      assert.equal(headReads, 2);
    }
    assert.deepEqual(changes, ["producer", "editor"]);
    assert.equal(role, "editor");
  }
});
