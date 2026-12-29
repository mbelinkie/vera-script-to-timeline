import assert from "node:assert/strict";
import { test } from "node:test";
import { transitionKind } from "../../packages/project-service-host/browser/next/project-settings.js";
import { createSettingController } from "../../packages/project-service-host/browser/next/setting-controller.js";
import { crossDissolve, edgeWipe, transitionChoice, transitionFit, transitionUseLines } from "../../packages/project-service-host/browser/next/z74-transition-model.js";

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const mutationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const digest = rev => "sha256:" + rev.toString(16).padStart(64, "0");
const defaults = { presenterToBroll: null, brollToPresenter: null, brollToBroll: null };
const entries = [{ id: crossDissolve, startingDurationFrames: 16 }, { id: edgeWipe, startingDurationFrames: 24 }];
const initial = { entries, defaults };
const updated = { entries, defaults: { ...defaults, brollToBroll: crossDissolve } };
const response = (rev, value) => Response.json({
  projectId, settingsRevision: rev, digest: rev ? digest(rev) : null,
  settings: rev ? { transitions: value } : null,
});

test("S18 settings use ordered entries and preserve legacy menu only as an unset read", () => {
  const kind = transitionKind(() => ({ scriptSettings: { transitionMenu: [edgeWipe, crossDissolve] } }));
  assert.deepEqual(kind.read({ projectId, settingsRevision: 0, digest: null, settings: null }, projectId), {
    revision: 0, digest: null, value: { entries: [{ id: edgeWipe, startingDurationFrames: 24 },
      { id: crossDissolve, startingDurationFrames: 12 }], defaults }, stored: null,
  });
  assert.equal(kind.same(initial, structuredClone(initial)), true);
  assert.equal(kind.same(initial, { ...initial, entries: [...entries].reverse() }), false);
  assert.throws(() => kind.patch(1, { entries: [], defaults: updated.defaults }, mutationId));
  assert.throws(() => kind.patch(1, { entries: [{ ...entries[0], startingDurationFrames: 15 }], defaults }, mutationId));
});

test("S18 default change uses only settings PATCH and confirms exact readback; Editor cannot write", async () => {
  const calls = [];
  let stored = initial, rev = 1;
  const request = async (path, init) => {
    calls.push({ path, method: init.method, body: init.body && JSON.parse(init.body) });
    if (init.method === "GET") return response(rev, stored);
    const patch = JSON.parse(init.body);
    assert.equal(patch.baseSettingsRevision, rev);
    stored = structuredClone(patch.value);
    rev++;
    return Response.json({ projectId, settingsRevision: rev, digest: digest(rev),
      setting: patch.setting, value: stored, clientMutationId: patch.clientMutationId, duplicateDelivery: false });
  };
  const access = { projectId, role: "producer", headers: {}, request, mutationId: () => mutationId };
  const controller = createSettingController(transitionKind(), access);
  await controller.open();
  controller.edit(updated); await controller.save();
  assert.deepEqual(calls.map(call => call.method), ["GET", "PATCH", "GET"]);
  assert.deepEqual(calls[1], { path: "/authoring/projects/" + projectId + "/settings", method: "PATCH",
    body: { setting: "transitions", value: updated, baseSettingsRevision: 1, clientMutationId: mutationId } });
  assert.deepEqual(controller.state().current.stored, updated);
  controller.dispose();
  const reader = createSettingController(transitionKind(), { ...access, role: "editor" });
  await reader.open();
  assert.deepEqual(reader.state().current.value, updated);
  reader.edit(initial); await reader.save(); await reader.save(true);
  assert.deepEqual(calls.map(call => call.method), ["GET", "PATCH", "GET", "GET"]);
  reader.dispose();
});

test("S18 semantic default-removal refusal is not offered for replay", async () => {
  const calls = [];
  const access = { projectId, role: "producer", headers: {}, mutationId: () => mutationId,
    request: async (_path, init) => {
      calls.push(init.method);
      return init.method === "GET" ? response(1, updated) :
        Response.json({ error: "version_conflict", operationCode: "TRANSITION_IS_DEFAULT", defaults: "B-roll to B-roll" }, { status: 409 });
    } };
  const controller = createSettingController(transitionKind(), access);
  await controller.open();
  controller.edit({ entries: [entries[1]], defaults });
  await controller.save();
  assert.equal(controller.state().phase, "unavailable");
  assert.match(controller.state().message, /Clear the default for B-roll to B-roll/u);
  assert.deepEqual(controller.state().current.value, updated);
  await controller.resolveConflict(true); await controller.retry();
  assert.deepEqual(calls, ["GET", "PATCH", "GET"]);
  controller.dispose();
});

