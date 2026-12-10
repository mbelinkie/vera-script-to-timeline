import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLibraryBadgeCounts, readLibraryBadgeCounts } from "../../packages/project-service-host/browser/next/z11-library-counts.js";

const timelineId = "00000000-0000-4000-8000-000000000005";

test("Z11 count parser accepts exact nonnegative safe-integer pairs, including zero", () => {
  assert.deepEqual(parseLibraryBadgeCounts({ quotes: 4, clips: 10 }), { quotes: 4, clips: 10 });
  assert.deepEqual(parseLibraryBadgeCounts({ quotes: 0, clips: 0 }), { quotes: 0, clips: 0 });
});

test("Z11 count parser rejects partial, extra, malformed and unsafe responses", () => {
  for (const value of [
    null, [], "4", {}, { quotes: 1 }, { clips: 1 }, { quotes: 1, clips: 2, items: [] },
    { quotes: -1, clips: 2 }, { quotes: 1.5, clips: 2 }, { quotes: Number.MAX_SAFE_INTEGER + 1, clips: 2 },
    { quotes: Number.MAX_SAFE_INTEGER, clips: 1 }, { quotes: "1", clips: 2 }, { quotes: 1, clips: null },
  ]) assert.equal(parseLibraryBadgeCounts(value), null, JSON.stringify(value));
});

test("Z11 hidden count request is one count-only GET and holds until its response settles", async () => {
  const paths = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const reading = readLibraryBadgeCounts(async (path) => {
    paths.push(path);
    return await held;
  }, timelineId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(paths, [`/authoring/research/${timelineId}/library-counts`]);
  let settled = false;
  reading.then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "the region pre-read must remain pending while the count GET is held");
  release(Response.json({ quotes: 0, clips: 0 }));
  assert.deepEqual(await reading, { quotes: 0, clips: 0 });
});

test("Z11 count request fails closed for invalid identity, denial, malformed JSON and stale scope", async () => {
  let calls = 0;
  const get = async () => { calls++; return Response.json({ quotes: 1, clips: 2 }); };
  assert.equal(await readLibraryBadgeCounts(get, "bad"), null);
  assert.equal(await readLibraryBadgeCounts(get, timelineId, () => false), null);
  assert.equal(calls, 0);
  assert.equal(await readLibraryBadgeCounts(async () => Response.json({}, { status: 403 }), timelineId), null);
  assert.equal(await readLibraryBadgeCounts(async () => Response.json({ quotes: 1, clips: 2, text: "private" }), timelineId), null);
  assert.equal(await readLibraryBadgeCounts(async () => { throw new Error("offline"); }, timelineId), null);
  let current = true;
  assert.equal(await readLibraryBadgeCounts(async () => ({
    ok: true,
    json: async () => { current = false; return { quotes: 1, clips: 2 }; },
  }), timelineId, () => current), null);
});
