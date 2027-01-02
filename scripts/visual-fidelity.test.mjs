import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  REPOSITORY_ROOT,
  blockingFailures,
  captureAppSide,
  compareRgba,
  compareStructure,
  designSideOf,
  checkMaskLimits,
  exceptionsFor,
  loadFidelityInputs,
  maskRectangles,
  stageDesign,
  validateSupplements,
  validateArchiveEntries,
  validateExceptions,
  validateRegionMap,
  validateReferences,
  validateSourceLock,
  validateStateBook,
  verifyReferences,
} from "./visual-fidelity.mjs";
import { compareCaptures } from "./visual-fidelity-capture.mjs";
import { collectStates, driftText, writeC0Sheet } from "./visual-fidelity-c0.mjs";
import { onlyOnOneSide, verdict } from "./visual-fidelity-revisions.mjs";

test("archive validation rejects traversal, absolute paths, links, and duplicates", () => {
  assert.throws(() => validateArchiveEntries(["../escape"], new Map()), /unsafe archive path/);
  assert.throws(() => validateArchiveEntries(["/escape"], new Map()), /unsafe archive path/);
  assert.throws(() => validateArchiveEntries(["safe", "safe"], new Map()), /duplicate archive member/);
  assert.throws(() => validateArchiveEntries(["safe"], new Map([["safe", "l"]])), /link archive member/);
  assert.doesNotThrow(() =>
    validateArchiveEntries(
      ["safe/file.html", "assets/image.png"],
      new Map([
        ["safe/file.html", "-"],
        ["assets/image.png", "-"],
      ]),
    ),
  );
});

test("source lock requires lowercase SHA-256 and positive byte counts", () => {
  const valid = {
    archive: { name: "source.zip", size: 10, sha256: "a".repeat(64) },
    members: { "source.html": { size: 4, sha256: "b".repeat(64) } },
  };
  assert.doesNotThrow(() => validateSourceLock(valid));
  assert.throws(() => validateSourceLock({ ...valid, archive: { ...valid.archive, sha256: "ABC" } }), /archive SHA-256/);
  assert.throws(() => validateSourceLock({ ...valid, members: { x: { size: 0, sha256: "b".repeat(64) } } }), /positive size/);
});

test("RGBA comparison reports exact geometry and bounded channel deltas", () => {
  const source = { width: 2, height: 1, data: Uint8Array.from([0, 10, 20, 255, 40, 50, 60, 255]) };
  const same = { width: 2, height: 1, data: Uint8Array.from(source.data) };
  const changed = { width: 2, height: 1, data: Uint8Array.from([0, 10, 20, 255, 50, 45, 60, 255]) };

  assert.deepEqual(compareRgba(source, same), {
    geometryMatch: true,
    width: 2,
    height: 1,
    pixels: 2,
    changedPixels: 0,
    changedPercent: 0,
    meanAbsoluteChannelDelta: 0,
    maxChannelDelta: 0,
    pixelIdentical: true,
  });
  assert.deepEqual(compareRgba(source, changed), {
    geometryMatch: true,
    width: 2,
    height: 1,
    pixels: 2,
    changedPixels: 1,
    changedPercent: 50,
    meanAbsoluteChannelDelta: 2.5,
    maxChannelDelta: 10,
    pixelIdentical: false,
  });
  assert.equal(compareRgba(source, { ...same, width: 1 }).geometryMatch, false);
});

test("a declared media rectangle is the only thing a mask hides", () => {
  const left = { width: 2, height: 1, data: Uint8Array.from([0, 0, 0, 255, 9, 9, 9, 255]) };
  const right = { width: 2, height: 1, data: Uint8Array.from([0, 0, 0, 255, 200, 9, 9, 255]) };
  assert.equal(compareRgba(left, right).changedPixels, 1);
  const rectangles = [{ x: 1, y: 0, width: 1, height: 1 }];
  assert.equal(compareRgba(maskRectangles(left, rectangles), maskRectangles(right, rectangles)).changedPixels, 0);
  assert.deepEqual([...left.data], [0, 0, 0, 255, 9, 9, 9, 255], "masking never changes the capture itself");
});

test("structure comparison names the element and property that differ", () => {
  const element = (color) => ({
    path: "div>span:0", tag: "span", role: "", text: "Sort rows",
    aria: { "aria-label": "Sort rows" }, box: { x: 0, y: 0, width: 60, height: 20 }, style: { color },
  });
  assert.equal(compareStructure([element("rgb(0, 0, 0)")], [element("rgb(0, 0, 0)")]).match, true);
  const result = compareStructure([element("rgb(0, 0, 0)")], [element("rgb(1, 0, 0)")]);
  assert.equal(result.match, false);
  assert.deepEqual(result.differences, [{ index: 0, path: "div>span:0", property: "style.color", design: "rgb(0, 0, 0)", app: "rgb(1, 0, 0)" }]);
  assert.equal(compareStructure([element("a")], [element("b")], { ignoreProperties: ["style.color"] }).match, true);
  assert.equal(compareStructure([element("a")], []).differences[0].property, "element count");
  // An accepted exception may name the element count (a design child the app draws as generated content);
  // the elements both sides have are still compared one by one.
  assert.equal(compareStructure([element("a"), element("a")], [element("a")], { ignoreProperties: ["element count"] }).match, true);
  assert.equal(compareStructure([element("a"), element("a")], [element("b")], { ignoreProperties: ["element count"] }).differences[0].property, "style.color");
});

// Synthetic fixtures: actual Z40 paths and masks require measured captures.
const optionRow = (path, tag, text = "", aria = {}) => ({ path, tag, text, aria, role: "", box: {}, style: {} });
const sampleOptions = () => {
  const root = optionRow("div", "div");
  const logger = optionRow("div>select:0", "select", "", { "aria-label": "Logged by" });
  const label = optionRow("div>select:1", "select", "", { "aria-label": "Label" });
  const sort = optionRow("div>select:2", "select", "", { "aria-label": "Sort" });
  const any = optionRow(logger.path + ">option:0", "option", "Any logger");
  const anyLabel = optionRow(label.path + ">option:0", "option", "Any label");
  const missing = [optionRow(logger.path + ">option:1", "option", "Sample logger"),
    optionRow(logger.path + ">option:2", "option", "Another logger"),
    optionRow(label.path + ">option:1", "option", "Sample label")];
  const following = optionRow(sort.path + ">option:0", "option", "Newest");
  const app = [root, logger, any, label, anyLabel, sort, following];
  const design = [root, logger, any, missing[0], missing[1], label, anyLabel, missing[2], sort, following];
  return { design, app, paths: missing.map(row => row.path), missing, logger, label, any, anyLabel, sort, following };
};

test("approved missing sample options preserve all later controls and original counts", () => {
  const { design, app, paths, missing, logger, label, any, anyLabel, sort, following } = sampleOptions();
  const allowed = { omitDesignOptions: paths };
  assert.equal(compareStructure(design, app).match, false);
  const result = compareStructure(design, app, allowed);
  assert.equal(result.match, true);
  assert.deepEqual(result.elements, { design: design.length, app: app.length });
  assert.equal(compareStructure(design, design).match, true);
  const changed = (row, patch) => app.map(item => item === row ? { ...row, ...patch } : item);
  for (const candidate of [
    changed(following, { text: "Wrong" }),
    changed(following, { path: "div>select:2>option:1" }),
    changed(following, { style: { color: "red" } }),
    changed(logger, { aria: { "aria-label": "Sort" } }),
    changed(label, { tag: "div" }),
    changed(any, { text: "Wrong" }),
    changed(anyLabel, { text: "Wrong" }),
    app.filter(row => row !== any),
    [...app.slice(0, 3), missing[0], ...app.slice(3)],
    [...app, optionRow("div>span:3", "span")],
    [...app, app[0]], design,
    [...app.slice(0, 5), following, sort],
  ]) assert.equal(compareStructure(design, candidate, allowed).match, false);
  for (const omitDesignOptions of [
    paths.slice(1), [...paths, paths[0]], [...paths, any.path],
    [...paths, following.path], [...paths, "div>select:0>option:9"], "not an array",
  ]) assert.equal(compareStructure(design, app, { omitDesignOptions }).match, false);
  const sortExtra = optionRow(sort.path + ">option:1", "option", "Oldest");
  assert.equal(compareStructure([...design, sortExtra], app, { omitDesignOptions: [...paths, sortExtra.path] }).match, false);
  const descendant = optionRow(missing[0].path + ">span:0", "span");
  assert.equal(compareStructure([...design, descendant], app, allowed).match, false);
  assert.equal(compareStructure(design.map(row => row === missing[0] ? { ...row, tag: "span" } : row), app, allowed).match, false);
  assert.equal(compareStructure(app, design, allowed).match, false);
  assert.equal(compareStructure(design, design.filter(row => !missing.slice(1).includes(row)),
    { omitDesignOptions: paths.slice(1) }).match, false, "a populated select is not Any-only even when all retained paths agree");
  assert.equal(compareStructure([...design, design[0]], app, allowed).match, false);
  assert.equal(compareStructure(design, app, { ...allowed, ignoreProperties: ["text"] }).match, false);
});

