/* global document */
import { readdir } from "node:fs/promises";
import { URL } from "node:url";
import { compareRgba, compareStructure } from "../visual-fidelity.mjs";

export function selectPairs(regions, viewports, args = {}) {
  const eligible = r => r.status === "pending" && r.app?.state === "next-project";
  const wanted = args.regions === undefined
    ? regions.filter(r => eligible(r) && (r.id.startsWith("s03.dfz-") || r.id.startsWith("s17.dfz-")))
    : args.regions.map(id => {
        const matches = regions.filter(r => r.id === id);
        if (matches.length !== 1 || !eligible(matches[0])) throw new Error("not a pending unique next-project region: " + id);
        return matches[0];
      });
  if (!wanted.length) throw new Error("no pending next-project regions selected");
  if (new Set(wanted.map(r => r.id)).size !== wanted.length) throw new Error("duplicate region");
  const sizes = args.viewports ?? Object.keys(viewports);
  if (!sizes.length || new Set(sizes).size !== sizes.length) throw new Error("invalid/duplicate viewport list");
  for (const size of sizes) {
    if (!Object.hasOwn(viewports, size)) throw new Error("unknown viewport: " + size);
  }
  return wanted.flatMap(region => sizes.map(viewport => {
    if (!region.viewports.includes(viewport)) throw new Error(region.id + ": unsupported viewport " + viewport);
    if (!region.design?.selector || !region.app?.selector) throw new Error(region.id + ": missing selector");
    return { region, viewport };
  }));
}

// State ownership lives alongside the measurement fixtures, not in an ID table.
export async function discoverStateHooks(directory = new URL("./", import.meta.url)) {
  const hooks = [];
  for (const name of (await readdir(directory)).filter(name => name.endsWith(".measure-state.mjs")).sort()) {
    const { stateHook } = await import(new URL(name, directory).href);
    if (typeof stateHook?.matches !== "function" || typeof stateHook?.plan !== "function") {
      throw new Error("invalid measurement state hook: " + name);
    }
    hooks.push(stateHook);
  }
  return hooks;
}

// A viewer state is measured only from a real viewer session (`headerContext.role`).
// The seeded project enrolls one producer, so today every viewer pair is not reachable.
export const isViewerState = region => /\.(?:role-viewer|made-viewer)$/u.test(region.id);

// A region may declare, in its own manifest entry, that the seeded project cannot reach its
// state (for example an empty or denied state in a populated seed): `app.unreachable` with a
// specific reason of at least 20 characters. It is then never measured, and a state hook that
// would measure it is an error, so the declaration cannot hide a reachable state.
export function unreachableReason(region) {
  const reason = region?.app?.unreachable;
  return typeof reason === "string" && reason.trim().length >= 20 ? reason.trim() : null;
}

export function resolveState(region, hooks, { role } = {}) {
  const declared = region?.app?.unreachable !== undefined;
  if (declared && !unreachableReason(region)) throw new Error("app.unreachable needs a specific reason (20+ characters): " + region.id);
  if (isViewerState(region) && role !== "viewer") return null;
  const owners = hooks.filter(h => h.matches(region));
  if (owners.length > 1) throw new Error("ambiguous state hook: " + region.id);
  const plan = owners.length === 1 ? owners[0].plan(region)
    : region.state === "s03.default" ? { query: {}, label: "live seeded default" } : null;
  if (declared) {
    if (plan) throw new Error("declared unreachable but the seeded app reaches it: " + region.id);
    return null;
  }
  return plan;
}

const show = value => value === undefined ? "(undefined)" : JSON.stringify(value);
export function formatMeasurement({ region, state, viewport, fixture, pixels, structure }) {
  const lines = [region + " [" + state + "] " + viewport + (fixture ? " (" + fixture + ")" : "")];
  if (pixels.geometryMatch) lines.push("Differing pixels: " + pixels.changedPixels);
  else lines.push("Geometry differs: design " + pixels.source.width + "x" + pixels.source.height
    + "; app " + pixels.candidate.width + "x" + pixels.candidate.height);
  lines.push("Structure differences: " + structure.differenceCount);
  for (const d of structure.differences.slice(0, 10)) {
    lines.push((d.path ?? ("index " + d.index)) + " | " + d.property
      + " | design " + show(d.design) + " | app " + show(d.app));
  }
  return lines.join("\n");
}

export async function assertUnique(page, selector, side) {
  if (!selector) throw new Error(side + " missing selector");
  const count = await page.locator(selector).count();
  if (count !== 1) throw new Error(side + " selector " + selector + " matched " + count + " elements");
}

export async function verifyTemplate({ page, selector, template, viewport }) {
  await assertUnique(page, selector, "app");
  const root = page.locator(selector);
  if (await root.getAttribute("data-df-lift") !== template
      || await root.getAttribute("data-df-variant") !== viewport) {
    throw new Error("wrong seeded state/template or viewport: " + template + " " + viewport);
  }
}

// True when the whole element is inside every clipping ancestor and the viewport.
// Runs in the page, so it must stay self-contained.
function wholeElementVisible(element) {
  const rect = element.getBoundingClientRect();
  const view = element.ownerDocument.defaultView;
  let left = 0, top = 0, right = view.innerWidth, bottom = view.innerHeight;
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const css = view.getComputedStyle(ancestor);
    const bounds = ancestor.getBoundingClientRect();
    if (["auto", "scroll", "hidden", "clip"].includes(css.overflowX)) {
      left = Math.max(left, bounds.left + ancestor.clientLeft);
      right = Math.min(right, bounds.left + ancestor.clientLeft + ancestor.clientWidth);
    }
    if (["auto", "scroll", "hidden", "clip"].includes(css.overflowY)) {
      top = Math.max(top, bounds.top + ancestor.clientTop);
      bottom = Math.min(bottom, bounds.top + ancestor.clientTop + ancestor.clientHeight);
    }
  }
  // Whole-pixel edges only, as the capture clip is whole-pixel; not a comparator tolerance.
  return rect.width > 0 && rect.height > 0 && Math.round(rect.left) >= Math.round(left)
    && Math.round(rect.top) >= Math.round(top) && Math.round(rect.right) <= Math.round(right)
    && Math.round(rect.bottom) <= Math.round(bottom);
}

