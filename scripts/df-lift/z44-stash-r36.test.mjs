// DF-44 (#1155): the Stash panel's words, labels and unwired controls follow
// S03 r36's stVals/stBreak/stName, filled from the saved project only.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as populated from "../../packages/project-service-host/browser/next/z44-stash-populated.generated.js";
import * as empty from "../../packages/project-service-host/browser/next/z44-stash-empty.generated.js";
import { projectZ44, stashBreakdown, stashName, clipPresentation, visibleZ44Entries } from "../../packages/project-service-host/browser/next/z44-stash-model.js";
import region from "../../packages/project-service-host/browser/next/98-z44-stash.region.js";
import { createViewPreferences } from "../../packages/project-service-host/browser/next/view-preferences.js";
import { renderZ44Shell, z44Elements } from "../../packages/project-service-host/browser/next/z44-stash.js";

class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.nodes = []; this.attrs = {}; this.listeners = {}; this.style = {}; }
  get localName() { return this.tag; }
  focus() { dom.activeElement = this; }
  get textContent() { return this.text + this.nodes.map(child => child.textContent).join(""); }
  set textContent(value) { this.text = value; this.nodes = []; }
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
  replaceWith(node) {
    const parent = this.parent, index = parent.nodes.indexOf(this);
    node.remove();
    parent.nodes[index] = node;
    node.parent = parent;
    this.parent = undefined;
  }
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
  assert.deepEqual(clipPresentation(parent.attachment.row), { title: "harbor-wall.mov", duration: "0:08 · logged 0:06–0:14", approximateTimes: false });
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
    assert.equal(foot.getAttribute("title"), "Clip preview is unavailable in this read-only session.");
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

