import assert from "node:assert/strict";
import test from "node:test";
import { longScript, metrics, check } from "./long-script.mjs";

test("both loads have exact sizes, unique tokens and correct offsets", () => {
  for (const size of [5000, 10000]) {
    const rows = longScript(size).activeDraft.blocks;
    const ids = new Set();
    for (const row of rows) for (const token of row.tokens) {
      assert.equal(row.text.slice(token.startOffset, token.endOffset), token.value);
      ids.add(token.id);
    }
    assert.equal(ids.size, size);
  }
});

test("trace needs a paint after each edit and rejects a slow frame", () => {
  const events = ["start", "input", "Paint", "scroll", "frame", "frame", "undo", "Paint"]
    .map((name, i) => ({ name, ts: i * 10000, pid: 1, tid: 2 }));
  const result = metrics(events, 1, 2);
  assert.equal(result.typing, 20);
  assert.equal(result.undo, 20);
  check(result);
  assert.throws(() => metrics(events.slice(0, -1), 1, 2));
  assert.throws(() => check({ ...result, scroll: 500 }));
});
