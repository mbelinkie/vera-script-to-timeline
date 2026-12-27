import assert from "node:assert/strict";
import { test } from "node:test";
import { URLSearchParams } from "node:url";
import { createFooter, footerBindings, readRuntimePace, runtimeText, runtimeParts, runtimeSeconds, cutRows, pictureChangeCount, spokenWordCount, transitionCount } from "../../packages/project-service-host/browser/next/footer.js";
import { createPageScroller } from "../../packages/project-service-host/browser/next/page-scroller.js";
import { createBodyRow } from "../../packages/project-service-host/browser/next/body-row.js";
import { createViewPreferences } from "../../packages/project-service-host/browser/next/view-preferences.js";
import shellRegion from "../../packages/project-service-host/browser/next/40-z12-shell.region.js";
import { instantiate as instantiateFooter, variants as footerVariants } from "../../packages/project-service-host/browser/next/dfz-footer.generated.js";

const narration = (tokens, extra = {}) => ({ type: "narration", state: "active", tokens, ...extra });
const savedDocument = {
  title: "A <literal> project",
  activeDraft: { blocks: [
    narration([{ id: "a" }, { id: "b", spoken: false }, { id: "c", spoken: true }]),
    narration([{ id: "d" }], { plainDirection: true }),
    narration([{ id: "e" }], { state: "excluded" }),
    { type: "section", title: "Heading" },
    { type: "direction", text: "Stage only" },
    { type: "visual_only", state: "active" },
  ], supportingItems: [narration([{ id: "support" }])] },
  stash: [narration([{ id: "stash" }])],
};
const emptyDocument = { title: "Empty", activeDraft: { blocks: [], supportingItems: [] } };
const receipt = (document) => ({ project: { projectId: "synthetic-project", title: document.title }, head: { document } });
const draftDom = {
  createTextNode: (text) => ({ text }),
  createElementNS: (namespace, tag) => ({
    namespace, tag, attrs: {}, children: [], style: { setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; } },
    setAttribute(key, value) { this.attrs[key] = value; },
    removeAttribute(key) { delete this.attrs[key]; },
    hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
    querySelector(selector) { return descendants(this).find((item) => selector === "[data-r34rt]" && item.attrs?.["data-r34rt"] !== undefined); },
    set id(value) { this.attrs.id = value; },
    append(...values) { this.children.push(...values); },
  }),
};
const descendants = (element) => [element, ...(element.children ?? []).flatMap(descendants)];

const slot = (relation, extra = {}) => ({ kind: "content", id: relation + Math.random(), relation: { kind: relation }, ...extra });
const pictured = (slots, extra = {}) => narration([{ id: "w" }], { primaryVisualSequence: { id: "seq", slots }, ...extra });
const visualOnly = (extra = {}) => ({ type: "visual_only", id: "vo", ...extra });

test("footer counts only active spoken tokens", () => {
  assert.equal(spokenWordCount(savedDocument), 2);
  assert.equal(spokenWordCount(emptyDocument), 0);
  assert.equal(spokenWordCount({ activeDraft: { blocks: [narration([{ spoken: false }])] } }), 0);
  assert.match(footerBindings(savedDocument)["0.3.1.1.0.0:text"], /^2 spoken words · no pace set$/);
  assert.match(footerBindings(emptyDocument)["0.3.1.1.0.0:text"], /^0 spoken words · no pace set$/);
});

test("authorized settings receipt projects only valid effective narration pace", async () => {
  const projectId = "synthetic-project";
  const manual = { source: "manual", manualWordsPerMinute: 150 };
  const measured = { source: "measured", manualWordsPerMinute: 180, measured: {
    sampleMediaReferenceId: "f1234567-1234-1234-1234-123456789abc", spokenWords: 100,
    durationMs: 60000, wordsPerMinute: 100,
  } };
  const receipt = { projectId, settingsRevision: 0, settings: null, digest: null, effective: { narrationPace: manual } };
  const read = (value, ok = true) => readRuntimePace(async path => {
    assert.equal(path, "/authoring/projects/synthetic-project/settings");
    return { ok, json: async () => value };
  }, projectId);
  assert.deepEqual(await read(receipt), { source: "manual", wpm: 150 });
  const stored = { ...receipt, settingsRevision: 3, digest: "sha256:" + "a".repeat(64), settings: { narrationPace: measured }, effective: { narrationPace: measured } };
  assert.deepEqual(await read(stored), { source: "measured", wpm: 100 });
  for (const value of [null, {...receipt, projectId:"wrong"}, {...receipt, settingsRevision:-1},
    {...receipt, digest:"sha256:"+"a".repeat(64)}, {...receipt, settings:{}}, {...stored, digest:"bad"},
    {...receipt, effective:{}}, {...receipt, effective:{narrationPace:{...manual, manualWordsPerMinute:59}}},
    {...stored, effective:{narrationPace:{...measured, measured:undefined}}},
    {...stored, effective:{narrationPace:{...measured, measured:{...measured.measured,wordsPerMinute:101}}}},
    {...stored, effective:{narrationPace:{...measured, measured:{...measured.measured,sampleMediaReferenceId:"bad"}}}},
  ]) assert.equal(await read(value), null, JSON.stringify(value));
  assert.equal(await read(receipt, false), null);
  assert.equal(await readRuntimePace(async () => { throw new Error("denied"); }, projectId), null);
  assert.equal(await readRuntimePace(async () => ({ok:true,json:async()=>{throw new Error("bad JSON");}}), projectId), null);
});