test("a sample option's text span is omitted only when listed with its option", () => {
  const { design, app, paths, missing } = sampleOptions();
  // As collected: the option has no own text; its span holds it.
  const spanned = rows => rows.flatMap(row => row.tag === "option" && row.path.endsWith(">option:0") || missing.includes(row) ?
    [{ ...row, text: "" }, optionRow(row.path + ">span:0", "span", row.text)] : [row]);
  const all = [...paths, ...paths.map(path => path + ">span:0")];
  assert.equal(compareStructure(spanned(design), spanned(app), { omitDesignOptions: all }).match, true);
  assert.equal(compareStructure(spanned(design), spanned(app), { omitDesignOptions: paths }).match, false);
  assert.equal(compareStructure(spanned(design), spanned(app), { omitDesignOptions: all.slice(1) }).match, false);
  assert.equal(compareStructure(spanned(design), app, { omitDesignOptions: all }).match, false);
});

test("approved missing sample options require exact filter region and viewport, unique concrete paths and no broad ignores", () => {
  const { paths } = sampleOptions();
  const region = "s03.dfz-z40-filters.default";
  const other = "s03.dfz-z40-header.default";
  const map = { regions: [{ id: region }, { id: other }] };
  const entry = { id: "sample", region, viewport: "1280x800", difference: "fixture", reason: "fixture",
    approval: { by: "Producer", link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1151#issuecomment-7721122959" },
    structure: { omitDesignOptions: paths } };
  const list = (...exceptions) => validateExceptions({ schemaVersion: 1, exceptions }, map);
  assert.deepEqual(exceptionsFor(list(entry), region, "1280x800").omitDesignOptions, paths);
  assert.equal(exceptionsFor(list(entry), region, "1024x768").omitDesignOptions, undefined);
  assert.equal(exceptionsFor(list(entry), other, "1280x800").omitDesignOptions, undefined);
  assert.throws(() => list({ ...entry, viewport: "999x999" }), /viewport/);
  for (const patch of [
    { viewport: undefined }, { region: other },
    ...[null, [], "x", [paths[0], paths[0]], ["div>select:0>option:0"], ["div>select:0>option:*"], [42]]
      .map(omitDesignOptions => ({ structure: { omitDesignOptions } })),
    { structure: { omitDesignOptions: paths, ignoreProperties: ["text"] } },
  ]) assert.throws(() => list({ ...entry, ...patch }), /omitDesignOptions/);
  assert.throws(() => list(entry, { ...entry, id: "duplicate" }), /omitDesignOptions/);
  assert.throws(() => list(entry, { ...entry, id: "ignore", viewport: undefined, structure: { ignoreProperties: ["text"] } }), /omitDesignOptions/);
});

test("approved missing sample options do not relax masked-pixel counts, channel bounds or outside pixels", () => {
  const { design, app, paths } = sampleOptions();
  const capture = (structure, values) => ({ base: { stable: true, structure,
    png: { width: 3, height: 1, data: Uint8Array.from(values.flatMap(value => [value, 0, 0, 255])) } } });
  const reference = capture(design, [0, 0, 0]);
  const rectangles = [{ x: 0, y: 0, width: 2, height: 1 }];
  const allowed = { omitDesignOptions: paths, rectangles,
    limits: [{ id: "synthetic", rectangles, changedPixels: 1, maxChannelDelta: 2 }] };
  assert.equal(compareCaptures(reference, capture(app, [2, 0, 0]), allowed).pass, true);
  for (const values of [[2, 1, 0], [3, 0, 0], [2, 0, 1]]) {
    assert.equal(compareCaptures(reference, capture(app, values), allowed).pass, false);
  }
  assert.equal(compareCaptures(reference, capture(app, [0, 0, 0])).pass, false);
  assert.equal(compareCaptures(reference, reference).pass, true);
  assert.equal(compareCaptures(reference, reference, allowed).pass, false);
});

test("an ignored property can be scoped to one element by its design path", () => {
  const element = (path, text) => ({ path, tag: "span", role: "", text, aria: {}, box: {}, style: {} });
  const design = [element("div>span:0", "52"), element("div>span:1", "Est.")];
  const app = [element("div>span:0", "50"), element("div>span:1", "None")];
  const scoped = compareStructure(design, app, { ignoreProperties: ["div>span:0 text"] });
  assert.deepEqual(scoped.differences, [{ index: 1, path: "div>span:1", property: "text", design: "Est.", app: "None" }]);
  assert.equal(compareStructure(design, app, { ignoreProperties: ["div>span:0 text", "div>span:1 text"] }).match, true);
  assert.equal(compareStructure(design, app, { ignoreProperties: ["div>span:2 text"] }).differenceCount, 2);
});

test("the committed references, region map and exception list are valid and every locked file matches its hash", async () => {
  const { references, regions } = await loadFidelityInputs();
  assert.ok(regions.regions.length > 0);
  const result = await verifyReferences(references);
  assert.deepEqual(result.problems, []);
  for (const id of ["s03-r36", "s03-r30", "s03-r29", "table-card", "clip-breaker", "table-card-r3", "clip-breaker-r2",
    "s17-r11", "tl610-wall-of-text-r2", "tl1258-import-r3", "inbound-137-r14", "tl153-prompter-r3",
    "tl124-presenter-takes-r5g", "tl1531-recording-status-r6-3"]) assert.ok(result.checked.includes(id), id);
  for (const id of ["tl2000-release-comments-r7", "rs248-pdf-sources-r3", "tl2048-ask-to-build-r1"]) {
    assert.ok(result.skipped.some((line) => line.startsWith(`${id}: metadata-only`)), id);
    assert.ok(!result.checked.includes(id), id);
  }
});

// #2225: section 2.1/2.2 of Conductor DESIGN-FIDELITY-PLAN, plus the
// subsequently approved revisions named on the issue. Old IDs encode their
// revisions; new entries also name the exact revision explicitly.
const approvedRegister = [
  ["s03-r36", 59], ["s03-r30", 642], ["s03-r29", 125],
  ["f19-compare-r3", 60], ["s15-r3", 61], ["s16-r6", 61],
  ["s16-youtube-r2", 61], ["s17-r11", 1194, "r11"], ["s18-r2", 61],
  ["table-card", 1041], ["research-r14", 75, null, "research-video-clips"],
  ["research-pages-r5", 61], ["s04-s05-prompter", 58],
  ["footage-jump-695", 695], ["inbound-123-r2", 123],
  ["research-producer-controls", 107, null, "research-video-clips"],
  ["clip-breaker", 1000], ["tl1104-shell-r2", 1104],
  ["tl1106-settings-r7", 1106], ["tl1107-extras-r4", 1107],
  ["tl610-wall-of-text-r2", 610, "r2"], ["rs248-pdf-sources-r3", 248, "r3", "research-video-clips"],
  ["tl1258-import-r3", 1258, "r3"], ["inbound-137-r14", 137, "r14"],
  ["tl2000-release-comments-r7", 2000, "r7"], ["tl153-prompter-r3", 153, "r3"],
  ["tl124-presenter-takes-r5g", 124, "r5G"], ["tl2048-ask-to-build-r1", 2048, "r1"],
  ["tl1531-recording-status-r6-3", 1531, "r6.3"],
  ["s03-r36-2476-library-placement-r2", 2476, "r2"],
];

function assertApprovedRegister(references) {
  for (const [id, issue, revision, repo = "script-to-timeline"] of approvedRegister) {
    const design = references.designs.find((item) => item.id === id);
    assert.ok(design, `missing approved design ${id}`);
    assert.equal(design.accepted.link.split("#")[0], `https://github.com/mbelinkie/vera-${repo}/issues/${issue}`, id);
    if (revision) assert.equal(design.revision, revision, `${id}: approved revision`);
  }
}

test("#2225 register includes all approved table rows and later revisions", async () => {
  const { references } = await loadFidelityInputs();
  assertApprovedRegister(references);
  const missing = globalThis.structuredClone(references);
  missing.designs = missing.designs.filter(({ id }) => id !== "s17-r11");
  assert.throws(() => assertApprovedRegister(missing), /missing approved design s17-r11/);
  const wrong = globalThis.structuredClone(references);
  wrong.designs.find(({ id }) => id === "tl1531-recording-status-r6-3").revision = "r6.2";
  assert.throws(() => assertApprovedRegister(wrong), /approved revision/);
});

test("#2225 preserves historical reference locks, including S17 r10 and inbound r2", async () => {
  const { references } = await loadFidelityInputs();
  // Snapshot the existing locks (not authority wording) at the phase-3 parent.
  // New approvals append references rather than rewriting the historical bytes.
  const ids = "s03-r36 s03-r30 s03-r29 tl1104-shell-r2 tl1104-shell-r3 tl1104-shell-r3-research-848 f19-compare-r3 s15-r3 s16-r6 s16-youtube-r2 s17-r10 s18-r2 table-card research-r14 research-pages-r5 s04-s05-prompter footage-jump-695 inbound-123-r2 research-producer-controls clip-breaker tl1107-extras-r4 tl1278-comment-types-r2 s01-s03-v3 clip-breaker-r2 table-card-r3 tl1106-settings-r7 s03-r36-1934-row-menu".split(" ");
  const digest = (input) => createHash("sha256").update(JSON.stringify(ids.map((id) => {
    const { source, entries, companions, supplements } = input.designs.find((design) => design.id === id);
    return { id, source, entries, companions, supplements };
  }))).digest("hex");
  const historic = "2b60e7ef8a4cf0019009d5a9d55affe61e9c4e4d611724be09a40adbd215bc61";
  assert.equal(digest(references), historic);
  const changed = globalThis.structuredClone(references);
  changed.designs.find(({ id }) => id === "s17-r10").source.sha256 = "0".repeat(64);
  assert.notEqual(digest(changed), historic);
});

test("#2225 metadata-only references cannot pretend to be renderable", async () => {
  const { references } = await loadFidelityInputs();
  const id = "tl2048-ask-to-build-r1";
  const metadata = references.designs.find((design) => design.id === id);
  assert.equal(metadata.source.kind, "metadata-only");
  for (const [change, message] of [
    [{ revision: undefined }, /exact approved revision/],
    [{ accepted: { ...metadata.accepted, link: "https://github.com/mbelinkie/vera-script-to-timeline" } }, /exact VERA issue link/],
    [{ source: { ...metadata.source, path: "private.zip" } }, /metadata-only source/],
    [{ source: { ...metadata.source, members: {} } }, /metadata-only source/],
    [{ entries: {} }, /cannot have entries/],
    [{ companions: {} }, /cannot have companions/],
    [{ supplements: {} }, /cannot have supplements/],
    [{ viewports: ["1280x800"] }, /cannot have viewports/],
    [{ role: "core" }, /cannot carry design authority/],
  ]) {
    const bad = globalThis.structuredClone(references);
    Object.assign(bad.designs.find((design) => design.id === id), change);
    assert.throws(() => validateReferences(bad), message);
  }
  const carried = globalThis.structuredClone(references);
  carried.designs.find((design) => design.id === "s03-r36").carries.push(id);
  assert.throws(() => validateReferences(carried), /cannot carry metadata-only/);
  const forged = globalThis.structuredClone(references);
  forged.designs.find((design) => design.id === id).entries = { default: "fake.html" };
  assert.throws(() => validateRegionMap({ schemaVersion: 1, regions: [region({
    authority: id, reference: { design: id, entry: "default" },
  })] }, forged), /metadata-only design is not a renderable/);
  assert.throws(() => validateStateBook({ schemaVersion: 1, states: [bookState({
    design: id, governing: id,
  })] }, forged), /metadata-only design is not renderable/);
  await assert.rejects(stageDesign(metadata, { stagingRoot: "/unused" }), /only committed designs can be rendered/);
});

// #1830: retain the historical 1280 references separately from the approved
// two-size revisions. Only the primary app frame, never the review copy, counts.
test("approved #1108 revisions register every state and preserve legacy overviews", async () => {
  const { references, states: book, regions } = await loadFidelityInputs();
  const viewports = ["1280x800", "1024x768"];
  const families = [
    {
      legacy: "clip-breaker", revision: "r2", folder: "clipbreaker-1024-r2",
      entry: "TL1108 Clip Breaker 1024 r2.dc.html",
      hash: "f24d6acbd03e182d19889f994df98a0fee4e81896b63756e46964ebce6ebe496",
      frame: '[data-cb-frame="main"] [data-cb-app="1"]',
      screens: { main: "main", "play-long-script": "play-long", "play-short-script": "play-short",
        "play-empty-script": "play-empty", "timeline-ready": "timeline-ready" },
    },
    {
      legacy: "table-card", revision: "r3", folder: "table-1024-r3",
      entry: "TL1108 Table 1024 r3.dc.html",
      hash: "1c7ef51fd57605f18a775e29d072c82acf1ec8e9829c57ab8bd3656ec4db7f89",
      frame: '[data-tl1108-frame="main"] [data-tl1108-app="1"] > div',
      screens: { main: "main", paste: "paste", saved: "saved", edit: "edit", groups: "groups",
        refuse: "refuse", expanded: "expanded", pick: "pick", unticked: "unticked" },
    },
  ];
  for (const family of families) {
    const { legacy, revision, folder, entry, hash, frame, screens } = family;
    const id = legacy + "-" + revision;
    const design = references.designs.find((d) => d.id === id);
    assert.ok(design, id + " is registered");
    assert.equal(design.role, "feature");
    assert.deepEqual(design.carries, []);
    assert.deepEqual(design.viewports, viewports);
    assert.equal(design.accepted.by, "Producer");
    assert.equal(design.accepted.on, "2026-12-09");
    assert.equal(design.accepted.link, "https://github.com/mbelinkie/vera-script-to-timeline/issues/1108");
    assert.deepEqual(design.entries, { default: entry });
    assert.equal(design.source.kind, "repo-files");
    assert.equal(design.source.root, "docs/prototypes/issue-1108/" + folder + "/export");
    assert.equal(design.source.files[entry].sha256, hash);
    const source = await readFile(path.join(REPOSITORY_ROOT, design.source.root, "../SOURCE.md"), "utf8");
    const approved = Object.fromEntries([...source.matchAll(/^([a-f0-9]{64}) {2}(.+)$/gm)].map((m) => [m[2], m[1]]));
    assert.ok(Object.keys(approved).length > 10);
    assert.deepEqual(Object.fromEntries(Object.entries(design.source.files).map(([name, lock]) => [name, lock.sha256])), approved);
    const oldDesign = references.designs.find((d) => d.id === legacy);
    assert.deepEqual(oldDesign.viewports, ["1280x800"]);
    assert.deepEqual(book.states.filter((s) => s.design === id).map((s) => s.id).sort(),
      Object.keys(screens).map((name) => legacy + "." + revision + "." + name).sort());
    for (const [name, screen] of Object.entries(screens)) {
      const oldId = legacy + "." + name;
      const old = book.states.find((s) => s.id === oldId);
      assert.equal(old.design, legacy);
      assert.equal(old.governing, legacy);
      assert.equal(old.frame, null);
      assert.deepEqual(old.viewports, ["1280x800"]);
      const oldOverview = regions.regions.find((r) => r.id === oldId);
      assert.equal(oldOverview.kind, "overview");
      assert.equal(oldOverview.status, "pending");
      assert.equal(oldOverview.app, null);
      assert.deepEqual(oldOverview.viewports, ["1280x800"]);
      const stateId = legacy + "." + revision + "." + name;
      const state = book.states.find((s) => s.id === stateId);
      assert.equal(state.entry, "default");
      assert.equal(state.governing, id);
      assert.equal(state.frame, frame);
      assert.equal(state.query, "?screen=" + screen + "&viewport=1024");
      assert.deepEqual(state.viewports, viewports);
      assert.deepEqual(state.viewportSetup, {
        "1280x800": [{ action: "click", target: { role: "button", name: "1280 × 800" } }],
      });
      assert.deepEqual(state.setup, []);
      const overview = regions.regions.find((r) => r.id === stateId);
      assert.equal(overview.kind, "overview");
      assert.equal(overview.status, "pending");
      assert.equal(overview.authority, id);
      assert.equal(overview.state, stateId);
      assert.deepEqual(overview.reference, { design: id, entry: "default" });
      assert.deepEqual(overview.viewports, viewports);
      assert.equal(overview.design.selector, null);
      if (legacy === "table-card") assert.deepEqual(overview.app, { state: "next-project", selector: null });
      else assert.equal(overview.app, null);
      const map = (change) => ({ schemaVersion: 1, regions: [{ ...overview, ...change }] });
      assert.throws(() => validateRegionMap(map({ authority: "s03-r36" }), references, book), /scope of authority/);
      assert.throws(() => validateRegionMap(map({ state: oldId }), references, book), /renders/);
      assert.throws(() => validateRegionMap(map({ status: "locked" }), references, book), /never be locked/);
    }
  }
});

test("page-Y alignment is opt-in and requires paired selectors", async () => {
  const inputs = await loadFidelityInputs();
  const optedIn = inputs.regions.regions.filter((region) => region.alignPageY === true).map((region) => region.id).sort();
  assert.deepEqual(optedIn, ["s03.dfz-z31-k1.default", "s03.dfz-z31-k2.default",
    "s03.dfz-z33-graphic.default", "s03.dfz-z33-graphic.role-viewer", "s03.dfz-z35-return.default",
    // #2476: design and app Z41 footer origins differ in fractional page Y (E6).
    "s03.dfz-z41-footer-used-multiple.default", "s03.dfz-z41-footer-used-single.default",
    "s17.dfz-z70-floating-base.trim-play", "s17.dfz-z70-floating-base.trim-secondary",
    // S17's review page draws its frame at a fractional height (#1176); the comparison is still exact.
    ...inputs.regions.regions.filter(region => region.id.startsWith("table-card.dfz-z73.")).map(region => region.id),
    ...inputs.regions.regions.filter(region => /^s17\.dfz-z72-(?:fields|lookup-unavailable)(?:\.|$)/u.test(region.id)).map(region => region.id),
    "s17.dfz-z72-template-missing",
    // S18's review page draws its frame at a fractional height too (#1178).
    ...inputs.regions.regions.filter(region => region.id.startsWith("s18.dfz-z74-")).map(region => region.id),
    ...inputs.regions.regions.filter(region => /^s17\.dfz-z71-music-body\.(?:measured-shortfall|range-to-end)(?:\.|$)/u.test(region.id)).map(region => region.id),
    // S04's review page draws its frame at a fractional height too (#1181).
    ...inputs.regions.regions.filter(region => region.id.startsWith("s04.dfz-z77.")).map(region => region.id),
    // F19's review page centres its dialog on a different fraction of a pixel (#1180).
    ...inputs.regions.regions.filter(region => region.id.startsWith("f19.z36-")).map(region => region.id)].sort());
  const invalid = JSON.parse(JSON.stringify(inputs.regions));
  invalid.regions.find((region) => region.id === optedIn[0]).app.selector = undefined;
  assert.throws(() => validateRegionMap(invalid, inputs.references, inputs.states), /alignPageY needs design and app selectors/);
  const invalidValue = JSON.parse(JSON.stringify(inputs.regions));
  invalidValue.regions.find((region) => region.id === optedIn[0]).alignPageY = "true";
  assert.throws(() => validateRegionMap(invalidValue, inputs.references, inputs.states), /alignPageY must be a boolean/);
});

test("the hash check fails on a tampered design file", async (t) => {
  const { references } = await loadFidelityInputs();
  const root = await mkdtemp(path.join(os.tmpdir(), "vera-fidelity-tamper-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const table = references.designs.find((design) => design.id === "table-card");
  const copy = (relative) => readFile(path.join(REPOSITORY_ROOT, relative)).then(async (bytes) => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), bytes);
    return bytes;
  });
  for (const entry of Object.values(references.runtime)) await copy(entry.path);
  await copy(references.font.path);
  for (const name of Object.keys(table.source.files)) await copy(path.join(table.source.root, name));
  const only = { ...references, designs: [table] };

  assert.deepEqual((await verifyReferences(only, { root })).problems, []);

  const main = path.join(root, table.source.root, "Main.dc.html");
  const bytes = await readFile(main);
  bytes[bytes.length - 2] ^= 1;
  await writeFile(main, bytes);
  const tampered = await verifyReferences(only, { root });
  assert.equal(tampered.pass, false);
  assert.match(tampered.problems.join("\n"), /table-card Main\.dc\.html: SHA-256 drift/);

  await rm(main);
  assert.match((await verifyReferences(only, { root })).problems.join("\n"), /table-card Main\.dc\.html: missing/);
});

