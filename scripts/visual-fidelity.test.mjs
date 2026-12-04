import assert from "node:assert/strict";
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
  exceptionsFor,
  loadFidelityInputs,
  maskRectangles,
  validateArchiveEntries,
  validateExceptions,
  validateRegionMap,
  validateSourceLock,
  validateStateBook,
  verifyReferences,
} from "./visual-fidelity.mjs";
import { driftText } from "./visual-fidelity-c0.mjs";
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
});

test("the committed references, region map and exception list are valid and every locked file matches its hash", async () => {
  const { references, regions } = await loadFidelityInputs();
  assert.ok(regions.regions.length > 0);
  const result = await verifyReferences(references);
  assert.deepEqual(result.problems, []);
  for (const id of ["s03-r36", "s03-r30", "s03-r29", "table-card", "clip-breaker"]) assert.ok(result.checked.includes(id), id);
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
  assert.deepEqual(exceptionsFor({ exceptions: [exception] }, "s03.row", "1280x800"),
    { rectangles: [{ x: 1, y: 2, width: 3, height: 4 }], ignoreProperties: [], ids: ["x1"] });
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
  assert.throws(() => validateStateBook(book([bookState({ window: { width: 1.5, height: 2 } })]), references), /whole width/);
  assert.throws(() => validateStateBook(book([bookState({ setup: [{ action: "drag" }] })]), references));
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
