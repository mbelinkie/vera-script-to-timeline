import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { familyMembers, outputsFor } from "./regenerate.mjs";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const viewports = ["1280x800", "1024x768"];
const dialog = '[data-f="float"][role="dialog"]';
const alert = '[data-f="gmissing"][role="alert"]';
const bodySelector = dialog + " > :nth-child(2)";
const startup = 'aside[data-f="panel"]';
const names = ["z72-fields-default", "z72-fields-lookup-unavailable", "z72-template-missing"];
const states = ["s17.1b", "s17.1b-unavailable", "s17.1c"];
const ids = ["s17.dfz-z72-fields", "s17.dfz-z72-lookup-unavailable", "s17.dfz-z72-template-missing"];
const document = {
  createElementNS(namespace, tag) {
    return { namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) { this.children.push(...children); } };
  },
  createTextNode(text) { return { text }; },
};
const flatten = node => node.tag ? [node, ...node.children.flatMap(flatten)] : [];
const flag = (args, name) => args[args.indexOf(name) + 1];

test("Z72 registers only the complete S17 feature states and owns the reproducible lift", async () => {
  const { commands } = JSON.parse(await readFile(new URL("./regions/z72.lift.json", import.meta.url), "utf8"));
  assert.equal(commands.length, 2);
  const members = familyMembers(commands[0]);
  assert.deepEqual(members.map(m => m.name), names.slice(0, 2));
  const recipes = [...members.map(m => m.args), commands[1]];
  assert.deepEqual(recipes.map(a => flag(a, "--state")), states);
  for (const [index, args] of recipes.entries()) {
    assert.equal(flag(args, "--design"), "s17-r10");
    assert.equal(flag(args, "--selector"), (index === 2 ? alert : bodySelector) + ", " + startup);
    assert.deepEqual(outputsFor(args), [names[index] + ".generated.css", names[index] + ".generated.js"]);
    assert.ok(!args.includes("--shell") && !args.includes("--stop-at") && !args.includes("--setup"));
  }
  const { regions } = await loadFidelityInputs();
  const all = regions.regions.filter(r => r.id.includes("z72")), owned = all.filter(r => !/\..*\./u.test(r.id));
  assert.deepEqual(owned.map(r => r.id), ids);
  for (const [index, region] of owned.entries()) {
    assert.equal(region.status, "pending");
    assert.equal(region.kind, "region");
    assert.equal(region.authority, "s17-r10");
    assert.deepEqual(region.reference, { design: "s17-r10", entry: "default" });
    assert.equal(region.state, states[index]);
    assert.deepEqual(region.viewports, viewports);
    assert.deepEqual(region.design, { selector: index === 2 ? alert : dialog });
    assert.equal(region.app.state, "next-project");
    assert.equal(region.app.selector, index === 2 ? "[data-z72-template-missing]" : "[data-z72-panel]");
  }
  // The parts are locked on their own; the whole panel is pending for its named differences (#1176).
  // A box with rounded corners is pending too: its corner pixels round differently at 1024x768.
  const parts = all.filter(r => !owned.includes(r));
  assert.deepEqual(parts.filter(r => r.status === "locked").map(r => r.id), [
    ...["revision", "year-note", "top-line-label", "bottom-line-label", "lookup-note"].map(name => ids[0] + "." + name),
    ...["top-line-label", "bottom-line-label", "lookup-note"].map(name => ids[1] + "." + name)]);
  for (const part of parts) {
    assert.deepEqual(part.viewports, viewports);
    assert.equal(part.app.selector.replace("[data-z72-panel]", '[data-f="float"]'), part.design.selector, "the same part on both sides");
  }
});

