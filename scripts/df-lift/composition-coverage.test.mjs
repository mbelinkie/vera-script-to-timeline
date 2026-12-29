import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertComposition, assertCoverageRetained, loadCompositionCoverage, validateCoverage } from "./composition-coverage.mjs";
import { loadRegionMap, REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import path from "node:path";

const map = await loadRegionMap(path.join(REPOSITORY_ROOT, "design/fidelity"));
const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/composition.json", import.meta.url), "utf8"));
test("actual merged region inventory accounts for every first-batch area without approval", async () => {
  assert.deepEqual(await loadCompositionCoverage(map.regions), manifest);
});
test("coverage cannot disappear, change authority, lose a lock, or silently approve", () => {
  const checks = [
    [m => m.areas.shift(), /coverage removed/],
    [m => m.areas[0].outstandingIssue = "", /accountable issue/],
    [m => m.areas[0].coverage = "deferred", /geometry coverage removed/],
    [m => m.areas[0].regions[0].authority = "other", /authority changed/],
    [m => m.areas[0].regions[0].id = "no-region", /missing region/],
    [m => m.areas[0].regions.push(m.areas[0].regions[0]), /duplicate region/],
    [m => m.areas[0].visualAcceptance = "passed", /no automatic visual approval/],
    [m => delete m.findings, /findings required/],
    [m => m.findings[0].owner = "", /owner issue required/],
    [m => m.findings[0].area = "nowhere", /unknown area/],
    [m => m.findings[0].status = "passed", /invalid status/],
  ];
  for (const [mutate, error] of checks) {
    const changed = structuredClone(manifest);
    mutate(changed);
    assert.throws(() => validateCoverage(changed, map.regions), error);
  }
  const changed = structuredClone(map.regions);
  changed.find(r => r.id === "s03.dfz-footer.default").status = "pending";
  assert.throws(() => validateCoverage(manifest, changed), /lock removed/);
});

const rect = (x, y, width, height) => ({ x, y, width, height });
function snapshot() {
  return {
    mode: "script", frame: rect(0, 0, 1280, 800), nav: rect(0, 0, 1280, 106),
    top: rect(0, 0, 1280, 54), toolbar: rect(0, 54, 1280, 52),
    body: rect(0, 136, 1280, 610), footer: rect(0, 746, 1280, 54),
    scroller: rect(0, 136, 933, 610), side: rect(940, 136, 340, 610),
    controls: { top: [{ name: "Home", rect: rect(10, 10, 70, 30) }, { name: "Settings", rect: rect(1200, 10, 30, 30) }],
      toolbar: [{ name: "Sort", rect: rect(12, 64, 100, 30) }] },
  };
}
test("whole composition checks reject a wrapped header, clipped control, and overlapping panes", () => {
  assert.doesNotThrow(() => assertComposition(snapshot()));
  const oversized = snapshot();
  // Preserve individual crop contents; a second toolbar row steals space from the script.
  oversized.toolbar.height += 32;
  oversized.nav.height += 32;
  oversized.body.y += 32;
  oversized.body.height -= 32;
  oversized.scroller.y += 32;
  oversized.scroller.height -= 32;
  oversized.side.y += 32;
  oversized.side.height -= 32;
  assert.throws(() => assertComposition(oversized), /oversized\/wrapped/);
  const clipped = snapshot();
  clipped.controls.top[1].rect.x = 1270;
  assert.throws(() => assertComposition(clipped), /clipped control/);
  const overlap = snapshot();
  overlap.side.x = 900;
  assert.throws(() => assertComposition(overlap), /overlaps side panel/);
  const controls = snapshot();
  controls.controls.top[1].rect.x = 50;
  assert.throws(() => assertComposition(controls), /overlapping controls/);
});
test("sorting toolbar must be between header and scrollable content", () => {
  const state = snapshot();
  state.mode = "sorting";
  state.sortToolbar = rect(0, 106, 1280, 30);
  assert.doesNotThrow(() => assertComposition(state));
  state.sortToolbar.height = 50;
  assert.throws(() => assertComposition(state), /Sorting toolbar overlaps/);
});

test("a candidate cannot delete previously mapped coverage or downgrade a lock", () => {
  const changed = structuredClone(manifest);
  changed.areas[0].regions.pop();
  assert.throws(() => assertCoverageRetained(manifest, changed), /region coverage removed/);
  const downgrade = structuredClone(manifest);
  downgrade.areas.find(area => area.id === "footer-build").regions[0].status = "pending";
  assert.throws(() => assertCoverageRetained(manifest, downgrade), /lock downgraded/);
  const dropped = structuredClone(manifest);
  dropped.findings.pop();
  assert.throws(() => assertCoverageRetained(manifest, dropped), /finding removed/);
  assert.doesNotThrow(() => assertCoverageRetained(manifest, structuredClone(manifest)));
});

test("unavailable control declarations require scoped unique identities, exact issues and source sites", () => {
  assert.ok(manifest.unavailableControls.length > 0);
  const checks = [
    [m => delete m.unavailableControls, /inventory required/],
    [m => m.unavailableControls.push(m.unavailableControls[0]), /duplicate unavailable control/],
    [m => m.unavailableControls[0].id = "button", /invalid unavailable control id/],
    [m => m.unavailableControls[0].area = "unknown", /unknown composition area/],
    [m => m.unavailableControls[0].control = "", /control name required/],
    [m => m.unavailableControls[0].issue = "https://github.com/mbelinkie/vera-script-to-timeline/pull/2226", /exact owner issue/],
    [m => m.unavailableControls[0].issue = "https://github.com/other/vera-script-to-timeline/issues/2226", /exact owner issue/],
    [m => m.unavailableControls[0].sites = [], /source sites required/],
    [m => m.unavailableControls[0].sites.push(m.unavailableControls[0].sites[0]), /duplicate source site/],
    [m => m.unavailableControls[0].sites = ["*.js#*"], /invalid source site/],
  ];
  for (const [mutate, error] of checks) {
    const candidate = structuredClone(manifest);
    mutate(candidate);
    assert.throws(() => validateCoverage(candidate, map.regions), error);
  }
});

test("a retained unavailable debt cannot be laundered into a contextual exception", () => {
  const changed = structuredClone(manifest);
  const [row] = changed.unavailableControls.splice(0, 1);
  changed.unavailableConditions[row.id] = row.sites;
  assert.throws(() => assertCoverageRetained(manifest, changed), /unavailable debt became a contextual exception/);
});

test("#2225 the screen-closure rule stays in the fidelity README", async () => {
  const readme = (await readFile(new URL("../../design/fidelity/README.md", import.meta.url), "utf8")).replace(/[*\s]+/gu, " ");
  assert.match(readme, /A screen ticket closes only when its controls work, or every genuinely unfinished control has a specific open implementation\/bug issue/u);
});