test("r36 stages its comment discussion supplement where its dc-import resolves it, hash-checked (#1165)", async (t) => {
  const { references } = await loadFidelityInputs();
  const r36 = references.designs.find((design) => design.id === "s03-r36");
  const supplement = r36.supplements;
  assert.equal(supplement.kind, "repo-files");
  assert.equal(supplement.root, "docs/prototypes/issue-59/r36/supplement");
  const file = supplement.files["S03 Comment Discussion r32.dc.html"];
  assert.equal(file.sha256, "d1c0ccc1faa8da805ecae3ef331cbb34e88d5b61d34c0faf3896468ed31ed45c");
  assert.equal(file.stageAs, "issue-59-r36-handoff/source/S03 Comment Discussion r32.dc.html");
  // The design file that imports it is still the locked zip member.
  assert.ok(Object.hasOwn(r36.source.members, "issue-59-r36-handoff/source/S03 Integrated Authoring r36.dc.html"));

  const stagingRoot = await mkdtemp(path.join(os.tmpdir(), "vera-fidelity-stage-"));
  t.after(() => rm(stagingRoot, { recursive: true, force: true }));
  const staged = await stageDesign(r36, { stagingRoot });
  const bytes = await readFile(path.join(staged, file.stageAs));
  const committed = await readFile(path.join(REPOSITORY_ROOT, supplement.root, "S03 Comment Discussion r32.dc.html"));
  assert.ok(bytes.equals(committed));

  // A tampered supplement is refused while staging.
  const root = await mkdtemp(path.join(os.tmpdir(), "vera-fidelity-supp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, path.dirname(r36.source.path)), { recursive: true });
  await writeFile(path.join(root, r36.source.path), await readFile(path.join(REPOSITORY_ROOT, r36.source.path)));
  await mkdir(path.join(root, supplement.root), { recursive: true });
  const tampered = new Uint8Array(committed);
  tampered[tampered.length - 2] ^= 1;
  await writeFile(path.join(root, supplement.root, "S03 Comment Discussion r32.dc.html"), tampered);
  await assert.rejects(stageDesign(r36, { root, stagingRoot: path.join(stagingRoot, "t") }), /SHA-256 drift while staging/);
  const verified = await verifyReferences({ ...references, designs: [{ ...r36, carries: [] }] }, { root });
  assert.match(verified.problems.join("\n"), /s03-r36 supplement S03 Comment Discussion r32\.dc\.html: SHA-256 drift/);
});

test("a supplement may not stage over a locked member or outside the design", () => {
  const references = JSON.parse(JSON.stringify(fixtureReferences()));
  references.designs[1].source = { kind: "repo-zip", path: "z.zip", size: 1, sha256: "c".repeat(64), members: { "a.dc.html": { size: 1, sha256: "a".repeat(64) } } };
  const base = { kind: "repo-files", root: "s", files: { "b.dc.html": { size: 1, sha256: "b".repeat(64), stageAs: "b.dc.html" } } };
  references.designs[1].supplements = base;
  assert.doesNotThrow(() => validateSupplements(references.designs[1]));
  references.designs[1].supplements = { ...base, files: { "b.dc.html": { ...base.files["b.dc.html"], stageAs: "a.dc.html" } } };
  assert.throws(() => validateSupplements(references.designs[1]), /already a locked file/);
  references.designs[1].supplements = { ...base, files: { "b.dc.html": { ...base.files["b.dc.html"], stageAs: "../b.dc.html" } } };
  assert.throws(() => validateSupplements(references.designs[1]), /unsafe/);
});

function fixtureReferences() {
  const accepted = { by: "Producer", on: "2026-12-04", link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1" };
  const source = { kind: "repo-files", root: "x", files: { "a.dc.html": { size: 1, sha256: "a".repeat(64) } } };
  return {
    designs: [
      { id: "s03-r29", role: "core", carries: [], accepted, source, entries: { default: "a.dc.html" } },
      { id: "s03-r36", role: "core", carries: ["s03-r29"], accepted, source, entries: { default: "a.dc.html" } },
      { id: "table-card", role: "feature", carries: [], accepted, source, entries: { Main: "a.dc.html" }, viewports: ["1280x800"] },
    ],
  };
}

function region(overrides) {
  return {
    id: "s03.row", kind: "region", status: "pending", authority: "s03-r29",
    reference: { design: "s03-r36", entry: "default" },
    viewports: ["1280x800", "1024x768"], design: { selector: "[data-row]" }, app: { state: "new-project" },
    ...overrides,
  };
}

test("scope of authority: a region is measured only against the design that owns or carries it", () => {
  const references = fixtureReferences();
  const map = (regions) => ({ schemaVersion: 1, regions });
  assert.doesNotThrow(() => validateRegionMap(map([region({})]), references), "r36 carries r29 unchanged");
  assert.throws(
    () => validateRegionMap(map([region({ reference: { design: "table-card", entry: "Main" }, viewports: ["1280x800"] })]), references),
    /scope of authority: table-card does not own or carry s03-r29/,
    "a feature design never measures an S03 region",
  );
  assert.throws(
    () => validateRegionMap(map([region({ authority: "table-card" })]), references),
    /scope of authority: s03-r36 does not own or carry table-card/,
    "S03 never measures a feature design's own region",
  );
  assert.doesNotThrow(() => validateRegionMap(map([region({
    id: "table-card.card", authority: "table-card", reference: { design: "table-card", entry: "Main" }, viewports: ["1280x800"],
  })]), references));
  assert.throws(
    () => validateRegionMap(map([region({ authority: "table-card", reference: { design: "table-card", entry: "Main" } })]), references),
    /table-card was not designed at 1024x768/,
  );
  assert.throws(
    () => validateRegionMap(map([region({ kind: "overview", status: "locked", authority: "s03-r36" })]), references),
    /never be locked/,
  );
  assert.throws(() => validateRegionMap(map([region({ status: "locked", viewports: ["1280x800"] })]), references), /every viewport/);
  assert.throws(() => validateRegionMap(map([region({ status: "locked", app: null })]), references), /must have an app side/);
});

test("every exception needs the Producer's recorded approval, linked", () => {
  const map = { regions: [{ id: "s03.row" }] };
  const exception = {
    id: "x1", region: "s03.row", difference: "Footage thumbnail picture", reason: "Real media (plan F6)",
    approval: { by: "Producer", link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1109#issuecomment-1" },
    pixels: { rectangles: [{ x: 1, y: 2, width: 3, height: 4 }] },
  };
  assert.doesNotThrow(() => validateExceptions({ schemaVersion: 1, exceptions: [exception] }, map));
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, approval: { by: "Producer" } }] }, map), /link to the Producer's comment/);
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, approval: { by: "Codex", link: exception.approval.link } }] }, map), /Producer's approval/);
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, region: "nope" }] }, map), /unknown region/);
  assert.doesNotThrow(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, viewport: "1024x768" }] }, map));
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, viewport: "1280x80" }] }, map),
    /exception x1 \(region s03\.row\): viewport "1280x80" is not an allowed size \(1280x800, 1024x768\)/);
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, viewport: "" }] }, map), /not an allowed size/);
  for (const viewport of [["1280x800"], ["1024x768"], null, 1280, {}, true]) {
    assert.throws(
      () => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, viewport }] }, map),
      /exception x1 \(region s03\.row\): viewport .* is not an allowed size \(1280x800, 1024x768\)/u,
      `reject non-string viewport ${JSON.stringify(viewport)}`,
    );
  }
  for (const viewport of ["1280x800", "1024x768"]) {
    const list = validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, viewport }] }, map);
    const other = viewport === "1280x800" ? "1024x768" : "1280x800";
    assert.deepEqual(exceptionsFor(list, "s03.row", viewport).ids, ["x1"]);
    assert.deepEqual(exceptionsFor(list, "s03.row", viewport).rectangles, exception.pixels.rectangles);
    assert.deepEqual(exceptionsFor(list, "s03.row", other).ids, []);
    assert.deepEqual(exceptionsFor(list, "s03.row", other).rectangles, []);
  }
  const allSizes = validateExceptions({ schemaVersion: 1, exceptions: [exception] }, map);
  for (const viewport of ["1280x800", "1024x768"]) {
    assert.deepEqual(exceptionsFor(allSizes, "s03.row", viewport).ids, ["x1"]);
    assert.deepEqual(exceptionsFor(allSizes, "s03.row", viewport).rectangles, exception.pixels.rectangles);
  }
  assert.deepEqual(exceptionsFor({ exceptions: [exception] }, "s03.row", "1280x800"),
    { rectangles: [{ x: 1, y: 2, width: 3, height: 4 }], ignoreProperties: [], sizes: [], ids: ["x1"], limits: [] });
  const limited = { ...exception, pixels: { ...exception.pixels, limit: { changedPixels: 21, maxChannelDelta: 9 } } };
  assert.doesNotThrow(() => validateExceptions({ schemaVersion: 1, exceptions: [limited] }, map));
  assert.deepEqual(exceptionsFor({ exceptions: [limited] }, "s03.row", "1280x800").limits,
    [{ id: "x1", rectangles: [{ x: 1, y: 2, width: 3, height: 4 }], changedPixels: 21, maxChannelDelta: 9 }]);
  for (const limit of [{ changedPixels: 21 }, { changedPixels: -1, maxChannelDelta: 9 }, { changedPixels: 21, maxChannelDelta: 256 }, { changedPixels: 2.5, maxChannelDelta: 9 }]) {
    assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, pixels: { ...exception.pixels, limit } }] }, map), /pixel limit/);
  }
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, pixels: { rectangles: [], limit: { changedPixels: 1, maxChannelDelta: 1 } } }] }, map), /needs rectangles/);
});

