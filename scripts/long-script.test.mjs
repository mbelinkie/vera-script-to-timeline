import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import test from "node:test";
import { longScript, createPayload, savePayload, seedLongScript, metrics, check, WORDS_PER_ROW } from "./long-script.mjs";

test("all fixtures have exact sizes, unique tokens, correct offsets and bounded save envelopes", () => {
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const defaultCap = 512 * 1024;
  // The stored-document design limit is stricter than the new save ceiling;
  // keep both whole-document envelopes comfortably within even that bound.
  const storageBound = 8 * 1024 * 1024;
  assert.deepEqual(WORDS_PER_ROW, { 300: 11, 600: 2 });
  assert.notEqual(longScript(300).projectId, longScript(300, 15).projectId);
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
      if (words === WORDS_PER_ROW[size]) assert.ok(length < defaultCap, "preserve the original benchmark load");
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

test("report mode lists an over-budget timing instead of failing, and still enforces Undo", () => {
  const healthy = { size: 600, preserved: true, typing: 20, scroll: 16, undo: 10 };
  assert.deepEqual(check({ ...healthy, first: 2000 }, "report"), []);
  assert.deepEqual(check({ ...healthy, first: 2283 }, "report"), ["first exceeded 2000 ms at 600 rows (2283 ms)"]);
  assert.throws(() => check({ ...healthy, first: 2283 }), /first exceeded 2000 ms/);
  assert.throws(() => check({ ...healthy, preserved: false, first: 200 }, "report"), /Undo replaced an unchanged row/);
});