test("Z72 lifts only the dialog body or inline alert, with explicit required bindings and no active controls", async () => {
  for (const [index, name] of names.entries()) {
    const template = await import(new URL(name + ".generated.js", next).href);
    const css = await readFile(new URL(index === 2 ? name + ".generated.css" : template.styleFiles.base, next), "utf8");
    assert.deepEqual(Object.keys(template.variants), viewports);
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const [viewport, { tree, slots, diagnostics }] of Object.entries(template.variants)) {
      const nodes = flatten(tree);
      const keys = new Set(slots.map(s => s.key));
      assert.equal(keys.size, slots.length);
      assert.equal(tree.tag, "div"); // never the startup Library aside
      assert.equal(tree.attrs["data-f"]?.slot, index === 2 ? "0:data-f" : undefined);
      assert.equal(nodes.length, index === 2 ? 7 : 48);
      assert.equal(slots.length, index === 2 ? 7 : 42);
      assert.ok(!slots.some(s => /^(?:media|pseudo-)/u.test(s.kind)));
      assert.ok(!diagnostics.some(d => /unsupported-element|unbound-media|unbound-pseudo-content/u.test(d)));
      for (const node of nodes) {
        assert.equal(node.supported, true);
        assert.equal(node.namespace, "http://www.w3.org/1999/xhtml");
        assert.ok(!node.boundary);
        for (const [attr, value] of Object.entries(node.attrs)) {
          assert.doesNotMatch(attr, /^(?:on|src|href|style|contenteditable|poster|formaction)/iu);
          if (typeof value !== "string") assert.ok(keys.has(value.slot));
        }
        if (["input", "select", "textarea"].includes(node.tag)) assert.equal(node.attrs.disabled, "");
        if (node.tag === "button") assert.equal(node.attrs.type, "button");
        assert.notEqual(node.tag, "form");
      }
      if (index !== 2) {
        assert.equal(tree.attrs.role, undefined);
        assert.equal(nodes.filter(n => n.tag === "h3").length, 0);
        assert.equal(nodes.filter(n => n.tag === "select").length, 1);
        assert.equal(nodes.filter(n => n.tag === "option").length, 6);
        assert.equal(nodes.filter(n => n.tag === "input").length, 5);
        assert.equal(nodes.filter(n => n.tag === "button").length, 0);
        assert.equal(slots.filter(s => s.kind === "value").length, 9);
        const selector = '[data-df-family="z72-fields"][data-df-variant="' + viewport + '"][data-df-node="0"] {';
        const start = css.indexOf(selector);
        assert.notEqual(start, -1);
        const rootRule = css.slice(start, css.indexOf("}", start));
        assert.doesNotMatch(rootRule, /position: absolute;|z-index: 6;|left: 710px;/u);
        // The shared normalizer omits input type/min/max. Phase 2 restores semantic
        // inert control types and attributes in the owner renderer, not generated files.
        assert.ok(diagnostics.includes("unsupported-attribute: type"));
      } else {
        assert.equal(nodes.filter(n => n.tag === "button").length, 2);
        assert.equal(nodes.filter(n => n.tag === "input").length, 0);
        // Alert role is not in the shared normalizer's allowlist.
        assert.ok(diagnostics.includes("unsupported-attribute: role"));
      }
      const values = Object.fromEntries(slots.map(s => [s.key, "fixture-" + s.key]));
      const root = template.instantiate(document, viewport, values);
      assert.equal(root.attrs["data-df-lift"], name);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(flatten(root).length, nodes.length);
      for (const key of keys) {
        const incomplete = { ...values };
        delete incomplete[key];
        assert.throws(() => template.instantiate(document, viewport, incomplete), /Missing text\/attribute binding/u);
      }
    }
  }
});