test("only the Stash size is live; unrelated controls retain their inert behavior", () => {
  for (const [template, saved] of [[populated, sample()], [empty, { headerContext: { role: "producer" },
    head: { document: { schemaVersion: "script-document/v2" } } }]]) {
    const preferences = createViewPreferences();
    const before = structuredClone(saved);
    const root = renderZ44Shell(dom, "1280x800", saved, template, false, new Map(), preferences);
    const controls = [...root.querySelectorAll("button"), ...root.querySelectorAll("input")];
    assert.ok(controls.length > 4);
    for (const control of controls) {
      const preview = ["data-clipopen", "data-footthumb", "data-foottitle"].some(marker => control.hasAttribute(marker));
      if (preview) {
        assert.equal(control.hasAttribute("disabled"), true);
        assert.match(control.getAttribute("title"), /read-only session/);
        assert.equal(control.hasAttribute("data-z44-unwired"), false);
        continue;
      }
      for (const name of ["aria-disabled", "disabled", "tabindex"]) assert.equal(control.getAttribute(name), null, name);
      const inert = !control.hasAttribute("data-strel");
      assert.equal(control.hasAttribute("data-z44-unwired"), inert);
      assert.equal(control.fire("click").defaultPrevented, inert);
    }
    assert.equal(root.one("[data-addnotemenu]").getAttribute("aria-haspopup"), "menu");
    for (const more of root.querySelectorAll("[data-more]")) assert.equal(more.getAttribute("aria-haspopup"), "menu");
    const slider = root.one("[data-strel]");
    assert.equal(slider.getAttribute("aria-label"), "Stash text size, 100 percent on top of the Authoring size");
    assert.equal(slider.getAttribute("aria-valuetext"), null);
    assert.equal(slider.fire("keydown", { key: "ArrowRight" }).defaultPrevented, false);
    assert.equal(slider.fire("keydown", { key: "Tab" }).defaultPrevented, false);
    assert.equal(slider.fire("pointerdown").defaultPrevented, false);
    slider.value = "160";
    slider.fire("input");
    assert.equal(preferences.get().stash, 160);
    assert.equal(slider.getAttribute("aria-valuetext"), "160% of the Authoring size");
    assert.equal(root.one("[data-tree]").style.zoom, "1.6");
    assert.equal(root.style.zoom, undefined);
    assert.equal(root.one("[data-stashctl]").style.zoom, undefined);
    slider.value = "201";
    slider.fire("change");
    assert.equal(slider.value, "160");
    slider.fire("dblclick");
    assert.equal(slider.value, "100");
    assert.equal(slider.getAttribute("aria-valuetext"), null);
    assert.equal(root.one("[data-tree]").style.zoom, "");
    assert.deepEqual(saved, before);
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

test("saved row names cap long tokens and cue-only titles without changing saved content", () => {
  const saved = sample();
  const doc = saved.head.document;
  doc.stash[0].rows.push(note("long-word", "W".repeat(200)), note("cue-title", "[cue]", { title: "T".repeat(200) }),
    note("ordinary", "One two three four five six"));
  doc.stashOutline.push(...["long-word", "cue-title", "ordinary"].map(rowId => ({ rowId, kind: "row", sectionId: null, parentRowId: null })));
  doc.stashGroups = [{ id: "g", rowIds: ["long-word", "cue-title"] }];
  const before = structuredClone(saved);
  const [word, cue, normal] = projectZ44(doc).sections[0].entries.filter(entry => entry.kind === "row");
  for (const [entry, char] of [[word, "W"], [cue, "T"]]) {
    for (const max of [40, 50, 60, 80, 140]) assert.equal(stashName(entry, max), char.repeat(max - 1) + "…");
    for (const viewport of sizes) {
      const root = renderZ44Shell(dom, viewport, saved, populated);
      const item = root.querySelectorAll("[data-sitem]").find(node => node.getAttribute("data-sitem") === entry.rowId);
      assert.equal(item.getAttribute("aria-label"), "Saved row: " + char.repeat(79) + "…");
      assert.equal(item.one("[data-open]").textContent, "Saved group row · " + char.repeat(79) + "…");
      assert.equal(item.querySelectorAll("[data-done]").length, 0);
      assert.equal(item.one("[data-more]").getAttribute("aria-label"), "Actions for saved row “" + char.repeat(39) + "…”");
      assert.equal(item.getAttribute("data-z44-group-id"), "g");
    }
  }
  assert.equal(stashName(normal), "One two three four five…");
  assert.deepEqual(saved, before);
});

test("a cut saved row name keeps the words that tell it from a similar row, and whole characters", () => {
  const saved = sample();
  const doc = saved.head.document, shared = "Environmental commissioners investigating the harbor ";
  doc.stash[0].rows.push(note("collapse", shared + "collapse"), note("closure", shared + "closure"),
    note("tail", shared + "x".repeat(200)), note("film", "🎬".repeat(60)), note("word", "W".repeat(200)));
  doc.stashOutline.push(...["collapse", "closure", "tail", "film", "word"].map(rowId => ({ rowId, kind: "row", sectionId: null, parentRowId: null })));
  const [collapse, closure, tail, film] = projectZ44(doc).sections[0].entries.filter(entry => entry.kind === "row");
  assert.equal(stashName(collapse, 80), "Environmental commissioners investigating… collapse");
  assert.equal(stashName(collapse, 40), "Environmental commissioners in… collapse");
  assert.equal(stashName(closure, 40), "Environmental commissioners inv… closure");
  assert.equal(stashName(tail, 40), "Environm… " + "x".repeat(29) + "…");
  assert.equal(stashName(film, 40), "🎬".repeat(39) + "…");
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated);
    const longName = id => root.querySelectorAll("[data-sitem]").find(node => node.getAttribute("data-sitem") === id)
      .one("[data-z44-saved-row]").getAttribute("data-z44-long-name");
    // Only a name that cannot be shown whole, and has no telling words, is held to one line.
    assert.equal(longName("word"), "");
    for (const id of ["collapse", "closure", "tail", "film"]) assert.ok(longName(id) == null, id);
  }
});

const picture = "data:image/png;base64,iVBORw0KGgo=";
const timeline = "00000000-0000-4000-8000-000000000001";
const research = "00000000-0000-4000-8000-000000000002";
const clipId = "00000000-0000-4000-8000-000000000003";
const path = "/authoring/research/" + timeline + "/projects/" + research + "/clips/" + clipId + "/picture?version=";

function pictureSample() {
  const saved = sample();
  saved.project = { projectId: timeline };
  const rows = saved.head.document.stash[0].rows;
  const attachment = rows[2].attachedFootage.clip;
  attachment.payload = { displayName: "Saved harbor title" };
  rows[5].payload = { displayName: "Saved pier title" };
  rows[6].payload = { displayName: " " };
  for (const [row, version] of [[attachment, 2], [rows[5], 2], [rows[6], 3]]) {
    Object.assign(row.researchClip, { researchProjectId: research, clipId, clipVersion: version });
  }
  return saved;
}
const rowThumb = (root, id) => root.querySelectorAll("[data-z44-picture-row]")
  .find(node => node.getAttribute("data-z44-picture-row") === id);

test("authorized pictures and saved titles render at both sizes; missing or unsafe pictures remain placeholders", () => {
  for (const viewport of sizes) {
    const saved = pictureSample(), before = structuredClone(saved);
    const root = renderZ44Shell(dom, viewport, saved, populated, true,
      new Map([["attached", picture], ["nested-clip", picture], ["root-clip", "https://example.test/unsafe.png"]]));
    const foot = root.one("[data-footthumb]");
    assert.equal(foot.getAttribute("data-footthumb"), "parent");
    assert.equal(foot.getAttribute("data-z44-picture-row"), "attached");
    assert.equal(foot.style.backgroundImage, 'url("' + picture + '")');
    assert.ok(!foot.hasAttribute("data-z44-nothumb"));
    assert.equal(foot.getAttribute("aria-label"), "Open the attached footage Saved harbor title in the clip player");
    assert.equal(root.one("[data-foottitle]").textContent, "Saved harbor title0:08 · logged 0:06–0:14");
    const clips = root.querySelectorAll("[data-clipopen]");
    assert.deepEqual(clips.map(clip => clip.textContent), ["Saved pier title0:09 · logged 0:00–0:09",
      "No thumbnailnight.mov0:08 · logged 0:12–0:20"]);
    assert.equal(clips[0].getAttribute("aria-label"), "Open the clip Saved pier title in the clip player");
    const thumb = rowThumb(root, "nested-clip");
    assert.equal(thumb.getAttribute("data-df-node"), "0.1.1.4.2.0.0");
    assert.equal(thumb.style.backgroundImage, 'url("' + picture + '")');
    assert.equal(thumb.nodes[0].style.backgroundImage, undefined, "not painted on the overlay");
    assert.equal(rowThumb(root, "root-clip").style.backgroundImage, undefined);
    assert.equal(clips[0].fire("click").defaultPrevented, false);
    assert.equal(clips[0].hasAttribute("data-z44-unwired"), false);
    assert.equal(root.one("[data-foot]").getAttribute("title"), "Attached footage. Open it to preview.");
    const items = root.querySelectorAll("[data-sitem]");
    assert.deepEqual(items.map(item => item.getAttribute("data-sitem")),
      ["top-a", "top-b", "parent", "child", "grandchild", "nested-clip", "root-clip"]);
    assert.deepEqual(items.map(item => item.getAttribute("data-z44-parent")), ["", "", "", "parent", "child", "parent", ""]);
    assert.match(items[2].getAttribute("aria-label"), /With footage Saved harbor title$/);
    assert.deepEqual(saved, before);
    for (const unsafe of ["data:image/svg+xml;base64,AAAA", picture + "\n", picture + '")']) {
      const fallback = renderZ44Shell(dom, viewport, saved, populated, true, new Map([["attached", unsafe]]));
      assert.ok(fallback.one("[data-footthumb]").hasAttribute("data-z44-nothumb"), unsafe);
    }
  }
});

test("Openings accounts for the 21 reference-only elements and every saved research item at both sizes", () => {
  for (const viewport of sizes) {
    const section = z44Elements(populated.variants[viewport].tree).find(node => node.path === "0.1.1");
    const omissions = Object.fromEntries(["data-by", "data-unavail", "data-strec"].map(marker =>
      [marker, z44Elements(section).filter(node => Object.hasOwn(node.attrs ?? {}, marker)).map(node => z44Elements(node).length)]));
    assert.deepEqual(omissions, { "data-by": [5, 5, 5], "data-unavail": [2], "data-strec": [4] });
    const saved = sample();
    saved.head.document.stashResearchItems = [
      { id: "q", kind: "quote", sectionId: "s1", noteRowId: "parent", quote: { displayText: "A real quote", speakerName: "Reader", citationText: "Page 5" } },
      { id: "s", kind: "still", sectionId: "s1", noteRowId: null, still: { title: "A real still", credit: "Archive" } },
      { id: "a", kind: "audio", sectionId: "s2", noteRowId: null, role: "music", source: { researchSelection: { title: "A real track" } } },
    ];
    const root = renderZ44Shell(dom, viewport, saved, populated);
    assert.deepEqual(root.querySelectorAll("[data-z44-research-id]").map(node => [
      node.getAttribute("data-z44-research-id"), node.textContent]), [
      ["q", "Quote · A real quote · Reader · Page 5"], ["s", "Still image · A real still · Archive"], ["a", "Audio · A real track"]]);
    assert.equal(root.querySelectorAll("[data-sitem]")[2].one("[data-z44-research-id]").getAttribute("data-z44-research-id"), "q");
    assert.deepEqual(root.querySelectorAll("[data-sechead]").map(node => node.textContent), ["▾Firsts8", "▾Lasts1"]);
    for (const marker of Object.keys(omissions)) assert.equal(root.querySelectorAll("[" + marker + "]").length, 0);
  }
});

function mountContext(savedProject, query = "panel=stash") {
  const slot = new Element("div");
  let resize, defer, viewport = sizes[0];
  const ctx = { document: dom, savedProject, params: new URLSearchParams(query), edits: { writable: true },
    viewport: () => viewport, requireSlot: name => { assert.equal(name, "sidePanel"); return slot; },
    defer: fn => { defer = fn; }, onResize: fn => { resize = fn; } };
  return { ctx, slot, resize: size => { viewport = size; resize(); }, dispose: () => defer() };
}

function mountedBody(slot) {
  assert.equal(slot.nodes.length, 2, "Stash owns exactly two sibling nodes");
  const [title, body] = slot.nodes;
  assert.equal(title.getAttribute("data-df-lift"), "z40-library-header");
  assert.match(title.textContent, /Stash/);
  assert.equal(title.one("[data-cmt-side-close]").getAttribute("data-z40-unwired"), null);
  assert.equal(body.getAttribute("data-df-lift"), "z44-stash-populated");
  return body;
}

test("region mounts immediately, deduplicates pins, paints the current viewport without replacing menu or clip buttons", async () => {
  const saved = pictureSample(), calls = [], pending = new Map();
  saved.pictures = { loadClipPicture: url => {
    calls.push(url);
    return new Promise(resolve => pending.set(url, resolve));
  } };
  const h = mountContext(saved);
  const settled = region.mount(h.ctx);
  assert.deepEqual(calls, [path + "2", path + "3"]);
  const initial = mountedBody(h.slot);
  assert.ok(initial.one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
  h.resize(sizes[1]);
  const current = mountedBody(h.slot);
  assert.notEqual(current, initial);
  const items = current.querySelectorAll("[data-sitem]");
  const more = items[2].one("[data-more]");
  more.setAttribute("aria-expanded", "true");
  const button = items[5].one("[data-clipopen]");
  pending.get(path + "2")(picture);
  await Promise.resolve();
  assert.equal(mountedBody(h.slot), current);
  current.querySelectorAll("[data-sitem]").forEach((item, index) => assert.equal(item, items[index]));
  assert.equal(items[2].one("[data-more]"), more);
  assert.equal(more.getAttribute("aria-expanded"), "true");
  assert.equal(items[5].one("[data-clipopen]"), button);
  assert.equal(current.one("[data-footthumb]").style.backgroundImage, 'url("' + picture + '")');
  assert.equal(rowThumb(current, "nested-clip").style.backgroundImage, 'url("' + picture + '")');
  assert.ok(initial.one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
  pending.get(path + "3")(null);
  await settled;
  assert.equal(rowThumb(current, "root-clip").style.backgroundImage, undefined);
  h.resize(sizes[0]);
  assert.equal(mountedBody(h.slot).one("[data-footthumb]").style.backgroundImage, 'url("' + picture + '")');
  assert.equal(rowThumb(mountedBody(h.slot), "nested-clip").style.backgroundImage, 'url("' + picture + '")');
  assert.deepEqual(calls, [path + "2", path + "3"]);
  h.dispose();
  assert.equal(h.slot.nodes.length, 0);
});

test("disposed region ignores late responses and resize; remount with a different receipt is untouched", async () => {
  const saved = pictureSample(), pending = [];
  saved.pictures = { loadClipPicture: () => new Promise(resolve => pending.push(resolve)) };
  const h = mountContext(saved), first = region.mount(h.ctx), old = mountedBody(h.slot);
  h.dispose();
  const next = pictureSample();
  next.pictures = { loadClipPicture: async () => null };
  h.ctx.savedProject = next;
  await region.mount(h.ctx);
  const current = mountedBody(h.slot);
  for (const resolve of pending) resolve(picture);
  await first;
  assert.equal(mountedBody(h.slot), current);
  assert.ok(current.one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
  assert.ok(old.one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
  h.dispose();
  h.resize(sizes[1]);
  assert.equal(h.slot.nodes.length, 0);
});

test("a script remount never waits for a newly pinned picture", async () => {
  const saved = pictureSample(), pending = new Map();
  const pictures = { loadClipPicture: url => url === path + "4"
    ? new Promise(resolve => pending.set(url, resolve)) : Promise.resolve(null) };
  saved.pictures = pictures;
  const h = mountContext(saved);
  await region.mount(h.ctx);
  h.dispose();
  const next = pictureSample();
  next.project = saved.project;
  next.pictures = pictures;
  next.head.document.stash[0].rows[2].attachedFootage.clip.researchClip.clipVersion = 4;
  h.ctx.savedProject = next;
  assert.equal(region.mount(h.ctx), undefined, "remount is not gated on picture settlement");
  const root = mountedBody(h.slot);
  assert.ok(root.one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
  assert.equal(pending.size, 1);
  pending.get(path + "4")(picture);
  await Promise.resolve();
  assert.equal(mountedBody(h.slot), root);
  assert.equal(root.one("[data-footthumb]").style.backgroundImage, 'url("' + picture + '")');
  h.dispose();
});

test("region makes no picture reads for denied/non-Stash/empty/invalid receipts or absent capability", async () => {
  const invalid = pictureSample();
  const rows = invalid.head.document.stash[0].rows;
  for (const row of [rows[2].attachedFootage.clip, rows[5], rows[6]]) row.researchClip.clipVersion = 0;
  const cases = [
    [pictureSample(), "panel=library"], [pictureSample(), "panel=stash&stash-view=script"],
    [pictureSample(), "panel=stash"], [sample(), "panel=stash"], [invalid, "panel=stash"],
    [{ headerContext: { role: "editor" }, head: { document: { schemaVersion: "script-document/v2" } } }, "panel=stash"],
  ];
  cases[2][0].headerContext.role = "unknown";
  for (const [saved, query] of cases) {
    const calls = [];
    saved.pictures = { loadClipPicture: async url => { calls.push(url); return picture; } };
    await region.mount(mountContext(saved, query).ctx);
    assert.deepEqual(calls, []);
  }
  const h = mountContext(pictureSample());
  await region.mount(h.ctx);
  assert.ok(mountedBody(h.slot).one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
});

test("a rejected picture read does not suppress another authorized picture", async () => {
  const saved = pictureSample();
  saved.pictures = { loadClipPicture: async url => {
    if (url === path + "2") throw Error("read denied");
    return picture;
  } };
  const h = mountContext(saved);
  await region.mount(h.ctx);
  const root = mountedBody(h.slot);
  assert.ok(root.one("[data-footthumb]").hasAttribute("data-z44-nothumb"));
  assert.equal(rowThumb(root, "nested-clip").style.backgroundImage, undefined);
  assert.equal(rowThumb(root, "root-clip").style.backgroundImage, 'url("' + picture + '")');
  assert.equal(root.querySelectorAll("[data-clipopen]")[1].textContent, "night.mov0:08 · logged 0:12–0:20");
});


test("read-only Stash uses only authorized pinned picture capability, never an editing action", async () => {
  for (const role of ["viewer", "researcher"]) {
    const saved = pictureSample(), calls = [];
    saved.headerContext.role = role;
    saved.pictures = { loadClipPicture: async url => { calls.push(url); return picture; } };
    const h = mountContext(saved);
    await region.mount(h.ctx);
    const root = mountedBody(h.slot);
    assert.deepEqual(calls, [path + "2", path + "3"]);
    assert.equal(root.querySelectorAll("[data-more]").length, 0);
    assert.equal(root.querySelectorAll("[data-done]").length, 0);
    assert.equal(root.querySelectorAll("[data-addsec]").length, 0);
    assert.ok(root.one("[data-footthumb]").style.backgroundImage.includes(picture));
    h.dispose();
  }
});

test("mounted Stash reflects actor preferences without replacing its slider or tree, and unsubscribes on disposal", async () => {
  const h = mountContext(sample());
  const prefs = createViewPreferences();
  h.ctx.viewPreferences = prefs;
  await region.mount(h.ctx);
  const root = mountedBody(h.slot), slider = root.one("[data-strel]"), tree = root.one("[data-tree]");
  prefs.set("stash", 175);
  assert.equal(slider.value, "175");
  assert.equal(tree.style.zoom, "1.75");
  assert.equal(mountedBody(h.slot), root);
  h.resize(sizes[1]);
  const current = mountedBody(h.slot);
  assert.equal(current.one("[data-strel]").value, "175");
  assert.equal(current.one("[data-tree]").style.zoom, "1.75");
  prefs.set("stash", 90);
  assert.equal(current.one("[data-strel]").value, "90");
  assert.equal(slider.value, "175", "detached slider is not updated");
  h.dispose();
  prefs.set("stash", 150);
  assert.equal(current.one("[data-strel]").value, "90", "disposed owner unsubscribed");
});

test("#2429 validated preorder folds strict descendants at real depth, retaining sibling groups and saved counts", () => {
  const saved = sample(), doc = saved.head.document;
  const additions = [
    ["deep", "note", "grandchild"], ["deeper", "note", "deep"],
    ["deep-row-1", "row", "deep"], ["deep-row-2", "row", "deep"],
    ["deep-sibling", "note", "grandchild"],
    ["branch-row-1", "row", "parent"], ["branch-row-2", "row", "parent"],
  ];
  doc.stash[0].rows.push(...additions.map(([id]) => note(id, "Duplicate words")));
  const outline = additions.map(([rowId, kind, parentRowId]) => ({ rowId, kind, sectionId: "s1", parentRowId }));
  doc.stashOutline.splice(5, 0, ...outline.slice(0, 5));
  doc.stashOutline.splice(11, 0, ...outline.slice(5));
  doc.stashGroups = [{ id: "deep-group", rowIds: ["deep-row-1", "deep-row-2"] },
    { id: "branch-group", rowIds: ["branch-row-1", "branch-row-2"] }];
  const original = structuredClone(saved);
  const projection = projectZ44(doc);
  assert.ok(projection);
  const entries = projection.sections[1].entries;
  const ids = entries => entries.map(entry => entry.rowId);
  assert.deepEqual(ids(visibleZ44Entries(entries, new Set(["deep", "root-clip", "missing"]))),
    ["parent", "child", "grandchild", "deep", "deep-sibling", "nested-clip", "branch-row-1", "branch-row-2", "root-clip"]);
  assert.deepEqual(ids(visibleZ44Entries(entries, new Set(["child", "deep"]))),
    ["parent", "child", "nested-clip", "branch-row-1", "branch-row-2", "root-clip"]);
  assert.deepEqual(ids(visibleZ44Entries(entries, new Set(["parent", "deep"]))), ["parent", "root-clip"]);
  const foldedNotes = new Set(["parent", "deep"]), folded = new Set(["branch-group"]);
  const toggled = [];
  const folding = { foldedNotes, folded, toggleNote: id => toggled.push(id), toggle: () => {} };
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated, false, new Map(), undefined, folding);
    const items = root.querySelectorAll("[data-sitem]");
    assert.deepEqual(items.map(item => item.getAttribute("data-sitem")), ["top-a", "top-b", "parent", "root-clip"]);
    const parent = items[2], button = parent.one("[data-z44-note-fold]");
    assert.equal(parent.getAttribute("aria-expanded"), "false");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(button.getAttribute("aria-label"), "Expand items under “Open on the long harbor wall at first light before the bell.”");
    assert.equal(button.textContent, "▸");
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.hasAttribute("data-z44-unwired"), false);
    assert.equal(button.fire("click").defaultPrevented, false);
    assert.equal(parent.one("[data-foot]").one("[data-foottitle]").textContent, "harbor-wall.mov0:08 · logged 0:06–0:14");
    assert.equal(root.one("[data-breakdown]").textContent, stashBreakdown(projection));
    assert.equal(root.querySelectorAll("[data-z44-group]").length, 0);
    assert.equal(items[3].getAttribute("aria-expanded"), null);
    assert.equal(items[3].querySelectorAll("[data-z44-note-fold]").length, 0);
  }
  assert.deepEqual(toggled, ["parent", "parent"]);
  foldedNotes.delete("parent");
  const reopened = renderZ44Shell(dom, sizes[0], saved, populated, false, new Map(), undefined, folding);
  assert.deepEqual(reopened.querySelectorAll("[data-sitem]").map(item => item.getAttribute("data-sitem")),
    ["top-a", "top-b", "parent", "child", "grandchild", "deep", "deep-sibling", "nested-clip", "branch-row-1", "root-clip"]);
  assert.equal(reopened.querySelectorAll("[data-z44-group]").length, 1);
  assert.deepEqual(saved, original);
});

test("#2429 folding during a pending picture read keeps the note picture and caches hidden descendant pictures", async () => {
  const saved = pictureSample(), calls = [], pending = new Map();
  saved.pictures = { loadClipPicture: url => {
    calls.push(url);
    return new Promise(resolve => pending.set(url, resolve));
  } };
  const h = mountContext(saved), settled = region.mount(h.ctx);
  const root = () => mountedBody(h.slot);
  const parent = () => root().querySelectorAll("[data-z44-note-fold]")
    .find(node => node.getAttribute("data-z44-note-fold") === "parent");
  parent().fire("click");
  assert.equal(rowThumb(root(), "nested-clip"), undefined);
  pending.get(path + "2")(picture);
  pending.get(path + "3")(picture);
  await settled;
  assert.equal(rowThumb(root(), "attached").style.backgroundImage, 'url("' + picture + '")');
  assert.equal(rowThumb(root(), "nested-clip"), undefined);
  h.resize(sizes[1]);
  parent().fire("click");
  assert.equal(rowThumb(root(), "nested-clip").style.backgroundImage, 'url("' + picture + '")');
  assert.deepEqual(calls, [path + "2", path + "3"]);
  h.dispose();
});

test("#2269 completion projection retains unfinished descendants and groups without changing saved data", () => {
  const saved = sample(), document = saved.head.document;
  for (const id of ["top-a", "parent", "root-clip", "nested-clip"]) {
    document.stash[0].rows.find(row => row.id === id).stashChecklist = { completed: true };
  }
  for (const id of ["r1", "r2"]) {
    document.stash[0].rows.push(note(id, id));
    document.stashOutline.push({ rowId: id, kind: "row", sectionId: "s1", parentRowId: null });
  }
  document.stashGroups = [{ id: "g", rowIds: ["r1", "r2"] }];
  const original = structuredClone(document);
  const projection = projectZ44(document);
  const ids = entries => entries.map(entry => entry.rowId);
  assert.deepEqual(ids(visibleZ44Entries(projection.sections[0].entries, null, true)), ["top-b"]);
  const section = projection.sections[1];
  assert.deepEqual(ids(visibleZ44Entries(section.entries, null, true)), ["parent", "child", "grandchild", "r1", "r2"]);
  assert.deepEqual(ids(visibleZ44Entries(section.entries, new Set(["parent"]), true)), ["parent", "r1", "r2"]);
  assert.equal(section.entries.find(entry => entry.rowId === "root-clip").completed, true);
  assert.equal(section.entries.find(entry => entry.rowId === "parent").attachment.row.id, "attached");
  assert.equal(stashBreakdown(projection), "5 notes · 3 clips · 2 rows (2 in 1 group)");
  assert.deepEqual(document, original);
});

test("#2269 live checkbox intent uses exact saved identity and does not pretend to save", () => {
  const saved = sample(), calls = [];
  const checklist = { hideCompleted: false, setHideCompleted: value => calls.push(["filter", value]),
    complete: (entry, value) => calls.push([entry.rowId, value]) };
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated, true, undefined, undefined, null, undefined, undefined, checklist);
    const box = id => root.querySelectorAll("[data-done]").find(node => node.getAttribute("data-done") === id);
    for (const [id, next] of [["top-a", true], ["child", false], ["root-clip", true]]) {
      const input = box(id);
      assert.equal(input.hasAttribute("data-z44-unwired"), false);
      assert.equal(input.hasAttribute("disabled"), false);
      assert.equal(input.getAttribute("type"), "checkbox");
      input.checked = next;
      input.fire("change");
      assert.deepEqual(calls.pop(), [id, next]);
      assert.equal(input.checked, !next, "until acknowledged");
    }
    const hide = root.one("[data-hidedone]");
    assert.equal(hide.hasAttribute("data-z44-unwired"), false);
    assert.equal(hide.hasAttribute("disabled"), false);
    assert.equal(hide.getAttribute("type"), "checkbox");
    hide.checked = true;
    hide.fire("change");
    assert.deepEqual(calls.pop(), ["filter", true]);
    const restricted = renderZ44Shell(dom, viewport, { ...saved, headerContext: { role: "viewer" } }, populated,
      true, undefined, undefined, null, undefined, undefined, checklist);
    assert.equal(restricted.querySelectorAll("[data-done]").length, 0);
    assert.equal(restricted.one("[data-hidedone]").hasAttribute("data-z44-unwired"), false);
  }
  assert.deepEqual(calls, []);
});
test("a hand-marked clip's row shows its YouTube thumbnail, and a clip with no picture says so", async () => {
  const saved = pictureSample(), frames = [], videos = [];
  const thumbnail = "https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg";
  const rows = saved.head.document.stash[0].rows;
  // Hand-marked: no transcript evidence. The other two keep their transcript pins, with no cut yet.
  Object.assign(rows[5].researchClip, { transcriptEvidence: "none", clipVersion: 5, source: { youtubeVideoId: "aaaaaaaaaaa" } });
  saved.pictures = { loadClipPicture: async url => { frames.push(url); return null; },
    loadThumbnail: async id => { videos.push(id); return id ? thumbnail : null; } };
  const h = mountContext(saved);
  await region.mount(h.ctx);
  const root = mountedBody(h.slot);
  assert.equal(rowThumb(root, "nested-clip").style.backgroundImage, 'url("' + thumbnail + '")');
  assert.ok(!rowThumb(root, "nested-clip").hasAttribute("data-z44-nothumb"));
  assert.ok(videos.includes("aaaaaaaaaaa"));
  // The two transcript clips have no cut and no video here, so their rows keep the text tile.
  assert.equal(rowThumb(root, "root-clip").style.backgroundImage, undefined);
  assert.equal(root.querySelectorAll("[data-clipopen]")[1].textContent, "No thumbnailnight.mov0:08 · logged 0:12–0:20");
  assert.deepEqual(frames, [path + "2", path + "3"], "the hand-marked clip's frame is never asked for");
  h.dispose();
});
