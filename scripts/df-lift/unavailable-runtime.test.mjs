import assert from "node:assert/strict";
import { test } from "node:test";
import { collectUnavailable, matchUnavailable, assertRuntimeRoutes, runtimeRoutes, runtimeViewports, runtimeSummary, runtimeRoleLabels, requiredRouteWitnesses } from "./unavailable-runtime.mjs";

const manifest = {
  unavailableControls: [{ id: "script.card.menu", control: "Card menu", issue: "https://github.com/mbelinkie/vera-script-to-timeline/issues/2226", sites: ["z30.js#render"] },
    { id: "script.menu.other", control: "Other menu", issue: "https://github.com/mbelinkie/vera-script-to-timeline/issues/2226", sites: ["z30.js#render"] }],
  unavailableConditions: { "script.card.restricted": ["z30.js#render"] },
};
function element(attrs, visible = true) {
  return {
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    getAttribute: name => attrs[name] ?? null,
    getClientRects: () => visible ? [{}] : [],
    tagName: "BUTTON",
  };
}
test("runtime collection discovers new marker families, alternate wording and hidden mounted controls, not stale identities or ordinary disabled buttons", t => {
  globalThis.getComputedStyle = () => ({ visibility: "visible" });
  t.after(() => { delete globalThis.getComputedStyle; });
  const root = { getElementById(id) { return id === "na-tip" ? { textContent: "Not available yet" } : null; }, querySelectorAll(selector) {
    assert.equal(selector, "*");
    return [
      element({ "data-z999-unwired": "", "data-unavailable-control": "script.card.menu" }, false),
      element({ title: "Preview is not available yet.", "data-unavailable-condition": "script.card.restricted" }),
      element({ "data-ps-na": "", "data-unavailable-control": "script.card.menu" }),
      element({ "data-authoring-unavailable": "1" }),
      element({ "data-next-unwired": "", "data-unavailable-control": "script.card.menu", "aria-description": "Not available yet" }),
      element({ "aria-disabled": "true", "data-unavailable-control": "script.menu.other" }),
      element({ title: "No current selection" }),
      element({ "aria-describedby": "other na-tip", "data-unavailable-control": "script.card.menu" }),
      element({ "aria-describedby": "other", "data-unavailable-control": "script.card.menu" }),
    ];
  } };
  const actual = collectUnavailable(root);
  assert.equal(actual.length, 6);
  assert.equal(actual[0].visible, false);
  assert.deepEqual(actual[0].markers, ["data-z999-unwired"]);
  assert.deepEqual(actual[1].markers, ["title"]);
  assert.deepEqual(actual[2].markers, ["data-ps-na"]);
  assert.equal(actual[3].debt, null);
  assert.deepEqual(actual[4].markers, ["aria-description", "data-next-unwired"]);
  assert.deepEqual(actual[5].markers, ["aria-describedby"]);
});
const occurrence = (debt, condition = null) => ({ markers: ["data-z99-unwired"], debt, condition, tag: "button", visible: false });
test("runtime inventory fails closed on missing, unknown, ambiguous and misclassified identities with route diagnostics", () => {
  const route = "enrolled/1280x800/script";
  const actual = matchUnavailable([occurrence("script.card.menu"), occurrence(null, "script.card.restricted")], manifest, route);
  assert.deepEqual(actual.map(({ id, owner }) => [id, owner]), [["script.card.menu", manifest.unavailableControls[0].issue], ["script.card.restricted", null]]);
  for (const [item, reason] of [
    [occurrence(null), /exactly one stable unavailable identity required/],
    [occurrence("script.unknown"), /unlisted unavailable control script.unknown/],
    [occurrence(null, "script.unknown"), /unknown unavailable condition script.unknown/],
    [occurrence("script.card.menu", "script.card.restricted"), /exactly one stable unavailable identity required/],
    [occurrence(null, "script.card.menu"), /unknown unavailable condition script.card.menu/],
  ]) {
    assert.throws(() => matchUnavailable([item], manifest, route), error => reason.test(error.message) && error.message.includes(route));
  }
});
function routes() {
  return Object.entries(runtimeRoutes).flatMap(([role, names]) => runtimeViewports.flatMap(viewport =>
    names.map(route => ({ role, actualRole: runtimeRoleLabels[role], viewport, route, witnesses: [{ selector: requiredRouteWitnesses[route], count: 1 }], controls: [] }))));
}
test("route witnesses require every role, route and size exactly once and positive DOM counts", () => {
  const all = routes();
  assertRuntimeRoutes(all);
  assert.equal(requiredRouteWitnesses["home-wired"], '[data-vera-home][href^="/?open="]:not([aria-disabled]):not([aria-describedby])');
  const home = all.findIndex(row => row.route === "home-wired");
  assert.ok(home >= 0);
  assert.throws(() => assertRuntimeRoutes(all.map((row, i) => i === home ? {
    ...row, witnesses: [{ selector: '[data-vera-home][aria-describedby="na-tip"]', count: 1 }],
  } : row)), /Missing specific route witness/);
  assert.throws(() => assertRuntimeRoutes(all.slice(1)), /Missing runtime route enrolled\/1280x800\/script/);
  assert.throws(() => assertRuntimeRoutes([...all, all[0]]), /Duplicate runtime route/);
  assert.throws(() => assertRuntimeRoutes([{ ...all[0], witnesses: [{ selector: "#mounted", count: 0 }] }, ...all.slice(1)]), /Missing nonempty route witness/);
  assert.throws(() => assertRuntimeRoutes([{ ...all[0], viewport: "800x600" }, ...all.slice(1)]), /Unexpected runtime route/);
  assert.throws(() => assertRuntimeRoutes([{ ...all[0], role: "viewer" }, ...all.slice(1)]), /Wrong witnessed role/);
  assert.throws(() => assertRuntimeRoutes([{ ...all[0], witnesses: [{ selector: "#wrong", count: 1 }] }, ...all.slice(1)]), /Missing specific route witness/);
});
test("runtime union preserves not-observed source entries as outstanding rather than declaring complete coverage", () => {
  const all = routes();
  const matched = matchUnavailable([occurrence("script.card.menu"), occurrence(null, "script.card.restricted")], manifest, "script");
  all[0].controls = matched;
  all[1].controls = matched;
  assert.deepEqual(runtimeSummary(all, manifest), {
    observed: ["script.card.menu"],
    outstanding: [{ id: "script.menu.other", sites: ["z30.js#render"], issue: manifest.unavailableControls[1].issue, status: "not-observed" }],
  });
});