const { savedLowerThirds, lowerThirdFields, selectedLowerThird } = await import(new URL("z72-lower-third-model.js", next));
const { createLowerThirdPanel, lowerThirdTemplate, mountLowerThirdAlert } = await import(new URL("z72-lower-third.js", next));
const { mountZ70 } = await import(new URL("z70-dark-panel.js", next));
const { default: region } = await import(new URL("98-z72-lower-third.region.js", next));
const pinned = {
  revision: "template-rev", values: { properties: { country: { enum: ["otis", "france", "spain", "italy", "germany", "ukraine", "sweden"] },
    year: { minimum: 1, maximum: 9999 } }, if: { properties: { country: { const: "otis" } } } },
  automatic: { countries: ["Otis", "France", "Spain", "Italy", "Germany", "Ukraine", "Sweden"],
    top: { otis: "Automatic A", entries: { "2024|France": "Automatic C" } },
    bottom: { otis: "Automatic B", entries: {} } },
};
const deepFreeze = value => {
  if (value && typeof value === "object") {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
};
function savedRow() {
  return {
    id: "row", type: "narration", text: "Real saved words",
    tokens: [{ id: "first", startOffset: 0, endOffset: 4 }, { id: "last", startOffset: 11, endOffset: 16 }],
    primaryVisualSequence: { slots: [{ id: "primary", kind: "content", boundaryBefore: { kind: "row_start" },
      payload: { kind: "visual", pictureKind: "image", payloadId: "still" } }] },
    overlayEvents: [{
      id: "event", payload: { kind: "visual", pictureKind: "graphic", payloadId: "payload",
        source: { kind: "graphic_revision", graphicId: "graphic", revisionId: "graphic-rev" } },
      timing: { kind: "timed", start: { kind: "word", anchor: { blockId: "row", tokenId: "first" } },
        end: { kind: "audible_word_end", anchor: { blockId: "row", tokenId: "last" } } },
      lowerThird: { templateRevision: "template-rev",
        values: { country: "otis", topLineOverride: "  Saved override  ", bottomLineOverride: null, badgeOverrideAssetId: null } },
    }],
  };
}
const receipt = (...blocks) => ({ head: { document: { activeDraft: { blocks } } }, headerContext: { role: "producer" } });
const fieldsFor = (row = savedRow(), schema = pinned) => selectedLowerThird(receipt(row), schema);

test("saved projection preserves occurrence and revision identity, actual word range and overrides without mutating frozen saved data", () => {
  const row = savedRow();
  const saved = deepFreeze(receipt(row));
  const before = JSON.stringify(saved);
  const items = savedLowerThirds(saved.head.document);
  assert.deepEqual(items, [{
    id: "event", rowId: "row", payloadId: "payload", graphicId: "graphic", graphicRevisionId: "graphic-rev",
    templateRevision: "template-rev", range: "Real saved words", country: "otis", year: null,
    topLineOverride: "  Saved override  ", bottomLineOverride: null, badgeOverrideAssetId: null,
  }]);
  const fields = selectedLowerThird(saved, deepFreeze(pinned));
  assert.equal(fields.countryLabel, "Otis");
  assert.equal(fields.topText, "  Saved override  ");
  assert.equal(fields.bottomText, "Automatic B");
  assert.equal(fields.omitYear, true);
  assert.equal(fields.lookupStatus, "available");
  assert.equal(fields.schemaStatus, "matched");
  assert.equal(JSON.stringify(saved), before);
});

test("ambiguous selection, missing project, empty, viewer, unrelated graphics and invalid identities fail safely", () => {
  const row = savedRow();
  const second = structuredClone(row.overlayEvents[0]);
  second.id = "second"; second.payload.payloadId = "second-payload";
  row.overlayEvents.push(second);
  assert.deepEqual(savedLowerThirds(receipt(row).head.document).map(item => item.id), ["event", "second"]);
  assert.equal(selectedLowerThird(receipt(row), pinned), null);
  assert.equal(selectedLowerThird(receipt(), pinned), null);
  assert.equal(selectedLowerThird(undefined, pinned), null);
  for (const role of ["viewer", "researcher", null, "unknown"]) {
    const viewer = receipt(savedRow()); viewer.headerContext.role = role;
    assert.equal(selectedLowerThird(viewer, pinned), null);
  }
  delete second.lowerThird;
  assert.equal(selectedLowerThird(receipt(row), pinned).id, "event");
  row.overlayEvents[0].payload.source.revisionId = "";
  assert.throws(() => selectedLowerThird(receipt(row), pinned), /identity/);
  const stale = savedRow();
  stale.overlayEvents[0].timing.end.anchor.blockId = "another";
  assert.equal(fieldsFor(stale).range, null);
});

test("schema mismatch differs from absent metadata and missing automatic lookup; never substitute sample or override data", () => {
  const [item] = savedLowerThirds(receipt(savedRow()).head.document);
  const unknown = lowerThirdFields(item, undefined);
  assert.equal(unknown.schemaStatus, "unknown");
  assert.equal(unknown.lookupStatus, "unknown");
  assert.equal(unknown.bottomText, null);
  assert.deepEqual(unknown.options, [{ value: "otis", label: "Otis" }]);
  assert.equal(lowerThirdTemplate(unknown).name, "z72-fields-lookup-unavailable");
  const mismatch = lowerThirdFields(item, { ...pinned, revision: "other" });
  assert.equal(mismatch.schemaStatus, "revision-mismatch");
  assert.equal(mismatch.bottomText, null);
  assert.equal(lowerThirdTemplate(mismatch).name, "z72-template-missing");
  const matched = lowerThirdFields({ ...item, country: "france", year: 2024, topLineOverride: null }, pinned);
  assert.equal(matched.omitYear, false);
  assert.equal(matched.topText, "“Automatic C”");
  assert.equal(matched.bottomText, null);
  assert.equal(matched.lookupStatus, "unknown");
  assert.equal(lowerThirdFields({ ...item, country: "france", year: 2023, topLineOverride: null }, pinned).topText, null);
  assert.equal(lowerThirdFields({ ...item, country: "unknown", topLineOverride: null }, pinned).topText, null);
});

class FakeNode {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.attrs = {}; this.children = []; this.ownerDocument = fakeDom; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  append(...nodes) {
    for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); }
  }
  replaceWith(node) {
    const parent = this.parent;
    const index = parent.children.indexOf(this);
    node.remove();
    parent.children[index] = node;
    node.parent = parent;
    this.parent = undefined;
  }
  remove() {
    if (this.parent) {
      this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = undefined;
    }
  }
  querySelectorAll(selector) {
    const matches = node => selector.split(",").some(part => {
      part = part.trim();
      const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/u.exec(part);
      return attr ? Object.hasOwn(node.attrs, attr[1]) && (attr[2] === undefined || node.attrs[attr[1]] === attr[2]) : node.tag === part;
    });
    const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll("*")]);
    return selector === "*" ? descendants : descendants.filter(matches);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(""); }
}
const fakeDom = { createElementNS: (_, tag) => new FakeNode(tag), createTextNode: text => new FakeNode("#text", text) };

