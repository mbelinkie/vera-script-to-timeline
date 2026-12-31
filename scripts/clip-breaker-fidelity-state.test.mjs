import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { PNG } from "pngjs";
import { assertApprovedRevisionFrame, assertMountedClipBreaker, clipBreakerMeasurementFailures, isFixtureBuildRead, makeSyntheticDisplay, playClipBreakerSample, readSavedClipBreakerDocument } from "./clip-breaker-fidelity-state.mjs";
import { captureRegionApp, compareCaptures, screenshotRegion, settle } from "./visual-fidelity-capture.mjs";
import { loadFidelityInputs, validateRegionMap } from "./visual-fidelity.mjs";
import { matchingBuild, advanceOffer, stageDisplay, makeWall } from "../packages/project-service-host/browser/clip-breaker-model.js";

import { buildClipBreakerDocument } from "../packages/project-service-host/test/clip-breaker-fidelity-fixture.ts";
import { scriptSegments } from "../packages/project-service-host/browser/clip-breaker-segments.js";
import { runtimeParts } from "../packages/project-service-host/browser/next/footer.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const expected = { projectId, revision: 0, digest: "fixture-digest" };
const saved = { document: { projectId }, revision: 0, digest: expected.digest };

test("saved document read uses the real account CSRF or enrolled local proof, never a fallback after refusal", async () => {
  const documentPath = "/authoring/projects/" + projectId + "/document";
  const storage = { getItem: key => {
    assert.equal(key, "vera.authoring.sessionProof");
    return "local-proof";
  } };
  const run = (account, document = { status: 200, ok: true, json: async () => saved }) => {
    const calls = [];
    const request = async (path, { headers }) => {
      calls.push([path, { ...headers }]);
      return path === "/authoring/account" ? account : document;
    };
    return { calls, result: readSavedClipBreakerDocument(projectId, request, storage) };
  };
  const account = { status: 200, ok: true, json: async () => ({ mode: "account", csrfToken: "account-proof" }) };
  for (const [reply, proof] of [[account, { "X-VERA-CSRF": "account-proof" }],
    [{ status: 404, ok: false }, { "X-VERA-Session": "local-proof" }]]) {
    const { calls, result } = run(reply);
    assert.deepEqual(await result, saved);
    assert.deepEqual(calls, [
      ["/authoring/account", { "X-VERA-Authoring": "1" }],
      [documentPath, { "X-VERA-Authoring": "1", ...proof }],
    ]);
  }
  for (const status of [401, 403, 503]) {
    const { calls, result } = run({ status, ok: false });
    await assert.rejects(result, /Account session read refused/);
    assert.equal(calls.length, 1);
  }
  for (const session of [{ mode: "local", csrfToken: "account-proof" }, { mode: "account" },
    { mode: "account", csrfToken: 42 }, { mode: "account", csrfToken: " " }]) {
    const { calls, result } = run({ ...account, json: async () => session });
    await assert.rejects(result, /Account session proof missing/);
    assert.equal(calls.length, 1);
  }
  for (const reply of [account, { status: 404, ok: false }]) {
    const { calls, result } = run(reply, { status: 403, ok: false });
    await assert.rejects(result, /Saved document read refused: 403/);
    assert.equal(calls.length, 2);
  }
});

