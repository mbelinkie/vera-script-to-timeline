import assert from "node:assert/strict";
import { test } from "node:test";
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

import { projectHistoryPage, readHistory } from "../../packages/project-service-host/browser/next/z62-history-data.js";

const projectId = "12345678-1234-1234-1234-123456789abc";
const actorId = "abcdefab-abcd-abcd-abcd-abcdefabcdef";
const checkpointId = "12345678-1234-1234-1234-123456789def";
const hash = char => "sha256:" + char.repeat(64);
const proof = "a".repeat(64);
const saved = (mode = "local", revision = 2) => ({
  project: { projectId }, head: { projectId, revision, digest: hash("b"), document: { projectId } },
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
const account = mode => mode === "local" ? response(404, { mode }) : response(200, { mode, csrfToken: "synthetic-csrf" });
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
  assert.ok(result.reason);
};

test("projects actual revision DTO including restored attribution, without invented checkpoint names", () => {
  const body = page();
  assert.deepEqual(projectHistoryPage(body, saved()), {
    status: "available", nextBeforeRevision: null, revisions: [
      { revision: 2, actorId, createdAt: body.revisions[0].createdAt, restoreOrigin: { checkpointId, sourceRevision: 0 } },
      { revision: 1, actorId, createdAt: body.revisions[1].createdAt, restoreOrigin: null },
      { revision: 0, actorId, createdAt: body.revisions[2].createdAt, restoreOrigin: null },
    ],
  });
  assert.deepEqual(projectHistoryPage({ projectId, revisions: [], nextBeforeRevision: null }, saved()),
    { status: "available", revisions: [], nextBeforeRevision: null });
  const full = { projectId, revisions: Array.from({ length: 20 }, (_, i) => row(25 - i)), nextBeforeRevision: 6 };
  assert.equal(projectHistoryPage(full, saved("local", 25)).nextBeforeRevision, 6);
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

test("local and account use exactly the existing authorized GETs, never a checkpoint or pagination request", async () => {
  for (const mode of ["local", "account"]) {
    const f = fake(account(mode), response(200, page()));
    assert.deepEqual(await readHistory(saved(mode), f.request, proof, signal()), projectHistoryPage(page(), saved(mode)));
    assert.deepEqual(f.calls.map(({ path }) => path), ["/authoring/account", "/authoring/projects/" + projectId + "/history?limit=20"]);
    assert.deepEqual(f.calls[0].headers, { "X-VERA-Authoring": "1" });
    assert.deepEqual(f.calls[1].headers, { "X-VERA-Authoring": "1",
      ...(mode === "local" ? { "X-VERA-Session": proof } : { "X-VERA-CSRF": "synthetic-csrf" }) });
    for (const call of f.calls) {
      assert.equal(call.method, "GET");
      assert.equal(call.credentials, "same-origin");
      assert.equal(call.cache, "no-store");
      assert.equal(call.redirect, "error");
      assert.ok(call.signal instanceof AbortSignal);
    }
  }
});

test("denied, failed, malformed or empty reads use honest distinct states", async () => {
  for (const result of [response(401, {}), response(403, {}), response(500, {}),
    response(200, { projectId }), new Error("network"),
    { ...response(200, null), json: async () => { throw new SyntaxError("bad JSON"); } }]) {
    const f = fake(account("local"), result);
    assertUnavailable(await readHistory(saved(), f.request, proof, signal()));
    assert.equal(f.calls.length, 2);
  }
  const f = fake(account("local"), response(200, { projectId, revisions: [], nextBeforeRevision: null }));
  assert.deepEqual(await readHistory(saved(), f.request, proof, signal()),
    { status: "available", revisions: [], nextBeforeRevision: null });
  assert.equal(f.calls.length, 2);
});

test("invalid saved context, missing proof, denied identity or changed mode prevents history GET", async () => {
  for (const [receipt, localProof, identity] of [
    [saved(), "", account("local")],
    [saved(), proof, account("account")],
    [saved("account"), proof, response(403, { mode: "account", csrfToken: "fake" })],
    [saved("account"), proof, response(200, { mode: "account" })],
    [saved(), proof, response(404, null)],
  ]) {
    const f = fake(identity);
    assertUnavailable(await readHistory(receipt, f.request, localProof, signal()));
    assert.equal(f.calls.length, 1);
  }
  const f = fake();
  const receipt = saved();
  receipt.head.document.projectId = checkpointId;
  assertUnavailable(await readHistory(receipt, f.request, proof, signal()));
  assertUnavailable(await readHistory(saved(), f.request, proof, signal(), () => false));
  const controller = new AbortController();
  controller.abort();
  assertUnavailable(await readHistory(saved(), f.request, proof, controller.signal));
  assert.equal(f.calls.length, 0);
});

test("late account and history results do not publish or initiate another request", async () => {
  for (const stage of ["account", "history", "json"]) {
    let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const delayed = new Promise(resolve => { release = resolve; });
    const controller = new AbortController();
    let current = true;
    const calls = [];
    const request = async (path, options) => {
      calls.push({ path, options });
      if (path === "/authoring/account") {
        if (stage === "account") { entered(); return delayed; }
        return account("local");
      }
      if (stage === "history") { entered(); return delayed; }
      return { ...response(200, null), json: () => { entered(); return delayed; } };
    };
    const pending = readHistory(saved(), request, proof, controller.signal, () => current);
    await ready;
    if (stage === "json") controller.abort();
    else current = false;
    release(stage === "account" ? account("local") : stage === "history" ? response(200, page()) : page());
    assertUnavailable(await pending);
    assert.equal(calls.length, stage === "account" ? 1 : 2);
    if (stage === "json") assert.equal(calls.at(-1).options.signal.aborted, true);
  }
});