test("real lifted controls bind saved and verified values, option selection and checkbox types; all are inert", () => {
  for (const viewport of viewports) {
    const fields = fieldsFor();
    const root = createLowerThirdPanel(fakeDom, fields, viewport);
    const body = root.children[1];
    const get = path => body.querySelector('[data-df-node="' + path + '"]');
    assert.equal(root.getAttribute("data-z72-panel"), "event");
    assert.equal(root.getAttribute("data-df-lift"), "z70-floating-shell");
    assert.equal(root.getAttribute("data-z70-dark-panel"), null);
    assert.equal(root.getAttribute("role"), "dialog");
    assert.equal(root.children.length, 2);
    assert.equal(body.getAttribute("data-df-lift"), "z72-fields-default");
    assert.equal(body.getAttribute("data-df-family"), "z72-fields");
    assert.equal(body.getAttribute("data-df-variant"), viewport);
    assert.equal(root.querySelectorAll("h3").length, 1);
    assert.equal(root.querySelector("h3").textContent, "EV24 Lower third · fields");
    assert.equal(root.querySelector("h3").getAttribute("id"), root.getAttribute("aria-labelledby"));
    assert.equal(root.querySelectorAll("button").length, 1);
    assert.equal(root.querySelector("button").getAttribute("aria-disabled"), "true");
    assert.equal(root.querySelector("button").getAttribute("tabindex"), "-1");
    assert.equal(root.getAttribute("data-z72-revision"), "graphic-rev");
    assert.equal(root.getAttribute("data-z72-template-revision"), "template-rev");
    assert.equal(root.getAttribute("data-df-variant"), viewport);
    assert.equal(get("0.1.0.1").value, "otis");
    assert.equal(get("0.1.0.1").children.length, 7);
    assert.equal(get("0.1.1.1").value, "");
    assert.equal(get("0.1.1.1").getAttribute("type"), "number");
    assert.equal(get("0.3.0.1.0").getAttribute("type"), "checkbox");
    assert.equal(get("0.3.0.1.0").checked, true);
    assert.equal(get("0.4.0.1.0").checked, false);
    assert.equal(get("0.3.1").value, "  Saved override  ");
    assert.equal(get("0.4.1").value, "Automatic B");
    assert.equal(root.querySelectorAll("input, select, button").length, 7);
    assert.ok(root.querySelectorAll("input, select, button").every(node => node.getAttribute("disabled") === ""));
    assert.equal(root.querySelectorAll("form, [href], [contenteditable]").length, 0);
    assert.match(root.textContent, /Real saved words/u);
    assert.match(root.textContent, /EV24 Lower third · revision 2 · pinned/u);
    assert.doesNotMatch(root.textContent, /installed|verified/iu, "never a claim about Resolve on this Mac");
    assert.equal(get("0.5").getAttribute("data-f"), "lookupnote");
    assert.match(get("0.5").textContent, /^Automatic text from the pinned EV24 lookup \(checked-in table · Otis\)\.$/u);
    assert.match(get("0.6").textContent, /BadgeOtis badge \(from Country\)/u);
    const unknown = createLowerThirdPanel(fakeDom, fieldsFor(savedRow(), null), viewport);
    assert.equal(unknown.querySelector("select").children.length, 1);
    assert.equal(unknown.querySelector("select").value, "otis");
    assert.match(unknown.textContent, /The pinned EV24 lookup isn’t available\./u);
    assert.equal(unknown.children[1].getAttribute("data-df-lift"), "z72-fields-lookup-unavailable");
    const missing = createLowerThirdPanel(fakeDom, fieldsFor(savedRow(), { ...pinned, revision: "other" }), viewport);
    assert.equal(missing.getAttribute("role"), "alert");
    assert.equal(missing.getAttribute("data-z72-template-missing"), "event");
    assert.equal(missing.querySelectorAll("button").length, 2);
    assert.ok(missing.querySelectorAll("button").every(node => node.getAttribute("disabled") === ""));
    assert.match(missing.textContent, /It won’t build until you choose EV24 Lower third revision 2 or remove it/u);
  }
});