test("a masked difference with an accepted limit is still measured inside its rectangles", () => {
  // 3x1: pixel 0 same, pixel 1 off by 9, pixel 2 off by 10 (outside the first mask).
  const left = { width: 3, height: 1, data: Uint8Array.from([0, 0, 0, 255, 50, 50, 50, 255, 50, 50, 50, 255]) };
  const right = { width: 3, height: 1, data: Uint8Array.from([0, 0, 0, 255, 59, 50, 50, 255, 50, 40, 50, 255]) };
  const corner = { id: "c", rectangles: [{ x: 0, y: 0, width: 2, height: 1 }, { x: 1, y: 0, width: 1, height: 1 }], changedPixels: 1, maxChannelDelta: 9 };
  assert.deepEqual(checkMaskLimits(left, right, [corner]), [{ id: "c", changedPixels: 1, maxChannelDelta: 9,
    limit: { changedPixels: 1, maxChannelDelta: 9 }, pass: true }], "overlapping rectangles count a pixel once");
  assert.equal(checkMaskLimits(left, right, [{ ...corner, changedPixels: 0 }])[0].pass, false, "one pixel too many fails");
  assert.equal(checkMaskLimits(left, right, [{ ...corner, maxChannelDelta: 8 }])[0].pass, false, "one level too far fails");
  assert.equal(checkMaskLimits(left, right, [{ ...corner, rectangles: [{ x: 0, y: 0, width: 3, height: 1 }] }])[0].pass, false);
  assert.deepEqual(checkMaskLimits(left, { ...right, width: 2 }, [corner]), [], "a size difference is reported elsewhere");
});