// The one way any region below the fold is measured: if the whole element is not
// already visible, scroll it to the centre with native scrolling, then require the
// whole element inside its scrollers and the viewport. Returns a check that the
// element is still whole and visible, for after the capture. An explicit center
// request also moves visible cards away from adjacent chrome. Never restyles or crops.
export async function revealWhole(page, selector, side, { center = false } = {}) {
  await assertUnique(page, selector, side);
  const element = page.locator(selector);
  const check = async () => {
    await assertUnique(page, selector, side);
    if (!(await element.evaluate(wholeElementVisible))) {
      throw new Error(side + " whole region is not inside its scroller and the viewport: " + selector);
    }
  };
  if (center || !(await element.evaluate(wholeElementVisible))) {
    await element.evaluate(el => el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
    await check();
  }
  return check;
}

async function captureOperations() {
  const { collectStructure, screenshotRegion, settle, pauseClock } = await import("../visual-fidelity-capture.mjs");
  const { PNG } = await import("pngjs");
  return { collectStructure, screenshotRegion, settle, pauseClock, decode: bytes => PNG.sync.read(bytes) };
}

// Both pages must already be open in their requested states. Only the locked
// design gets the gate's fixed clock; the seeded app uses its actual clock.
export async function measureCapturedRegion({ designPage, appPage, region, viewport, fixture, designReadySelector }, operations) {
  const { collectStructure, screenshotRegion, settle, pauseClock, decode } = operations ?? await captureOperations();
  const ds = region.design.selector, as = region.app.selector;
  await pauseClock(designPage);
  // openDesign may return as soon as the screen exists, before the locked
  // design's paused startup replay has created its rows. Settle that screen
  // (as the original whole-frame acceptance did) before requiring a crop.
  // Never use the screen as a substitute crop or accept an ambiguous selector.
  if (designReadySelector && designReadySelector !== ds && await designPage.locator(ds).count() === 0) {
    const ready = await settle(designPage, designReadySelector);
    if (!ready.stable) throw new Error("locked design screen does not settle: " + region.id);
  }
  await assertUnique(designPage, ds, "design");
  await assertUnique(appPage, as, "app");
  const settled = await settle(designPage, ds);
  if (!settled.stable) throw new Error("locked design does not settle: " + region.id);
  await appPage.evaluate(() => document.fonts.ready);
  let previous = await screenshotRegion(appPage, as);
  let stable = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await appPage.waitForTimeout(250);
    const current = await screenshotRegion(appPage, as);
    if (previous.equals(current)) { stable = current; break; }
    previous = current;
  }
  if (!stable) throw new Error("seeded app does not settle: " + region.id);
  await assertUnique(designPage, ds, "design");
  await assertUnique(appPage, as, "app");
  const design = await collectStructure(designPage, ds);
  const app = await collectStructure(appPage, as);
  if (!design?.length || !app?.length) throw new Error("empty structure: " + region.id);
  const designShot = await screenshotRegion(designPage, ds);
  const appShot = await screenshotRegion(appPage, as);
  await assertUnique(designPage, ds, "design");
  await assertUnique(appPage, as, "app");
  if (!settled.bytes.equals(designShot)) throw new Error("locked design changed during capture: " + region.id);
  if (!stable.equals(appShot)) throw new Error("seeded app changed during capture: " + region.id);
  return { region: region.id, state: region.state, viewport, fixture,
    designSelector: ds, appSelector: as, structure: compareStructure(design, app),
    pixels: compareRgba(decode(designShot), decode(appShot)) };
}

// A failed pair never gets a measured record; unsupported states never open
// a page. The caller owns navigation, capture and resource cleanup.
export async function measurePairs(pairs, hooks, capture, session = {}) {
  const results = [];
  for (const pair of pairs) {
    const identity = { region: pair.region.id, state: pair.region.state, viewport: pair.viewport };
    try {
      const plan = resolveState(pair.region, hooks, session);
      if (!plan) {
        results.push({ ...identity, status: "state not reachable" });
        continue;
      }
      const measurement = await capture(pair, plan);
      if (measurement?.region !== identity.region || measurement.state !== identity.state
          || measurement.viewport !== identity.viewport
          || measurement.designSelector !== pair.region.design.selector
          || measurement.appSelector !== pair.region.app.selector
          || typeof measurement.pixels?.geometryMatch !== "boolean"
          || !Number.isInteger(measurement.structure?.differenceCount)) {
        throw new Error("missing or mismatched capture result: " + identity.region);
      }
      results.push({ ...measurement, ...identity, status: "measured" });
    } catch (error) {
      results.push({ ...identity, status: "capture failed", error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { results, failed: results.some(result => result.status === "capture failed") };
}

// Shared state lifecycle for the seeded CLI. Restoration also runs when setup,
// verification or capture throws, and a restoration failure is not a success.
export async function withMeasurementState(plan, args, capture) {
  try {
    await plan.setup?.(args);
    await plan.verify?.(args);
    const result = await capture();
    await plan.verify?.(args);
    return result;
  } finally {
    await plan.restore?.(args);
  }
}
