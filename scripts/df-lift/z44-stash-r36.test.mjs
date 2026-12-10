// DF-44 (#1155): the Stash panel's words, labels and unwired controls follow
// S03 r36's stVals/stBreak/stName, filled from the saved project only.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as populated from "../../packages/project-service-host/browser/next/z44-stash-populated.generated.js";
import * as empty from "../../packages/project-service-host/browser/next/z44-stash-empty.generated.js";
import { projectZ44, stashBreakdown, stashName, clipPresentation } from "../../packages/project-service-host/browser/next/z44-stash-model.js";
import { renderZ44Shell } from "../../packages/project-service-host/browser/next/z44-stash.js";

class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.nodes = []; this.attrs = {}; this.listeners = {}; }
  get localName() { return this.tag; }
  get textContent() { return this.text + this.nodes.map(child => child.textContent).join(""); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  fire(type, fields = {}) {
    const event = { type, defaultPrevented: false, ...fields, preventDefault() { this.defaultPrevented = true; } };
    for (const listener of this.listeners[type] ?? []) listener(event);
    return event;
  }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
  remove() { if (this.parent) { this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(selector) {
    const match = node => selector.startsWith("[") ? node.hasAttribute(selector.slice(1, -1)) : node.tag === selector;
    return this.nodes.flatMap(node => [...(match(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  one(selector) {
    const found = this.querySelectorAll(selector);
    assert.equal(found.length, 1, selector);
    return found[0];
  }
}
const dom = { createElementNS: (_, tag) => new Element(tag), createTextNode: text => new Element("#text", text) };
const sizes = ["1280x800", "1024x768"];

// The same shape as the seeded Harbor Lights Stash, with this test's own words and ids.
const clipRow = (id, title, start, end) => ({ id, type: "visual_only", researchClip: { video: { title },
  loggedSelection: { exportStartMs: start, exportEndMs: end } } });
const note = (id, text, fields = {}) => ({ id, type: "narration", text, ...fields });
function sample() {
  const document = {
    schemaVersion: "script-document/v2",
    stash: [{ id: "b", rows: [
      note("top-a", "Watch the tide line."),
      note("top-b", "Keep the gull call."),
      note("parent", "Open on the long harbor wall at first light before the bell.", {
        attachedFootage: { clip: clipRow("attached", "harbor-wall.mov", 6000, 14000) } }),
      note("child", "Ask whether the light is the early one.", { stashChecklist: { completed: true } }),
      note("grandchild", "Check the board photo."),
      clipRow("nested-clip", "pier.mov", 0, 9000),
      clipRow("root-clip", "night.mov", 12000, 20000),
    ] }],
    stashSections: [{ id: "s1", title: "Firsts", rowIds: [] }, { id: "s2", title: "Lasts", rowIds: [] }],
    stashOutline: [
      ["top-a", "note", null, null], ["top-b", "note", null, null],
      ["parent", "note", "s1", null], ["child", "note", "s1", "parent"], ["grandchild", "note", "s1", "child"],
      ["nested-clip", "clip", "s1", "parent"], ["root-clip", "clip", "s1", null],
    ].map(([rowId, kind, sectionId, parentRowId]) => ({ rowId, kind, sectionId, parentRowId })),
  };
  return { headerContext: { role: "editor" }, head: { document } };
}

test("r36 breakdown, section counts and names come from the saved Stash", () => {
  const model = projectZ44(sample().head.document);
  assert.equal(stashBreakdown(model), "5 notes · 3 clips");
  assert.deepEqual(model.sections.map(section => section.count), [2, 6, 0]);
  const [parent, child] = model.sections[1].entries;
  assert.equal(stashName(parent, 50), "Open on the long harbor wall at first light befor…");
  assert.equal(stashName(parent, 80), "Open on the long harbor wall at first light before the bell.");
  assert.equal(stashName(model.sections[1].entries.at(-1), 40), "Clip · night.mov");
  assert.equal(stashName({ kind: "note", row: { text: "  " } }, 60), "Blank note");
  assert.equal(child.completed, true);
  assert.deepEqual(clipPresentation(parent.attachment.row), { title: "harbor-wall.mov", duration: "0:08 · logged 0:06–0:14" });
  assert.equal(clipPresentation({ researchClip: {} }).duration, "Logged range unavailable");
  assert.equal(stashBreakdown(projectZ44({ schemaVersion: "script-document/v2" })), "Nothing in Stash");
  const rows = { schemaVersion: "script-document/v2",
    stash: [{ rows: ["r1", "r2", "r3"].map(id => ({ id, text: id })) }],
    stashOutline: ["r1", "r2", "r3"].map(rowId => ({ rowId, kind: "row", sectionId: null, parentRowId: null })),
    stashGroups: [{ id: "g", rowIds: ["r2", "r3"] }],
    stashResearchItems: [{ id: "q", kind: "quote", sectionId: null, noteRowId: null, quote: { displayText: "Said" } }] };
  assert.equal(stashBreakdown(projectZ44(rows)), "3 rows (2 in 1 group) · 1 Research item");
});

test("sections and items carry r36's labels and text at both sizes", () => {
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, sample(), populated);
    assert.equal(root.one("[data-breakdown]").textContent, "5 notes · 3 clips");
    const blocks = root.querySelectorAll("[data-block]");
    assert.deepEqual(blocks.map(block => block.getAttribute("aria-label")), ["Top of Stash", "Section Firsts", "Section Lasts"]);
    assert.deepEqual(root.querySelectorAll("[data-sechead]").map(head => head.getAttribute("aria-label")),
      ["Collapse section Firsts, 6 items", "Collapse section Lasts, 0 items"]);
    assert.deepEqual(root.querySelectorAll("[data-sechead]").map(head => head.textContent), ["▾Firsts6", "▾Lasts0"]);
    assert.deepEqual(root.querySelectorAll("[data-secmorest]").map(more => more.getAttribute("aria-label")),
      ["Section actions for “Firsts”: Rename, Delete section", "Section actions for “Lasts”: Rename, Delete section"]);
    assert.match(blocks[2].textContent, /No items yet\. Drag items here, or use \+ Note\./);
    const items = root.querySelectorAll("[data-sitem]");
    assert.deepEqual(items.map(item => item.getAttribute("aria-label")), [
      "Note: Watch the tide line.", "Note: Keep the gull call.",
      "Note: Open on the long harbor wall at first light before the bell.. With footage harbor-wall.mov",
      "Note: Ask whether the light is the early one.", "Note: Check the board photo.",
      "Clip: pier.mov", "Clip: night.mov",
    ]);
    assert.deepEqual(items.map(item => item.getAttribute("aria-level")), ["1", "1", "1", "2", "3", "2", "1"]);
    assert.ok(items.every(item => item.getAttribute("role") === "treeitem"));
    assert.deepEqual(items.map(item => item.getAttribute("aria-expanded")), [null, null, "true", "true", null, null, null]);
    assert.deepEqual(items.map(item => item.one("[data-done]").getAttribute("aria-label")), [
      "Not completed: Watch the tide line.", "Not completed: Keep the gull call.",
      "Not completed: Open on the long harbor wall at first light befor…",
      "Completed: Ask whether the light is the early one.", "Not completed: Check the board photo.",
      "Not completed: Clip · pier.mov", "Not completed: Clip · night.mov",
    ]);
    assert.deepEqual(items.map(item => item.one("[data-done]").checked), [false, false, false, true, false, false, false]);
    assert.deepEqual(items.map(item => item.one("[data-more]").getAttribute("aria-label")), [
      "Actions for note “Watch the tide line.”", "Actions for note “Keep the gull call.”",
      "Actions for note “Open on the long harbor wall at first l…”", "Actions for note “Ask whether the light is the early one.”",
      "Actions for note “Check the board photo.”", "Actions for clip “Clip · pier.mov”", "Actions for clip “Clip · night.mov”",
    ]);
    assert.equal(items[2].one("[data-chev]").getAttribute("aria-label"),
      "Collapse items under “Open on the long harbor wall at first light before the bell.”");
    assert.deepEqual(root.querySelectorAll("[data-open]").map(open => open.getAttribute("title")), Array(5).fill("Edit note"));
    const foot = root.one("[data-foot]");
    assert.equal(foot.getAttribute("title"), "Attached footage. Open it to preview.");
    assert.equal(foot.one("[data-footthumb]").getAttribute("aria-label"), "Open the attached footage harbor-wall.mov in the clip player");
    assert.ok(foot.one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
    assert.equal(foot.one("[data-foottitle]").textContent, "harbor-wall.mov0:08 · logged 0:06–0:14");
    const clips = root.querySelectorAll("[data-clipopen]");
    assert.deepEqual(clips.map(clip => clip.getAttribute("aria-label")),
      ["Open the clip pier.mov in the clip player", "Open the clip night.mov in the clip player"]);
    // The saved receipt has no picture, attribution or availability for these: nothing is invented.
    assert.deepEqual(clips.map(clip => clip.textContent), ["No thumbnailpier.mov0:09 · logged 0:00–0:09",
      "No thumbnailnight.mov0:08 · logged 0:12–0:20"]);
    for (const marker of ["data-by", "data-unavail", "data-strec"]) assert.equal(root.querySelectorAll("[" + marker + "]").length, 0);
    assert.deepEqual(root.querySelectorAll("[data-secnote]").map(button => button.textContent), ["+ Note", "+ Note"]);
    assert.deepEqual(root.querySelectorAll("[data-secclip]").map(button => button.textContent), ["+ Clip", "+ Clip"]);
  }
});

test("items reuse the captured r36 shape for their depth, children and kind", () => {
  const root = renderZ44Shell(dom, "1280x800", sample(), populated);
  const node = element => element.getAttribute("data-df-node");
  assert.deepEqual(root.querySelectorAll("[data-sitem]").map(node),
    ["0.1.0.1", "0.1.0.1", "0.1.1.1", "0.1.1.2", "0.1.1.3", "0.1.1.4", "0.1.1.5"]);
  assert.deepEqual(root.querySelectorAll("[data-open]").map(node), ["0.1.0.1.2.0", "0.1.0.1.2.0", "0.1.0.1.2.0", "0.1.1.2.2.0", "0.1.0.1.2.0"]);
  assert.deepEqual(root.querySelectorAll("[data-clipopen]").map(node), ["0.1.1.5.2.0", "0.1.1.5.2.0"]);
  assert.equal(node(root.one("[data-foot]")), "0.1.1.1.2.1");
});

test("controls look as designed, are not wired yet, and do nothing", () => {
  for (const [template, saved] of [[populated, sample()], [empty, { headerContext: { role: "producer" },
    head: { document: { schemaVersion: "script-document/v2" } } }]]) {
    const root = renderZ44Shell(dom, "1280x800", saved, template);
    const controls = [...root.querySelectorAll("button"), ...root.querySelectorAll("input")];
    assert.ok(controls.length > 4);
    for (const control of controls) {
      for (const name of ["aria-disabled", "disabled", "tabindex"]) assert.equal(control.getAttribute(name), null, name);
      assert.ok(control.hasAttribute("data-z44-unwired"));
      assert.equal(control.fire("click").defaultPrevented, true);
    }
    assert.equal(root.one("[data-addnotemenu]").getAttribute("aria-haspopup"), "menu");
    for (const more of root.querySelectorAll("[data-more]")) assert.equal(more.getAttribute("aria-haspopup"), "menu");
    const slider = root.one("[data-strel]");
    assert.equal(slider.getAttribute("aria-label"), "Stash text size, 100 percent on top of the Authoring size");
    assert.equal(slider.fire("keydown", { key: "ArrowRight" }).defaultPrevented, true);
    assert.equal(slider.fire("keydown", { key: "Tab" }).defaultPrevented, false);
    assert.equal(slider.fire("pointerdown").defaultPrevented, true);
    assert.equal(root.one("[data-hidedone]").checked, false);
  }
});

// #1392: a stashed script row is named as r36's stName names it (cmUniqueName /
// cmOpening: its opening words, cut to a line) and is drawn in the note's own
// text element, so it takes that element's item colour, not the box's pale one.
test("a saved row is a short item named by r36's stName, drawn in the note text element", () => {
  const long = "When the harbor bell sounded just after dawn, the old ferry terminal " + "filled with gulls and fog ".repeat(60);
  const saved = sample();
  const doc = saved.head.document;
  doc.stash[0].rows.push(note("row-a", long), note("row-b", "When the harbor bell sounded at noon, nobody came."),
    note("row-c", "[MUSIC UP] Quiet."), note("row-d", "  ", { title: "Opening card" }));
  doc.stashOutline.push(...["row-a", "row-b", "row-c", "row-d"].map(rowId => ({ rowId, kind: "row", sectionId: null, parentRowId: null })));
  const model = projectZ44(doc);
  const rows = model.sections[0].entries.filter(entry => entry.kind === "row");
  // r36 cmUniqueName: rows sharing five or more opening words are told apart by the words after.
  assert.deepEqual(rows.map(entry => stashName(entry, 80)), [
    "When the harbor… just after dawn, the old…", "When the harbor… at noon, nobody came",
    "Quiet", "Opening card"]);
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated);
    const item = root.querySelectorAll("[data-sitem]").find(node => node.getAttribute("data-sitem") === "row-a");
    assert.equal(item.getAttribute("aria-label"), "Saved row: When the harbor… just after dawn, the old…");
    const box = item.one("[data-z44-saved-row]");
    assert.deepEqual(box.nodes.filter(node => node.tag === "#text"), [], "no bare text inherits the box's colour");
    const open = box.one("[data-open]");
    assert.equal(open.getAttribute("data-df-node"), "0.1.0.1.2.0", "the note's own text element");
    assert.equal(open.getAttribute("title"), "Edit row");
    assert.equal(open.textContent, "Saved row · When the harbor… just after dawn, the old…");
    assert.ok(item.textContent.length < 80, item.textContent.length);
  }
});
