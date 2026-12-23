import assert from "node:assert/strict";
import { test } from "node:test";
import { LIBRARY_BADGE_COUNTS_TIMEOUT_MS, parseLibraryBadgeCounts, readLibraryBadgeCounts, startLibraryBadgeRead, libraryCountScope, settleLibraryLoad } from "../../packages/project-service-host/browser/next/library-badge-read.js";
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
  assert.equal(settled, false, "the count read must remain pending while the count GET is held");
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

const docWith = (blocks = [], stash = []) => ({ activeDraft: { blocks, supportingItems: [] }, stash });
const narration = (text, projectId) => ({ id: "row", type: "narration", text,
  tokens: projectId ? [{ researchQuoteProvenance: { researchProjectId: projectId } }] : [] });
const researchA = "00000000-0000-4000-8000-00000000000a";
const researchB = "00000000-0000-4000-8000-00000000000b";
const turn = () => new Promise(resolve => setImmediate(resolve));

test("a refused or superseded count read releases its unread body instead of holding the request open", async () => {
  const body = cancelled => new ReadableStream({ cancel() { cancelled.push(true); } });
  const refused = [];
  assert.equal(await readLibraryBadgeCounts(() => new Response(body(refused), { status: 503 }), timelineId), null);
  assert.equal(refused.length, 1);
  let live = true;
  const superseded = [];
  assert.equal(await readLibraryBadgeCounts(() => { live = false; return new Response(body(superseded)); },
    timelineId, () => live), null);
  assert.equal(superseded.length, 1);
});

test("hidden badge task starts one authorized GET and settles independently of narration edits", async () => {
  const held = Promise.withResolvers(), calls = [], seen = [];
  const task = startLibraryBadgeRead((path, options) => {
    calls.push({ path, options });
    return held.promise;
  }, timelineId, docWith([narration("before")]));
  assert.equal(task.pending, true);
  assert.equal(task.counts, null);
  const off = task.subscribe(() => seen.push(task.counts));
  const detached = task.subscribe(() => assert.fail("disposed row notified"));
  detached();
  let settled = false;
  void task.settled.then(() => { settled = true; });
  task.checkDocument(docWith([narration("after")]));
  await turn();
  assert.equal(settled, false);
  assert.equal(task.pending, true);
  assert.deepEqual(calls, [{ path: `/authoring/research/${timelineId}/library-counts`,
    options: { timeoutMs: LIBRARY_BADGE_COUNTS_TIMEOUT_MS } }]);
  held.resolve(Response.json({ quotes: 4, clips: 10 }));
  await task.settled;
  assert.equal(task.pending, false);
  assert.deepEqual(task.counts, { quotes: 4, clips: 10 });
  assert.deepEqual(seen, [{ quotes: 4, clips: 10 }]);
  off();
  task.cancel();
  assert.equal(task.counts, null);
  assert.equal(seen.length, 1);
});

test("hidden badge task distinguishes zero from refusals, invalid bodies and network failures", async () => {
  for (const [get, expected] of [
    [() => Response.json({ quotes: 0, clips: 0 }), { quotes: 0, clips: 0 }],
    ...[403, 409, 503].map(status => [() => Response.json({}, { status }), null]),
    [() => Response.json({ quotes: 1, clips: 2, private: [] }), null],
    [() => new Response("not JSON"), null],
    [() => { throw Error("offline"); }, null],
  ]) {
    const task = startLibraryBadgeRead(get, timelineId, docWith());
    await task.settled;
    assert.equal(task.pending, false);
    assert.deepEqual(task.counts, expected);
  }
});

test("scope changes cancel pending and settled counts; narration and stash preserve active selection", async () => {
  const a = docWith([narration("first", researchA)]);
  const same = docWith([narration("edited", researchA.toUpperCase())],
    [{ rows: [narration("stashed", researchB)] }]);
  const b = docWith([narration("edited", researchB)]);
  assert.equal(libraryCountScope(a), libraryCountScope(same));
  assert.notEqual(libraryCountScope(a), libraryCountScope(b));
  const held = Promise.withResolvers(), seen = [];
  const task = startLibraryBadgeRead(() => held.promise, timelineId, a);
  task.subscribe(() => seen.push(task.counts));
  task.checkDocument(same);
  assert.equal(task.pending, true);
  task.checkDocument(b);
  assert.equal(task.pending, false, "scope change settles immediately");
  await task.settled;
  task.checkDocument(a);
  held.resolve(Response.json({ quotes: 7, clips: 9 }));
  await turn();
  assert.equal(task.counts, null);
  assert.equal(task.pending, false);
  assert.deepEqual(seen, [null], "invalidated request never republishes");
  const completed = startLibraryBadgeRead(() => Response.json({ quotes: 7, clips: 9 }), timelineId, a);
  await completed.settled;
  const changes = [];
  completed.subscribe(() => changes.push(completed.counts));
  completed.checkDocument(same);
  assert.deepEqual(completed.counts, { quotes: 7, clips: 9 });
  completed.checkDocument(b);
  assert.equal(completed.counts, null);
  assert.deepEqual(changes, [null]);
});