test("S18 modern occurrence choices prefer the qualified prefill and never invent unsupported settings", () => {
  const settings = durationFrames => ({ durationFrames, alignment: "center" });
  const choice = (frames, available) => ({ placement: "adjacent", availability: { available }, settings: settings(frames) });
  const entry = { id: crossDissolve, choices: [choice(12, true), choice(16, true), choice(24, false)] };
  const projection = { projectTransitions: initial, transitionMenuEditable: false,
    transitionPrefill: { id: crossDissolve, startingDurationFrames: 16 }, transitionMenu: { inMenu: [entry], outsideMenu: [] } };
  assert.deepEqual(transitionChoice(projection, entry), { menuId: crossDissolve, settings: settings(16) });
  projection.transitionPrefill.startingDurationFrames = 24;
  assert.deepEqual(transitionChoice(projection, entry), { menuId: crossDissolve, settings: settings(12) });
  entry.choices = [choice(24, false)];
  assert.equal(transitionChoice(projection, entry), null);
});


test("S18 rows still mount in Review and History, which have no authoring panels", async () => {
  const { default: rows } = await import("../../packages/project-service-host/browser/next/50-z20-rows.region.js");
  const { orderedStyles } = await import("../../packages/project-service-host/browser/next/region-runtime.js");
  // Both pages order the rows' styles without the floating-panel region that authoring has.
  assert.deepEqual(orderedStyles([rows]), rows.styles);
  assert.ok(rows.styles.includes("z74-transition-panel.css"));
});

test("S18 says a saved transition no longer fits only when the host says so", () => {
  const transitionEditSettings = { durationFrames: 24, alignment: "center" };
  assert.deepEqual(transitionFit({ transitionEditSettings }), { fits: true, problem: undefined, short: false });
  assert.deepEqual(transitionFit({}), { fits: false, problem: undefined, short: false });
  const short = "Insufficient source handles or adjacent clip duration: incoming lead-in needs 12 frames (available 8).";
  assert.deepEqual(transitionFit({ transitionEditSettings, transitionEditProblem: short }), { fits: false, problem: short, short: true });
  const stale = "Prepare current project timing and source evidence before choosing a transition.";
  assert.deepEqual(transitionFit({ transitionEditSettings, transitionEditProblem: stale }), { fits: false, problem: stale, short: false });
});

test("S18 4a names every cut that uses an effect, with the values it keeps", () => {
  const use = (fromRowId, toRowId, settings, more = {}) => ({ id: "t", fromRowId, toRowId, effect: "Cross Dissolve", state: "active", settings, ...more });
  const document = { activeDraft: { blocks: [] }, rowTransitions: [
    use("a", "b", { durationFrames: 12, alignment: "center" }), use("c", "d", { durationFrames: 24, alignment: "left" }),
    use(undefined, "a", { durationFrames: 24 }), use("a", "gone", { durationSeconds: { numerator: 1, denominator: 2 } }, { state: "needs_review" }),
    use("b", "c", { durationFrames: 24, alignment: "center", angle: 180 }, { effect: "Edge Wipe" })] };
  const names = new Map([["a", "In Malmö…"], ["b", "Then the…"], ["c", "The jury…"], ["d", "The board…"]]);
  assert.deepEqual(transitionUseLines(document, crossDissolve, names), [
    "In Malmö… → Then the… · Cross Dissolve · 12 frames · centered",
    "The jury… → The board… · Cross Dissolve · 24 frames · ends at cut",
    "Opening of In Malmö… · Cross Dissolve · 24 frames · starts at cut",
    "In Malmö… → a row in the Stash · Cross Dissolve · 0.5 seconds · centered · needs review"]);
  assert.deepEqual(transitionUseLines(document, edgeWipe, names), ["Then the… → The jury… · Edge Wipe · 24 frames · centered · angle 180°"]);
});
