import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

test("Z20 generated shells have both responsive variants, no sample children and explicit role chrome", async () => {
  const templates = ["section", "row", "rowstrip", "rowmarks", "section-viewer", "rowstrip-viewer"];
  for (const name of templates) {
    const base = new URL("../../packages/project-service-host/browser/next/z20-" + name + ".generated", import.meta.url);
    const { variants } = await import(base.href + ".js");
    const css = await readFile(new URL(base.href + ".css"), "utf8");
    assert.deepEqual(Object.keys(variants), ["1280x800", "1024x768"]);
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const variant of Object.values(variants)) {
      const slots = new Set(variant.slots.map((s) => s.key));
      assert.ok(!variant.slots.some((s) => s.kind.startsWith("media")));
      const visit = (node) => {
        if (Object.hasOwn(node, "whitespace")) {
          assert.match(node.whitespace, /^\s*$/u);
          return;
        }
        if (node.slot) {
          assert.ok(slots.has(node.slot));
          return;
        }
        assert.equal(node.supported, true);
        for (const [attr, value] of Object.entries(node.attrs)) {
          assert.doesNotMatch(attr, /^(?:on|src|href|style|contenteditable|poster|formaction)/iu);
          if (attr.startsWith("data-") || ["id", "aria-label"].includes(attr)) {
            assert.ok(slots.has(value.slot), "expected caller-owned value for " + attr);
          }
        }
        for (const child of node.children) visit(child);
      };
      visit(variant.tree);
      if (name === "row") {
        assert.deepEqual(variant.tree.children.map((child) => Object.keys(child.attrs)), [["data-leftcell"], ["data-rowid"]]);
        assert.ok(variant.tree.children.every((child) => child.boundary && child.children.length === 0));
        assert.equal(variant.slots.length, 3);
      } else if (name === "rowmarks") {
        assert.deepEqual(variant.slots.map((s) => s.kind),
          ["data-cmt-rowmarks", "data-cmt-addrow", "aria-label", "text"]);
      } else {
        const menu = name.startsWith("section") ? "data-secmore" : "data-rowmenu";
        assert.equal(variant.slots.some((s) => s.kind === menu), !name.endsWith("-viewer"));
      }
    }
  }
});

test("Z20 projects active blocks in saved order, including empty and trailing sections", async () => {
  const { z20Blocks } = await import("../../packages/project-service-host/browser/next/z20-model.js");
  const blocks = [
    { id: "r0", type: "narration", text: "before any heading" },
    { id: "h1", type: "section", title: "Repeated" },
    { id: "h2", type: "section", title: "Repeated" },
    { id: "r1", type: "direction", text: "<script>not markup</script>" },
    { id: "r2", type: "visual_only", clearedNarration: true },
    { id: "r3", type: "note_draft", text: "" },
    { id: "h3", type: "section", title: "Trailing" },
  ];
  const document = { activeDraft: { blocks, supportingItems: [{ id: "support" }] }, stash: [{ id: "parked" }] };
  const before = JSON.stringify(document);
  const actual = z20Blocks(document);
  assert.deepEqual(actual.map((item) => item.id), blocks.map((item) => item.id));
  assert.deepEqual(actual.filter((item) => item.kind === "heading").map((item) => item.title),
    ["Repeated", "Repeated", "Trailing"]);
  assert.deepEqual(actual.filter((item) => item.kind === "row").map((item) => [item.type, item.sectionId, item.label]),
    [["narration", null, "before any heading"], ["direction", "h2", "<script>not markup</script>"],
      ["visual_only", "h2", "Visual-only row"], ["note_draft", "h2", "Empty draft note"]]);
  assert.equal(JSON.stringify(document), before);
  assert.throws(() => z20Blocks({ activeDraft: { blocks: [blocks[0], blocks[0]] } }), /duplicate/);
  assert.deepEqual(z20Blocks({ activeDraft: { blocks: [{ type: "unknown", id: "future" }] } }), []);
  assert.equal(z20Blocks({ activeDraft: { blocks: [{ type: "section", id: "h" }] } })[0].title, "Untitled section");
  assert.equal(z20Blocks({ activeDraft: { blocks: [{ type: "section", id: "h" }] } })[0].menuTitle, "untitled section");
});