test("an approved exact size lets a size difference compare; any other size still fails (#1449)", () => {
  const map = { regions: [{ id: "card" }] };
  const size = { design: { width: 300, height: 120 }, app: { width: 300, height: 135 } };
  const exception = {
    id: "meta-line", region: "card", viewport: "1280x800", difference: "15 px meta line", reason: "Producer-approved E2",
    approval: { by: "Producer", link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1449#issuecomment-1" },
    size,
  };
  const list = { schemaVersion: 1, exceptions: [exception] };
  assert.doesNotThrow(() => validateExceptions(list, map));
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, viewport: undefined }] }, map), /size needs a viewport/);
  assert.throws(() => validateExceptions({ schemaVersion: 1, exceptions: [{ ...exception, size: { ...size, app: { width: 300, height: 13.5 } } }] }, map),
    /exact whole-pixel sizes/);
  const allowed = exceptionsFor(list, "card", "1280x800");
  assert.deepEqual(allowed.sizes, [size]);
  assert.deepEqual(exceptionsFor(list, "card", "1024x768").sizes, [], "a size applies only at its viewport");

  const flat = (width, height) => ({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
  const design = flat(300, 120);
  const strip = { x: 0, y: 120, width: 300, height: 15 };

  // Exact sizes and a masked strip: everything else matches, so it can lock.
  const accepted = compareRgba(design, flat(300, 135), { sizes: allowed.sizes, rectangles: [strip] });
  assert.equal(accepted.geometryMatch, true);
  assert.deepEqual(accepted.acceptedSize, size);
  assert.equal(accepted.pixelIdentical, true);

  // Exact sizes, strip not masked: every strip pixel counts as a difference.
  const unmasked = compareRgba(design, flat(300, 135), { sizes: allowed.sizes });
  assert.equal(unmasked.changedPixels, 300 * 15);
  assert.equal(unmasked.pixelIdentical, false);

  // The overlap is still compared exactly.
  const changedApp = flat(300, 135);
  changedApp.data[0] = 254;
  assert.equal(compareRgba(design, changedApp, { sizes: allowed.sizes, rectangles: [strip] }).changedPixels, 1);

  // Any other size fails as "sizes differ", even with the exception.
  const wrong = compareRgba(design, flat(300, 136), { sizes: allowed.sizes, rectangles: [strip] });
  assert.equal(wrong.geometryMatch, false);
  assert.equal(wrong.pixelIdentical, false);
  // Sides swapped do not match either: the design side is the first image.
  assert.equal(compareRgba(flat(300, 135), design, { sizes: allowed.sizes, rectangles: [strip] }).geometryMatch, false);

  // Narrower and taller: both one-sided strips need masks; the corner neither side has is skipped.
  const corner = { design: { width: 300, height: 120 }, app: { width: 285, height: 135 } };
  const strips = [{ x: 285, y: 0, width: 15, height: 120 }, { x: 0, y: 120, width: 285, height: 15 }];
  assert.equal(compareRgba(design, flat(285, 135), { sizes: [corner], rectangles: strips }).pixelIdentical, true);
  assert.equal(compareRgba(design, flat(285, 135), { sizes: [corner], rectangles: strips.slice(1) }).changedPixels, 15 * 120);

  // A pixel limit on an approved size stays measured: the overlap exactly, a one-sided pixel at 255.
  const limit = { id: "l", rectangles: [{ x: 0, y: 119, width: 1, height: 2 }], changedPixels: 1, maxChannelDelta: 9 };
  const tinted = flat(300, 135);
  tinted.data[119 * 300 * 4] = 246;
  assert.deepEqual(checkMaskLimits(design, tinted, [limit], { acceptedSize: size }).map((r) => [r.changedPixels, r.maxChannelDelta, r.pass]),
    [[2, 255, false]], "the limit is not skipped because the sizes differ");
  assert.equal(checkMaskLimits(design, tinted, [{ ...limit, rectangles: [{ x: 0, y: 119, width: 1, height: 1 }] }], { acceptedSize: size })[0].pass, true);
  assert.deepEqual(checkMaskLimits(design, tinted, [limit]), [], "no accepted size: reported as a size difference, as before");

  // No size exception: a size difference fails exactly as before.
  assert.deepEqual(compareRgba(design, flat(300, 135), { rectangles: [strip] }), compareRgba(design, flat(300, 135)));
  assert.deepEqual(compareRgba(design, flat(300, 135)), {
    geometryMatch: false,
    source: { width: 300, height: 120 },
    candidate: { width: 300, height: 135 },
    pixelIdentical: false,
  });
});