test("runtime uses precise timed visual-only rows, excludes incomplete rows, and rounds once", () => {
  const still = timing => ({payload:{pictureKind:"image"},visualOnlyTiming:timing});
  const clip = {payload:{pictureKind:"clip",source:{kind:"media_reference",mediaReferenceId:"m"}},
    researchClip:{clipId:"c",clipVersion:2,loggedSelection:{exportStartMs:1000,exportEndMs:11000}},
    frameBinding:{clipId:"c",clipVersion:2,mediaReferenceId:"m",loggedStartFrame:100,loggedEndFrame:400},
    visualOnlyTiming:{selectedSourceRange:{startFrame:130,durationFrames:90}}};
  const doc = (...blocks) => ({activeDraft:{blocks}});
  const words = narration(Array.from({length:3117},()=>({spoken:true})));
  const pace = {source:"manual",wpm:150};
  const data = doc(words, visualOnly({...still({placementDuration:{numerator:273,denominator:5}}), additionalVisuals:[clip]}),
    visualOnly({...still({durationOverrideMs:1000}),additionalVisuals:[still({})]}));
  assert.deepEqual(runtimeText(data,pace), {main:"Est. 21:44 · excludes 1 untimed row",
    sub:"3,117 spoken words · 150 wpm manual · 0:58 visual-only",
    aria:"Est. 21:44 · excludes 1 untimed row. 3,117 spoken words · 150 wpm manual · 0:58 visual-only. Opens Project settings, Narration pace."});
  assert.equal(runtimeText(doc(visualOnly(still({durationOverrideMs:4000}))),pace).main,"Est. 0:04");
  assert.equal(runtimeText(doc(narration(Array.from({length:150},()=>({})))),{source:"measured",wpm:100}).main,"Est. 1:30");
  // The Clip Breaker ready card reads the same rows and total.
  assert.equal(cutRows(data).length, 3);
  assert.equal(Math.round(runtimeSeconds(runtimeParts(data),pace)), 21*60+44);
  assert.equal(runtimeSeconds(runtimeParts(data),null), null);
  assert.equal(runtimeText(data,null).sub,"3,117 spoken words · no pace set · 0:58 visual-only");
  for (const untimed of [still({durationOverrideMs:4000,matchAudioDuration:{cueId:"cue"}}),
    {...clip,frameBinding:{...clip.frameBinding,clipVersion:1}}, {...clip,frameBinding:undefined},
    {...clip,visualOnlyTiming:{selectedSourceRange:{startFrame:350,durationFrames:90}}},
    {...still({durationOverrideMs:4000}),payload:{pictureKind:"unresolved_visual"}},
    still({placementDuration:{numerator:1,denominator:0},durationOverrideMs:4000})]) {
    assert.equal(runtimeText(doc(visualOnly(untimed)),pace).main,"Est. 0:00 · excludes 1 untimed row");
  }
  assert.equal(runtimeText(emptyDocument,pace).main,"Est. 0:00");
  assert.equal(runtimeText(data,{source:"manual",wpm:0}).main,"Runtime not estimated · no narration pace set");
  const footer = createFooter(draftDom,"1280x800",{...receipt(data),runtimePace:pace});
  assert.equal(footer.querySelector("[data-r34rt]").attrs["data-next-unwired"], "");
  assert.equal(footer.querySelector("[data-r34rt]").attrs["aria-label"],runtimeText(data,pace).aria);
});