test("Z20 names rows by their content the way r36 does, never by row number", async () => {
  const { z20Blocks, z20RowName } = await import("../../packages/project-service-host/browser/next/z20-model.js");
  const names = (blocks, stash) => z20Blocks({ activeDraft: { blocks }, stash })
    .filter((item) => item.kind === "row").map((item) => item.name);
  // The first five words, trailing punctuation dropped, then an ellipsis.
  assert.deepEqual(names([
    { id: "a", type: "narration", text: "Across the channel, the keeper checks the same instrument." },
    { id: "b", type: "narration", text: "Short line." },
    { id: "c", type: "narration", text: "  [Beat]   Five   words exactly here now;  " },
    { id: "d", type: "visual_only", clearedNarration: true },
    { id: "e", type: "note_draft", text: "[only a direction]" },
  ]), ["Across the channel, the keeper…", "Short line", "Five words exactly here now", "New empty row", "New empty row"]);
  // Rows sharing five or more opening words are named by where they first differ,
  // including rows parked in the Stash.
  const shared = "The keeper checks the same gauge";
  assert.deepEqual(names([
    { id: "a", type: "narration", text: shared + " at dawn before the ferry leaves the dock" },
    { id: "b", type: "narration", text: shared + " at dusk" },
  ], [{ rows: [{ id: "s", text: shared + " at dawn when fog lifts" }] }]),
  ["The keeper checks… before the ferry leaves the…", "The keeper checks… dusk"]);
  // A row identical to another one keeps its opening.
  assert.deepEqual(names([
    { id: "a", type: "narration", text: "one two three four five six" },
    { id: "b", type: "narration", text: "one two three four five six" },
  ]), ["one two three four five…", "one two three four five…"]);
  assert.equal(z20RowName("", []), "New empty row");
});

test("Z20 generated shell bindings are literal saved values and stable mounts at both sizes", async () => {
  const { createZ20Block } = await import("../../packages/project-service-host/browser/next/z20-row-frame.js");
  const names = ["section", "section-viewer", "row", "rowstrip", "rowmarks", "rowstrip-viewer"];
  for (const name of names) {
    const { variants } = await import("../../packages/project-service-host/browser/next/z20-" + name + ".generated.js");
    // In-place responsive switching relies on identical tree and slot schemas.
    assert.deepEqual(variants["1280x800"].tree, variants["1024x768"].tree);
    assert.deepEqual(variants["1280x800"].slots, variants["1024x768"].slots);
  }
  const document = {
    createTextNode: (text) => ({ text }),
    createElementNS: (namespace, tag) => ({ namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; }, append(...children) { this.children.push(...children); } }),
  };
  const title = "<img src=x onerror=alert(1)>";
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const role of ["producer", "editor", "viewer", "researcher", undefined, null, "unknown"]) {
      const readOnly = !["producer", "editor"].includes(role);
      const heading = createZ20Block(document, { kind: "heading", id: "h", title, menuTitle: title }, viewport, role);
      assert.equal(heading.attrs["data-z20-block"], "h");
      assert.equal(heading.children[0].children[0].children[0].text, title);
      assert.equal(heading.children.length, readOnly ? 2 : 3);
      const row = createZ20Block(document, { kind: "row", id: "r", type: "direction", sectionId: "h", label: title, name: title }, viewport, role);
      assert.equal(row.attrs["data-z20-row-kind"], "direction");
      // r36 names the band through its controls, not with a label of its own.
      assert.equal(row.attrs["aria-label"], undefined);
      assert.equal(row.attrs["data-z20-section-id"], "h");
      assert.equal(row.children[0].attrs["data-z20-mount"], "left");
      assert.equal(row.children[0].attrs["data-leftcell"], "r");
      const marks = row.children[0].children[0];
      assert.equal(marks.attrs["data-cmt-rowmarks"], "r");
      assert.equal(row.children[0].children.length, 1, "the left cell holds only the row marks until the prose mounts");
      assert.equal(row.children[1].attrs["data-z20-mount"], "right");
      assert.equal(row.children[1].attrs["data-rowid"], "r");
      const strip = row.children[1].children[0];
      assert.equal(strip.attrs["data-df-variant"], viewport);
      assert.equal(strip.children.length, readOnly ? 1 : 2);
      if (!readOnly) {
        const menu = strip.children[1];
        assert.equal(menu.attrs.type, "button");
        assert.equal(menu.attrs.id, "rm-r");
        assert.equal(menu.attrs["aria-label"], "Row actions for “" + title + "”: Stash, Delete row");
        assert.equal(menu.attrs["data-z20-unwired"], "");
        const add = marks.children[0];
        assert.equal(add.attrs["data-cmt-addrow"], "r");
        assert.equal(add.attrs["aria-label"], "Start a discussion on the whole row “" + title + "”");
        assert.equal(add.children[0].text, "+ Comment on row");
        assert.equal(add.attrs["data-z20-unwired"], "");
        const more = heading.children[2];
        assert.equal(more.attrs["aria-label"], "Section actions for " + title + ": Rename, Delete break");
        assert.equal(more.attrs["data-z20-unwired"], "");
      } else {
        // A Viewer has no editing controls (r36 hides them with r32Edit).
        assert.equal(marks.children.length, 0);
      }
    }
  }
});

