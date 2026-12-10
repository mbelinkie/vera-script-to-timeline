import assert from "node:assert/strict";
import test from "node:test";

import { REGIONS_PATH, checkDiff, linkedIssues } from "./df-draft-guard.mjs";

const region = (id, extra = {}) => ({ id, kind: "region", status: "pending", viewports: ["1280x800"], design: { selector: "#a" }, ...extra });
const book = (...regions) => ({ schemaVersion: 1, regions });
const draft = { labels: ["df-draft"] };
const check = (input) => checkDiff({ ...draft, ...input });

test("a PR without df-draft is a no-op, however much it changes", () => {
  assert.deepEqual(checkDiff({ files: ["design/x.html", ".github/workflows/validate.yml", "scripts/visual-fidelity.mjs"], labels: ["type:implementation"] }), []);
  assert.deepEqual(checkDiff({ files: [REGIONS_PATH], regionsBefore: book(region("a")), regionsAfter: book(), labels: [] }), []);
});

test("a draft that only adds pending regions passes", () => {
  assert.deepEqual(check({ files: [REGIONS_PATH, "packages/project-service-host/browser/next/a.js"], regionsBefore: book(region("a")), regionsAfter: book(region("a"), region("b")) }), []);
});

test("a per-ticket region file: only a new file of new pending regions", () => {
  const file = "design/fidelity/regions/z40.json";
  const run = (before, after, extra = {}) => check({ files: [file], regionFiles: { [file]: { before, after } }, ...extra });
  assert.deepEqual(run(null, book(region("z40-n"))), []);
  assert.match(run(book(region("z40-n")), book(region("z40-n", { note: "x" })))[0], /existing region file/);
  assert.match(run(book(region("z40-n")), null)[0], /existing region file/);
  assert.match(run(null, null)[0], /schemaVersion/);
  assert.match(run(null, { ...book(region("z40-n")), defaults: {} })[0], /schemaVersion/);
  assert.match(run(null, book(region("z40-n", { status: "locked" })))[0], /pending/);
  assert.match(run(null, book(region("z40-n", { tolerance: 2 })))[0], /tolerance/);
  assert.match(run(null, book(region("z40-a")), { takenIds: ["z40-a"] })[0], /already exists/);
  assert.match(run(null, book(region("z40-a")), { files: [file, REGIONS_PATH], regionsBefore: book(region("z40-a")), regionsAfter: book(region("z40-a")) })[0], /already exists/);
  assert.match(run(null, book(region("z40-n"), region("z40-n")))[0], /already exists/);
  assert.match(run(null, book(region("s03.dfz-z41-x")))[0], /must contain z40/);
  assert.match(run(null, book(region("z400-x")))[0], /must contain z40/);
  assert.deepEqual(run(null, book(region("s03.dfz-z40-x.default"))), []);
  assert.match(check({ files: ["design/fidelity/regions/other.json"] })[0], /nothing under design/);
  assert.match(check({ files: [file] })[0], /cannot be compared/);
  assert.match(check({ files: ["design/fidelity/regions/sub/z40.json"] })[0], /nothing under design/);
});

test("design/: only regions.json may change", () => {
  assert.deepEqual(check({ files: ["design/fidelity/states.json"] }).length, 1);
  assert.equal(check({ files: ["design/s03-r36/index.html"] }).length, 1);
  assert.deepEqual(check({ files: [REGIONS_PATH], regionsBefore: book(), regionsAfter: book() }), []);
});

test("existing regions may not change or be removed", () => {
  const before = book(region("a"), region("b"));
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("a", { note: "x" }), region("b")) })[0], /existing region a was changed/);
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("a")) })[0], /existing region b was removed/);
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: { ...before, schemaVersion: 2 } })[0], /top-level/);
  assert.deepEqual(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("b"), region("a")) }), []);
});

test("new regions must be pending with no masks, tolerance or ignored properties", () => {
  const before = book(region("a"));
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("a"), region("n", { status: "locked" })) })[0], /must be "pending"/);
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("a"), region("n", { tolerance: 2 })) })[0], /tolerance/);
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("a"), region("n", { masks: [] })) })[0], /masks/);
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("a"), region("n", { design: { selector: "#a", structure: { ignoreProperties: ["box.width"] } } })) })[0], /design\.structure\.ignoreProperties/);
  assert.match(check({ files: [REGIONS_PATH], regionsBefore: before, regionsAfter: book(region("a"), region("a")) }).join("\n"), /appears twice/);
});

