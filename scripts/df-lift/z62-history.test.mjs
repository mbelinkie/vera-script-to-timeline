/* global URL, URLSearchParams, AbortController, AbortSignal, performance */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkpointAttribution } from "../../packages/project-service-host/browser/next/z62-history.js";
import { requestedFloat, mountZ70 } from "../../packages/project-service-host/browser/next/z70-dark-panel.js";

test("History is the third exact floating selector, with first-value semantics", () => {
  for (const [query, expected] of [
    ["float=history", "history"], ["", null], ["float=", null],
    ["float=music", "music"], ["float=lower-third", "lower-third"],
    ["float=History", null], ["float=history%20", null], ["float=unknown", null],
    ["history=1", null], ["float=history&float=music", "history"],
    ["float=music&float=history", "music"], ["float=unknown&float=history", null],
  ]) assert.equal(requestedFloat(new URLSearchParams(query)), expected, query);
});

test("History selection does not mount the existing dark panel", () => {
  mountZ70({
    params: new URLSearchParams("float=history"),
    savedProject: { head: { document: { rowAudioSpans: [
      { id: "actual", role: "music", source: { researchSelection: { title: "Actual track" } } },
    ] } } },
    requireSlot() { assert.fail("History must not enter the dark mount"); },
  });
});

import { acknowledgedHistoryBasis, projectHistoryPage, projectCheckpointPage, readHistory, readHistoryContinuation } from "../../packages/project-service-host/browser/next/z62-history-data.js";

const projectId = "12345678-1234-1234-1234-123456789abc";
const actorId = "abcdefab-abcd-abcd-abcd-abcdefabcdef";
const checkpointId = "12345678-1234-1234-1234-123456789def";
const hash = char => "sha256:" + char.repeat(64);
const proof = "a".repeat(64);
const saved = (mode = "local", revision = 2) => ({
  project: { projectId }, head: { projectId, revision, digest: hash("b"), document: { projectId, id: checkpointId } },
  headerContext: { mode },
});
const row = (revision, digest = hash("b"), restoreOrigin = null) => ({
  revision, expectedRevision: revision === 0 ? null : revision - 1,
  actorId, clientMutationId: "synthetic-" + revision, digest,
  createdAt: "2026-12-01T00:00:00.000Z", restoreOrigin,
});
const page = () => ({
  projectId, nextBeforeRevision: null,
  revisions: [row(2, hash("b"), { checkpointId, sourceRevision: 0, sourceDigest: hash("b") }),
    row(1, hash("c")), row(0)],
});
const response = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const headers = mode => ({ "X-VERA-Authoring": "1", ...(mode === "account" ? { "X-VERA-CSRF": "synthetic-csrf" } : { "X-VERA-Session": proof }) });
function fake(...responses) {
  const calls = [];
  return { calls, request: async (path, options) => {
    calls.push({ path, ...options });
    assert.ok(responses.length, "unexpected extra GET");
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result;
  } };
}
const signal = () => new AbortController().signal;
const assertUnavailable = result => {
  assert.equal(result.status, "unavailable");
  assert.deepEqual(result.revisions, []);
  assert.deepEqual(result.checkpoints, []);
  assert.ok(result.reason);
};

test("acknowledged basis advances immutably only for a valid settled same-document writer", () => {
  const initial = saved(), next = { ...initial.head, revision: 3, digest: hash("c"), save: "saved" };
  assert.equal(acknowledgedHistoryBasis(initial, undefined), initial);
  assert.equal(acknowledgedHistoryBasis(initial, { ...initial.head, save: "saved" }), initial);
  const advanced = acknowledgedHistoryBasis(initial, next);
  assert.equal(advanced.head.revision, 3);
  assert.equal(advanced.head.digest, hash("c"));
  assert.equal(initial.head.revision, 2);
  assert.ok(Object.isFrozen(advanced) && Object.isFrozen(advanced.head));
  for (const patch of [
    { save: "saving" }, { save: "failed" }, { save: "conflict" }, { save: "uncertain" },
    { document: { ...next.document, projectId: checkpointId } },
    { document: { ...next.document, id: actorId } }, { revision: 1 },
    { revision: 2 }, { revision: 3.5 }, { digest: "invalid" },
  ]) assert.equal(acknowledgedHistoryBasis(initial, { ...next, ...patch }), null);
  assert.equal(acknowledgedHistoryBasis(advanced, { ...initial.head, save: "saved" }), null);
  assert.equal(acknowledgedHistoryBasis(advanced, { ...next, digest: hash("d") }), null);
});