test("Z70 alone mounts requested floating panels; Z72 mounts only inline alerts", () => {
  const frame = new FakeNode("main"), side = new FakeNode("aside"), sibling = new FakeNode("div"), card = new FakeNode("div");
  side.append(sibling); frame.append(card, side);
  const saved = receipt(savedRow());
  saved.head.document.rowAudioSpans = [{ id: "music", role: "music", source: {} }];
  const fields = fieldsFor();
  let size = viewports[0];
  const disposals = [], resizes = [];
  const ctx = {
    frame, document: fakeDom, savedProject: saved, viewport: () => size,
    params: new URLSearchParams(), requireSlot: () => side,
    defer: fn => disposals.push(fn), onResize: fn => resizes.push(fn),
  };
  const roots = () => frame.querySelectorAll('[data-f="float"]');
  for (const [query, marker] of [["", null], ["float=unknown", null],
    ["float=music", "data-z70-dark-panel"], ["float=lower-third", "data-z72-panel"]]) {
    ctx.params = new URLSearchParams(query);
    region.mount(ctx);
    mountZ70(ctx, pinned);
    assert.equal(roots().length, marker ? 1 : 0);
    if (marker) {
      const root = roots()[0];
      assert.equal(root.getAttribute(marker), marker === "data-z72-panel" ? "event" : "music");
      assert.equal(root.getAttribute(marker === "data-z72-panel" ? "data-z70-dark-panel" : "data-z72-panel"), null);
      assert.ok(root.querySelectorAll("input, select, button").every(node => node.getAttribute("disabled") === ""));
      assert.throws(() => mountZ70(ctx, pinned), /Duplicate/);
      size = viewports[1];
      resizes.forEach(fn => fn());
      assert.equal(roots().length, 1);
      assert.equal(roots()[0].getAttribute("data-df-variant"), size);
      if (marker === "data-z72-panel") {
        assert.equal(roots()[0], root);
        assert.equal(root.children[1].getAttribute("data-df-variant"), size);
      }
    }
    disposals.splice(0).forEach(fn => fn());
    resizes.length = 0;
    size = viewports[0];
    assert.deepEqual(frame.children, [card, side]);
    assert.deepEqual(side.children, [sibling]);
  }
  ctx.params = new URLSearchParams("float=lower-third");
  const ambiguous = savedRow();
  const second = structuredClone(ambiguous.overlayEvents[0]);
  second.id = "second"; second.payload.payloadId = "second-payload";
  ambiguous.overlayEvents.push(second);
  for (const absent of [undefined, receipt(), receipt(ambiguous),
    { ...saved, headerContext: { role: "viewer" } }]) {
    ctx.savedProject = absent;
    mountZ70(ctx, pinned);
    assert.equal(roots().length, 0);
  }
  ctx.savedProject = saved;
  const mismatch = { ...pinned, revision: "other" };
  mountZ70(ctx, mismatch);
  assert.equal(roots().length, 0);
  mountLowerThirdAlert(frame, side, fields, viewports[0]).dispose();
  assert.deepEqual(side.children, [sibling]);
  const alertFields = fieldsFor(savedRow(), mismatch);
  const alertMount = mountLowerThirdAlert(frame, side, alertFields, viewports[0]);
  const alertNode = frame.querySelector("[data-z72-template-missing]");
  assert.equal(alertNode.parent, side);
  assert.equal(roots().length, 0);
  assert.throws(() => mountLowerThirdAlert(frame, side, alertFields, viewports[0]), /Duplicate/);
  assert.throws(() => alertMount.resize("bad"), /Unknown/);
  const replacement = new FakeNode("aside");
  replacement.append(...side.children);
  side.remove(); frame.append(replacement);
  alertMount.resize(viewports[1]);
  assert.equal(alertNode.parent, replacement);
  assert.equal(alertNode.getAttribute("data-df-variant"), viewports[1]);
  alertMount.dispose();
  assert.deepEqual(replacement.children, [sibling]);
  mountLowerThirdAlert(frame, replacement, null, viewports[0]).dispose();
  assert.deepEqual(frame.children, [card, replacement]);
  assert.equal(region.id, "z72-lower-third");
  assert.equal(region.styleOrder, 172);
  assert.deepEqual(region.styles, ["z72-fields-base.generated.css", "z72-template-missing.generated.css", "z72-lower-third.css"]);
});

