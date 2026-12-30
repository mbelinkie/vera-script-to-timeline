import assert from "node:assert/strict";
import { test } from "node:test";
import { collectUnavailable, matchUnavailable, assertRuntimeRoutes, runtimeRoutes, runtimeViewports, runtimeSummary, runtimeRoleLabels, requiredRouteWitnesses } from "./unavailable-runtime.mjs";

const manifest = {
  unavailableControls: [{ id: "script.card.menu", control: "Card menu", issue: "https://github.com/mbelinkie/vera-script-to-timeline/issues/2226", sites: ["z30.js#render"] },
    { id: "script.menu.other", control: "Other menu", issue: "https://github.com/mbelinkie/vera-script-to-timeline/issues/2226", sites: ["z30.js#render"] }],
  unavailableConditions: { "header.toolbar.undo.no-controller": ["z11-row2.js#renderRow2"] },
};
function element(attrs, visible = true, ancestors = {}, textContent = "", tagName = "BUTTON") {
  return {
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    getAttribute: name => attrs[name] ?? null,
    getClientRects: () => visible ? [{}] : [],
    tagName, textContent,
    closest: selector => ancestors[selector] ?? null,
  };
}
test("runtime collection discovers new marker families, alternate wording and hidden mounted controls, not stale identities or ordinary disabled buttons", t => {
  globalThis.getComputedStyle = () => ({ visibility: "visible" });
  t.after(() => { delete globalThis.getComputedStyle; });
  const root = { getElementById(id) { return id === "na-tip" ? { textContent: "Not available yet" } : null; }, querySelectorAll(selector) {
    assert.equal(selector, "*");
    return [
      element({ "data-z999-unwired": "", "data-unavailable-control": "script.card.menu" }, false),
      element({ title: "Preview is not available yet.", "data-unavailable-condition": "header.toolbar.undo.no-controller" }),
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
test("runtime collection reads plain visible words, with their control's identity, but not a tooltip's own", t => {
  globalThis.getComputedStyle = () => ({ visibility: "visible" });
  t.after(() => { delete globalThis.getComputedStyle; });
  const words = (text, attrs = {}, ancestors = {}) => ({ ...element(attrs, true, ancestors, text, "SPAN"), childNodes: [{ nodeType: 3, textContent: text }] });
  const owner = { "[data-unavailable-control], [data-unavailable-condition]": element({ "data-unavailable-control": "script.card.menu" }) };
  const found = collectUnavailable({ querySelectorAll: () => [
    words("Not available yet in this view", {}, owner), words("Not available yet"),
    words("Not available yet", { role: "tooltip" }), words("The words not available yet came up in the script."),
  ] });
  assert.deepEqual(found.map(item => [item.markers, item.debt]), [[["text"], "script.card.menu"], [["text"], null]]);
  assert.throws(() => matchUnavailable([found[1]], manifest, "picker"), /exactly one stable unavailable identity required/u);
});
const occurrence = (debt, condition = null) => ({ markers: ["data-z99-unwired"], debt, condition, tag: "button", visible: false });
function collected(attrs, ancestors = {}, textContent = "", tagName = "BUTTON") {
  const old = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ visibility: "visible" });
  try {
    return collectUnavailable({ querySelectorAll: () => [element(attrs, true, ancestors, textContent, tagName)] })[0];
  } finally {
    if (old) globalThis.getComputedStyle = old; else delete globalThis.getComputedStyle;
  }
}
function undo(controller, marker = "data-undo") {
  return collected({ "data-z11-unwired": "", "data-unavailable-condition": "header.toolbar.undo.no-controller",
    [marker]: "", "data-audit-controller": controller }, {
    "[data-audit-current-tab]": element({ "data-audit-current-tab": "library" })
  });
}
test("runtime inventory fails closed on missing, unknown, ambiguous and misclassified identities with route diagnostics", () => {
  const route = "enrolled/1280x800/script";
  const actual = matchUnavailable([occurrence("script.card.menu"), undo("false")], manifest, route);
  assert.deepEqual(actual.map(({ id, owner }) => [id, owner]), [["script.card.menu", manifest.unavailableControls[0].issue], ["header.toolbar.undo.no-controller", null]]);
  for (const [item, reason] of [
    [occurrence(null), /exactly one stable unavailable identity required/],
    [occurrence("script.unknown"), /unlisted unavailable control script.unknown/],
    [occurrence(null, "script.unknown"), /unknown unavailable condition script.unknown/],
    [occurrence("script.card.menu", "header.toolbar.undo.no-controller"), /exactly one stable unavailable identity required/],
    [occurrence(null, "script.card.menu"), /unknown unavailable condition script.card.menu/],
  ]) {
    assert.throws(() => matchUnavailable([item], manifest, route), error => reason.test(error.message) && error.message.includes(route));
  }
});
function routes() {
  return Object.entries(runtimeRoutes).flatMap(([role, names]) => runtimeViewports.flatMap(viewport =>
    names.map(route => ({ role, actualRole: runtimeRoleLabels[role], viewport, route, witnesses: [{ selector: requiredRouteWitnesses[route], count: 1 }], controls: [] }))));
}
test("a known condition cannot excuse an unrelated control or a capable control", () => {
  const id = "header.toolbar.undo.no-controller";
  const declared = { ...manifest, unavailableConditions: { [id]: ["z11-row2.js#renderRow2"] } };
  const item = occurrence(null, id);
  assert.throws(() => matchUnavailable([item], declared, "script"), /unproved unavailable condition/);
  assert.throws(() => matchUnavailable([undo("true")], declared, "script"), /unproved unavailable condition/);
  assert.throws(() => matchUnavailable([undo("false", "data-gear")], declared, "script"), /unproved unavailable condition/);
  assert.deepEqual(undo("false").predicate, { control: true, unavailable: true });
  assert.equal(matchUnavailable([undo("false")], declared, "script")[0].owner, null);
  // The same actual control, once wired, is no longer excused.
  assert.deepEqual(undo("true").predicate, { control: true, unavailable: false });
  assert.deepEqual(undo("false", "data-gear").predicate, { control: false, unavailable: true });
});
test("built audio actions may be inert only in actual diagnostic, read-only or unverified timing states", () => {
  const trim = "audio.trim.no-verified-geometry", bed = "script.audio.bed-face.read-only";
  const declared = { ...manifest, unavailableConditions: { [trim]: ["z70-dark-panel.js#button"], [bed]: ["z23-music-brackets.js#mountMusicBrackets"] } };
  const transport = (timing, editable, disabled = true, control = "play") => collected({
    "data-z70-unwired": "", "data-unavailable-condition": trim, "data-f": control, ...(disabled ? { disabled: "" } : {})
  }, {
    "[data-z70-dark-panel]": element({ "data-audit-audio-timing": timing, "data-audit-audio-editable": editable }),
    '[data-f="transport"]': element({ "data-f": "transport" })
  });
  const face = (editable, id = "bed", wrapper = "bed") => collected({
    "data-z23-unwired": "", "data-unavailable-condition": bed, "data-bed-face": id, "data-audit-audio-editable": editable
  }, { "[data-bed-face-wrap]": element({ "data-bed-face-wrap": wrapper }) });
  for (const item of [transport("diagnostic", "false"), transport("checking", "true"), transport("unverified", "true"), face("false")]) {
    assert.equal(matchUnavailable([item], declared, "audio")[0].owner, null);
  }
  for (const item of [transport("ready", "true"), transport("diagnostic", "true"), transport("checking", "false"),
    transport(undefined, "true"), transport("diagnostic", "false", false), transport("diagnostic", "false", true, "gear"),
    face("true"), face(undefined), face("false", "bed", "other")]) {
    assert.throws(() => matchUnavailable([item], declared, "audio"), /unproved unavailable condition/);
  }
});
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
  const matched = matchUnavailable([occurrence("script.card.menu"), undo("false")], manifest, "script");
  all[0].controls = matched;
  all[1].controls = matched;
  assert.deepEqual(runtimeSummary(all, manifest), {
    observed: ["script.card.menu"],
    outstanding: [{ id: "script.menu.other", sites: ["z30.js#render"], issue: manifest.unavailableControls[1].issue, status: "not-observed" }],
  });
});

test("CSS-only unavailable tooltip on a disabled control is discovered independently of its identity", t => {
  const disabled = element({ "aria-disabled": "true", "data-unavailable-control": "script.card.menu" });
  const unknown = element({ "aria-disabled": "true" });
  const ordinary = element({ "aria-disabled": "true" });
  globalThis.getComputedStyle = (el, pseudo) => ({ visibility: "visible", content: pseudo === "::after" && el !== ordinary ? '"Not available yet"' : "none" });
  t.after(() => { delete globalThis.getComputedStyle; });
  const observed = collectUnavailable({ querySelectorAll: () => [disabled, unknown, ordinary] });
  assert.equal(observed.length, 2);
  assert.equal(observed[0].debt, "script.card.menu");
  assert.deepEqual(observed[0].markers, ["css::after"]);
  assert.throws(() => matchUnavailable([observed[1]], manifest, "prompter"), /exactly one stable unavailable identity required/);
});

test("catalog controls are contextual only on a host without the catalog client", () => {
  for (const [name, tag, attrs, identity = name] of [
    ["description", "TEXTAREA", {}], ["join-policy", "INPUT", {type: "checkbox"}],
    ["ownership", "BUTTON", {type: "button"}],
    ["paid-transcription", "SELECT", {}, "svc-asr"], ["paid-translation", "SELECT", {}, "svc-mt"],
    ["monthly-limit", "INPUT", {type: "radio"}], ["no-limit", "INPUT", {type: "radio"}],
    ["source-captions", "INPUT", {type: "checkbox"}]
  ]) {
    const id = "settings.catalog." + name + ".no-client";
    const declared = {...manifest, unavailableConditions: {[id]: ["catalog-" + name + ".js#mount"]}};
    const item = (controller, control = identity, elementTag = tag) => collected({
      "data-ps-na": "", "aria-disabled": "true", "data-unavailable-condition": id,
      "data-catalog-control": control, ...attrs
    }, {"[data-audit-catalog-client]": element({"data-audit-catalog-client": controller})}, "", elementTag);
    assert.equal(matchUnavailable([item("false")], declared, "settings")[0].owner, null);
    for (const invalid of [item("true"), item(undefined), item("false", "other"), item("false", identity, "DIV")])
      assert.throws(() => matchUnavailable([invalid], declared, "settings"), /unproved unavailable condition/);
  }
});

test("a script control may be inert only where the page cannot be edited", () => {
  for (const [id, marker, tag] of [["script.card.menu.not-editing", "data-vmore", "BUTTON"], ["script.card.camera.not-editing", "data-frame", "BUTTON"],
    ["script.card.type-picker.not-editing", "data-sel", "SELECT"], ["script.card.hold-duration.not-editing", "data-holdin", "INPUT"],
    ["script.row.add-visual.not-editing", "data-addvisual", "BUTTON"]]) {
    const declared = {...manifest, unavailableConditions: {[id]: ["z30.js#render"]}};
    const item = (editing, control = marker) => collected({ "data-z30-unwired": "", "data-unavailable-condition": id, [control]: "x" },
      {"[data-audit-editing]": element({"data-audit-editing": editing})}, "", tag);
    assert.equal(matchUnavailable([item("false")], declared, "script")[0].owner, null);
    for (const invalid of [item("true"), item(undefined), item("false", "data-other")])
      assert.throws(() => matchUnavailable([invalid], declared, "script"), /unproved unavailable condition/);
  }
});

test("Show contributions is excused only while its page has no catch-up to show", () => {
  const id = "header.toolbar.contributions.not-ready", declared = { ...manifest, unavailableConditions: { [id]: ["z11-row2.js#renderRow2"] } };
  const item = (controller, marker = "data-cxbtn") => collected({ "data-z11-unwired": "", "data-unavailable-condition": id, [marker]: "", "data-audit-controller": controller });
  assert.equal(matchUnavailable([item("false")], declared, "script")[0].owner, null);
  for (const invalid of [item("true"), item(undefined), item("false", "data-r32build-btn")]) {
    assert.throws(() => matchUnavailable([invalid], declared, "script"), /unproved unavailable condition/u);
  }
});