test("projects actual revision DTO including restored attribution, without invented checkpoint names", () => {
  const body = page();
  const projected = projectHistoryPage(body, saved());
  assert.equal(projected.status, "available");
  assert.deepEqual(projected.revisions, body.revisions);
  assert.deepEqual(projectHistoryPage({ projectId, revisions: [], nextBeforeRevision: null }, saved()),
    { status: "available", revisions: [], nextBeforeRevision: null });
  const full = { projectId, revisions: Array.from({ length: 20 }, (_, i) => row(25 - i)), nextBeforeRevision: 6 };
  assert.equal(projectHistoryPage(full, saved("local", 25)).nextBeforeRevision, 6);
});

test("optional presentation fields preserve verified attribution without exposing invalid names", () => {
  const body = page();
  Object.assign(body.revisions[0], { actorDisplayName: "Mira", changeSummary: "Restored from revision 0" });
  Object.assign(body.revisions[1], { actorDisplayName: actorId, changeSummary: "x".repeat(161) });
  Object.assign(body.revisions[2], { actorDisplayName: "fake@example.test", changeSummary: "Created script" });
  const projected = projectHistoryPage(body, saved());
  assert.equal(projected.status, "available");
  assert.equal(projected.revisions[0].actorDisplayName, "Mira");
  assert.equal(projected.revisions[0].changeSummary, "Restored from revision 0");
  assert.equal(projected.revisions[0].actorId, actorId);
  assert.equal(projected.revisions[1].actorDisplayName, undefined);
  assert.equal(projected.revisions[1].changeSummary, undefined);
  assert.equal(projected.revisions[2].actorDisplayName, undefined);
  assert.equal(projected.revisions[2].changeSummary, "Created script");
  body.revisions[0].digest = hash("d");
  assertUnavailable(projectHistoryPage(body, saved()));
});

test("saved row edit summaries retain joined emoji without relaxing other presentation guards", () => {
  const body = page();
  const summary = "Edited “Meet the family 👨‍👩‍👧‍👦 today”";
  body.revisions[0] = { ...row(2), changeSummary: summary, actorDisplayName: "Mira 👨‍👩‍👧‍👦" };
  body.revisions[1].changeSummary = "Edited “Hello”";
  const projected = projectHistoryPage(body, saved());
  assert.equal(projected.status, "available");
  assert.equal(projected.revisions[0].revision, 2);
  assert.equal(projected.revisions[0].digest, hash("b"));
  assert.equal(projected.revisions[0].changeSummary, summary);
  assert.equal(projected.revisions[0].actorDisplayName, undefined);
  assert.equal(projected.revisions[1].changeSummary, "Edited “Hello”");
  assert.equal(projected.revisions[2].changeSummary, undefined);
  for (const invalid of [null, 42, "", "   ", "x".repeat(161),
    "bad\u200dtext", "👨\u200d", "\u200d👩", "👨\u200d\u200d👩",
    summary + "\u202e", summary + "\u200b", summary + "\n"]) {
    body.revisions[0].changeSummary = invalid;
    assert.equal(projectHistoryPage(body, saved()).revisions[0].changeSummary, undefined, JSON.stringify(invalid));
  }
  const boundary = "x".repeat(160 - summary.length) + summary;
  body.revisions[0].changeSummary = boundary;
  assert.equal(projectHistoryPage(body, saved()).revisions[0].changeSummary, boundary);
  body.revisions[0].changeSummary += "x";
  assert.equal(projectHistoryPage(body, saved()).revisions[0].changeSummary, undefined);
  body.revisions[0].changeSummary = summary;
  body.revisions[0].digest = hash("d");
  assertUnavailable(projectHistoryPage(body, saved()));
});

test("invalid or inconsistent receipt, attribution or cursor never publishes partial rows", () => {
  for (const change of [
    b => { b.projectId = checkpointId; },
    b => { b.revisions = null; },
    b => { b.revisions[0].revision = 3; },
    b => { b.revisions.shift(); },
    b => { b.revisions[0].digest = hash("d"); },
    b => { b.revisions[0].restoreOrigin = null; b.revisions[0].digest = hash("d"); },
    b => { b.revisions[1].revision = 2; },
    b => { b.revisions[1].expectedRevision = 3; },
    b => { b.revisions[1].actorId = ""; },
    b => { b.revisions[1].createdAt = "not a date"; },
    b => { b.revisions[1].clientMutationId = null; },
    b => { b.revisions[1].digest = "bad"; },
    b => { delete b.revisions[1].restoreOrigin; },
    b => { b.revisions[0].restoreOrigin.sourceDigest = hash("c"); },
    b => { b.nextBeforeRevision = 1; },
    b => { delete b.nextBeforeRevision; },
    b => { b.revisions = Array(21).fill(row(2)); },
  ]) {
    const body = page();
    change(body);
    assertUnavailable(projectHistoryPage(body, saved()));
  }
  for (const change of [
    s => { s.head.projectId = checkpointId; },
    s => { s.head.document.projectId = checkpointId; },
    s => { s.head.digest = "bad"; },
    s => { s.head.revision = -1; },
  ]) {
    const receipt = saved();
    change(receipt);
    assertUnavailable(projectHistoryPage(page(), receipt));
  }
});