test("Z72 registers its family state, measurement plan and matching seeded owner with its own saved fixture", async () => {
  const { readdir } = await import("node:fs/promises");
  const { assertSeedOwners, resolveSeedSelection, seedCheckIds } = await import("./seed-dispatch.mjs");
  const { loadRegions } = await import("./region-index.mjs");
  const { orderedStyles } = await import(new URL("region-runtime.js", next));
  const { stateHook } = await import("./z72-lower-third.measure-state.mjs");
  const { provisionZ72Fixture, provisionZ72MismatchFixture, z72FixtureDocument } = await import("./z72-lower-third-fixture.mjs");
  const { default: seedOwner } = await import("./98-z72-lower-third.seed-check.mjs");
  const directory = new URL("./", import.meta.url);
  assertSeedOwners(await readdir(directory), await readdir(next));
  assert.deepEqual(resolveSeedSelection(await seedCheckIds(directory), ["z72"]), [region.id]);
  assert.equal(seedOwner.id, region.id);
  assert.ok(orderedStyles(await loadRegions()).includes("z72-fields-base.generated.css"));
  assert.deepEqual(region.styleStates({ savedProject: receipt(savedRow()) }).map(template => template.name), ["z72-fields-lookup-unavailable"]);
  assert.deepEqual(region.styleStates({ savedProject: receipt() }), []);
  const { regions } = await loadFidelityInputs();
  const owned = regions.regions.filter(region => ids.includes(region.id));
  const plans = owned.map(stateHook.plan);
  // The panel an author opens from the card, on a separate saved project, never the shared seed.
  assert.deepEqual(plans[0].query, {});
  assert.equal(plans[0].provisionFixture, provisionZ72Fixture);
  const fixture = z72FixtureDocument("template-rev");
  assert.deepEqual(savedLowerThirds(fixture).map(item => [item.range, item.country, item.year]),
    [["Nemo sang The Code,", "switzerland", 2024]]);
  assert.equal(typeof plans[0].verify, "function");
  assert.equal(plans[1].provisionFixture, provisionZ72Fixture);
  assert.equal(plans[2].provisionFixture, provisionZ72MismatchFixture);
  const selector = owned[0].app.selector;
  const nodes = new Map([
    [selector, "z70-floating-shell"],
    [selector + ' > [data-df-family="z72-fields"]', "z72-fields-default"],
  ]);
  const page = { locator: key => ({
    count: async () => Number(nodes.has(key)),
    getAttribute: async attr => attr === "data-df-lift" ? nodes.get(key) : viewports[0],
  }) };
  const verify = () => plans[0].verify({ page, viewport: viewports[0] });
  await verify();
  nodes.set(selector, "z72-fields-default");
  await assert.rejects(verify, /wrong seeded state/);
  nodes.set(selector, "z70-floating-shell");
  nodes.delete(selector + ' > [data-df-family="z72-fields"]');
  await assert.rejects(verify, /matched 0 elements/);
  nodes.set(selector + ' > [data-df-family="z72-fields"]', "z72-fields-default");
  nodes.set("[data-z70-dark-panel]", "z70-floating-shell");
  await assert.rejects(verify, /only floating panel/);
});

