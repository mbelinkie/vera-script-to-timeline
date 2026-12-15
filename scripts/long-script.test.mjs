import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import test from "node:test";
import { longScript, metrics, check, WORDS_PER_ROW } from "./long-script.mjs";

test("both loads have exact sizes, unique tokens and correct offsets", () => {
  for (const size of [300, 600]) {
    const script = longScript(size);
    // Leave room under the 512 KiB request ceiling for the edit command and the typed word.
    assert.ok(Buffer.byteLength(JSON.stringify(script)) < 490 * 1024);
    const rows = script.activeDraft.blocks;
    const ids = new Set();
    for (const row of rows) {
      assert.equal(row.tokens.length, WORDS_PER_ROW[size]);
      for (const token of row.tokens) {
        assert.equal(row.text.slice(token.startOffset, token.endOffset), token.value);
        ids.add(token.id);
      }
    }
    assert.equal(rows.length, size);
    assert.equal(ids.size, size * WORDS_PER_ROW[size]);
  }
  // The 300-row script carries real narration, not two-word labels.
  assert.ok(longScript(300).activeDraft.blocks.reduce((n, row) => n + row.tokens.length, 0) >= 3000);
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