test("display fixture binds both running and verified observations to the exact saved receipt and one GET", () => {
  const running = makeSyntheticDisplay(expected, saved);
  assert.equal(matchingBuild(running, expected), true);
  for (const wrong of [
    { ...saved, document: { projectId: "22222222-2222-4222-8222-222222222222" } },
    { ...saved, revision: 1 }, { ...saved, digest: "wrong" }, { ...saved, digest: "" },
  ]) assert.throws(() => makeSyntheticDisplay(expected, wrong), /wrong saved project receipt/);
  for (const bad of [{ projectId: "invalid" }, { revision: -1 }, { revision: 0.5 }, { digest: "" }]) {
    const receipt = { ...expected, ...bad };
    assert.throws(() => makeSyntheticDisplay(receipt, {
      document: { projectId: receipt.projectId }, revision: receipt.revision, digest: receipt.digest,
    }), /wrong saved project receipt/);
  }
  assert.equal(matchingBuild(running, { ...expected, revision: 1 }), false);
  assert.equal(matchingBuild(running, { ...expected, digest: "wrong" }), false);
  const first = advanceOffer(undefined, running, expected, 0);
  assert.equal(advanceOffer(first, running, expected, 2999).offered, false);
  assert.equal(advanceOffer(first, running, expected, 3000).offered, true);
  assert.equal(advanceOffer(first, { ...running, leaseEpoch: 2 }, expected, 3000).offered, false);
  assert.equal(stageDisplay(running).percent, 28);
  assert.equal(running.buildElapsedMs, null);
  for (const [stage, percent] of [["resolving_media", 14], ["building_resolve_timeline", 71]]) {
    const sample = makeSyntheticDisplay(expected, saved, false, stage);
    assert.equal(stageDisplay(sample).percent, percent);
    assert.equal(matchingBuild(sample, expected), true);
  }
  assert.throws(() => makeSyntheticDisplay(expected, saved, false, "placing footage"), /invalid studio stage/);
  const ready = makeSyntheticDisplay(expected, saved, true);
  assert.equal(ready.jobId, running.jobId);
  assert.equal(ready.leaseEpoch, running.leaseEpoch);
  assert.equal(matchingBuild(ready, expected), true);
  assert.equal(stageDisplay(ready).percent, 100);
  assert.equal(ready.buildElapsedMs, 134_000);
  const origin = "http://127.0.0.1:12345";
  const url = origin + "/authoring/projects/" + projectId + "/builds/latest-display";
  const req = (method, target) => ({ method: () => method, url: () => target });
  assert.equal(isFixtureBuildRead(req("GET", url), origin, projectId), true);
  for (const wrong of [req("POST", url), req("GET", url + "?extra=1"),
    req("GET", url + "#extra"), req("GET", url + "/extra"),
    req("GET", url.replace("12345", "12346")), req("GET", url.replace(projectId, "22222222-2222-4222-8222-222222222222"))]) {
    assert.equal(isFixtureBuildRead(wrong, origin, projectId), false);
  }
});

const playing = { expectedProjectId: projectId, projectId, authoring: true, offer: false,
  open: true, dialog: true, ready: false, offerProgress: "28", label: "Level 1 · Passage 1",
  rows: 6, cleared: 1, score: 20, inert: false, progress: "71", heading: "", actionEnabled: true };
const verified = { ...playing, ready: true, heading: "Timeline ready", inert: true, progress: "100" };
const offer = { ...playing, open: false, dialog: false, offer: true };

test("wrong mounted states cannot be reported as a measured capture", async () => {
  assertMountedClipBreaker("clip-breaker-offer", offer);
  assertMountedClipBreaker("clip-breaker-long", playing);
  assertMountedClipBreaker("clip-breaker-short", { ...playing, label: "Level 1 · Repeating script", progress: "28" });
  assertMountedClipBreaker("clip-breaker-empty", { ...playing, label: "Level 1 · Warm-up", rows: 3, cleared: 0, score: 0, progress: "14" });
  assertMountedClipBreaker("clip-breaker-ready", verified);
  assertMountedClipBreaker("clip-breaker-long", { ...offer, offerProgress: "71" }, true);
  assert.throws(() => assertMountedClipBreaker("clip-breaker-long", offer, true), /offer not mounted/);
  for (const [state, mounted] of [
    ["unknown", playing],
    ["clip-breaker-offer", { ...offer, offer: false }],
    ["clip-breaker-offer", { ...offer, open: true }],
    ["clip-breaker-offer", { ...offer, ready: true }],
    ["clip-breaker-offer", { ...offer, offerProgress: "100" }],
    ["clip-breaker-long", { ...playing, authoring: false }],
    ["clip-breaker-long", { ...playing, projectId: "wrong" }],
    ["clip-breaker-long", { ...playing, open: false }],
    ["clip-breaker-long", { ...playing, dialog: false }],
    ["clip-breaker-short", playing],
    ["clip-breaker-empty", { ...playing, label: "Warm-up" }],
    ["clip-breaker-long", verified],
    ["clip-breaker-long", { ...playing, ready: true }],
    ["clip-breaker-long", { ...playing, inert: true }],
    ["clip-breaker-long", { ...playing, progress: "100" }],
    ["clip-breaker-long", { ...playing, cleared: 0 }],
    ["clip-breaker-long", { ...playing, score: 0 }],
    ["clip-breaker-ready", playing],
    ["clip-breaker-ready", { ...verified, ready: false }],
    ["clip-breaker-ready", { ...verified, heading: "Verified package ready" }],
    ["clip-breaker-ready", { ...verified, inert: false }],
    ["clip-breaker-ready", { ...verified, progress: "28" }],
    ["clip-breaker-ready", { ...verified, actionEnabled: false }],
  ]) {
    const result = await captureRegionApp({ app: { state } }, () => {
      assertMountedClipBreaker(state, mounted);
      return { measured: true };
    });
    assert.equal(result.measured, false, state);
    assert.match(result.reason, /Clip Breaker fixture/);
  }
});