const checkpoint = () => ({
  checkpointId, name: "<real & named>", sourceRevision: 1, sourceDigest: hash("c"),
  documentId: checkpointId, createdBy: actorId, createdAt: "2026-12-01T00:00:00.000Z",
  approval: { approvedBy: actorId, approvedAt: "2026-12-02T00:00:00.000Z" },
});
const checkpointPage = () => ({ projectId, checkpoints: [checkpoint()], nextBeforeCheckpointId: null });
test("checkpoint projection retains exact saved identity, attribution and approval", () => {
  const history = projectHistoryPage(page(), saved());
  assert.deepEqual(projectCheckpointPage(checkpointPage(), saved(), history.revisions), {
    status: "available", checkpoints: [{ ...checkpoint(), projectId }], nextBeforeCheckpointId: null,
  });
  assert.deepEqual(projectCheckpointPage({ projectId, checkpoints: [], nextBeforeCheckpointId: null }, saved()),
    { status: "available", checkpoints: [], nextBeforeCheckpointId: null });
  for (const change of [
    b => { b.projectId = checkpointId; },
    b => { b.checkpoints[0].documentId = projectId; },
    b => { b.checkpoints[0].sourceRevision = 3; },
    b => { b.checkpoints[0].sourceDigest = hash("d"); },
    b => { b.checkpoints[0].name = ""; },
    b => { b.checkpoints[0].createdBy = ""; },
    b => { b.checkpoints[0].approval.approvedAt = "invalid"; },
    b => { b.checkpoints.push(checkpoint()); },
    b => { b.nextBeforeCheckpointId = checkpointId; },
  ]) {
    const body = checkpointPage(); change(body);
    assertUnavailable(projectCheckpointPage(body, saved(), history.revisions));
  }
});

test("checkpoint presentation is optional and separate from approval identity", () => {
  const body = checkpointPage();
  Object.assign(body.checkpoints[0], { createdByDisplayName: "Mira", approvedByDisplayName: "Dana" });
  const projected = projectCheckpointPage(body, saved(), projectHistoryPage(page(), saved()).revisions);
  assert.equal(projected.status, "available");
  assert.equal(projected.checkpoints[0].createdByDisplayName, "Mira");
  assert.equal(projected.checkpoints[0].approvedByDisplayName, "Dana");
  assert.deepEqual(projected.checkpoints[0].approval, body.checkpoints[0].approval);
  body.checkpoints[0].approval = null;
  assert.equal(projectCheckpointPage(body, saved()).checkpoints[0].approvedByDisplayName, undefined);
});

test("local and account reuse verified headers for exactly the two saved lists", async () => {
  for (const mode of ["local", "account"]) {
    const f = fake(response(200, page()), response(200, checkpointPage()));
    const actual = await readHistory(saved(mode), f.request, headers(mode), signal());
    assert.equal(actual.status, "available");
    assert.deepEqual(actual.revisions, page().revisions);
    assert.deepEqual(actual.checkpoints, [{ ...checkpoint(), projectId }]);
    assert.deepEqual(f.calls.map(({ path }) => path), ["/authoring/projects/" + projectId + "/history?limit=20",
      "/authoring/projects/" + projectId + "/checkpoints?limit=20"]);
    for (const call of f.calls) {
      assert.deepEqual(call.headers, { ...headers(mode), "x-vera-history-first-names": "1" });
      assert.equal(call.method, "GET");
      assert.equal(call.credentials, "same-origin");
      assert.equal(call.cache, "no-store");
      assert.equal(call.redirect, "error");
      assert.ok(call.signal instanceof AbortSignal);
    }
  }
});