test("only locked regions and an unrepeatable design block a merge", () => {
  const result = (overrides) => ({ region: "r", viewport: "1280x800", status: "pending", selfCheck: { pass: true }, app: { pass: false }, ...overrides });
  assert.deepEqual(blockingFailures([result({})]), [], "a pending region only reports");
  assert.equal(blockingFailures([result({ status: "locked" })]).length, 1);
  assert.equal(blockingFailures([result({ status: "locked", app: { pass: true } })]).length, 0);
  assert.equal(blockingFailures([result({ selfCheck: { pass: false, summary: "3 px changed" } })]).length, 1);
});

test("an app side that cannot be captured is reported: a pending region only reports, a locked one fails", async () => {
  const appResult = await captureAppSide(async () => {
    throw new Error("locator.waitFor: Timeout 30000ms exceeded.\nwaiting for locator('#script-rows')");
  });
  assert.deepEqual(appResult, {
    measured: false, pass: false, captureFailed: true,
    reason: "app side could not be captured: locator.waitFor: Timeout 30000ms exceeded.",
  });
  const result = (status) => ({ region: "s03.row", viewport: "1280x800", status, selfCheck: { pass: true }, app: appResult });
  assert.deepEqual(blockingFailures([result("pending")]), []);
  assert.deepEqual(blockingFailures([result("locked")]),
    ["s03.row at 1280x800: locked region: app side could not be captured: locator.waitFor: Timeout 30000ms exceeded."]);
  assert.deepEqual(await captureAppSide(async () => ({ measured: true, pass: true })), { measured: true, pass: true });
});

function bookState(overrides) {
  return {
    id: "s03.history", design: "s03-r36", entry: "default", governing: "s03-r36", frame: "[data-frame]",
    screen: "S03 authoring", name: "History open", viewports: ["1280x800", "1024x768"],
    viewportSetup: { "1024x768": [{ action: "click", role: "button", name: "1024 × 768" }] },
    setup: [{ action: "click", selector: "[data-history]" }],
    ...overrides,
  };
}

test("state book: every state names an accepted design, an entry, the design that governs it, and reachable sizes", () => {
  const references = fixtureReferences();
  const book = (states) => ({ schemaVersion: 1, states });
  assert.doesNotThrow(() => validateStateBook(book([bookState({})]), references));
  assert.doesNotThrow(() => validateStateBook(book([bookState({ governing: "s03-r29" })]), references), "r36 carries r29");
  assert.throws(() => validateStateBook(book([bookState({}), bookState({})]), references), /duplicate state id/);
  assert.throws(() => validateStateBook(book([bookState({ entry: "nope" })]), references), /no renderable entry nope/);
  assert.throws(() => validateStateBook(book([bookState({ governing: "table-card" })]), references), /scope of authority/);
  assert.throws(() => validateStateBook(book([bookState({ design: "table-card", entry: "Main", governing: "table-card" })]), references),
    /table-card was not designed at 1024x768/);
  assert.throws(() => validateStateBook(book([bookState({ query: "?a=<script>" })]), references), /URL options/);
  assert.throws(() => validateStateBook(book([bookState({ name: "" })]), references), /plain name/);
  assert.doesNotThrow(() => validateStateBook(book([bookState({ setup: [{ action: "select", value: "a", target: { selector: "select" } }] })]), references));
  assert.throws(() => validateStateBook(book([bookState({ setup: [{ action: "select", target: { selector: "select" } }] })]), references), /select needs the option value/);
  const text = { action: "select-text", target: { selector: "[data-prose]" }, start: 7, end: 18 };
  for (const setup of [text, { ...text, end: "end" }, { ...text, end: 2, endTarget: { selector: "[data-prose]", nth: 1 } }]) {
    assert.doesNotThrow(() => validateStateBook(book([bookState({ setup: [setup] })]), references));
  }
  for (const setup of [{ ...text, start: -1 }, { ...text, end: 1.5 }, { ...text, end: 7 }, { ...text, target: undefined },
    { ...text, endTarget: {} }]) {
    assert.throws(() => validateStateBook(book([bookState({ setup: [setup] })]), references));
  }
  assert.throws(() => validateStateBook(book([bookState({ window: { width: 1.5, height: 2 } })]), references), /whole width/);
  assert.throws(() => validateStateBook(book([bookState({ setup: [{ action: "drag" }] })]), references));
});

