// Composition checks complement, never replace, the per-authority crop gate.
/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REQUIRED_AREAS = Object.freeze([
  "header-navigation", "header-settings", "script-toolbar", "script-body",
  "footer-build", "sorting", "cards-clips", "library", "viewer",
  "menus-dialogs", "range-workflow", "responsive-and-role",
]);
const issuePattern = /^https:\/\/github\.com\/mbelinkie\/vera-script-to-timeline\/issues\/[1-9]\d*$/u;

const controlIdPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u;
const controlIssuePattern = /^https:\/\/github\.com\/mbelinkie\/(?:vera-script-to-timeline|vera-research-video-clips)\/issues\/[1-9]\d*$/u;
const controlSitePattern = /^[a-z0-9][a-z0-9.-]*\.js#[A-Za-z_$][A-Za-z0-9_$]*$/u;

// This schema checks ownership declarations, not remote issue state or runtime reachability.
export function validateUnavailableControls(controls, areas) {
  assert.ok(Array.isArray(controls), "unavailableControls inventory required");
  const ids = new Set();
  for (const control of controls) {
    assert.ok(control && typeof control === "object" && !Array.isArray(control), "invalid unavailable control");
    const { id, area, control: label, issue, sites } = control;
    assert.ok(typeof id === "string" && controlIdPattern.test(id), "invalid unavailable control id");
    assert.ok(!ids.has(id), "duplicate unavailable control: " + id);
    ids.add(id);
    assert.ok(areas.has(area), id + ": unknown composition area");
    assert.ok(typeof label === "string" && label.trim(), id + ": control name required");
    assert.ok(typeof issue === "string" && controlIssuePattern.test(issue), id + ": exact owner issue required");
    assert.ok(Array.isArray(sites) && sites.length > 0, id + ": source sites required");
    assert.equal(new Set(sites).size, sites.length, id + ": duplicate source site");
    for (const site of sites) assert.ok(typeof site === "string" && controlSitePattern.test(site), id + ": invalid source site");
  }
}

export function validateCoverage(manifest, regions) {
  assert.equal(manifest.schemaVersion, 1);
  assert.ok(Array.isArray(manifest.areas));
  const seen = new Set();
  const map = new Map(regions.map(region => [region.id, region]));
  for (const area of manifest.areas) {
    assert.ok(typeof area.id === "string" && !seen.has(area.id), "duplicate or missing composition area");
    seen.add(area.id);
    assert.ok(typeof area.workflow === "string" && area.workflow.trim(), area.id + ": workflow required");
    assert.ok(issuePattern.test(area.outstandingIssue), area.id + ": accountable issue required");
    assert.ok(["geometry", "deferred"].includes(area.coverage), area.id + ": invalid coverage status");
    assert.ok(Array.isArray(area.regions) && area.regions.length, area.id + ": regions required");
    const referenced = new Set();
    for (const ref of area.regions) {
      assert.ok(!referenced.has(ref.id), area.id + ": duplicate region " + ref.id);
      referenced.add(ref.id);
      const region = map.get(ref.id);
      assert.ok(region, area.id + ": missing region " + ref.id);
      assert.equal(region.authority, ref.authority, ref.id + ": authority changed");
      assert.ok(region.kind !== "overview", ref.id + ": overview cannot count as crop coverage");
      if (ref.status === "locked") assert.equal(region.status, "locked", ref.id + ": lock removed");
      else assert.equal(ref.status, "pending", ref.id + ": invalid declared status");
    }
    assert.equal(area.visualAcceptance, "outstanding", area.id + ": no automatic visual approval");
  }
  for (const id of REQUIRED_AREAS) assert.ok(seen.has(id), "composition coverage removed: " + id);
  assert.ok(Array.isArray(manifest.findings), "findings required");
  const findings = new Set();
  for (const finding of manifest.findings) {
    assert.ok(typeof finding.id === "string" && !findings.has(finding.id), "duplicate or missing finding");
    findings.add(finding.id);
    assert.ok(seen.has(finding.area), finding.id + ": unknown area");
    assert.ok(issuePattern.test(finding.owner), finding.id + ": owner issue required");
    assert.ok(["fail", "fixed", "deferred", "not-reproduced"].includes(finding.status), finding.id + ": invalid status");
    for (const key of ["expected", "observed", "note"]) assert.ok(finding[key]?.trim(), finding.id + ": " + key + " required");
  }
  for (const id of ["header-navigation", "script-toolbar", "script-body", "footer-build", "sorting"]) {
    assert.equal(manifest.areas.find(area => area.id === id).coverage, "geometry", id + ": geometry coverage removed");
  }
  validateUnavailableControls(manifest.unavailableControls, seen);
  const debtIds = new Set(manifest.unavailableControls.map(row => row.id));
  assert.ok(manifest.unavailableConditions && typeof manifest.unavailableConditions === "object" && !Array.isArray(manifest.unavailableConditions), "contextual exceptions required");
  for (const [id, sites] of Object.entries(manifest.unavailableConditions)) {
    assert.ok(controlIdPattern.test(id) && !debtIds.has(id), id + ": invalid or overlapping contextual exception");
    assert.ok(Array.isArray(sites) && sites.length && new Set(sites).size === sites.length && sites.every(site => controlSitePattern.test(site)), id + ": exact contextual exception sites required");
  }
  return manifest;
}