test("Z20 seeded measurement logs bounded differences and preserves full evidence", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { default: owner } = await import("./20-z20-rows.seed-check.mjs");
  const evidence = await mkdtemp(join(tmpdir(), "df-z20-measure-"));
  t.after(() => rm(evidence, { recursive: true, force: true }));
  const viewport = "1280x800";
  const regions = [{ id: "section" }, { id: "row-frame" }];
  const differences = Array.from({ length: 12 }, (_, index) => ({ index }));
  const capture = async (region) => ({
    region: region.id, viewport, structure: { differenceCount: differences.length, differences },
    pixels: { geometryMatch: false, pixelIdentical: false },
  });
  const log = t.mock.method(console, "log", () => {});
  await owner.measureDefault({ capture, viewport, evidence }, { z20Regions: regions });
  assert.equal(log.mock.callCount(), regions.length);
  for (const [index, region] of regions.entries()) {
    const expected = await capture(region);
    assert.deepEqual(JSON.parse(await readFile(join(evidence, region.id + "-" + viewport + ".json"), "utf8")), expected);
    const [label, body] = log.mock.calls[index].arguments;
    assert.equal(label, "Seeded Z20 region measurement:");
    assert.deepEqual(JSON.parse(body), { ...expected, structure: { ...expected.structure, differences: differences.slice(0, 10) } });
  }
});

test("Z20 prefix index matches the pairwise naming oracle across active and stashed identities", async () => {
  const { z20Blocks, z20RowName } = await import("../../packages/project-service-host/browser/next/z20-model.js");
  const tokens = (text) => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").trim().split(/\s+/u).filter(Boolean);
  const row = (id, text, type = "narration") => ({ id, type, text });
  const shared = "one two three four five";
  const check = (blocks, stash) => {
    const doc = { activeDraft: { blocks }, stash };
    const before = structuredClone(doc);
    const active = blocks.filter((block) => block.type !== "section");
    const pool = [...active, ...stash.flatMap((bundle) => Array.isArray(bundle?.rows) ? bundle.rows : [])];
    const actual = z20Blocks(doc).filter((block) => block.kind === "row");
    assert.deepEqual(actual.map(({ id, name }) => [id, name]), active.map(({ id, text }) =>
      [id, z20RowName(text, pool.filter((other) => other?.id !== id).map((other) => tokens(other?.text)))]));
    assert.deepEqual(doc, before);
    return actual.map(({ name }) => name);
  };
  // A same-ID stashed duplicate must not force the opening fallback.
  assert.deepEqual(check([row("a", shared + " six seven")], [
    { rows: [row("a", shared + " six seven"), row("a", shared + " six seven"), row("b", shared + " other")] },
  ]), ["one two three… six seven"]);
  assert.deepEqual(check([
    row("a", shared), row("b", shared + " six"), row("c", shared + " six"),
    row("d", "ONE two three four five six"), row("e", "[Beat] one  two three four five, six"),
    row("f", "[silent]", "direction"), row("g", undefined, "visual_only"),
    row("h", "zero one two three four five six"), row("i", "zero one two three four;"),
  ], [null, { rows: [null, { text: "zero one two three four five other" }] }, { rows: "invalid" }]),
  ["one two three four five", "one two three four five…", "one two three four five…",
    "ONE two three four five…", "one two three four five…", "New empty row", "New empty row",
    "zero one two… six", "zero one two three four"]);
  let seed = 1535;
  const random = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  const vocabulary = ["a", "b", "C", "d,", "e", "f", "g", "h", "[beat]"];
  const many = Array.from({ length: 600 }, (_, index) => row("r" + index,
    Array.from({ length: random(12) }, () => vocabulary[random(vocabulary.length)]).join(" ")));
  const stash = [{ rows: many.filter((_, i) => i % 3 === 0).map((r, i) =>
    row(i % 2 ? r.id : "stash" + i, r.text + " extra")) }];
  check(many, stash);
});