test("denied, malformed or failed reads never publish partial lists", async () => {
  for (const result of [response(401, {}), response(403, {}), response(500, {}),
    response(200, { projectId }), new Error("network"),
    { ...response(200, null), json: async () => { throw new SyntaxError("bad JSON"); } }]) {
    for (const first of [true, false]) {
      const f = fake(...(first ? [result] : [response(200, page()), result]));
      assertUnavailable(await readHistory(saved(), f.request, headers("local"), signal()));
      assert.equal(f.calls.length, first ? 1 : 2);
    }
  }
});
test("invalid saved context, missing verified proof, or disposed mount prevents GET", async () => {
  const f = fake();
  const receipt = saved(); receipt.head.document.projectId = checkpointId;
  for (const [s, h] of [[receipt, headers("local")], [saved(), {}],
    [saved(), headers("account")], [saved("account"), headers("local")]]) {
    assertUnavailable(await readHistory(s, f.request, h, signal()));
  }
  assertUnavailable(await readHistory(saved(), f.request, headers("local"), signal(), () => false));
  const controller = new AbortController(); controller.abort();
  assertUnavailable(await readHistory(saved(), f.request, headers("local"), controller.signal));
  assert.equal(f.calls.length, 0);
});
test("late list responses and JSON do not publish or initiate another request", async () => {
  for (const stage of ["history", "history-json", "checkpoints", "checkpoints-json"]) {
    let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const delayed = new Promise(resolve => { release = resolve; });
    const controller = new AbortController();
    let current = true, calls = 0;
    const request = async path => {
      calls++;
      const kind = path.includes("/history?") ? "history" : "checkpoints";
      const body = kind === "history" ? page() : checkpointPage();
      if (kind === stage) { entered(); return delayed; }
      if (kind + "-json" === stage) return { ok: true, json: () => { entered(); return delayed; } };
      return response(200, body);
    };
    const pending = readHistory(saved(), request, headers("local"), controller.signal, () => current);
    await ready;
    if (stage.endsWith("-json")) controller.abort(); else current = false;
    const body = stage.startsWith("history") ? page() : checkpointPage();
    release(stage.endsWith("-json") ? body : response(200, body));
    assertUnavailable(await pending);
    assert.equal(calls, stage.startsWith("history") ? 1 : 2);
  }
});

test("follows exclusive revision and checkpoint cursors without duplicate rows", async () => {
  const head = saved("local", 25);
  const first = { projectId, revisions: Array.from({ length: 20 }, (_, i) => row(25 - i)), nextBeforeRevision: 6 };
  const second = { projectId, revisions: Array.from({ length: 6 }, (_, i) => row(5 - i)), nextBeforeRevision: null };
  const cp = n => ({ ...checkpoint(), checkpointId: "12345678-1234-1234-1234-" + n.toString(16).padStart(12, "0"), sourceDigest: hash("b") });
  const cp1 = { projectId, checkpoints: Array.from({ length: 20 }, (_, i) => cp(21 - i)), nextBeforeCheckpointId: cp(2).checkpointId };
  const cp2 = { projectId, checkpoints: [cp(1)], nextBeforeCheckpointId: null };
  const f = fake(...[first, second, cp1, cp2].map(body => response(200, body)));
  const actual = await readHistory(head, f.request, headers("local"), signal());
  assert.equal(actual.status, "available");
  assert.equal(actual.revisions.length, 26);
  assert.equal(actual.checkpoints.length, 21);
  assert.match(f.calls[1].path, /beforeRevision=6$/);
  assert.ok(f.calls[3].path.endsWith("beforeCheckpointId=" + cp(2).checkpointId));
  const duplicate = fake(...[first, first].map(body => response(200, body)));
  assertUnavailable(await readHistory(head, duplicate.request, headers("local"), signal()));
  const wrongCheckpoint = fake(...[first, second, cp1, cp1].map(body => response(200, body)));
  assertUnavailable(await readHistory(head, wrongCheckpoint.request, headers("local"), signal()));
});

