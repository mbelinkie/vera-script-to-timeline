// DF-31 (#1146): the Footage card's r36 labels and text lines, its unwired controls and
// the footage jump, from real saved data. S03 Integrated Authoring r36 is the reference.
import assert from "node:assert/strict";
import { test } from "node:test";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { createFootageCard, jumpToFootage, mountFootage, paintFootageFrame } from "../../packages/project-service-host/browser/next/z31-footage.js";
import region from "../../packages/project-service-host/browser/next/81-z31-footage.region.js";

class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.style = {}; this.ownerDocument = dom; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  removeAttribute(key) { delete this.attrs[key]; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = undefined; } }
  matches(selector) {
    const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/u.exec(selector);
    return m ? this.hasAttribute(m[1]) && (m[2] === undefined || this.attrs[m[1]] === m[2]) : this.tag === selector;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(""); }
}
const dom = { createElementNS: (_, tag) => new Node(tag), createTextNode: text => Object.assign(new Node("#text"), { text }) };
const byNode = (node, path) => node.getAttribute("data-df-node") === path ? node
  : node.children.map(child => byNode(child, path)).find(Boolean) ?? null;

// A clip logged over 2,000 ms that spans 48 source frames: the saved receipt's own rate.
const pin = { researchProjectId: "rp", clipId: "clip", clipVersion: 1, video: { title: "harbour-mouth-wide_0812.mov" },
  englishText: "Running out through the mouth.", loggedSelection: { text: "", exportStartMs: 1000, exportEndMs: 3000 } };
const binding = { clipId: "clip", clipVersion: 1, mediaReferenceId: "m", loggedStartFrame: 0, loggedEndFrame: 48 };
const clip = (id, extra = {}) => ({ kind: "visual", pictureKind: "clip", payloadId: id, researchClip: pin, frameBinding: binding,
  source: { kind: "media_reference", mediaReferenceId: "m" }, audioPolicy: "mute", ...extra });
const words = "Across the channel the keeper checks the gauge again".split(" ");
let offset = 0;
const tokens = words.map((value, i) => { const t = { id: "t" + i, value, startOffset: offset, endOffset: offset + value.length }; offset += value.length + 1; return t; });
const anchor = i => ({ kind: "spoken_word", anchor: { blockId: "n", tokenId: "t" + i, affinity: "before", quotedWord: words[i] } });
const narrated = { id: "n", type: "narration", state: "active", text: words.join(" "), tokens, primaryVisualSequence: { slots: [
  { kind: "content", id: "oc", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
    payload: { kind: "on_camera", framing: "tight" } },
  { kind: "content", id: "cut", relation: { kind: "cutaway", parentSlotId: "oc" }, boundaryBefore: anchor(3), playoutPolicy: "match_structural_interval",
    payload: clip("p-cut", { selectedSourceRange: { startFrame: 0, durationFrames: 24 } }) },
  { kind: "return", id: "ret", parentSlotId: "oc", inpoint: anchor(8).anchor },
] } };
const wordless = (id, start) => ({ id, type: "visual_only", payload: clip("p-" + id),
  researchClip: pin, frameBinding: binding, visualOnlyTiming: { selectedSourceRange: { startFrame: start, durationFrames: 36 } } });
const saved = () => ({ activeDraft: { blocks: [narrated, wordless("w1", 0), wordless("w2", 12)] } });