test("Z20 shared divider captures the painted pair, gates controls and releases mount-owned gestures", async () => {
  const { mountGapControls } = await import("../../packages/project-service-host/browser/next/z20-gap-controls.js");
  // Only the DOM operations owned by this controller; layout and real
  // pointer/keyboard traversal are exercised in the #1853 host browser test.
  class Element {
    constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.listeners = new Map(); }
    setAttribute(key, value) { this.attrs[key] = value; }
    getAttribute(key) { return this.attrs[key] ?? null; }
    append(...children) {
      for (const child of children) { child.parent = this; this.children.push(child); }
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    closest(selector) {
      return selector === "[data-z20-gap-action]" && this.attrs["data-z20-gap-action"] ? this : null;
    }
    addEventListener(name, listener) { this.listeners.set(name, listener); }
    removeEventListener(name, listener) { if (this.listeners.get(name) === listener) this.listeners.delete(name); }
    fire(name, event = {}) { return this.listeners.get(name)?.(event); }
  }
  const view = new Element("window");
  view.setTimeout = setTimeout;
  view.clearTimeout = clearTimeout;
  const root = new Element("root");
  root.ownerDocument = { defaultView: view, createElement: tag => new Element(tag) };
  root.isConnected = true;
  const clip = id => ({ id, version: 1, type: "visual_only", payload: { kind: "visual", pictureKind: "clip", audioPolicy: "mute" } });
  const blocks = [clip("a"), clip("b"), clip("c"), clip("d"), { id: "e", type: "direction", text: "Direction" }];
  for (const block of blocks) {
    const band = new Element("band");
    band.setAttribute("data-rowband", block.id);
    band.append(new Element("left"), new Element("right"));
    root.append(band);
  }
  const document = { projectId: "p", id: "doc", activeDraft: { blocks }, rowTransitions: [
    { id: "t", fromRowId: "c", toRowId: "d", state: "active", effect: "Cross Dissolve", settings: { durationFrames: 12 } },
  ] };
  const calls = [];
  let listener, holds = 0;
  const edits = {
    writable: false,
    subscribe(fn) { listener = fn; return () => { listener = undefined; }; },
    holdBlurRefresh() { holds++; return () => { holds--; }; },
    gapAction(capture, kind, options) { calls.push({ capture, kind, options }); return Promise.resolve({ ok: true }); },
  };
  const original = root.children.slice();
  const originalCells = original.map(band => band.children.slice());
  mountGapControls(root, document, edits)();
  assert.ok(original.every(band => band.children.length === 2));
  assert.equal(view.listeners.size, 0);
  edits.writable = true;
  const dispose = mountGapControls(root, document, edits);
  assert.deepEqual(root.children, original);
  for (const [index, band] of original.entries()) assert.deepEqual(band.children.slice(0, 2), originalCells[index]);
  assert.equal(original[0].children.length, 2, "no opening control");
  const chosen = original[1].children[2], [addRow, addTransition] = chosen.children;
  assert.equal(chosen.attrs["data-z20-gap-from"], "a");
  assert.equal(chosen.attrs["data-z20-gap-to"], "b");
  assert.equal(addRow.tag, "button");
  assert.equal(addTransition.attrs["data-z20-gap-action"], "add-transition");
  assert.equal(original[2].children[2].children.length, 1, "shared-row conflict");
  const chip = original[3].children[2].children[1];
  assert.equal(chip.attrs["data-z20-transition-id"], "t");
  assert.match(chip.children[0].textContent, /Cross Dissolve/);
  assert.equal(original[4].children[2].children.length, 1, "direction is ineligible");
  chosen.fire("pointerdown", { button: 0, pointerId: 4, target: addRow });
  chosen.fire("focusin");
  assert.equal(holds, 2);
  await addRow.fire("click");
  assert.equal(holds, 1);
  assert.equal(calls[0].kind, "create_row");
  assert.equal(calls[0].capture.fromRowId, "a");
  assert.equal(calls[0].capture.toRowId, "b");
  assert.equal(calls[0].options.current(), true);
  chosen.fire("focusout", { relatedTarget: null });
  assert.equal(holds, 0);
  await chip.children[1].fire("click");
  assert.equal(calls[1].kind, "remove_row_transition");
  assert.equal(calls[1].capture.transitionId, "t");
  chosen.fire("pointerdown", { button: 0, pointerId: 5, target: addTransition });
  view.fire("pointercancel", { pointerId: 5 });
  assert.equal(holds, 0);
  chosen.fire("focusin");
  edits.writable = false; listener();
  assert.equal(chosen.hidden, true);
  assert.equal(holds, 0);
  await addTransition.fire("click");
  assert.equal(calls.length, 2);
  edits.writable = true; listener();
  assert.equal(chosen.hidden, false);
  dispose();
  assert.equal(view.listeners.size, 0);
  assert.equal(listener, undefined);
  assert.equal(calls[0].options.current(), false);
  await addRow.fire("click");
  assert.equal(calls.length, 2);
  assert.ok(original.every(band => band.children.length === 2));
});