// Compare against the trusted base on PRs: a manifest edit cannot silently
// drop an existing region reference or downgrade an already enforced area.
export function assertCoverageRetained(before, after) {
  assertFindingsRetained(before, after);
  for (const { id } of before.unavailableControls ?? []) {
    assert.ok(!Object.hasOwn(after.unavailableConditions ?? {}, id), id + ": unavailable debt became a contextual exception");
  }
  for (const old of before.areas) {
    const area = after.areas.find(candidate => candidate.id === old.id);
    assert.ok(area, "composition area removed: " + old.id);
    if (old.coverage === "geometry") assert.equal(area.coverage, "geometry", old.id + ": geometry coverage removed");
    for (const ref of old.regions) {
      const next = area.regions.find(candidate => candidate.id === ref.id);
      assert.ok(next, old.id + ": region coverage removed: " + ref.id);
      assert.equal(next.authority, ref.authority, ref.id + ": authority changed");
      if (ref.status === "locked") assert.equal(next.status, "locked", ref.id + ": lock downgraded");
    }
  }
}

// A finding is closed by its status, never by dropping its line.
function assertFindingsRetained(before, after) {
  for (const { id } of before.findings ?? []) {
    assert.ok(after.findings.some(finding => finding.id === id), "finding removed: " + id);
  }
}

export async function loadCompositionCoverage(regions) {
  return validateCoverage(JSON.parse(await readFile(new URL("../../design/fidelity/composition.json", import.meta.url), "utf8")), regions);
}

const epsilon = 1; // CSS subpixel rounding, not a pixel comparison tolerance.
const positive = r => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
const right = r => r.x + r.width;
const bottom = r => r.y + r.height;
function contains(outer, inner) {
  return inner.x >= outer.x - epsilon && inner.y >= outer.y - epsilon &&
    right(inner) <= right(outer) + epsilon && bottom(inner) <= bottom(outer) + epsilon;
}
function overlap(a, b) {
  return Math.min(right(a), right(b)) - Math.max(a.x, b.x) > epsilon &&
    Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > epsilon;
}

export function assertComposition(snapshot) {
  const { frame, nav, top, toolbar, body, footer, controls, mode } = snapshot;
  assert.ok(["script", "sorting"].includes(mode), "unknown composition state");
  for (const [name, rect] of Object.entries({ frame, nav, top, toolbar, body, footer })) {
    assert.ok(positive(rect), name + ": missing or collapsed");
    assert.ok(contains(frame, rect), name + ": clipped outside frame");
  }
  assert.ok(contains(nav, top) && contains(nav, toolbar), "header rows clipped outside navigation");
  assert.ok(bottom(top) <= toolbar.y + epsilon, "header rows overlap");
  assert.ok(bottom(nav) <= body.y + epsilon, "navigation overlaps content");
  assert.ok(bottom(body) <= footer.y + epsilon, "content overlaps footer/status");
  // A toolbar intended for one line may not silently consume a second row.
  // r36 Sorting starts at y=134; the Script seed separately enforces its
  // authoritative scroller height. These bounds are not measured from main.
  assert.ok(top.height <= 64 && toolbar.height <= 64, "oversized/wrapped header row");
  assert.ok(body.height >= frame.height / 2, "content squeezed by chrome");
  for (const [group, parent] of [["top", top], ["toolbar", toolbar]]) {
    const items = controls[group];
    assert.ok(Array.isArray(items) && items.length > 0, group + ": controls missing");
    for (const [index, item] of items.entries()) {
      assert.ok(positive(item.rect) && contains(parent, item.rect), group + ": clipped control " + item.name);
      for (const other of items.slice(index + 1)) {
        assert.ok(!overlap(item.rect, other.rect), group + ": overlapping controls " + item.name + " / " + other.name);
      }
    }
  }
  if (mode === "sorting") {
    const { sortToolbar } = snapshot;
    assert.ok(positive(sortToolbar) && contains(frame, sortToolbar), "Sorting toolbar missing or clipped");
    assert.ok(bottom(nav) <= sortToolbar.y + epsilon && bottom(sortToolbar) <= body.y + epsilon, "Sorting toolbar overlaps adjacent areas");
  }
  if (mode === "script") {
    const { scroller, side } = snapshot;
    for (const [name, rect] of Object.entries({ scroller, side })) {
      assert.ok(positive(rect) && contains(body, rect), name + ": missing or clipped");
    }
    assert.ok(right(scroller) <= side.x + epsilon, "script scroller overlaps side panel");
  }
}