test("legacy blank narration with a placed still is untimed, not a four-second hold or an empty row", () => {
  const pace = { source: "manual", wpm: 150 };
  const still = slot("base", { payload: { kind: "visual", pictureKind: "image" } });
  const blank = (slots, extra = {}) => narration([], { primaryVisualSequence: { slots }, ...extra });
  const empty = blank([slot("base", { payload: { kind: "on_camera", presenterChoiceId: null } })]);
  const cutaway = blank([slot("cutaway", { payload: still.payload })]);
  const doc = { activeDraft: { blocks: [
    narration(Array.from({ length: 3117 }, () => ({}))),
    visualOnly({ payload: still.payload, visualOnlyTiming: { placementDuration: { numerator: 302, denominator: 5 } } }),
    blank([still]), empty, cutaway,
    blank([], { unattachedVisuals: [still], overlayEvents: [still] }),
    blank([still], { state: "excluded" }),
  ] } };
  assert.deepEqual(runtimeText(doc, pace), {
    main: "Est. 21:47 · excludes 1 untimed row",
    sub: "3,117 spoken words · 150 wpm manual · 1:00 visual-only",
    aria: "Est. 21:47 · excludes 1 untimed row. 3,117 spoken words · 150 wpm manual · 1:00 visual-only. Opens Project settings, Narration pace.",
  });
});

// r36 trBounds(): a cut between each pair of main-level pictures in a row, one
// between consecutive rows, plus the start and the end of the cut.
test("picture changes follow r36's boundaries over the saved rows", () => {
  assert.equal(pictureChangeCount(emptyDocument), 0);
  const doc = (blocks) => ({ activeDraft: { blocks } });
  // One row, one picture: the start and the end.
  assert.equal(pictureChangeCount(doc([pictured([slot("base")])])), 2);
  // Sequential pictures cut inside the row; sections add nothing.
  assert.equal(pictureChangeCount(doc([{ type: "section" }, pictured([slot("base"), slot("sequential"), slot("sequential")])])), 4);
  // A cutaway sits above the main level and its return resumes the parent: neither is a main-level cut.
  assert.equal(pictureChangeCount(doc([pictured([slot("base"), slot("cutaway"), { kind: "return", id: "r" }])])), 2);
  // Visual-only rows are rows; each additional visual is one more cut. A row without pictures still divides.
  assert.equal(pictureChangeCount(doc([visualOnly(), visualOnly({ additionalVisuals: [{}, {}] }), narration([{ id: "x" }])])), 2 + 2 + 2);
  // Rows outside the cut (excluded narration) and Stash/supporting items never count.
  assert.equal(pictureChangeCount(doc([pictured([slot("base")], { state: "excluded" }), pictured([slot("base")])])), 2);
  // A visual waiting for "Attach to words" is kept apart from the slots and is not on screen.
  assert.equal(pictureChangeCount(doc([pictured([slot("base")], { unattachedVisuals: [{ slotId: "w1" }, { slotId: "w2" }] })])), 2);
  assert.equal(pictureChangeCount(savedDocument), 2 + 2);
});

test("transitions count the saved active row transitions only", () => {
  assert.equal(transitionCount(emptyDocument), 0);
  assert.equal(transitionCount({ rowTransitions: [{ state: "active" }, { state: "needs_review" }, { state: "active" }] }), 2);
});

test("footer binds r36's wording to real counts and keeps the design's runtime label", () => {
  const values = footerBindings({ ...savedDocument, rowTransitions: [{ state: "active" }] });
  assert.equal(values["0.3.0.0.0.0:text"], "4 picture changes · 1 transition");
  assert.equal(footerBindings(emptyDocument)["0.3.0.0.0.0:text"], "0 picture changes · 0 transitions");
  const one = { activeDraft: { blocks: [] } };
  one.activeDraft.blocks.push(visualOnly());
  assert.equal(footerBindings(one)["0.3.0.0.0.0:text"], "2 picture changes · 0 transitions");
  // The saved project has no narration pace, so r36's no-pace wording applies.
  assert.equal(values["0.3.1.0.0.0:text"], "Runtime not estimated · no narration pace set");
  assert.equal(values["0.3.1:aria-label"],
    "Runtime not estimated · no narration pace set. 2 spoken words · no pace set. Opens Project settings, Narration pace.");
  assert.equal(values["0.3.1:title"], "");
  assert.equal(footerBindings({ activeDraft: { blocks: [narration(Array.from({ length: 3117 }, (_, i) => ({ id: "t" + i })))] } })["0.3.1.1.0.0:text"],
    "3,117 spoken words · no pace set");
});

