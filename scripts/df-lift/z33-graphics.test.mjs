import assert from "node:assert/strict";
import { test } from "node:test";
import { URLSearchParams } from "node:url";
import { graphicTitle, savedGraphics } from "../../packages/project-service-host/browser/next/z33-graphics-data.js";
import { cardLabel, graphicTemplate, mountGraphics } from "../../packages/project-service-host/browser/next/z33-graphics.js";
import region from "../../packages/project-service-host/browser/next/83-z33-graphics.region.js";
import { loadRegions } from "./region-index.mjs";
import { orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";

const regions = await loadRegions();

const source = { kind: "graphic_revision", graphicId: "shared-graphic", revisionId: "pinned-revision" };
const graphic = (payloadId, displayName) => ({ kind: "visual", pictureKind: "graphic", payloadId, source,
  ...(displayName === undefined ? {} : { displayName }) });
const still = { kind: "visual", pictureKind: "image", payloadId: "still" };
const WORD = { first: "Saved", second: "narration" };
const anchor = (blockId, tokenId) => ({ kind: "word", anchor: { blockId, tokenId, quotedWord: WORD[tokenId], affinity: "before" } });
const event = (id, payload, start, lowerThird) => ({
  id, payload, timing: { kind: "timed", start, durationMs: 1000 }, lowerThird, version: 1,
});
const doc = (...blocks) => ({ activeDraft: { blocks } });
const lowerThird = { templateRevision: "EV24-revision", values: { country: "otis", topLineOverride: "Saved name" } };
function narration(id = "narration") {
  return { id, type: "narration", text: "Saved narration", tokens: [{ id: "first", value: "Saved", startOffset: 0, endOffset: 5 },
    { id: "second", value: "narration", startOffset: 6, endOffset: 15 }],
    primaryVisualSequence: { slots: [
      { id: "still-slot", kind: "content", payload: still, boundaryBefore: { kind: "row_start" } },
      { id: "return", kind: "return", parentSlotId: "still-slot" },
    ] }, overlayEvents: [event("event-id", graphic("payload-id"), anchor(id, "first"), lowerThird)] };
}
function wordless() {
  return { id: "wordless", type: "visual_only", payload: graphic("base-payload", "<saved & title>"),
    visualOnlyTiming: { kind: "visual_only" }, additionalVisuals: [
      { payload: still }, { payload: graphic("additional-payload") },
    ] };
}
function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

test("saved graphics preserve distinct occurrence, payload, revision, timing and values; numbering includes the underlying still", () => {
  const row = narration();
  row.primaryVisualSequence.slots.push({ id: "primary-graphic", kind: "content",
    payload: graphic("primary-payload", "Primary graphic"), boundaryBefore: { kind: "spoken_word", anchor: anchor(row.id, "second").anchor } });
  row.overlayEvents.push(event("other-event", graphic("payload-id", "Other placement"), anchor(row.id, "second")),
    event("unresolved-event", graphic("unresolved-payload"), anchor("different-row", "first")));
  row.unattachedVisuals = [{ slotId: "waiting", payload: graphic("waiting-payload") }];
  const saved = deepFreeze(doc(row, wordless()));
  const cards = savedGraphics(saved);
  assert.deepEqual(cards.map(c => [c.id, c.payloadId, c.number, c.kind, c.title]), [
    ["event-id", "payload-id", 2, "overlay", "Lower third · Saved name"],
    ["primary-graphic", "primary-payload", 3, "primary", "Primary graphic"],
    ["other-event", "payload-id", 4, "overlay", "Other placement"],
    ["unresolved-event", "unresolved-payload", 5, "overlay", "Graphic"],
    // r36 ordinals(): an unattached visual has no range and no number (#1391).
    ["waiting", "waiting-payload", null, "unattached", "Graphic"],
    ["wordless", "base-payload", 1, "visual_only", "<saved & title>"],
    ["additional-payload", "additional-payload", 3, "visual_only", "Graphic"],
  ]);
  assert.equal(cards[0].timing, row.overlayEvents[0].timing);
  assert.equal(cards[0].lowerThird, lowerThird);
  assert.equal(cards[0].source, source);
  assert.equal(cards[0].rowId, row.id);
  assert.equal(cards[0].rowText, row.text);
  assert.deepEqual(savedGraphics(doc({ id: "plain", type: "narration", overlayEvents: [] })), []);
});

test("r36 card labels: primary full-frame note, unattached without a range note, row named by its words", () => {
  const row = narration();
  row.text = "Saved narration keeps going past five words.";
  row.primaryVisualSequence.slots.push({ id: "primary-graphic", kind: "content",
    payload: graphic("primary-payload", "Map"), boundaryBefore: { kind: "spoken_word", anchor: anchor(row.id, "second").anchor } });
  row.unattachedVisuals = [{ slotId: "waiting", payload: graphic("waiting-payload") }];
  const labels = savedGraphics(doc(row)).map(cardLabel);
  assert.deepEqual(labels.slice(1), [
    "“Saved narration keeps going past…”, visual 3, Graphic, Map. Full-frame graphic. Narration is VO over this range. — activate for details.",
    // r36 cardAria names the row and number only for a numbered visual.
    "Graphic, Graphic — activate for details.",
  ]);
  const empty = narration();
  empty.text = "";
  assert.ok(cardLabel(savedGraphics(doc(empty))[0]).startsWith("Graphic, Lower third · Saved name. Transparent"));
});

test("rejects duplicate graphic occurrence and saved row IDs, missing payload and event identities", () => {
  for (const corrupt of [
    row => row.overlayEvents.push(row.overlayEvents[0]),
    row => row.overlayEvents[0].id = "",
    row => row.overlayEvents[0].payload = graphic(""),
    row => row.id = "",
  ]) {
    const row = narration();
    corrupt(row);
    assert.throws(() => savedGraphics(doc(row)), /identity/);
  }
  assert.throws(() => savedGraphics(doc(narration(), narration())), /duplicate saved graphic row/);
  assert.throws(() => savedGraphics(doc(narration(), narration("different-row"))), /duplicate saved graphic occurrence/);
});

class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.ownerDocument = dom; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  append(...children) {
    for (const child of children) { child.remove(); child.parent = this; this.children.push(child); }
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  querySelector(selector) {
    const attr = selector.slice(1, -1);
    for (const child of this.children) {
      if (child.hasAttribute(attr)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  querySelectorAll(selector) {
    const attr = selector.slice(1, -1);
    return this.children.flatMap(child => [...(child.hasAttribute(attr) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  get textContent() { return this.text ?? this.children.map(child => child.textContent).join(""); }
}
const dom = {
  createElementNS: (_, tag) => new Node(tag),
  createTextNode: text => Object.assign(new Node("#text"), { text }),
};

function fixture() {
  const a = narration(), b = wordless();
  const saved = doc(a, b);
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  function block(row) {
    const node = new Node("div", { "data-z20-block": row.id, "data-rowband": row.id,
      "data-z20-kind": "row", "data-z20-row-kind": row.type });
    const left = new Node("div", { "data-z20-mount": "left", "data-leftcell": row.id });
    const right = new Node("div", { "data-z20-mount": "right", "data-rowid": row.id });
    const strip = new Node("div", { "data-rowstrip": row.id });
    const sibling = new Node("div", { "data-slot": "other-owner-" + row.id });
    const prose = new Node("div", { "data-prose": row.id });
    left.append(prose);
    right.append(strip, sibling);
    node.append(left, right);
    return { node, left, right, strip, sibling, prose };
  }
  const first = block(a), second = block(b);
  // Deliberately reverse saved order in the DOM.
  root.append(second.node, first.node);
  return { saved, root, first, second };
}
const mount = (f, template) => mountGraphics(f.root, f.saved, "1280x800", template);

test("whole lifted default graphic card mounts in matching right cell; resize and disposal preserve other owners", () => {
  const f = fixture(), before = JSON.stringify(f.saved);
  const mounted = mount(f);
  const card = f.first.right.children[2], base = f.second.right.children[2], extra = f.second.right.children[3];
  assert.equal(card.getAttribute("data-z33-card"), "event-id");
  assert.equal(card.getAttribute("data-slot"), "event-id");
  assert.equal(card.getAttribute("data-z33-payload"), "payload-id");
  assert.equal(card.getAttribute("data-z33-kind"), "overlay");
  assert.equal(card.getAttribute("data-z33-graphic"), "shared-graphic");
  assert.equal(card.getAttribute("data-z33-revision"), "pinned-revision");
  assert.equal(card.getAttribute("data-z33-template-revision"), "EV24-revision");
  assert.equal(card.getAttribute("data-df-lift"), "z33-graphic-default");
  assert.equal(card.textContent, "2Graphic⋯Saved nameLower third · Saved name");
  assert.equal(card.querySelector("[data-vmore]").getAttribute("data-vmore"), "event-id");
  // r36's labels (cardAria, vmAria in S03 Integrated Authoring r36), from the saved row's words.
  assert.equal(card.getAttribute("aria-label"), "“Saved narration”, visual 2, Graphic, Lower third · Saved name. " +
    "Transparent Graphic layer. The base visual stays visible beneath this independently timed range; " +
    "it has no parent clip and creates no return. — activate for details.");
  const menu = card.querySelector("[data-vmore]");
  assert.equal(menu.getAttribute("aria-label"), "Visual actions: Trim, Change type, Stash, Comment, Delete");
  assert.equal(menu.getAttribute("aria-haspopup"), "menu");
  // The ⋯ keeps r36's focus order and carries the unwired marker until a menu takes it over. The
  // card opens nothing until its own fields do, and never says "Not available yet" (#2461).
  assert.ok(menu.hasAttribute("data-z33-unwired"));
  assert.equal(card.hasAttribute("data-z33-unwired"), false);
  for (const control of [card, menu]) assert.equal(control.getAttribute("aria-disabled"), null);
  assert.equal(card.getAttribute("tabindex"), "0");
  assert.equal(base.getAttribute("data-z33-card"), "wordless");
  // A wordless row has no row prefix, and r36's visual-only note.
  assert.equal(base.getAttribute("aria-label"), "Graphic, <saved & title>. " +
    "Visual-only row timed by duration; there are no narration anchors. — activate for details.");
  assert.equal(base.textContent, "1Graphic⋯<saved & title><saved & title>");
  assert.equal(extra.getAttribute("data-z33-card"), "additional-payload");
  assert.deepEqual(f.first.left.children, [f.first.prose]);
  assert.throws(() => mount(f), /already populated/);
  mounted.resize("1024x768");
  assert.equal(card.getAttribute("data-df-variant"), "1024x768");
  assert.equal(f.first.right.children[2], card);
  assert.equal(extra.getAttribute("data-df-variant"), "1024x768");
  mounted.resize("1280x800");
  assert.equal(card.getAttribute("data-df-variant"), "1280x800");
  assert.equal(JSON.stringify(f.saved), before);
  const later = new Node("div");
  f.first.right.append(later);
  mounted.dispose();
  mounted.dispose();
  assert.deepEqual(f.first.right.children, [f.first.strip, f.first.sibling, later]);
  assert.deepEqual(f.second.right.children, [f.second.strip, f.second.sibling]);
  assert.deepEqual(f.first.left.children, [f.first.prose]);
});

test("viewer variant omits menu and follows only the real role", () => {
  const viewer = graphicTemplate({ headerContext: { role: "viewer" } });
  assert.equal(viewer.name, "z33-graphic-viewer");
  assert.equal(graphicTemplate({ headerContext: { role: "producer" } }).name, "z33-graphic-default");
  for (const role of ["researcher", "viewer", "unknown", null, undefined]) {
    assert.equal(graphicTemplate({ headerContext: { role } }), viewer);
  }
  assert.equal(graphicTemplate(undefined), viewer);
  const f = fixture(), before = JSON.stringify(f.saved);
  const mounted = mount(f, viewer);
  const card = f.first.right.children[2];
  const cards = [card, ...f.second.right.children.slice(2)];
  const descendants = node => node.children.flatMap(child => [child, ...descendants(child)]);
  const verify = viewport => {
    for (const node of cards) {
      assert.equal(node.getAttribute("data-df-lift"), "z33-graphic-viewer");
      assert.equal(node.getAttribute("data-df-variant"), viewport);
      assert.equal(node.getAttribute("role"), "button");
      assert.equal(node.getAttribute("tabindex"), "0");
      assert.equal(node.getAttribute("aria-disabled"), null);
      assert.equal(node.hasAttribute("data-z33-unwired"), false);
      assert.equal(node.getAttribute("data-z33-note"), "You can view this graphic but not edit it.");
      assert.equal(node.querySelector("[data-vmore]"), null);
      for (const child of descendants(node)) {
        assert.ok(!["button", "input", "select", "textarea", "a", "area", "summary"].includes(child.tag));
        for (const attr of ["tabindex", "contenteditable", "href", "data-vmore", "data-reselect", "data-z33-unwired"])
          assert.equal(child.hasAttribute(attr), false, attr);
        assert.ok(!["button", "link", "menuitem"].includes(child.getAttribute("role")));
      }
    }
    assert.equal(card.textContent, "2GraphicSaved nameLower third · Saved name");
    assert.ok(card.getAttribute("aria-label").startsWith("“Saved narration”, visual 2, Graphic, Lower third · Saved name. Transparent"));
    for (const [key, value] of Object.entries({ card: "event-id", payload: "payload-id",
      kind: "overlay", graphic: "shared-graphic", revision: "pinned-revision", "template-revision": "EV24-revision" }))
      assert.equal(card.getAttribute("data-z33-" + key), value);
    assert.equal(card.getAttribute("data-slot"), "event-id");
    assert.equal(f.first.right.children[2], card);
    assert.deepEqual(f.second.right.children.slice(2), cards.slice(1));
    assert.equal(JSON.stringify(f.saved), before);
  };
  verify("1280x800");
  mounted.resize("1024x768");
  verify("1024x768");
  mounted.resize("1280x800");
  verify("1280x800");
  mounted.dispose();
  assert.deepEqual(f.first.right.children, [f.first.strip, f.first.sibling]);
  assert.deepEqual(f.second.right.children, [f.second.strip, f.second.sibling]);
});

test("a graphic without fields says so to an editor; a reader can only view either graphic (#2461)", () => {
  for (const role of ["editor", "viewer"]) {
    const f = fixture(), row = f.saved.activeDraft.blocks[0];
    const generic = event("generic", graphic("generic-payload"), anchor(row.id, "first"));
    const quote = { ...event("quote", graphic("quote-payload"), anchor(row.id, "second")),
      quoteBox: { displayText: "Actual saved quote", templateRevision: "quote-pin" } };
    row.overlayEvents = [generic, quote];
    const mounted = mount(f, graphicTemplate({ headerContext: { role } }));
    const cards = f.first.right.children.slice(2);
    assert.deepEqual(cards.map(card => card.getAttribute("data-z33-card")), ["generic", "quote"]);
    // An editor's Quote Box keeps the reader's note only until its fields take the card over.
    assert.deepEqual(cards.map(card => card.getAttribute("data-z33-note")), [role === "editor"
      ? "This graphic has no fields to edit." : "You can view this graphic but not edit it.", "You can view this graphic but not edit it."]);
    assert.deepEqual(cards.map(card => card.hasAttribute("data-z33-quote")), [false, true]);
    for (const card of cards) {
      assert.equal(card.hasAttribute("data-z33-unwired"), false);
      assert.equal(card.hasAttribute("data-z33-template-revision"), false, "not a lower-third editor target");
      assert.equal(card.hasAttribute("data-z73-open"), false, "not a Table editor target");
    }
    assert.ok(cards[1].textContent.includes("Actual saved quote"));
    mounted.dispose();
  }
});

test("wrong or missing block, cell and strip identities fail before any publication", () => {
  for (const corrupt of [
    f => f.second.node.remove(),
    f => f.second.node.setAttribute("data-z20-block", "narration"),
    f => f.second.node.setAttribute("data-rowband", "narration"),
    f => f.second.node.setAttribute("data-z20-row-kind", "narration"),
    f => f.second.node.setAttribute("data-z20-kind", "heading"),
    f => f.second.right.setAttribute("data-rowid", "narration"),
    f => f.second.left.setAttribute("data-leftcell", "narration"),
    f => f.second.left.setAttribute("data-z20-mount", "right"),
    f => f.second.strip.setAttribute("data-rowstrip", "narration"),
    f => f.second.right.append(new Node("div", { "data-rowstrip": "wordless" })),
  ]) {
    const f = fixture();
    corrupt(f);
    assert.throws(() => mount(f), /identity|slot|strip/);
    assert.equal(f.root.querySelector("[data-z33-card]"), null);
  }
});

test("construction and partial append failure leave no owned cards; empty draft succeeds", () => {
  const f = fixture();
  const template = graphicTemplate();
  // Inject a failure while constructing the second detached card.
  const original = dom.createElementNS;
  let created = 0;
  dom.createElementNS = (...args) => {
    if (++created === 16) throw Error("build failed");
    return original(...args);
  };
  try { assert.throws(() => mount(f, template), /build failed/); }
  finally { dom.createElementNS = original; }
  assert.equal(f.root.querySelector("[data-z33-card]"), null);
  const append = f.second.right.append.bind(f.second.right);
  f.second.right.append = (...children) => { append(...children); throw Error("append failed"); };
  assert.throws(() => mount(f), /append failed/);
  assert.deepEqual(f.first.right.children, [f.first.strip, f.first.sibling]);
  assert.deepEqual(f.second.right.children, [f.second.strip, f.second.sibling]);
  const empty = Object.assign(new Node("div"), { id: "z20-script" });
  const mounted = mount({ root: empty, saved: doc() });
  mounted.resize("1024x768");
  mounted.dispose();
  assert.deepEqual(empty.children, []);
});

test("registered region uses ordered styles and runtime cleanup/resize hooks", () => {
  assert.ok(regions.indexOf(region) > regions.findIndex(r => r.id === "z20-rows"));
  assert.ok(orderedStyles(regions).includes("z33-graphic-base.generated.css"));
  const f = fixture(), cleanups = [], resizes = [];
  let viewport = "1280x800";
  const ctx = { params: new URLSearchParams(), savedProject: { head: { document: f.saved }, headerContext: { role: "producer" } },
    requireSlot(name) { assert.equal(name, "z20Root"); return f.root; },
    viewport: () => viewport, defer: fn => cleanups.push(fn), onResize: fn => resizes.push(fn) };
  assert.equal(region.styleStates(ctx)[0].name, "z33-graphic-default");
  region.mount(ctx);
  viewport = "1024x768";
  resizes[0]();
  assert.equal(f.first.right.children[2].getAttribute("data-df-variant"), viewport);
  cleanups[0]();
  assert.equal(f.root.querySelector("[data-z33-card]"), null);
});

// Approved on #138, 2026-12-22: the name is the graphic's own saved text, and is never made up.
test("a graphic is named by its saved text, or stays generic", () => {
  const plain = graphic("p"), values = { country: "north-macedonia", year: 2019, topLineOverride: null, bottomLineOverride: null };
  assert.equal(graphicTitle(plain, { lowerThird: { values: { ...values, topLineOverride: " Wren  Alvarez ", bottomLineOverride: "Harbor Reporter" } } }),
    "Lower third · Wren Alvarez · Harbor Reporter");
  assert.equal(graphicTitle(plain, { lowerThird: { values } }), "Lower third · North Macedonia 2019");
  assert.equal(graphicTitle(plain, { lowerThird: { values: { ...values, country: "bosnia-and-herzegovina" } } }), "Lower third · Bosnia and Herzegovina 2019");
  assert.equal(graphicTitle(plain, { lowerThird: {} }), "Lower third");
  assert.equal(graphicTitle(plain, { table: { values: { title: "Station comparison" } } }), "Table · Station comparison");
  assert.equal(graphicTitle(plain, { table: { values: { title: " " } } }), "Table");
  assert.equal(graphicTitle(plain, { quoteBox: { displayText: "slow, then sudden", speakerName: "Keeper" } }), "Quote · “slow, then sudden”");
  assert.equal(graphicTitle(plain, { quoteBox: { displayText: "", speakerName: "Keeper" } }), "Quote · Keeper");
  assert.equal(graphicTitle(plain, { quoteBox: { displayText: "word ".repeat(40) } }).endsWith("word…”"), true);
  assert.equal(graphicTitle(plain), "Graphic");
  assert.equal(graphicTitle(graphic("p", "Named"), { table: { values: { title: "Other" } } }), "Named");
});

test("a long quote's small picture keeps its closing mark", () => {
  const row = narration(), event = row.overlayEvents[0];
  delete event.lowerThird;
  delete event.payload.displayName;
  event.quoteBox = { displayText: "word ".repeat(40), speakerName: "Keeper" };
  const [card] = savedGraphics(doc(row));
  assert.match(card.title, /^Quote · “word .*…”$/u);
  assert.equal(card.pictureText, card.title.slice("Quote · ".length));
});