test("bounds the initial listing, one read at a time, and keeps the exact continuation cursors", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const listed = n => ({ ...checkpoint(), checkpointId: "12345678-1234-1234-1234-" + n.toString(16).padStart(12, "0"),
    sourceRevision: 0, sourceDigest: hash("b") });
  const ids = n => listed(n).checkpointId;
  // [revision, checkpoints, first page's time, revision reads, checkpoint reads] as [limit, cursor]
  for (const [revision, count, took, history, cuts] of [
    [120, 130, 499, [[20], [80, 101]], [[20], [80, ids(111)]]],
    [120, 130, 500, [[20], [20, 101], [20, 81], [20, 61], [20, 41]], [[20], [20, ids(111)], [20, ids(91)], [20, ids(71)], [20, ids(51)]]],
    [99, 0, 10, [[20], [80, 80]], [[20]]],
    [20, 21, 10, [[20], [80, 1]], [[20], [80, ids(2)]]],
    [19, 20, 10, [[20]], [[20]]],
  ]) {
    const head = saved("local", revision), calls = [];
    let open = 0;
    const request = async path => {
      calls.push(path.slice(path.indexOf(projectId) + projectId.length));
      assert.equal(++open, 1, "one read at a time");
      await null;
      if (calls.length === 1) now += took;
      open--;
      const query = new URLSearchParams(path.split("?")[1]), limit = Number(query.get("limit"));
      if (path.includes("/history?")) {
        const top = Number(query.get("beforeRevision") ?? revision + 1) - 1;
        const revisions = Array.from({ length: Math.min(limit, top + 1) }, (_, i) => row(top - i));
        return response(200, { projectId, revisions, nextBeforeRevision: revisions.at(-1).revision || null });
      }
      const all = Array.from({ length: count }, (_, i) => listed(count - i));
      const start = all.findIndex(item => item.checkpointId === query.get("beforeCheckpointId")) + 1;
      const checkpoints = all.slice(start, start + limit);
      return response(200, { projectId, checkpoints,
        nextBeforeCheckpointId: start + limit < count ? checkpoints.at(-1).checkpointId : null });
    };
    const actual = await readHistory(head, request, headers("local"), signal());
    assert.equal(actual.status, "available");
    const rows = Math.min(revision + 1, 100);
    assert.deepEqual(actual.revisions.map(item => item.revision), Array.from({ length: rows }, (_, i) => revision - i));
    assert.equal(actual.nextBeforeRevision, revision < 100 ? null : revision - 99);
    assert.deepEqual(actual.checkpoints.map(item => item.checkpointId), Array.from({ length: Math.min(count, 100) }, (_, i) => ids(count - i)));
    assert.equal(actual.nextBeforeCheckpointId, count > 100 ? ids(count - 99) : null);
    const paths = (reads, name, cursor) => reads.map(([limit, before]) => name + "?limit=" + limit + (before ? "&" + cursor + "=" + before : ""));
    assert.deepEqual(calls, [...paths(history, "/history", "beforeRevision"), ...paths(cuts, "/checkpoints", "beforeCheckpointId")]);
  }
});

test("a longer page is held to the limit it was asked for", () => {
  const rows = n => Array.from({ length: n }, (_, i) => row(100 - i));
  const read = (n, next, limit) => projectHistoryPage({ projectId, revisions: rows(n), nextBeforeRevision: next }, saved("local", 120), 101, limit);
  assert.equal(read(80, 21, 80).status, "available");
  for (const [n, next, limit] of [[81, 20, 80], [79, 22, 80], [20, 81, 80], [21, 80, undefined]]) assertUnavailable(read(n, next, limit));
});

test("checkpoint order follows time before UUID, including a tie across a page boundary", async () => {
  const cp = (n, createdAt) => ({ ...checkpoint(), checkpointId: "12345678-1234-4234-8234-" +
    n.toString(16).padStart(12, "0"), createdAt });
  const newest = "2026-12-03T00:00:00.000Z", tied = "2026-12-02T00:00:00.000Z", older = "2026-12-01T00:00:00.000Z";
  const ordered = [cp(1, newest), ...Array.from({ length: 20 }, (_, i) => cp(30 - i, tied)), cp(99, older)];
  const cursor = ordered[19].checkpointId;
  const first = { projectId, checkpoints: ordered.slice(0, 20), nextBeforeCheckpointId: cursor };
  const second = { projectId, checkpoints: ordered.slice(20), nextBeforeCheckpointId: null };
  const read = async (a, b) => {
    const f = fake(...[page(), a, b].map(body => response(200, body)));
    const actual = await readHistory(saved(), f.request, headers("local"), signal());
    return { actual, calls: f.calls };
  };
  const { actual, calls } = await read(first, second);
  assert.equal(actual.status, "available");
  assert.deepEqual(actual.checkpoints, ordered.map(row => ({ ...row, projectId })));
  assert.equal(actual.nextBeforeCheckpointId, null);
  assert.ok(calls[2].path.endsWith("beforeCheckpointId=" + cursor));
  assertUnavailable(projectCheckpointPage(second, saved(), [], cursor));
  const projected = projectCheckpointPage(first, saved(), page().revisions);
  assertUnavailable(projectCheckpointPage(second, saved(), [], ordered[18].checkpointId, projected.checkpoints));
  for (const checkpoints of [
    [cp(100, newest)], [cp(100, tied)], [{ ...ordered[0], createdAt: older }],
    [{ ...ordered[20], createdAt: "bad date" }], [], [...second.checkpoints].reverse(),
  ]) {
    assertUnavailable((await read(first, { ...second, checkpoints })).actual);
  }
  assertUnavailable((await read({ ...first, checkpoints: [...first.checkpoints].reverse() }, second)).actual);
  assertUnavailable((await read({ ...first, nextBeforeCheckpointId: ordered[0].checkpointId }, second)).actual);
  assertUnavailable((await read(first, { ...second, projectId: checkpointId })).actual);
  assertUnavailable(projectCheckpointPage({ ...second, checkpoints: [cp(1, newest), cp(1, older)] }, saved()));
});