test("r36's text lines come from the saved receipt", () => {
  const [cut, w1] = footageOccurrences(saved());
  const narratedCard = createFootageCard(dom, cut, "1280x800", "editor");
  // r36 needSeconds: five spoken words under the cutaway (3–7) at 2.6 words a second.
  assert.equal(byNode(narratedCard, "0.1.1.1").textContent, "~1.9s needed");
  assert.equal(byNode(narratedCard, "0.1.1.2").textContent, "No sound");
  assert.equal(byNode(narratedCard, "0.1.1.0").textContent, "harbour-mouth-wide_0812.mov");
  const wordlessCard = createFootageCard(dom, w1, "1280x800", "editor");
  // 36 frames of a clip logged at 48 frames per 2,000 ms.
  assert.equal(byNode(wordlessCard, "0.1.1.1").textContent, "1.5s selected");
  assert.equal(byNode(wordlessCard, "0.1.1.0").textContent, "“Running out through the mouth.”");
  for (const [policy, line] of [["quiet", "Quiet sound"], ["full", "Full sound"]]) {
    assert.equal(byNode(createFootageCard(dom, { ...cut, audioPolicy: policy }, "1024x768", "editor"), "0.1.1.2").textContent, line);
  }
  // Without the receipt's own rate there is no seconds value to show.
  const unrated = footageOccurrences({ activeDraft: { blocks: [{ ...wordless("w1", 0), researchClip: { ...pin, loggedSelection: undefined } }] } })[0];
  assert.doesNotMatch(createFootageCard(dom, unrated, "1280x800", "editor").textContent, /selected$/u);
});

test("r36's labels: the card names its row and ordinal, ⋯ lists the visual actions", () => {
  const [cut, w1] = footageOccurrences(saved());
  const narratedCard = createFootageCard(dom, cut, "1280x800", "editor");
  assert.equal(narratedCard.getAttribute("aria-label"), "“Across the channel the keeper…”, visual 1, Footage, " +
    "harbour-mouth-wide_0812.mov. Full-frame footage cutaway. Narration is VO until On Camera resumes. — activate for details");
  const wordlessCard = createFootageCard(dom, w1, "1280x800", "editor");
  assert.equal(wordlessCard.getAttribute("aria-label"), "Footage, “Running out through the mouth.”. Visual-only footage row timed " +
    "by its media. No program sound plays. There are no narration anchors. — activate for details");
  for (const [audioPolicy, description] of [["full", "Program sound plays at full level."], ["quiet", "Program sound plays quietly."]]) {
    assert.ok(createFootageCard(dom, { ...w1, audioPolicy }, "1280x800", "editor").getAttribute("aria-label").includes(description));
  }
  for (const card of [narratedCard, wordlessCard]) {
    const more = card.querySelector("[data-vmore]");
    assert.equal(more.getAttribute("aria-label"), "Visual actions: Trim, Change type, Stash, Comment, Delete");
    assert.equal(more.getAttribute("aria-haspopup"), "menu");
    assert.equal(card.getAttribute("aria-expanded"), "false");
    assert.equal(card.getAttribute("tabindex"), "0");
    // Not wired yet: looks as designed, says so only on hover or focus (z31-footage.css), never disabled.
    for (const control of [card, more]) {
      assert.equal(control.hasAttribute("data-z31-unwired"), true);
      assert.equal(control.hasAttribute("aria-disabled"), false);
      assert.equal(control.hasAttribute("title"), false);
    }
    assert.equal(byNode(card, "0.1.0").getAttribute("aria-label"), byNode(card, "0.1.1.0").textContent);
  }
  assert.equal(byNode(wordlessCard, "0.1.0").getAttribute("aria-label"), "“Running out through the mouth.”");
  assert.equal(paintFootageFrame(wordlessCard, w1, "data:image/png;base64,AA"), true);
  assert.equal(byNode(wordlessCard, "0.1.0").getAttribute("aria-label"), "“Running out through the mouth.”");
  // A Viewer gets no ⋯ at all.
  assert.equal(createFootageCard(dom, w1, "1280x800", "viewer").querySelector("[data-vmore]"), null);
});

function mounted() {
  const document = saved();
  const scroller = new Node("div", { "data-scroller": "1" });
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  scroller.append(root);
  for (const row of document.activeDraft.blocks) {
    const block = new Node("div", { "data-z20-block": row.id, "data-z20-kind": "row", "data-z20-row-kind": row.type, "data-rowband": row.id });
    const right = new Node("div", { "data-z20-mount": "right", "data-rowid": row.id });
    right.append(new Node("div", { "data-rowstrip": row.id }));
    block.append(new Node("div", { "data-z20-mount": "left", "data-leftcell": row.id }), right);
    root.append(block);
  }
  return { scroller, root, mount: mountFootage(root, document, "1280x800", "editor") };
}

