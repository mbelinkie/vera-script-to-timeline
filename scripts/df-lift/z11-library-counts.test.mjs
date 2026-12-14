import assert from "node:assert/strict";
import { test } from "node:test";
import { LIBRARY_BADGE_COUNTS_TIMEOUT_MS, parseLibraryBadgeCounts, readLibraryBadgeCounts } from "../../packages/project-service-host/browser/next/z11-library-counts.js";
import { readProjectSession } from "../../packages/project-service-host/browser/next/read-project.js";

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
  const options = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const reading = readLibraryBadgeCounts(async (path, requestOptions) => {
    paths.push(path);
    options.push(requestOptions);
    return await held;
  }, timelineId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(paths, [`/authoring/research/${timelineId}/library-counts`]);
  assert.deepEqual(options, [{ timeoutMs: LIBRARY_BADGE_COUNTS_TIMEOUT_MS }]);
  let settled = false;
  reading.then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "the region pre-read must remain pending while the count GET is held");
  release(Response.json({ quotes: 0, clips: 0 }));
  assert.deepEqual(await reading, { quotes: 0, clips: 0 });
});

test("the count GET can use a bounded 60-second timeout while core reads stay at 12 seconds", async () => {
  const projectId = timelineId;
  const projectPath = `/authoring/projects/${projectId}`;
  const head = { projectId, revision: 0, digest: `sha256:${"a".repeat(64)}`,
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  const timeouts = [];
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
  const originalTimeout = AbortSignal.timeout;
  Object.defineProperty(AbortSignal, "timeout", { ...descriptor, value: ms => {
    timeouts.push(ms);
    return originalTimeout.call(AbortSignal, ms);
  } });
  try {
    const request = async path => {
      if (path === "/authoring/account") return Response.json({ mode: "local" }, { status: 404 });
      if (path === projectPath) return Response.json({ project: { projectId, title: "Synthetic" } });
      if (path === `${projectPath}/document`) return Response.json(head);
      if (path === `/authoring/research/${projectId}/library-counts`) return Response.json({ quotes: 0, clips: 0 });
      throw new Error(`Unexpected GET: ${path}`);
    };
    const { get } = await readProjectSession(projectId, "a".repeat(64), request);
    await get(`/authoring/research/${projectId}/library-counts`, { timeoutMs: LIBRARY_BADGE_COUNTS_TIMEOUT_MS });
    assert.deepEqual(timeouts, [12_000, 12_000, 12_000, 60_000]);
    await assert.rejects(get(`/authoring/research/${projectId}/library-counts`, { timeoutMs: 60_001 }),
      /Invalid authoring read timeout/u);
  } finally {
    Object.defineProperty(AbortSignal, "timeout", descriptor);
  }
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