test("manual pages complete both capped lists independently, one request each", async () => {
  const head = saved("local", 124);
  const revisions = Array.from({ length: 125 }, (_, i) => row(124 - i));
  const checkpoints = Array.from({ length: 125 }, (_, i) => ({
    ...checkpoint(), checkpointId: "12345678-1234-1234-1234-" + (125 - i).toString(16).padStart(12, "0"),
    sourceRevision: 0, sourceDigest: hash("b"),
  }));
  const pages = (rows, key, cursor, identity) => Array.from({ length: 7 }, (_, i) => ({
    projectId, [key]: rows.slice(i * 20, (i + 1) * 20),
    [cursor]: i === 6 ? null : identity(rows[(i + 1) * 20 - 1]),
  }));
  const rp = pages(revisions, "revisions", "nextBeforeRevision", r => r.revision);
  const cp = pages(checkpoints, "checkpoints", "nextBeforeCheckpointId", r => r.checkpointId);
  // The opening asks for its first 20, then the 80 that complete it.
  const rest = (list, key, cursor) => ({ projectId, [key]: list.slice(1, 5).flatMap(page => page[key]), [cursor]: list[4][cursor] });
  const f = fake(...[rp[0], rest(rp, "revisions", "nextBeforeRevision"), cp[0], rest(cp, "checkpoints", "nextBeforeCheckpointId"),
    cp[5], rp[5], cp[6], rp[6]].map(b => response(200, b)));
  let actual = await readHistory(head, f.request, headers("local"), signal());
  assert.equal(actual.revisions.length, 100);
  assert.equal(actual.checkpoints.length, 100);
  assert.equal(f.calls.length, 4);
  for (const [kind, count, other] of [
    ["checkpoints", 120, "revisions"], ["revisions", 120, "checkpoints"],
    ["checkpoints", 125, "revisions"], ["revisions", 125, "checkpoints"],
  ]) {
    const previous = actual;
    const calls = f.calls.length;
    actual = await readHistoryContinuation(head, actual, kind, f.request, headers("local"), signal());
    assert.equal(actual.status, "available");
    assert.equal(actual[kind].length, count);
    assert.equal(actual[other], previous[other]);
    assert.equal(f.calls.length, calls + 1);
    assert.match(f.calls.at(-1).path, kind === "revisions" ? /history\?limit=20&beforeRevision=/ : /checkpoints\?limit=20&beforeCheckpointId=/);
  }
  assert.deepEqual(actual.revisions, revisions);
  assert.deepEqual(actual.checkpoints, checkpoints.map(r => ({ ...r, projectId })));
  assert.equal(actual.nextBeforeRevision, null);
  assert.equal(actual.nextBeforeCheckpointId, null);
  for (const kind of ["revisions", "checkpoints"]) assertUnavailable(await readHistoryContinuation(head, actual, kind, f.request, headers("local"), signal()));
  assert.equal(f.calls.length, 8);
});

test("Load more refreshes the opening pages when the continuation has newer author labels", async () => {
  const head = saved("local", 119);
  const revisions = Array.from({ length: 120 }, (_, i) => ({
    ...row(119 - i), actorDisplayName: "Mira Chen",
  }));
  const first = { projectId, revisions: revisions.slice(0, 20), nextBeforeRevision: 100, authorLabelsVersion: hash("a") };
  const rest = { ...first, revisions: revisions.slice(20, 100), nextBeforeRevision: 20 };
  const tail = { ...first, revisions: revisions.slice(100), nextBeforeRevision: null };
  const f = fake(...[tail, first, rest, {
    projectId, checkpoints: [], nextBeforeCheckpointId: null, authorLabelsVersion: first.authorLabelsVersion,
  }, tail].map(body => response(200, body)));
  const prior = { status: "available", revisions: revisions.slice(0, 100).map(r => ({
    ...r, actorDisplayName: "Mira",
  })), checkpoints: [], nextBeforeRevision: 20, nextBeforeCheckpointId: null, authorLabelsVersion: hash("b") };
  const result = await readHistoryContinuation(head, prior, "revisions", f.request, headers("local"), signal());
  assert.equal(result.status, "available");
  assert.deepEqual(result.revisions, revisions);
  assert.equal(f.calls.length, 5);
});