test("approved revision frames must be unique and exactly the selected size", () => {
  for (const design of ["clip-breaker-r2", "table-card-r3"]) {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      assertApprovedRevisionFrame(design, viewport, 1, viewport);
      for (const [count, box] of [[0, null], [2, viewport], [1, { ...viewport, width: viewport.width - 1 }],
        [1, { ...viewport, height: viewport.height - 1 }]]) {
        assert.throws(() => assertApprovedRevisionFrame(design, viewport, count, box), /exactly one primary frame/);
      }
    }
  }
  assertApprovedRevisionFrame("clip-breaker", { width: 1280, height: 800 }, 0, null);
});

test("all five narrow pending regions have exact recipes and both viewports", async () => {
  const { references, regions, states } = await loadFidelityInputs();
  const narrow = regions.regions.filter(r => r.authority === "clip-breaker-r2" && r.kind === "region");
  assert.equal(narrow.length, 5);
  const cases = {
    offer: ["main", ".clip-breaker-offer"],
    long: ["play-long-script", "#clip-breaker[open]"],
    short: ["play-short-script", "#clip-breaker[open]"],
    empty: ["play-empty-script", "#clip-breaker[open]"],
    ready: ["timeline-ready", "#clip-breaker[open] .cb-ready-card"],
  };
  for (const [recipe, [state, selector]] of Object.entries(cases)) {
    const region = narrow.find(r => r.app.state === "clip-breaker-" + recipe);
    assert.ok(region, recipe);
    assert.equal(region.state, "clip-breaker.r2." + state);
    assert.equal(region.app.selector, selector);
    assert.equal(region.status, "pending");
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    assert.match(region.design.selector, /^\[data-cb-frame="main"\]/);
    assert.throws(() => validateRegionMap({ schemaVersion: 1, regions: [{ ...region, authority: "s03-r36" }] }, references, states), /scope of authority/);
  }
});

test("a genuine one-pixel change in a pending capture is not identical", () => {
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(255);
  const changed = new PNG({ width: 2, height: 2 });
  png.data.copy(changed.data);
  changed.data[0] = 0;
  const capture = image => ({ base: { png: image, stable: true, structure: { elements: [] } }, routes: [] });
  const result = compareCaptures(capture(png), capture(changed));
  assert.equal(result.pass, false);
  assert.equal(result.pixels.pixelIdentical, false);
  assert.equal(result.pixels.changedPixels, 1);
});

