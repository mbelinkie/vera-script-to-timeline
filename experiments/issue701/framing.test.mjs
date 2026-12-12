import test from "node:test";
import assert from "node:assert/strict";
import { solve, sample } from "./framing.mjs";

const page = { width: 1600, height: 900, duration: 16 };
const cue = (group, start, end, box) => ({ id: "cue-" + group, group, start, end, box });
const left = cue("A", 0, 9, [0, 0, 400, 225]);
const right = cue("B", 7, 16, [1200, 675, 1600, 900]);
const crops = (plan) =>
  plan.keys.map((k) => k.crop).filter((c, i, a) => !i || String(c) !== String(a[i - 1]));
const a = [200, 112.5, 400],
  b = [1400, 787.5, 400],
  wide = [800, 450, 1600];

test("golden layouts", () => {
  assert.deepEqual(solve(page, []).mode, "centered-zoom");
  assert.deepEqual(crops(solve(page, [left])), [a]);
  assert.deepEqual(crops(solve(page, [left, cue("C", 0, 9, [400, 0, 800, 225])])), [[400, 225, 800]]);
  assert.deepEqual(crops(solve(page, [left, right])), [a, wide, b]);
  assert.deepEqual(
    crops(
      solve(page, [
        { ...left, end: 4 },
        { ...right, start: 12 },
      ]),
    ),
    [a, b],
  );
  const tall = solve({ ...page, height: 2700 }, [left, { ...right, box: [1200, 2475, 1600, 2700] }]);
  assert.match(tall.warnings.join(), /padding/);
  assert.deepEqual(sample(tall, 8), [800, 1350, 4800]);
});

test("pacing and retimed manual crops", () => {
  const edit = { id: left.id, group: "A", crop: [400, 225, 800] };
  const first = solve(page, [left, right], [edit]);
  assert.deepEqual(sample(first, 4.5), edit.crop);
  const next = solve(page, [{ ...left, end: 8 }, right], [edit], first);
  assert.equal(next.review, true);
  assert.deepEqual(sample(next, 4), edit.crop);
  assert.deepEqual(solve(page, [right], [edit]).conflicts, [edit]);
  const fast = solve(
    { ...page, duration: 0.3 },
    [
      { ...left, end: 0.2 },
      { ...right, start: 0.1, end: 0.3 },
    ],
    [edit],
  );
  assert.deepEqual(crops(fast), [wide]);
  assert.match(fast.warnings.join(), /hold/);
  assert.deepEqual(fast.conflicts, [edit]);
});

test("seeded coverage and motion properties", () => {
  let seed = 701;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 100; n++) {
    const p = { ...page, height: 900 + rand() * 2400 };
    const cues = Array.from({ length: 5 }, (_, i) => {
      const x = rand() * 1400,
        y = rand() * (p.height - 150),
        start = rand() * 14;
      return cue(String(i), start, start + rand() * (16 - start), [x, y, x + 200, y + 150]);
    }).sort((l, r) => l.start - r.start);
    const plan = solve(p, cues);
    assert.deepEqual(plan, solve(p, cues));
    for (const {
      start,
      end,
      box: [l, t, r, d],
    } of cues) {
      for (let j = 0; j <= 100; j++) {
        const [x, y, w] = sample(plan, start + ((end - start) * j) / 100);
        assert.ok(x - w / 2 <= l + 1e-7 && x + w / 2 >= r - 1e-7);
        assert.ok(y - (w * 9) / 32 <= t + 1e-7 && y + (w * 9) / 32 >= d - 1e-7);
      }
    }
    let stopped = 0;
    plan.keys.forEach(({ time, crop: [x, y, w] }, i) => {
      if (!plan.padded) {
        assert.ok(x >= w / 2 - 1e-7 && x + w / 2 <= p.width + 1e-7);
        assert.ok(y >= (w * 9) / 32 - 1e-7 && y + (w * 9) / 32 <= p.height + 1e-7);
      }
      if (!i) return;
      const {
        time: s,
        crop: [u, v, z],
      } = plan.keys[i - 1];
      const distance = Math.hypot(x - u, y - v, w - z) / p.width;
      if (!distance) return;
      assert.ok(s - stopped >= 0.25 - 1e-8);
      stopped = time;
      assert.ok((1.5 * distance) / (time - s) <= 1 + 1e-8);
      assert.ok((6 * distance) / (time - s) ** 2 <= 2 + 1e-8);
    });
    assert.ok(p.duration - stopped >= 0.25 - 1e-8);
  }
});

test("a move can use the whole outgoing interval without a midpoint stop", () => {
  const plan = solve({ ...page, duration: 12 }, [
    { ...left, end: 4 },
    { ...right, start: 3, end: 12 },
  ]);
  assert.deepEqual(crops(plan), [a, wide, b]);
});
test("invalid geometry and ambiguous identities never silently bind", () => {
  assert.throws(() => solve(page, [{ ...left, box: [0, 0, 1601, 2] }]), RangeError);
  const override = { id: left.id, group: left.group, crop: a };
  assert.deepEqual(solve(page, [left, left], [override]).conflicts, [override]);
  assert.deepEqual(solve(page, [], [override]).conflicts, [override]);
});