test("native reveal is opt-in region setup for the exact whole crop, not a state or route action", () => {
  const references = fixtureReferences();
  const reveal = selector => ({ action: "reveal", target: { selector } });
  const design = { selector: "[data-row]", setup: [reveal("[data-row]")] };
  const app = { state: "next-project", selector: "#row", setup: [reveal("#row")] };
  const validate = overrides => validateRegionMap({ schemaVersion: 1, regions: [region({ design, app, ...overrides })] }, references);
  assert.doesNotThrow(() => validate({}));
  assert.doesNotThrow(() => validate({ app: { ...app, setup: [{ ...reveal("#row"), center: true }] } }));
  assert.throws(() => validate({ app: { ...app, setup: [{ ...reveal("#row"), center: "yes" }] } }), /reveal center/);
  assert.throws(() => validate({ design: { ...design, setup: [reveal("[data-row] button")] } }), /reveal needs the exact region selector/);
  assert.throws(() => validate({ app: { ...app, setup: [reveal("#other")] } }), /reveal needs the exact region selector/);
  assert.throws(() => validate({ design: { ...design, setup: [{ action: "reveal" }] } }), /reveal needs the exact region selector/);
  assert.throws(() => validate({ app: { ...app, setup: [{ action: "reveal", target: { selector: "#row", nth: 1 } }] } }), /reveal needs the exact region selector/);
  assert.throws(() => validate({ design: { ...design, setup: [{ ...reveal("[data-row]"), app: { selector: "#other" } }] } }), /reveal needs the exact region selector/);
  assert.throws(() => validate({ app: { ...app, setup: [{ ...reveal("#row"), viewport: "other" }] } }), /unknown viewport/);
  assert.throws(() => validate({ routes: [{ name: "reveal", steps: [reveal("#row")] }] }), /unknown action reveal/);
  assert.throws(() => validateStateBook({ schemaVersion: 1, states: [bookState({ setup: [reveal("[data-row]")] })] }, references), /unknown action reveal/);
});

test("a region in a state takes its design, window and setup from that state", () => {
  const references = fixtureReferences();
  const book = { schemaVersion: 1, states: [bookState({ viewports: ["1280x800"] }), bookState({ id: "s03.default", setup: [] })] };
  const map = (regions) => ({ schemaVersion: 1, regions });
  assert.doesNotThrow(() => validateRegionMap(map([region({ state: "s03.default" })]), references, book));
  assert.throws(() => validateRegionMap(map([region({ state: "s03.nope" })]), references, book), /unknown state s03.nope/);
  assert.throws(() => validateRegionMap(map([region({ state: "s03.history" })]), references, book), /not reached at 1024x768/);
  assert.throws(() => validateRegionMap(map([region({ state: "s03.default", reference: { design: "s03-r29", entry: "default" } })]), references, book),
    /renders s03-r36\/default/);
  assert.throws(() => validateRegionMap(map([region({ state: "s03.default", design: { selector: "x", setup: [{ action: "click", selector: "y" }] } })]), references, book),
    /takes its window and setup from the state/);

  const side = designSideOf(region({ state: "s03.history" }), book);
  assert.equal(side.key, "s03.history");
  assert.deepEqual(side.setup, [{ action: "click", selector: "[data-history]" }]);
  assert.equal(side.viewportSetup["1024x768"].length, 1);
  const own = designSideOf(region({ design: { selector: "x", window: { width: 10, height: 20 } } }), book);
  assert.deepEqual([own.key, own.design, own.query, own.window], ["s03.row", "s03-r36", "", { width: 10, height: 20 }]);
});

test("r30 versus r36: elements on one side only are counted as multisets, and each unit gets one verdict", () => {
  const row = (text) => ({ tag: "div", role: null, aria: {}, text });
  const { onlyR30, onlyR36 } = onlyOnOneSide([row("A"), row("A"), row("B")], [row("A"), row("C")]);
  assert.deepEqual(onlyR30, ["div A", "div B"]);
  assert.deepEqual(onlyR36, ["div C"]);
  const same = { pixels: { pixelIdentical: true }, structure: { match: true } };
  assert.equal(verdict({ ...same, sides: { r30: true, r36: true } }), "identical");
  assert.equal(verdict({ pixels: { pixelIdentical: false }, structure: { match: true }, sides: { r30: true, r36: true } }), "differs");
  assert.equal(verdict({ sides: { r30: false, r36: true } }), "only in r36");
  assert.equal(verdict({ sides: { r30: true, r36: false } }), "only in r30");
  assert.equal(verdict({ sides: { r30: false, r36: false } }), "in neither");
});

test("the C0 scoreboard says the app's drift in plain words", () => {
  assert.equal(driftText(undefined), "not measured at this size");
  assert.equal(driftText({ app: { measured: false } }), "not in the app yet");
  assert.equal(driftText({ app: { measured: false, captureFailed: true } }), "the app could not be put in this state");
  assert.equal(driftText({ app: { measured: true, pass: true } }), "matches");
  assert.equal(driftText({ app: { measured: true, pass: false, pixels: { geometryMatch: false, candidate: { width: 10, height: 5 }, source: { width: 12, height: 5 } } } }),
    "wrong size: 10×5 instead of 12×5");
  assert.equal(driftText({ app: { measured: true, pass: false, pixels: { geometryMatch: true, changedPercent: 12.345 } } }), "12.3% of pixels differ");
});

test("the C0 scoreboard identifies each actual cause of drift", () => {
  const failed = (app) => driftText({ app: { measured: true, pass: false,
    pixels: { geometryMatch: true, changedPixels: 0, changedPercent: 0 }, ...app } });
  assert.equal(failed({ structure: { match: false, differenceCount: 2 } }), "2 structure differences");
  assert.equal(failed({ pixels: { geometryMatch: true, changedPixels: 1, changedPercent: 0.01 } }), "<0.1% of pixels differ (1 px)");
  assert.equal(failed({ pixels: { geometryMatch: true, changedPixels: 1, changedPercent: 0 } }), "<0.1% of pixels differ (1 px)");
  assert.equal(failed({ routes: [{ pass: true }, { pass: false }] }), "1/2 interaction routes differ");
  assert.equal(failed({ stable: false }), "render never settled");
  assert.equal(failed({ pixels: { geometryMatch: true, changedPixels: 2, changedPercent: 0.02 },
    structure: { match: false, differenceCount: 1 }, routes: [{ pass: false }], stable: false }),
    "<0.1% of pixels differ (2 px); 1 structure difference; 1/1 interaction routes differ; render never settled");
  assert.equal(failed({ pixels: { geometryMatch: false, candidate: { width: 10, height: 5 }, source: { width: 12, height: 5 } }, stable: false }),
    "wrong size: 10×5 instead of 12×5; render never settled");
  assert.equal(failed({}), "does not match (no detailed difference recorded)");
});

/** A synthetic gate report for these states, as one shard would write it. */
async function writeShard(directory, states, viewport) {
  await mkdir(directory, { recursive: true });
  const reportStates = [];
  for (const state of states) {
    const image = path.posix.join(viewport, "states", state.id, "screen.png");
    await mkdir(path.join(directory, path.dirname(image)), { recursive: true });
    await writeFile(path.join(directory, image), "png");
    reportStates.push({ state: state.id, viewport, design: state.design, governing: state.governing, screen: state.screen, name: state.name,
      regions: [], image, selfCheck: { pass: true, summary: "0 px, identical" } });
  }
  await writeFile(path.join(directory, "report.json"), JSON.stringify({ states: reportStates, results: [], failures: [] }));
}