test("both lifted footer variants use explicit slots, and missing bindings fail closed", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const values = footerBindings(savedDocument);
    assert.deepEqual(Object.keys(values).sort(), footerVariants[viewport].slots.map(({ key }) => key).sort());
    for (const key of Object.keys(values)) {
      const incomplete = { ...values };
      delete incomplete[key];
      assert.throws(() => instantiateFooter(draftDom, viewport, incomplete), /Missing text\/attribute binding/);
    }
    const footer = createFooter(draftDom, viewport, receipt(savedDocument));
    assert.equal(footer.attrs.id, "next-footer");
    assert.equal(footer.attrs["data-df-variant"], viewport);
    const button = descendants(footer).find((item) => item.tag === "button");
    assert.equal(button.attrs.type, "button");
    assert.match(button.attrs["aria-label"], /2 spoken words.*Opens Project settings, Narration pace\.$/);
    // Project settings are not in /next/ yet: the button says so only on hover or focus (footer.css).
    assert.equal(button.attrs["data-next-unwired"], "");
    assert.ok(descendants(button).some((item) => item.text === "2 spoken words · no pace set"));
    assert.doesNotMatch(JSON.stringify(footer), /3,117|52 picture changes|150 wpm/);
  }
});

test("page scroller retains five nested locked shells, real labels and an empty row mount", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const document of [savedDocument, emptyDocument]) {
      const { root, rowMount } = createPageScroller(draftDom, viewport, receipt(document));
      assert.equal(root.attrs.id, "next-page-scroller");
      const elements = descendants(root);
      assert.deepEqual(elements.map((item) => item.attrs["data-df-lift"]), [
        "dfz-page-scroller", "dfz-change-shell", "dfz-tabpanel-shell", "dfz-page-shell", "dfz-doc-body-shell",
      ]);
      assert.ok(elements.every((item) => item.attrs["data-df-variant"] === viewport));
      const [, section, panel, sheet] = elements;
      assert.equal(sheet.attrs.id, "next-narration");
      assert.deepEqual(sheet.children, [rowMount]);
      assert.equal(section.attrs["data-change"], "synthetic-project");
      assert.equal(section.attrs["aria-label"], document.title + " — Draft");
      assert.equal(panel.attrs["aria-labelledby"], section.attrs.id);
      assert.equal(rowMount.attrs.id, "next-doc-body");
      assert.deepEqual(rowMount.children, []);
      assert.equal(elements.at(-1), rowMount);
    }
  }
});

test("body row is the locked flex parent with an empty splitter and side panel shell, no children, real labels", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const { row, splitter, panel } = createBodyRow(draftDom, viewport);
    assert.deepEqual([row, splitter, panel].map((item) => item.attrs["data-df-lift"]),
      ["dfz-body-row", "dfz-side-divider", "dfz-side-panel"]);
    assert.ok([row, splitter, panel].every((item) => item.attrs["data-df-variant"] === viewport));
    assert.deepEqual([row.tag, splitter.tag, panel.tag], ["div", "span", "aside"]);
    assert.equal(row.attrs.id, "next-body-row");
    assert.equal(splitter.attrs.role, "separator");
    assert.equal(splitter.attrs["aria-orientation"], "vertical");
    assert.equal(panel.attrs.id, "next-side-panel");
    assert.equal(panel.attrs["data-cmt-sidebar"], "1");
    for (const item of [row, splitter, panel]) assert.deepEqual(item.children, []);
    assert.doesNotMatch(JSON.stringify([row, splitter, panel]), /Library|cmt-sidebar"[^,]*sidebar/);
  }
});

test("text=small zooms only the document body in both lifted viewport variants", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const document of [savedDocument, emptyDocument]) {
      for (const [query, expected] of [
        [undefined, undefined], ["", undefined], ["text=normal", undefined],
        ["text=Small", undefined], ["text=smaller", undefined], ["thumbs=0", undefined],
        ["text=small", "0.8"], ["thumbs=0&text=small", "0.8"],
      ]) {
        const params = query === undefined ? undefined : new URLSearchParams(query);
        const { root, rowMount } = createPageScroller(draftDom, viewport, receipt(document), params);
        assert.equal(rowMount.style.zoom, expected, `${viewport}: ${query}`);
        assert.equal(rowMount.attrs["data-df-variant"], viewport);
        assert.deepEqual(descendants(root).filter(node => node.style.zoom !== undefined),
          expected === undefined ? [] : [rowMount]);
      }
    }
  }
});