export async function measureComposition(page, mode) {
  return page.evaluate(mode => {
    const rect = element => {
      if (!element || getComputedStyle(element).display === "none") return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const one = selector => document.querySelector(selector);
    const controls = selector => [...one(selector).querySelectorAll("button, a, input, select, [role=button], [role=link]")]
      .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden")
      .map(element => ({ name: element.getAttribute("aria-label") || element.textContent.trim() || element.tagName, rect: rect(element) }));
    return {
      mode, role: one("[data-topline1] [data-chip]")?.textContent.trim() ?? "unknown",
      frame: rect(one("#next-frame")), nav: rect(one('#next-frame > [data-product-nav="1"]')),
      top: rect(one("[data-topline1]")), toolbar: rect(one("[data-topline2]")),
      body: rect(one("#next-body-row")),
      sortToolbar: rect(one("#next-sort-toolbar")),
      footer: rect(one(mode === "script" ? "#next-footer" : "#next-sort-status")),
      scroller: rect(one("#next-page-scroller")), side: rect(one("#next-side-panel")),
      unwired: [...document.querySelectorAll("[data-next-unwired], [data-z11-unwired], [data-z56-unwired], [data-z40-unwired], [aria-disabled=true]")]
        .filter(element => element.getClientRects().length).map(element => element.getAttribute("aria-label") || element.textContent.trim() || element.tagName),
      controls: { top: controls("[data-topline1]"), toolbar: controls("[data-topline2]") },
    };
  }, mode);
}

export async function captureComposition(page, mode, viewport, evidence) {
  const folder = path.join(evidence, "composition");
  await mkdir(folder, { recursive: true });
  const basename = mode + "-" + viewport;
  const snapshot = await measureComposition(page, mode);
  const png = basename + ".png";
  await page.screenshot({ path: path.join(folder, png), animations: "disabled" });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", cwd: fileURLToPath(new URL("../../", import.meta.url)) }).trim();
  const receipt = { sha, prHead: process.env.VERA_COMPOSITION_PR_HEAD || null, renderer: "/next/", viewport, image: png, snapshot,
    geometry: "FAIL", visualInspection: "OUTSTANDING" };
  try {
    assertComposition(snapshot);
    receipt.geometry = "PASS";
  } finally {
    await writeFile(path.join(folder, basename + ".json"), JSON.stringify(receipt, null, 2) + "\n");
  }
}

// Negative control on the actual renderer, not a design or geometry fixture.
// A control shifted beyond the window can still leave every other crop intact.
export async function proveCompositionNegativeControl(page) {
  const baseline = await measureComposition(page, "script");
  assertComposition(baseline);
  const gear = page.locator("#next-z10-header [data-gear]");
  assert.equal(await gear.count(), 1, "exactly one Project settings control");
  const original = await gear.evaluate(element => ({
    value: element.style.getPropertyValue("transform"),
    priority: element.style.getPropertyPriority("transform"),
    name: element.getAttribute("aria-label"),
  }));
  const before = await gear.boundingBox();
  assert.ok(before && original.name === "Project settings");
  try {
    // Set one test-only CSSOM property, like the existing font proof.
    // No injected stylesheet or changes to the renderer's CSP.
    await gear.evaluate(element => element.style.setProperty("transform", "translateX(2000px)", "important"));
    const broken = await measureComposition(page, "script");
    const moved = await gear.boundingBox();
    assert.ok(moved && moved.x > right(broken.top) && moved.x > before.x,
      "negative control actually moved beyond its header");
    assert.throws(() => assertComposition(broken), error =>
      error.message === "top: clipped control " + original.name);
  } finally {
    await gear.evaluate((element, original) => {
      if (original.value) element.style.setProperty("transform", original.value, original.priority);
      else element.style.removeProperty("transform");
    }, original);
  }
  assert.deepEqual(await gear.boundingBox(), before, "negative control restored geometry");
  assertComposition(await measureComposition(page, "script"));
}
