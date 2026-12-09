import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs, VIEWPORTS } from "../visual-fidelity.mjs";
import { discoverStateHooks, resolveState, selectPairs } from "./measure-region.mjs";
import { loadSeedChecks } from "./seed-dispatch.mjs";
import { historyRegionId, historySelector, darkSelectors } from "./z62-history.measure-state.mjs";
import { historyOracle } from "./97-z62-history.seed-check.mjs";

test("Z62 owns the complete locked History region and the exact selected measure plan", async () => {
  const inputs = await loadFidelityInputs();
  const regions = inputs.regions.regions.filter(r => r.id.includes("dfz-z62-"));
  assert.deepEqual(regions.map(r => r.id), [historyRegionId]);
  const [region] = regions;
  assert.equal(region.status, "pending");
  assert.equal(region.authority, "s03-r36");
  assert.deepEqual(region.reference, { design: "s03-r36", entry: "default" });
  assert.equal(region.state, "s03.history");
  assert.equal(region.design.selector, "#r32-history");
  assert.equal(region.app.selector, historySelector);
  assert.equal(region.app.state, "next-project");
  const state = inputs.states.states.find(s => s.id === region.state);
  assert.equal(state.design, "s03-r36");
  assert.ok(state.setup.some(step => step.target.selector === "[data-r32hist-btn]"));
  const pairs = selectPairs(regions, VIEWPORTS, { regions: [historyRegionId] });
  assert.deepEqual(pairs.map(p => p.viewport), ["1280x800", "1024x768"]);
  const hooks = await discoverStateHooks();
  assert.equal(hooks.filter(h => h.matches(region)).length, region.app.unreachable ? 0 : 1);
  const plan = resolveState(region, hooks);
  if (region.app.unreachable) {
    assert.equal(plan, null);
  } else {
    assert.deepEqual(Object.keys(plan).sort(), ["label", "query", "verify"]);
    assert.deepEqual(plan.query, { float: "history" });
    assert.equal(resolveState({ ...region, state: "s03.default-unknown" }, hooks), null);
    for (const viewport of Object.keys(VIEWPORTS)) {
      let count = 1, dark = 0, rows = 1;
      const attrs = { "data-df-lift": "z62-history", "data-df-variant": viewport, "data-z62-history": "available" };
      const page = { locator(selector) {
        if (selector === darkSelectors) return { count: async () => dark };
        assert.equal(selector, historySelector);
        return { count: async () => count, getAttribute: async key => attrs[key],
          locator: selector => { assert.equal(selector, "[data-z62-revision]"); return { count: async () => rows }; } };
      } };
      await plan.verify({ page, viewport });
      dark = 1;
      await assert.rejects(plan.verify({ page, viewport }), /only floating dialog/);
      dark = 0; rows = 0;
      await assert.rejects(plan.verify({ page, viewport }), /populated History/);
      rows = 1; attrs["data-z62-history"] = "unavailable";
      await assert.rejects(plan.verify({ page, viewport }), /populated History/);
      attrs["data-z62-history"] = "available"; attrs["data-df-lift"] = "wrong";
      await assert.rejects(plan.verify({ page, viewport }), /wrong seeded state/);
      attrs["data-df-lift"] = "z62-history"; count = 2;
      await assert.rejects(plan.verify({ page, viewport }), /matched 2 elements/);
    }
  }
  const selected = await loadSeedChecks(new URL(".", import.meta.url),
    new URL("../../packages/project-service-host/browser/next/", import.meta.url),
    { only: ["z62", "z70", "z72"] });
  assert.deepEqual(selected.map(check => check.id).sort(), ["z62-history", "z70-dark-panel", "z72-lower-third"]);
});

const projectId = "12345678-1234-1234-1234-123456789abc";
const digest = "sha256:" + "b".repeat(64);
const saved = { projectId, revision: 1, digest };
const url = "http://localhost:12345/authoring/projects/" + projectId + "/history?limit=20";
const row = revision => ({ revision, expectedRevision: revision === 0 ? null : revision - 1,
  actorId: "test-actor-" + revision, clientMutationId: "test-save-" + revision,
  digest, createdAt: "2026-12-09T12:00:00Z", restoreOrigin: null });
const body = () => ({ projectId, nextBeforeRevision: null, revisions: [
  { ...row(1), restoreOrigin: { checkpointId: projectId, sourceRevision: 0, sourceDigest: digest } }, row(0),
] });
const response = (payload, status = 200, target = url) => ({
  url: target, status, response: { json: async () => payload },
});

test("response oracle uses actual response content rather than product projection or design samples", async () => {
  const actual = await historyOracle([response(null, 200, "http://localhost:12345/next/app.js"), response(body())], url, saved);
  assert.deepEqual(actual, { status: "available", rows: [
    { revision: "1", text: "Revision 1 · test-actor-1 · 2026-12-09T12:00:00Z", detail: "Restored from revision 0" },
    { revision: "0", text: "Revision 0 · test-actor-0 · 2026-12-09T12:00:00Z", detail: "Saved revision" },
  ] });
  assert.deepEqual(await historyOracle([response({ ...body(), revisions: [] })], url, saved),
    { status: "available", rows: [] });
  for (const [status, reason] of [[403, "History read returned HTTP 403"], [500, "History read returned HTTP 500"]]) {
    assert.deepEqual(await historyOracle([response(null, status)], url, saved), { status: "unavailable", reason, rows: [] });
  }
  const malformed = response(null);
  malformed.response.json = async () => { throw Error("malformed"); };
  assert.deepEqual(await historyOracle([malformed], url, saved),
    { status: "unavailable", reason: "History response was not JSON", rows: [] });
  for (const [mutate, reason] of [
    [b => { b.projectId = "another"; }, "Invalid history receipt"],
    [b => { b.revisions[0].digest = "sha256:" + "a".repeat(64); }, "History does not match saved head"],
    [b => { b.revisions.reverse(); }, "Invalid or inconsistent history revision"],
    [b => { b.revisions[1].actorId = ""; }, "Invalid or inconsistent history revision"],
    [b => { b.revisions[0].restoreOrigin.sourceRevision = 1; }, "Invalid restore attribution"],
    [b => { b.nextBeforeRevision = 1; }, "Invalid history cursor"],
  ]) {
    const payload = body();
    mutate(payload);
    assert.deepEqual(await historyOracle([response(payload)], url, saved), { status: "unavailable", reason, rows: [] });
  }
  for (const responses of [[], [response(body()), response(body())],
    [response(body(), 200, url.replace("history", "checkpoints"))]]) {
    await assert.rejects(historyOracle(responses, url, saved), /one actual history response/);
  }
});
