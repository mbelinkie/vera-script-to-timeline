import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import test from "node:test";
import { longScript, metrics, check } from "./long-script.mjs";

test("both loads have exact sizes, unique tokens and correct offsets", () => {
  for (const size of [300, 600]) {
    const script = longScript(size);
    assert.ok(Buffer.byteLength(JSON.stringify(script)) < 512 * 1024);
    const rows = script.activeDraft.blocks;
    const ids = new Set();
    for (const row of rows) for (const token of row.tokens) {
      assert.equal(row.text.slice(token.startOffset, token.endOffset), token.value);
      ids.add(token.id);
    }
    assert.equal(rows.length, size);
    assert.equal(ids.size, size * 2);
  }
});

test("trace needs a paint after each edit and rejects a slow frame", () => {
  const events = ["start", "input", "Paint", "scroll", "frame", "frame", "undo", "Paint"]
    .map((name, i) => ({ name: name === "Paint" ? name : "df-" + name, ts: i * 10000, pid: 1, tid: 2 }));
  const result = metrics(events, 1, 2);
  assert.equal(result.typing, 20);
  assert.equal(result.undo, 10);
  check({ ...result, preserved: true, first: 200 });
  assert.throws(() => metrics(events.slice(0, -1), 1, 2));
  for (const regression of [{ preserved: false }, { first: 2000 }, { scroll: 500 }, { typing: 500 }, { undo: 500 }]) {
    assert.throws(() => check({ ...result, preserved: true, first: 200, ...regression }));
  }
});