test("shell region reapplies the query zoom while moving existing mounts on resize", () => {
  // Model the DOM's move/replace semantics without making any paint claims.
  const parents = new WeakMap();
  const detach = node => {
    const parent = parents.get(node);
    if (parent) parent.children.splice(parent.children.indexOf(node), 1);
    parents.delete(node);
    // A browser can lose native text selection when its focused node moves.
    if (node === document.activeElement) {
      document.activeElement = null;
      node.setSelectionRange?.(0, 0, "none");
    }
  };
  const document = {
    ...draftDom,
    activeElement: null,
    getSelection: () => ({
      rangeCount: 1,
      getRangeAt: () => ({ cloneRange: () => ({}) }),
      removeAllRanges() {},
      addRange() { document.activeElement?.setSelectionRange?.(0, 0, "none"); },
    }),
    createElementNS(namespace, tag) {
      const element = draftDom.createElementNS(namespace, tag);
      return Object.assign(element, {
        childNodes: element.children,
        contains: target => descendants(element).includes(target),
        isConnected: true,
        focus() { document.activeElement = this; },
        append(...nodes) {
          for (const node of nodes) {
            detach(node);
            parents.set(node, this);
            this.children.push(node);
          }
        },
        remove() { detach(this); },
        replaceWith(node) {
          const parent = parents.get(this);
          detach(node);
          parent.children.splice(parent.children.indexOf(this), 1, node);
          parents.set(node, parent);
          parents.delete(this);
        },
      });
    },
  };
  for (const [query, zoom, live] of [["text=small", "0.8"], ["thumbs=0", undefined], ["", undefined], ["", "1.5", true]]) {
    const frame = document.createElementNS("", "div");
    const script = document.createElementNS("", "div");
    const library = Object.assign(document.createElementNS("", "textarea"), {
      selectionStart: 0, selectionEnd: 0, selectionDirection: "none",
      setSelectionRange(start, end, direction) {
        this.selectionStart = start;
        this.selectionEnd = end;
        this.selectionDirection = direction;
      },
    });
    let viewport = "1280x800", resize;
    const cleanup = [], slots = new Map();
    const preferences = live ? createViewPreferences() : undefined;
    shellRegion.mount({
      document, frame, slots, params: new URLSearchParams(query), savedProject: receipt(savedDocument), viewPreferences: preferences,
      viewport: () => viewport, defer: fn => cleanup.push(fn), onResize: fn => { resize = fn; },
    });
    slots.get("rowMount").append(script);
    slots.get("sidePanel").append(library);
    if (live) {
      const root = slots.get("rowMount"), panel = slots.get("sidePanel");
      library.focus();
      library.setSelectionRange(1, 4, "backward");
      preferences.set("size", 80);
      assert.equal(root.style.zoom, "0.8");
      assert.equal(root.hasAttribute("data-view-enlarged"), false);
      assert.equal(panel.style["--view-authoring-scale"], "0.8");
      preferences.set("size", 150);
      assert.equal(root.style.zoom, "1.5");
      assert.equal(root.hasAttribute("data-view-enlarged"), true);
      assert.equal(panel.style["--view-authoring-scale"], "1.5");
      assert.equal(slots.get("rowMount"), root);
      assert.equal(slots.get("sidePanel"), panel);
      assert.equal(document.activeElement, library);
      assert.deepEqual([library.selectionStart, library.selectionEnd, library.selectionDirection], [1, 4, "backward"]);
    }
    for (const variant of ["1280x800", "1024x768", "1280x800"]) {
      if (variant !== viewport) {
        const previous = slots.get("rowMount");
        viewport = variant;
        library.focus();
        library.setSelectionRange(1, 4, "backward");
        resize();
        assert.equal(document.activeElement, library);
        assert.deepEqual([library.selectionStart, library.selectionEnd, library.selectionDirection], [1, 4, "backward"]);
        assert.notEqual(slots.get("rowMount"), previous);
        assert.deepEqual(previous.children, []);
      }
      const body = slots.get("rowMount");
      assert.equal(body.attrs["data-df-variant"], viewport);
      assert.equal(body.style.zoom, zoom);
      assert.deepEqual(body.children, [script]);
      assert.deepEqual(slots.get("sidePanel").children, [library]);
      assert.deepEqual(descendants(frame).filter(node => node.style?.zoom !== undefined),
        zoom === undefined ? [] : [body]);
    }
    document.activeElement = null;
    for (const dispose of cleanup.reverse()) dispose();
    assert.deepEqual(frame.children, []);
    assert.equal(slots.size, 0);
  }
});