test("manual continuation fails atomically for gaps, early terminal, digest mismatch, repeated identity, denial and stale JSON", async () => {
  const head = saved("local", 25);
  const cp = { ...checkpoint(), projectId, sourceRevision: 1, sourceDigest: hash("c") };
  const prior = { status: "available", revisions: Array.from({ length: 20 }, (_, i) => row(25-i)),
    checkpoints: [cp], nextBeforeRevision: 6, nextBeforeCheckpointId: cp.checkpointId };
  const valid = { projectId, revisions: Array.from({ length: 6 }, (_, i) => row(5-i, i === 4 ? hash("c") : hash("b"))), nextBeforeRevision: null };
  for (const bad of [
    { ...valid, revisions: valid.revisions.slice(0, 5) },
    { ...valid, revisions: valid.revisions.slice(1) },
    { ...valid, revisions: [row(6), ...valid.revisions.slice(1)] },
    { ...valid, revisions: valid.revisions.map(r => ({ ...r, digest: hash("b") })) },
    { ...valid, projectId: checkpointId }, { ...valid, revisions: [] },
    { ...valid, nextBeforeRevision: 6 },
  ]) {
    const f = fake(response(200, bad));
    assertUnavailable(await readHistoryContinuation(head, prior, "revisions", f.request, headers("local"), signal()));
  }
  for (const bad of [
    { projectId, checkpoints: [{ ...cp, createdAt: "2026-11-01T00:00:00Z" }], nextBeforeCheckpointId: null },
    { projectId, checkpoints: [], nextBeforeCheckpointId: null },
    { projectId: checkpointId, checkpoints: [cp], nextBeforeCheckpointId: null },
  ]) {
    const f = fake(response(200, bad));
    assertUnavailable(await readHistoryContinuation(head, prior, "checkpoints", f.request, headers("local"), signal()));
  }
  for (const failed of [response(403, {}), response(500, {}), new Error("network")]) {
    const f = fake(failed);
    assertUnavailable(await readHistoryContinuation(head, prior, "revisions", f.request, headers("local"), signal()));
  }
  const f = fake(response(200, valid));
  assertUnavailable(await readHistoryContinuation(head, prior, "revisions", f.request, {}, signal()));
  assert.equal(f.calls.length, 0);
  assert.equal((await readHistoryContinuation(head, prior, "revisions", f.request, headers("local"), signal())).revisions.length, 26);
  assert.equal(prior.revisions.length, 20);
  let release, entered;
  const ready = new Promise(r => { entered = r; });
  const delayed = new Promise(r => { release = r; });
  let current = true;
  const pending = readHistoryContinuation(head, prior, "revisions", async () => ({
    ok: true, json: () => { entered(); return delayed; },
  }), headers("local"), signal(), () => current);
  await ready;
  current = false;
  release(valid);
  assertUnavailable(await pending);
});

const historyResult = (head, count, cpCount = 0, cpHead = 125) => {
  const revisions = Array.from({ length: Math.min(count, head + 1) }, (_, i) => row(head - i));
  const checkpoints = Array.from({ length: cpCount }, (_, i) => ({
    ...checkpoint(), projectId, checkpointId: "12345678-1234-1234-1234-" + (cpHead - i).toString(16).padStart(12, "0"),
    sourceRevision: 0, sourceDigest: hash("b"),
  }));
  return { status: "available", revisions, checkpoints,
    nextBeforeRevision: revisions.at(-1).revision || null,
    nextBeforeCheckpointId: checkpoints.at(-1)?.checkpointId ?? null };
};

test("merge verified prefixes retains independent tails, cursors and fresh metadata", async () => {
  const { mergeVerifiedHistory } = await import("../../packages/project-service-host/browser/next/z62-history-data.js");
  const prior = historyResult(124, 120, 125);
  prior.nextBeforeCheckpointId = null;
  const fresh = historyResult(125, 100, 100, 126);
  fresh.checkpoints[1].createdByDisplayName = "Fresh name";
  fresh.checkpoints[1].approval = { approvedBy: actorId, approvedAt: "2026-12-02T00:00:00Z" };
  const merged = mergeVerifiedHistory(fresh, prior);
  assert.equal(merged.status, "available");
  assert.deepEqual(merged.revisions, historyResult(125, 121).revisions);
  assert.equal(merged.nextBeforeRevision, 5);
  assert.equal(merged.checkpoints.length, 126);
  assert.equal(merged.nextBeforeCheckpointId, null);
  assert.equal(merged.checkpoints[1], fresh.checkpoints[1]);
  assert.equal(prior.revisions.length, 120);
  assert.equal(fresh.checkpoints.length, 100);
  const onlyRevisions = mergeVerifiedHistory(fresh, historyResult(124, 120, 100));
  assert.equal(onlyRevisions.checkpoints.length, 100);
  assert.equal(onlyRevisions.nextBeforeCheckpointId, fresh.nextBeforeCheckpointId);
  const exhausted = { ...fresh, checkpoints: [], nextBeforeCheckpointId: null };
  assert.deepEqual(mergeVerifiedHistory(exhausted, prior).checkpoints, []);
});