const { lowerThirdEditBasis, lowerThirdCommand } = await import(new URL("z72-lower-third-action.js", next));
const { captureSelection } = await import(new URL("z51-selection-model.js", next));

test("normal authoring lower-third placement, edit and remove preserve occurrence identity and reject stale writes", () => {
  const row = savedRow();
  row.state = "active"; row.version = 2; row.primaryVisualSequence.version = 3;
  row.tokens[0].value = "Real"; row.tokens[1].value = "words";
  row.overlayEvents[0].version = 4;
  const model = deepFreeze({ projectId: "project", id: "document", activeDraft: { id: "draft", blocks: [row] } });
  const basis = captureSelection(model, { rowId: "row", text: row.text, selection: { start: 0, end: 16 } });
  assert.ok(basis);
  const value = { templateRevision: "template-rev", values: { country: "otis", badgeOverrideAssetId: null } };
  let n = 0; const newId = () => `new-${++n}`;
  const placed = lowerThirdCommand(model, { kind: "place", basis, value }, newId);
  assert.equal(placed.kind, "edit_row");
  assert.equal(placed.row.overlayEvents[0], row.overlayEvents[0]);
  const event = placed.row.overlayEvents[1];
  assert.equal(event.timing.start.anchor.tokenId, "first");
  assert.equal(event.timing.end.anchor.tokenId, "last");
  assert.equal(event.lowerThird, value);
  const editBasis = lowerThirdEditBasis(model, "row", "event");
  const edit = lowerThirdCommand(model, { kind: "edit", basis: editBasis, value }, newId);
  assert.equal(edit.row.overlayEvents[0].version, 5);
  assert.equal(edit.row.overlayEvents[0].payload, row.overlayEvents[0].payload);
  assert.equal(edit.row.overlayEvents[0].timing, row.overlayEvents[0].timing);
  assert.deepEqual(lowerThirdCommand(model, { kind: "remove", basis: editBasis }, newId).row.overlayEvents, []);
  for (const stale of [{ ...editBasis, eventVersion: 3 }, { ...editBasis, draftId: "other" }, { ...editBasis, projectId: "other" }]) {
    assert.equal(lowerThirdCommand(model, { kind: "edit", basis: stale, value }, newId), null);
  }
  // Words typed elsewhere in the row don't make the graphic's own fields stale; placing on words does check the row.
  assert.ok(lowerThirdCommand(model, { kind: "edit", basis: { ...editBasis, rowVersion: 1 }, value }, newId));
  assert.equal(lowerThirdCommand(model, { kind: "place", basis: { ...basis, rowVersion: 1 }, value }, newId), null);
  assert.equal(lowerThirdCommand(model, { kind: "place", basis: { ...basis, startTokenId: "last" }, value }, newId), null);
  assert.equal(n, 2);
  assert.equal(row.overlayEvents.length, 1);
});