test("the gate, exceptions, .github/ and lockfiles are off limits", () => {
  for (const file of ["scripts/df-draft-guard.test.mjs", "scripts/visual-fidelity.mjs", "scripts/visual-fidelity-capture.mjs", "scripts/visual-fidelity.test.mjs", "design/fidelity/exceptions.json", "x/exceptions.json", ".github/workflows/validate.yml", "package-lock.json", "uv.lock", "scripts/df-draft-guard.mjs"]) {
    assert.equal(check({ files: [file] }).length, 1, file);
  }
  assert.deepEqual(check({ files: ["scripts/visual-fidelity-notes.md", "docs/a.md"] }), []);
});

test("df-lift: the shared measurement tool is off limits, region-owned files are not", () => {
  const shared = ["package.json", "package-lock.json", "measure.mjs", "measure-region.mjs", "measure-seed.mjs", "seed-measure.mjs", "capture.mjs", "normalize.mjs", "seed-dispatch.mjs", "test-discovery.mjs", "cli.mjs", "next-seed.test.mjs", "new-helper.mjs", "regions/z99.mjs", "lib/measure.mjs"];
  // A df-lift package.json (e.g. an imports map) would redirect the tool, so it is refused even with no dependency change.
  const manifest = { "scripts/df-lift/package.json": { private: true, type: "module" } };
  assert.match(check({ files: ["scripts/df-lift/package.json"], packagesBefore: {}, packagesAfter: manifest }).join("\n"), /shared df-lift measurement tool/);
  for (const name of shared) assert.match(check({ files: [`scripts/df-lift/${name}`] }).join("\n"), /shared df-lift measurement tool/, name);
  const owned = ["regions/z99.lift.json", "60-z99-panel.seed-check.mjs", "z99-panel.measure-state.mjs", "z99-test-fixtures.mjs", "z99-panel.test.mjs", "z99-gate.test.mjs", "README.md"];
  assert.deepEqual(check({ files: owned.map((name) => `scripts/df-lift/${name}`) }), []);
  // Deleting the tool is a change too, and a non-draft PR may still change it.
  assert.equal(check({ files: ["scripts/df-lift/measure.mjs", "scripts/df-draft-guard.mjs"] }).length, 2);
  assert.deepEqual(checkDiff({ files: ["scripts/df-lift/measure.mjs"], labels: ["type:implementation"] }), []);
  assert.equal(checkDiff({ files: ["scripts/df-lift/measure.mjs"], labels: ["df-draft-foundation"] }).length, 1);
});

test("package.json: dependency sections may not change, other fields may", () => {
  const files = ["packages/a/package.json"];
  const pkg = (extra) => ({ "packages/a/package.json": { name: "a", scripts: { test: "x" }, dependencies: { b: "1" }, ...extra } });
  assert.deepEqual(check({ files, packagesBefore: pkg(), packagesAfter: pkg({ scripts: { test: "y" } }) }), []);
  assert.match(check({ files, packagesBefore: pkg(), packagesAfter: pkg({ dependencies: { b: "2" } }) })[0], /dependencies section changed/);
  assert.match(check({ files, packagesBefore: pkg(), packagesAfter: pkg({ devDependencies: { c: "1" } }) })[0], /devDependencies/);
  assert.equal(check({ files }).length, 1, "without contents to compare, a package.json change fails");
});

test("browser/: only browser/next/ may change", () => {
  assert.equal(check({ files: ["packages/project-service-host/browser/app.js"] }).length, 1);
  assert.deepEqual(check({ files: ["packages/project-service-host/browser/next/app.js"] }), []);
});

test("src/ and the seed script need df-draft-foundation", () => {
  const files = ["packages/project-service-host/src/server.ts", "scripts/seed-design-script.mjs"];
  assert.equal(check({ files }).length, 2);
  assert.deepEqual(checkDiff({ files, labels: ["df-draft-foundation"] }), []);
  // The foundation label does not open the other rules.
  assert.equal(checkDiff({ files: ["packages/project-service-host/browser/app.js", ".github/a.yml"], labels: ["df-draft-foundation"] }).length, 2);
});

test("linked issues come from closing references and Closes keywords, de-duplicated", () => {
  const gh = () => JSON.stringify({ closingIssuesReferences: [{ number: 5, repository: { nameWithOwner: "o/r" } }], title: "t", body: "Closes #5\nFixes o/other#9" });
  assert.deepEqual(linkedIssues({ number: 1 }, "o/r", { gh }), [{ repo: "o/r", number: 5 }, { repo: "o/other", number: 9 }]);
});