test("merge rejects changed immutable overlap and cross-list digest mismatch; gaps require a bridge", async () => {
  const { mergeVerifiedHistory } = await import("../../packages/project-service-host/browser/next/z62-history-data.js");
  const prior = historyResult(124, 120, 120);
  const fresh = historyResult(125, 100, 100, 126);
  for (const patch of [{ digest: hash("c") }, { actorId: "wrong" }, { clientMutationId: "wrong" }]) {
    const revisions = fresh.revisions.map((r, i) => i === 1 ? { ...r, ...patch } : r);
    assertUnavailable(mergeVerifiedHistory({ ...fresh, revisions }, prior));
  }
  const checkpoints = fresh.checkpoints.map((r, i) => i === 1 ? { ...r, name: "Changed immutable name" } : r);
  assertUnavailable(mergeVerifiedHistory({ ...fresh, checkpoints }, prior));
  const badTail = { ...prior, checkpoints: prior.checkpoints.map((r, i) =>
    i === 119 ? { ...r, sourceRevision: 5, sourceDigest: hash("c") } : r) };
  assertUnavailable(mergeVerifiedHistory(fresh, badTail));
  assert.deepEqual(mergeVerifiedHistory(historyResult(300, 100, 100, 300), prior),
    { status: "bridge", kinds: ["revisions", "checkpoints"] });
  assertUnavailable(mergeVerifiedHistory({ status: "unavailable", reason: "Denied", revisions: [], checkpoints: [] }, prior));
});

test("disjoint refresh bridges only with validated fresh cursors and a bounded request budget", async () => {
  const { refreshVerifiedHistory } = await import("../../packages/project-service-host/browser/next/z62-history-data.js");
  const prior = historyResult(124, 120);
  const fresh = historyResult(245, 100);
  const pages = [146, 126].map(cursor => ({
    projectId, revisions: Array.from({length: 20}, (_, i) => row(cursor - 1 - i)), nextBeforeRevision: cursor - 20,
  }));
  const f = fake(...pages.map(p => response(200, p)));
  const merged = await refreshVerifiedHistory(saved("local", 245), fresh, prior, f.request, headers("local"), signal(), () => true);
  assert.deepEqual(merged.revisions, historyResult(245, 241).revisions);
  assert.equal(merged.nextBeforeRevision, 5);
  assert.deepEqual(f.calls.map(c => c.path.split("&")[1]), ["beforeRevision=146", "beforeRevision=126"]);
  for (const failure of [response(403, {}), response(200, { ...pages[0], nextBeforeRevision: 100 })]) {
    const bad = fake(failure);
    assertUnavailable(await refreshVerifiedHistory(saved("local", 245), fresh, prior, bad.request, headers("local"), signal(), () => true));
    assert.equal(bad.calls.length, 1);
  }
  const distant = historyResult(500, 100);
  const more = fake(...Array.from({length: 5}, (_, i) => response(200, {
    projectId, revisions: Array.from({length: 20}, (_, j) => row(400 - i * 20 - j)),
    nextBeforeRevision: 381 - i * 20,
  })));
  assertUnavailable(await refreshVerifiedHistory(saved("local", 500), distant, prior, more.request, headers("local"), signal(), () => true));
  assert.equal(more.calls.length, 5);
  let active = true;
  const stale = fake({ ok: true, json: async () => { active = false; return pages[0]; } });
  assertUnavailable(await refreshVerifiedHistory(saved("local", 245), fresh, prior, stale.request, headers("local"), signal(), () => active));
  assert.equal(stale.calls.length, 1);
});

test("the approved checkpoint pill uses the design's green border", () => {
  const css = readFileSync(new URL("../../packages/project-service-host/browser/next/z62-history.css", import.meta.url), "utf8");
  const rule = css.match(/\[data-z62-approved="true"\] \[data-df-node="0\.4\.2"\] \{([^}]+)\}/u);
  assert.match(rule?.[1] ?? "", /border-color:\s*#1f5a33;/u);
});

test("checkpoint attribution distinguishes today from earlier days in local time", () => {
  const row = { sourceRevision: 42, createdBy: "actor", createdByDisplayName: "Jonah",
    createdAt: new Date(2026, 11, 27, 11, 5).toISOString() };
  assert.equal(checkpointAttribution(row, new Date(2026, 11, 27, 12)), "Revision 42 · named by Jonah · Today, 11:05");
  assert.equal(checkpointAttribution(row, new Date(2026, 11, 28, 12)), "Revision 42 · named by Jonah · 11:05");
});