test("Z20 region mounts read-only Reader chrome and preserves Writer controls at both sizes", async () => {
  const { default: region } = await import("../../packages/project-service-host/browser/next/50-z20-rows.region.js");
  const blocks = [
    { id: "h", type: "section", title: "Heading" },
    { id: "a", type: "narration", text: "One" },
    { id: "b", type: "narration", text: "Two" },
  ];
  for (const compact of [false, true]) {
    for (const role of ["viewer", "researcher", "unknown", undefined, "producer", "editor"]) {
      const view = {
        getComputedStyle: () => ({ getPropertyValue: () => "1100px" }),
        matchMedia: () => ({ matches: compact, addEventListener() {}, removeEventListener() {} }),
      };
      const document = { defaultView: view, createTextNode: text => ({ text, children: [] }) };
      const element = tag => ({
        tag, ownerDocument: document, attrs: {}, children: [],
        setAttribute(key, value) { this.attrs[key] = value; },
        append(...children) {
          for (const child of children) { child.parent = this; this.children.push(child); }
        },
        remove() {
          if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
        },
      });
      document.createElement = element;
      document.createElementNS = (_, tag) => element(tag);
      const frame = element("main"), slots = new Map(), cleanups = [];
      region.mount({
        requireSlot: key => { assert.equal(key, "rowMount"); return frame; },
        savedProject: { head: { document: { activeDraft: { blocks } } }, headerContext: { role } },
        // Isolate receipt role from the separate writable gap controller.
        edits: { writable: false },
        slots, defer: fn => cleanups.push(fn),
      });
      const root = slots.get("z20Root");
      const walk = node => [node, ...(node.children ?? []).flatMap(walk)];
      const count = attr => walk(root).filter(node => Object.hasOwn(node.attrs ?? {}, attr)).length;
      const context = role + " " + (compact ? "1024x768" : "1280x800");
      const writable = role === "producer" || role === "editor";
      assert.equal(root.children.length, 3, context);
      assert.equal(count("data-rowmenu"), writable ? 2 : 0, context);
      assert.equal(count("data-secmore"), writable ? 1 : 0, context);
      assert.equal(count("data-cmt-addrow"), writable ? 2 : 0, context);
      assert.equal(count("data-rowstrip"), 2, context);
      cleanups.forEach(fn => fn());
      assert.equal(slots.has("z20Root"), false, context);
      assert.equal(frame.children.length, 0, context);
    }
  }
});

test("whole-row control follows comment authority, independently of script edit role", async () => {
  const { createZ20Block } = await import("../../packages/project-service-host/browser/next/z20-row-frame.js");
  const { rowCommentAnchor } = await import("../../packages/project-service-host/browser/next/z20-model.js");
  const document = {
    createTextNode: text => ({ text }),
    createElementNS: (_ns, tag) => ({ tag, attrs: {}, children: [], listeners: {},
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) { this.children.push(...children); },
      addEventListener(name, callback) { this.listeners[name] = callback; } }),
  };
  const block = {kind:"row", id:"second", type:"narration", sectionId:null, name:"Same words"};
  const first = {id:"first", type:"narration", text:"Same words"};
  const second = {...first,id:"second"};
  const saved = {activeDraft:{blocks:[first,second,{id:"heading",type:"section"}]}};
  assert.deepEqual(rowCommentAnchor(saved,"second"),{kind:"block",blockId:"second"});
  assert.equal(rowCommentAnchor(saved,"heading"),null);
  assert.equal(rowCommentAnchor(saved,"missing"),null);
  assert.equal(rowCommentAnchor({activeDraft:{blocks:[second,second]}},"second"),null);
  for (const viewport of ["1280x800","1024x768"]) {
    for (const role of ["producer","editor","viewer","researcher"]) {
      let available = true;
      const opened = [];
      const comments = {available:()=>available,open:id=>opened.push(rowCommentAnchor(saved,id))};
      const band = createZ20Block(document,block,viewport,role,comments);
      const button = band.children[0].children[0].children[0];
      assert.equal(button.tag,"button");
      assert.equal(button.attrs["data-cmt-addrow"],"second");
      assert.equal(button.attrs["data-z20-unwired"],undefined);
      button.listeners.click();
      available = false;
      button.listeners.click();
      assert.deepEqual(opened,[{kind:"block",blockId:"second"}]);
      assert.equal(createZ20Block(document,block,viewport,role,comments).children[0].children[0].children.length,0);
    }
  }
});