test("Clip Breaker needs one stable real measurement for every selected viewport, not an exact match", () => {
  const region = { id: "clip-breaker.r2.offer", app: { state: "clip-breaker-offer" } };
  const overview = { id: "table-card.r3.main", app: null };
  const work = ["1280x800", "1024x768"].map(viewportName => ({ viewportName, groups: [{ regions: [region, overview] }] }));
  const results = work.map(({ viewportName }) => ({ region: region.id, viewport: viewportName,
    app: { measured: true, stable: true, pass: false, log: { errors: [] } } }));
  assert.deepEqual(clipBreakerMeasurementFailures(work, results), []);
  assert.equal(clipBreakerMeasurementFailures(work, results.slice(0, 1)).length, 1);
  assert.equal(clipBreakerMeasurementFailures(work, [...results, results[0]]).length, 1);
  for (const app of [{ measured: false, reason: "refused" }, { ...results[0].app, measured: false },
    { ...results[0].app, stable: false }]) {
    assert.equal(clipBreakerMeasurementFailures(work, [{ ...results[0], app }, results[1]]).length, 1);
  }
  assert.deepEqual(clipBreakerMeasurementFailures(work, [], true), []);
});

test("settle moves the clock only through a page's own advance when it has one", async () => {
  const run = async options => {
    const moved = [];
    const page = { evaluate: async () => {}, waitForTimeout: async () => {}, screenshot: async () => Buffer.from("same"),
      clock: { runFor: async ms => { moved.push(["clock", ms]); } } };
    assert.equal((await settle(page, null, options?.(moved))).stable, true);
    return moved;
  };
  assert.deepEqual(await run(), [["clock", 20_000]]);
  assert.deepEqual(await run(moved => ({ advance: async ms => { moved.push(["advance", ms]); } })), [["advance", 20_000]]);
});

test("viewport-only modal capture uses the visible clip, never a full-page resize or a truncated crop", async () => {
  const box = { x: 21, y: 53.5, width: 982, height: 640 };
  const calls = [];
  const page = {
    locator: () => ({ first: () => ({ evaluate: async () => ({ box, width: 1024, height: 768 }) }) }),
    screenshot: async options => { calls.push(options); return Buffer.from("capture"); },
  };
  await screenshotRegion(page, "#clip-breaker[open]", { viewportOnly: true });
  assert.deepEqual(calls, [{ animations: "disabled", caret: "hide", scale: "css",
    clip: { x: 21, y: 54, width: 982, height: 640 } }]);
  box.width = 1004;
  await assert.rejects(screenshotRegion(page, "#clip-breaker[open]", { viewportOnly: true }), /does not fit the viewport/);
  assert.equal(calls.length, 1);
});

test("sample play uses real steps, stops after a collision and refuses a no-hit capture", async () => {
  let steps = 0;
  const step = async () => { steps++; };
  await playClipBreakerSample(step, async () => Number(steps >= 4));
  assert.equal(steps, 4);
  steps = 0;
  await playClipBreakerSample(step, async () => { throw Error("warm-up should not require a hit"); }, true);
  assert.equal(steps, 1);
  steps = 0;
  await assert.rejects(playClipBreakerSample(step, async () => 0), /did not clear a brick/);
  assert.equal(steps, 16);
});

test("long fidelity script projects saved narration, quote and graphic rows into the first passage", () => {
  const document = buildClipBreakerDocument("long");
  assert.equal(document.activeDraft.blocks.length, 6);
  assert.deepEqual(runtimeParts(document), { words: 118, seconds: 6, untimed: 0 });
  const segments = scriptSegments(document);
  assert.deepEqual(segments.map(segment => segment.kind), ["gfx", "vo", "quote", "gfx", "vo", "quote", "gfx", "vo", "quote"]);
  const wall = makeWall(segments);
  assert.equal(wall.kind, "long");
  assert.equal(wall.rows.length, 6);
  assert.ok(wall.levels > 1);
  assert.deepEqual(new Set(wall.rows.flat().map(brick => brick.kind)), new Set(["gfx", "vo", "quote"]));
  for (const [variant, rows] of [["short", 6], ["empty", 3]]) {
    const sample = makeWall(scriptSegments(buildClipBreakerDocument(variant)));
    assert.equal(sample.kind, variant);
    assert.equal(sample.rows.length, rows);
  }
});