test("the footage jump lands a use 90 px below the script pane's top and flashes it, as r36's r12Goto", () => {
  const { scroller, root } = mounted();
  const cards = root.querySelectorAll("[data-z31-footage]");
  assert.deepEqual(cards.map(c => c.getAttribute("data-z31-repeat-index")), ["1", "2", "3"]);
  scroller.scrollTop = 40;
  scroller.getBoundingClientRect = () => ({ top: 100 });
  cards[2].getBoundingClientRect = () => ({ top: 700 });
  const flashes = [];
  for (const card of cards) card.animate = (frames, options) => flashes.push({ card, frames, options });
  const timers = [];
  const target = jumpToFootage(root, "clip", 2, { setTimeout: fn => timers.push(fn) });
  assert.equal(target, cards[2]);
  assert.equal(scroller.scrollTop, 40 + 700 - 100 - 90);
  assert.equal(flashes.length, 0);
  timers.forEach(fn => fn());
  assert.equal(flashes.length, 1);
  assert.equal(flashes[0].card, cards[2]);
  assert.deepEqual(flashes[0].frames, [{ boxShadow: "0 0 0 3px #c49b50" }, { boxShadow: "0 0 0 3px #c49b50", offset: 0.6 },
    { boxShadow: "0 0 0 3px rgb(196 155 80 / 0%)" }]);
  assert.deepEqual(flashes[0].options, { duration: 1200, easing: "ease-out" });
  // An unknown clip or a use past the end changes nothing.
  assert.equal(jumpToFootage(root, "clip", 3), null);
  assert.equal(jumpToFootage(root, "other", 0), null);
  assert.equal(scroller.scrollTop, 550);
});

test("the region lands a jump asked for with vera:footage-jump, and stops listening when disposed", () => {
  const listeners = new Map();
  Object.assign(dom, { addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: (type, fn) => {
    if (listeners.get(type) === fn) listeners.delete(type);
  } });
  const document = saved();
  const scroller = new Node("div", { "data-scroller": "1" });
  const { root } = mounted();
  root.children.forEach(block => block.querySelectorAll("[data-z31-footage]").forEach(card => card.remove()));
  scroller.append(root);
  const deferred = [];
  region.mount({ savedProject: { head: { document } }, requireSlot: () => root, viewport: () => "1280x800",
    defer: fn => deferred.push(fn), onResize() {} });
  const card = root.querySelectorAll("[data-z31-footage]")[1];
  scroller.scrollTop = 0;
  scroller.getBoundingClientRect = () => ({ top: 0 });
  card.getBoundingClientRect = () => ({ top: 400 });
  listeners.get("vera:footage-jump")({ detail: { clipId: "clip", index: 1 } });
  assert.equal(scroller.scrollTop, 310);
  deferred.forEach(fn => fn());
  assert.equal(listeners.has("vera:footage-jump"), false);
  assert.equal(root.querySelector("[data-z31-footage]"), null);
});

test("#2570 standalone sound line is truthful for editor/viewer, with or without comments, at both sizes", () => {
  const [narrated, standalone] = footageOccurrences(saved());
  for (const size of ["1280x800", "1024x768"]) for (const role of ["editor", "viewer"]) {
    for (const commentCount of [0, 2]) for (const [audioPolicy, label] of [
      ["mute", "No sound"], ["quiet", "Quiet sound"], ["full", "Full sound"], [null, "Sound unavailable"],
    ]) {
      const card = createFootageCard(dom, { ...standalone, audioPolicy, commentCount }, size, role);
      assert.equal(card.querySelectorAll("[data-z31-sound]").length, 1);
      assert.equal(card.querySelector("[data-z31-sound]").textContent, label);
      assert.equal(byNode(card, "0.1.1").children.at(-1).textContent, label);
      assert.equal(!!card.querySelector("[data-vmore]"), role === "editor");
    }
    const card = createFootageCard(dom, narrated, size, role);
    assert.equal(card.querySelector("[data-z31-sound]"), null);
    assert.equal(byNode(card, "0.1.1.2").textContent, "No sound");
  }
});