test("footage selection is independent of quote project set and invalid IDs remain distinct from no pin", () => {
  const visual = projectId => ({ type: "visual_only", id: "clip", payload: {
    pictureKind: "clip", researchClip: { researchProjectId: projectId, clipId: researchA, clipVersion: 1 },
  } });
  const quotes = [narration("first", researchA), narration("second", researchB)];
  const a = docWith([...quotes, visual(researchA)]);
  const b = docWith([...quotes, visual(researchB)]);
  assert.notEqual(libraryCountScope(a), libraryCountScope(b), "footage selection changes even with identical quote project set");
  assert.notEqual(libraryCountScope(docWith([...quotes, visual(null)])), libraryCountScope(docWith(quotes)),
    "an invalid footprint cannot be normalized away");
});

test("cancellation settles promptly before response or during JSON, and never resurrects a badge", async () => {
  for (const duringJson of [false, true]) {
    const held = Promise.withResolvers(), parsing = Promise.withResolvers();
    const task = startLibraryBadgeRead(() => duringJson ? {
      ok: true, json: () => { parsing.resolve(); return held.promise; },
    } : held.promise, timelineId, docWith());
    if (duringJson) await parsing.promise;
    task.cancel();
    assert.equal(task.pending, false, "cancellation settles immediately");
    await task.settled;
    assert.equal(task.pending, false);
    assert.equal(task.counts, null);
    held.resolve(duringJson ? { quotes: 3, clips: 4 } : Response.json({ quotes: 3, clips: 4 }));
    await turn();
    assert.equal(task.counts, null);
  }
});

test("subscriber failure remains observable by the full readiness waiter", async () => {
  const held = Promise.withResolvers();
  const task = startLibraryBadgeRead(() => held.promise, timelineId, docWith());
  task.subscribe(() => { throw Error("badge render failed"); });
  held.resolve(Response.json({ quotes: 1, clips: 2 }));
  await assert.rejects(task.settled, /badge render failed/u);
});


test("full readiness awaits the actual count task, then the current script redraw", async () => {
  const held = Promise.withResolvers(), mounted = Promise.withResolvers(), redraw = Promise.withResolvers();
  const load = { badge: startLibraryBadgeRead(() => held.promise, timelineId, docWith()) };
  let published = 0;
  const finished = settleLibraryLoad(load, mounted.promise, () => load, () => published++);
  mounted.resolve();
  await turn();
  assert.equal(published, 0, "mounted regions do not mean settled counts");
  load.redraw = redraw.promise.finally(() => { load.redraw = undefined; });
  held.resolve(Response.json({ quotes: 4, clips: 10 }));
  await load.badge.settled;
  await turn();
  assert.equal(published, 0, "the current redraw must install the badge before readiness");
  redraw.resolve();
  await finished;
  assert.equal(published, 1);
});

test("only the current page load can publish readiness after cancellation or replacement", async () => {
  const held = Promise.withResolvers(), mounted = Promise.withResolvers();
  const old = { badge: startLibraryBadgeRead(() => held.promise, timelineId, docWith()) };
  let current = old;
  const published = [];
  const oldFinished = settleLibraryLoad(old, mounted.promise, () => current, () => published.push("old"));
  current = {};
  old.badge.cancel();
  mounted.resolve();
  await oldFinished;
  assert.deepEqual(published, [], "an invalidated load must never publish ready");
  const fresh = Promise.withResolvers();
  const newFinished = settleLibraryLoad(current, fresh.promise, () => current, () => published.push("new"));
  await turn();
  assert.deepEqual(published, [], "visible loads still wait for their mounts");
  fresh.resolve();
  await newFinished;
  held.resolve(Response.json({ quotes: 7, clips: 9 }));
  await turn();
  assert.deepEqual(published, ["new"]);
  assert.equal(old.badge.counts, null);
});