test("the C0 sheet lists every state with its governing design, and reports a missing shard as a gap", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "c0-sheet-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "design/fidelity"), { recursive: true });
  const designs = [
    { id: "core", title: "Core design r9", role: "core", carries: ["older"], accepted: { link: "https://example.test/core" }, source: { kind: "repo-files" } },
    { id: "older", title: "Core design r5", role: "core", carries: [], accepted: { link: "https://example.test/older" }, source: { kind: "repo-files" } },
  ];
  const book = { schemaVersion: 1, states: [
    { id: "a.one", design: "core", governing: "core", screen: "Screen A", name: "State one", viewports: ["1280x800", "1024x768"] },
    { id: "a.two", design: "core", governing: "older", screen: "Screen A", name: "State two", viewports: ["1280x800", "1024x768"] },
    { id: "b.three", design: "older", governing: "older", screen: "Screen B", name: "State three", viewports: ["1280x800"] },
  ] };
  await writeFile(path.join(root, "design/fidelity/references.json"), JSON.stringify({ designs }));
  await writeFile(path.join(root, "design/fidelity/states.json"), JSON.stringify(book));
  const shard = (name) => path.join(root, "shards", name);
  await writeShard(shard("1280-1"), book.states.slice(0, 2), "1280x800");
  await writeShard(shard("1280-2"), book.states.slice(2), "1280x800");
  await writeShard(shard("1024-1"), book.states.slice(0, 2), "1024x768");

  const complete = await writeC0Sheet({ reportDirectories: [shard("1280-1"), shard("1280-2"), shard("1024-1")], outputPath: path.join(root, "c0"), root });
  assert.deepEqual(complete.gaps, []);
  assert.equal(complete.states, 3);
  assert.equal(complete.renders, 5);
  const html = await readFile(path.join(root, "c0/index.html"), "utf8");
  const markdown = await readFile(path.join(root, "c0/c0.md"), "utf8");
  for (const state of book.states) {
    const title = designs.find((design) => design.id === state.governing).title;
    assert.match(html, new RegExp(`<article id="${state.id}"><h3>${state.name}</h3><p class="meta">Governed by <a href="[^"]+">${title}</a>`));
    assert.ok(markdown.includes(`| ${state.screen} | ${state.name} | ${title} |`), `${state.id} is in c0.md`);
  }
  assert.doesNotMatch(html, /missing from the reports/);

  // One 1280 shard's report is missing: its state is still listed with its
  // governing design, and the gap is reported instead of silently dropped.
  const partial = await writeC0Sheet({ reportDirectories: [shard("1280-1"), shard("1024-1")], outputPath: path.join(root, "c0-partial"), root });
  assert.deepEqual(partial.gaps.map((gap) => `${gap.state} ${gap.viewport}`), ["b.three 1280x800"]);
  const partialHtml = await readFile(path.join(root, "c0-partial/index.html"), "utf8");
  assert.match(partialHtml, /1 state render is missing from the reports/);
  assert.match(partialHtml, /<article id="b.three"><h3>State three<\/h3><p class="meta">Governed by <a href="[^"]+">Core design r5<\/a>/);
  assert.match(partialHtml, /Missing: no report holds this render/);
  assert.match(await readFile(path.join(root, "c0-partial/c0.md"), "utf8"), /missing from the reports:\*\* b\.three \(1280x800\)/);
  const byId = Object.fromEntries(collectStates([], book).map((state) => [state.state, state]));
  assert.deepEqual(Object.keys(byId), ["a.one", "a.two", "b.three"]);
  assert.equal(collectStates([], book).gaps.length, 5);
});

test('"+ Visual" is governed by S03 r36 on the C0 sheet', async (t) => {
  const { states: book, regions } = await loadFidelityInputs();
  const plusVisual = book.states.filter((state) => state.name.includes("+ Visual"));
  assert.ok(plusVisual.length > 0, "the state book has a + Visual state");
  for (const state of plusVisual) {
    assert.equal(state.governing, "s03-r36", `${state.id} is governed by r36`);
    const owned = regions.regions.filter((region) => region.state === state.id);
    assert.ok(owned.length > 0, `${state.id} has a region`);
    for (const region of owned) assert.equal(region.authority, "s03-r36", `${region.id} is owned by r36`);
  }
  // Build the sheet from the real state book and references with a synthetic
  // report holding every state, and read what it says governs "+ Visual".
  const directory = await mkdtemp(path.join(os.tmpdir(), "c0-plus-visual-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const viewport of ["1280x800", "1024x768"]) {
    await writeShard(path.join(directory, viewport), book.states.filter((state) => state.viewports.includes(viewport)), viewport);
  }
  const result = await writeC0Sheet({ reportDirectories: ["1280x800", "1024x768"].map((viewport) => path.join(directory, viewport)), outputPath: path.join(directory, "c0") });
  assert.deepEqual(result.gaps, []);
  assert.equal(result.states, book.states.length);
  const html = await readFile(path.join(directory, "c0/index.html"), "utf8");
  for (const state of plusVisual) {
    assert.match(html, new RegExp(`<article id="${state.id.replaceAll(".", "\\.")}"><h3>[^<]+</h3><p class="meta">Governed by <a href="[^"]+">S03 Integrated Authoring r36 \\(S07-S11\\)</a>`));
  }
});

test("#1449: a compact size and its strip mask belong to one region at one viewport", () => {
  const map = { regions: [{ id: "card" }, { id: "other" }] };
  const size = { design: [3, 2], app: [3, 3] };
  const strip = { x: 0, y: 2, width: 3, height: 1 };
  const entry = {
    id: "meta", region: "card", viewport: "1280x800", difference: "one extra row", reason: "meta line",
    approval: { by: "Producer", link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1449#issuecomment-1" },
    size, pixels: { rectangles: [strip] },
  };
  const list = (change) => validateExceptions({ schemaVersion: 1, exceptions: [{ ...entry, ...change }] }, map);
  const flat = (width, height) => ({ width, height, data: new Uint8Array(width * height * 4) });
  const compare = (change, left = size.design, right = size.app) =>
    compareRgba(flat(...left), flat(...right), exceptionsFor(list(change), "card", "1280x800"));
  assert.equal(compare({}).pixelIdentical, true);
  for (const change of [{ region: "other" }, { viewport: "1024x768" }, { size: undefined }]) {
    assert.equal(compare(change).geometryMatch, false);
  }
  for (const delta of [-1, 1]) {
    for (const index of [0, 1]) {
      const offset = (box) => box.with(index, box[index] + delta);
      // Keep a real mismatch even when moving a height would make the two captures equal.
      assert.equal(compare({ size: { ...size, design: offset(size.design) } }).geometryMatch, false);
      assert.equal(compare({ size: { ...size, app: offset(size.app) } }).geometryMatch, false);
    }
  }
  assert.equal(compare({ pixels: undefined }).changedPixels, 3);
  assert.equal(compare({ pixels: { rectangles: [{ ...strip, width: 2 }] } }).changedPixels, 1);
  for (const app of [[3], [3, 3, 0], [3, 0], [3, 3.1], ["3", 3]]) {
    assert.throws(() => list({ size: { ...size, app } }), /whole-pixel/);
  }
});

test("held-pointer route is bounded and never accepted as a state-book fixture", async () => {
  const { validateRegionPointerStep } = await import("./visual-fidelity.mjs");
  const step = { action: "pointer-preview", target: { selector: "#card" }, x: .05, y: .5, dx: 24, dy: 24 };
  assert.equal(validateRegionPointerStep("route", step), true);
  assert.equal(validateRegionPointerStep("route", { action: "pointer-cancel" }), true);
  assert.equal(validateRegionPointerStep("route", { action: "click" }), false);
  for (const invalid of [{ ...step, dx: 0, dy: 0 }, { ...step, x: 1 }, { ...step, dx: 101 },
    { ...step, target: null }, { action: "pointer-cancel", target: { selector: "#card" } }]) {
    assert.throws(() => validateRegionPointerStep("route", invalid));
  }
  assert.throws(() => validateStateBook({ schemaVersion: 1, states: [bookState({ setup: [step] })] }, fixtureReferences()), /unknown action pointer-preview/);
});
