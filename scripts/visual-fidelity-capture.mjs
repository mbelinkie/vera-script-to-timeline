/* global document, getComputedStyle, localStorage, Node, window */

// Browser half of the design-fidelity gate (DF-01, #1109). Renders each
// locked design and the real app in the pinned Chromium, compares them at
// three levels (structure and values, pixels, interaction routes) and writes
// the evidence: images, contact sheets, report.json and summary.md.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { arch, platform, release } from "node:os";
import path from "node:path";
import { setTimeout, clearTimeout } from "node:timers";
import { pathToFileURL, URL } from "node:url";

import { chromium } from "playwright";
import { PNG } from "pngjs";
import { assertReceipt, createFixtureSelector, recordNextRequests, unexpectedCaptureRequests } from "./df-lift/measure-seed.mjs";
import assert from "node:assert/strict";
import { selectText } from "./df-lift/select-text.mjs";
import { assertApprovedRevisionFrame, clipBreakerMeasurementFailures, isClipBreakerState, openClipBreakerState } from "./clip-breaker-fidelity-state.mjs";
import { revealWhole } from "./df-lift/measure-region.mjs";
import { AppSession, seedId, startHost } from "./seed-design-script.mjs";

import {
  REPOSITORY_ROOT,
  VIEWPORTS,
  blockingFailures,
  captureAppSide,
  designSideOf,
  compareRgba,
  compareStructure,
  checkMaskLimits,
  exceptionsFor,
  inRectangles,
  loadFidelityInputs,
  maskRectangles,
  nextProjectUrl,
  stageDesign,
  verifyReferences,
} from "./visual-fidelity.mjs";

// Plan 5.2: a fixed clock, en-US, sRGB, no LCD text, reduced motion, scale 1.
const FIXED_TIME = new Date("2026-12-04T15:00:00.000Z");
const SETTLE_CLOCK_MS = 20_000;
const STEP_CLOCK_MS = 2_000;
// A time-limited design state (e.g. r36's 1.2 s edit) must stay at the
// requested instant through font loading, repeated paints and self-render.
const frozenDesigns = new WeakSet();
const CONTEXT_OPTIONS = {
  deviceScaleFactor: 1,
  colorScheme: "light",
  locale: "en-US",
  timezoneId: "America/New_York",
  reducedMotion: "reduce",
};
// Software rendering (--disable-gpu): with GPU raster, the corners of rounded boxes
// came out a colour level or two different between two renders of the same state
// (DF-02, #1110). --disable-partial-raster: redraw a changed tile whole, so
// the edge of a redrawn patch never cuts across a rounded box.
// --disable-smooth-scrolling: a setup's key press (ArrowUp) scrolls at once, not as an
// animation that can stall mid-way and settle as "stable" with the part still under the
// sticky header (#1144: the z23 spine at 1024 after DF-34 made its row taller).
// Footage cards without a verified cut ask YouTube for a thumbnail; no capture may depend on that.
export const LAUNCH_ARGS = ["--host-resolver-rules=MAP i.ytimg.com ~NOTFOUND", "--disable-gpu", "--disable-partial-raster", "--disable-lcd-text", "--force-color-profile=srgb",
  "--font-render-hinting=none", "--disable-smooth-scrolling"];
export const STAGING_ROOT = path.join(REPOSITORY_ROOT, "out", "fidelity-staged");
const APP_HOST = "packages/project-service-host/test/fidelity-app-host.ts";

// Computed values compared at level 1. Layout boxes are compared separately.
const STYLE_PROPERTIES = [
  "display", "position", "visibility", "opacity", "overflow-x", "overflow-y", "z-index",
  "color", "background-color", "background-image", "font-family", "font-size", "font-weight", "font-style",
  "line-height", "letter-spacing", "text-align", "text-decoration-line", "text-transform", "white-space",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "box-shadow", "outline-style", "outline-width", "outline-color", "cursor",
  "flex-direction", "flex-wrap", "align-items", "justify-content", "gap", "transform",
];

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function mimeType(file) {
  return {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".webm": "video/webm",
    ".webp": "image/webp",
  }[path.extname(file).toLowerCase()] || "application/octet-stream";
}

export async function startStaticServer(root) {
  const resolvedRoot = path.resolve(root);
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      const requested = path.resolve(resolvedRoot, `.${pathname}`);
      invariant(requested.startsWith(`${resolvedRoot}${path.sep}`), "path escapes the repository");
      const info = await stat(requested);
      invariant(info.isFile(), "requested path is not a file");
      response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": mimeType(requested) });
      response.end(await readFile(requested));
    } catch {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found\n");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

function repositoryUrl(baseUrl, file) {
  const relative = path.relative(REPOSITORY_ROOT, path.resolve(file));
  invariant(relative && !relative.startsWith("..") && !path.isAbsolute(relative), `file is outside the repository: ${file}`);
  return `${baseUrl}/${relative.split(path.sep).map(encodeURIComponent).join("/")}`;
}

/** Start the real app; resolves once it prints its origin and launch code. */
async function startAppHost({ clipBreaker = false } = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", APP_HOST], {
    cwd: REPOSITORY_ROOT,
    env: { ...process.env, VERA_FIDELITY_CLIP_BREAKER: clipBreaker ? "1" : "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
  const lines = createInterface({ input: child.stdout });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the app did not start in 120 s:\n${stderr.join("")}`)), 120_000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the app exited (${code}) before it was ready:\n${stderr.join("")}`));
    });
    lines.on("line", (line) => {
      if (!line.startsWith("FIDELITY_APP_READY ")) return;
      clearTimeout(timer);
      resolve(JSON.parse(line.slice("FIDELITY_APP_READY ".length)));
    });
  });
  child.removeAllListeners("exit");
  return {
    ...ready,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.stdin.end();
      setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
    }),
  };
}

/**
 * DF-13 (#1137): the new front end, /next/, on the seeded Harbor Lights project. The seed
 * (scripts/seed-design-script.mjs, as `npm run fidelity:seed` runs it) starts its own host; its
 * callback hands the gate the origin, the project and the enrolled browser storage, then holds the
 * host open until stop().
 */
export async function startSeededApp(seedRun, { viewer: wantViewer = false, editor: wantEditor = false, researcher: wantResearcher = false } = {}) {
  const run = seedRun ?? (await import("./df-lift/measure-seed.mjs")).withSeed;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let opened;
  const ready = new Promise((resolve, reject) => { opened = { resolve, reject }; });
  const finished = Promise.resolve().then(() => run(async ({ page, origin, projectId, saved, account, viewer, editor, researcher, readSaved, f19 }) => {
    const selectFixture = createFixtureSelector({ page, projectId, saved, readSaved });
    opened.resolve({ origin, projectId, account, viewer, editor, researcher, saved, revision: saved.revision, selectFixture, readSaved, f19, storageState: await page.context().storageState() });
    await held;
  }, { viewer: wantViewer, ...(wantEditor ? { editor: true } : {}), ...(wantResearcher ? { researcher: true } : {}) })).then(() => opened.reject(new Error("the seed finished without opening the project")),
    (error) => opened.reject(error));
  const app = await ready;
  return { ...app, stop: async () => { release(); await finished; } };
}

/** Which app hosts the selected regions need: the classic app at / or the seeded /next/. */
export function appHostsFor(regions) {
  const states = regions.filter((region) => region.app).map((region) => region.app.state);
  return { classic: states.some((state) => state !== "next-project" && state !== "youtube-presentation"),
    next: states.includes("next-project"), ...(states.includes("youtube-presentation") ? { youtube: true } : {}) };
}

export { nextProjectUrl };

/**
 * How /next/ reaches a region's state: the same df-lift state hooks `node scripts/df-lift/measure.mjs`
 * uses (scripts/df-lift/*.measure-state.mjs). Null when the seeded project cannot reach it, with the reason.
 */
export async function nextStatePlan(region, hooks, session) {
  const { discoverStateHooks, resolveState, unreachableReason } = await import("./df-lift/measure-region.mjs");
  const plan = resolveState(region, hooks ?? await discoverStateHooks(), session);
  return plan ? { plan } : { plan: null, reason: unreachableReason(region) ??
    `the seeded /next/ cannot reach state ${region.state ?? "(none)"} yet (no df-lift state hook)` };
}

// State resolution is part of the app capture, not a group-level prerequisite.
export async function captureRegionApp(region, measure, hooks, finalize, sessionForRegion) {
  const result = await captureAppSide(async () => {
    const nextState = region.app?.state === "next-project" ? await nextStatePlan(region, hooks, await sessionForRegion?.(region)) : null;
    if (nextState && !nextState.plan) return { measured: false, reason: nextState.reason };
    return measure(nextState?.plan);
  });
  // Evidence persistence is a run-level obligation, not a capture refusal.
  return result.measured && finalize ? finalize(result) : result;
}

/** Designs are served unmodified. Their React runtime comes from locked copies; nothing else leaves the machine. */
async function routeDesignNetwork(context, references, log) {
  const runtime = new Map();
  for (const [url, entry] of Object.entries(references.runtime)) {
    runtime.set(url, await readFile(path.join(REPOSITORY_ROOT, entry.path)));
  }
  const blocked = new Map(Object.entries(references.blockedRequests ?? {}));
  await context.route(/^https?:\/\//, async (route) => {
    const url = route.request().url();
    const { hostname } = new URL(url);
    if (hostname === "127.0.0.1") return route.continue();
    if (runtime.has(url)) {
      return route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: runtime.get(url) });
    }
    if (blocked.has(hostname)) log.blocked.add(`${hostname}: ${blocked.get(hostname)}`);
    else log.unmapped.add(url);
    return route.abort("blockedbyclient");
  });
}

function watchPage(page, log) {
  page.on("pageerror", (error) => log.errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") log.errors.push(`console: ${message.text()}`.slice(0, 400));
  });
}

function targetLocator(page, target) {
  const locator = target.selector ? page.locator(target.selector) : page.getByRole(target.role, { name: target.name, exact: true });
  return locator.nth(target.nth ?? 0);
}

export async function runStep(page, step, side, viewport) {
  if (step.viewport && step.viewport !== viewport) return "skipped";
  const target = side === "design" ? step.design ?? step.target : step.app === undefined ? step.target : step.app;
  if (step.action === "pointer-cancel") {
    await page.keyboard.press("Escape");
    await page.mouse.up();
    return "done";
  }
  if (step.action === "pointer-preview") {
    if (!target) return "unmapped";
    const source = targetLocator(page, target);
    await source.scrollIntoViewIfNeeded();
    const box = await source.boundingBox();
    if (!box) throw Error("Pointer preview source is not visible");
    const x = box.x + box.width * step.x, y = box.y + box.height * step.y;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + step.dx, y + step.dy, { steps: 4 });
    return "done";
  }
  if (step.action === "press") {
    if (target) await targetLocator(page, target).press(step.key);
    else await page.keyboard.press(step.key);
    return "done";
  }
  if (step.action === "reveal") {
    // Native whole-element scroll; do not synthesize keyboard or pointer input.
    await revealWhole(page, target?.selector, side, { center: step.center === true });
    return "done";
  }
  if (!target) return "unmapped";
  const locator = targetLocator(page, target);
  if (step.action === "select-text") {
    await selectText(page, locator, step.start, step.end, step.endTarget ? targetLocator(page, step.endTarget) : undefined);
  }
  else if (step.action === "click") await locator.click();
  else if (step.action === "hover") await locator.hover();
  else if (step.action === "focus") await locator.focus();
  // A design whose harness picks states from a <select> (TL1104 r2): keys on a
  // closed <select> behave differently on macOS and Linux, so choose by value.
  else if (step.action === "select") await locator.selectOption(step.value);
  return "done";
}

function regionLocator(page, selector) {
  return selector ? page.locator(selector).first() : null;
}

async function regionBox(page, selector) {
  // Page coordinates, since a full-page clip is measured from the document's corner.
  const box = await regionLocator(page, selector).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height };
  });
  invariant(box.width > 0 && box.height > 0, `region ${selector} has no visible box`);
  return box;
}

function wholePixelClip(box) {
  return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
}

export async function screenshotRegion(page, selector, { alignPageY = false, viewportOnly = false } = {}) {
  const options = { animations: "disabled", caret: "hide", scale: "css" };
  if (!selector) return page.screenshot(options);
  if (viewportOnly) {
    // Chromium's captureBeyondViewport can briefly resize the window to 1x1.
    // A live Clip Breaker dialog rebuilds its wall on that resize, losing the
    // actual play we just performed. Capture the visible modal in viewport
    // coordinates instead; never silently truncate an offscreen region.
    invariant(!alignPageY, "viewport-only capture does not support page Y alignment");
    const { box, width, height } = await regionLocator(page, selector).evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { box: { x, y, width, height }, width: window.innerWidth, height: window.innerHeight };
    });
    const clip = wholePixelClip(box);
    invariant(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height &&
      clip.width > 0 && clip.height > 0 && clip.x >= 0 && clip.y >= 0 &&
      clip.x + clip.width <= width && clip.y + clip.height <= height, `region ${selector} does not fit the viewport`);
    return page.screenshot({ ...options, clip });
  }
  const box = await regionBox(page, selector);
  const offset = Math.round(box.y) - box.y;
  const capture = (bounds) => page.screenshot({ ...options, clip: wholePixelClip(bounds), fullPage: true });
  if (!alignPageY || offset === 0) return capture(box);

  // Offset the page in layout space so Chromium rasterizes the text at the
  // same vertical phase on both sides. Rounding the crop alone only moves the
  // edge of the image. Restore the page before collecting structure or clicking.
  const restore = await regionLocator(page, selector).evaluateHandle((element, dy) => {
    // Fixed overlays are positioned against the viewport, which does not move
    // with the document root. Move their outermost fixed ancestor instead.
    let anchor = document.documentElement;
    for (let parent = element; parent && parent !== document.documentElement; parent = parent.parentElement) {
      if (getComputedStyle(parent).position === "fixed") anchor = parent;
    }
    const style = anchor.style;
    const hadStyle = anchor.hasAttribute("style");
    const restore = [];
    const set = (name, value) => {
      const original = style.getPropertyValue(name);
      const priority = style.getPropertyPriority(name);
      style.setProperty(name, value, "important");
      restore.push(() => {
        if (original) style.setProperty(name, original, priority);
        else style.removeProperty(name);
      });
    };
    const computed = getComputedStyle(anchor);
    const { position } = computed;
    const top = position === "static" ? 0 : Number.parseFloat(computed.top);
    const bottom = position === "static" ? NaN : Number.parseFloat(computed.bottom);
    if (position === "static") set("position", "relative");
    if (Number.isFinite(top) || !Number.isFinite(bottom)) {
      set("top", `${(top || 0) + dy}px`);
    }
    if (Number.isFinite(bottom)) set("bottom", `${bottom - dy}px`);
    return () => {
      for (const reset of restore) reset();
      if (!hadStyle && style.length === 0) anchor.removeAttribute("style");
    };
  }, offset);
  try {
    const aligned = await regionBox(page, selector);
    invariant(aligned.y === Math.round(box.y) && aligned.x === box.x &&
      aligned.width === box.width && aligned.height === box.height, `region ${selector} could not be aligned for capture`);
    return await capture(aligned);
  } finally {
    await restore.evaluate((reset) => reset()).finally(() => restore.dispose());
  }
}

/** The region's pixels cut from the screen's image, or null when it reaches outside the screen. */
function cropFromScreen(screenPng, screenClip, clip) {
  const x = clip.x - screenClip.x;
  const y = clip.y - screenClip.y;
  if (x < 0 || y < 0 || x + clip.width > screenPng.width || y + clip.height > screenPng.height) return null;
  const crop = new PNG({ width: clip.width, height: clip.height });
  PNG.bitblt(screenPng, crop, x, y, clip.width, clip.height, 0, 0);
  return crop;
}

/**
 * The page clock is paused (plan 5.2: a fixed clock). Run it forward so
 * timed toasts, measuring passes and transitions finish the same way every
 * time, then wait until the region paints the same twice running. A page that
 * keeps reading from its host supplies its own `advance`.
 */
export async function settle(page, selector, { advance = (ms) => page.clock.runFor(ms), ...options } = {}) {
  await page.evaluate(() => document.fonts.ready);
  if (!frozenDesigns.has(page)) await advance(SETTLE_CLOCK_MS);
  let previous = await screenshotRegion(page, selector, options);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await page.waitForTimeout(250);
    const current = await screenshotRegion(page, selector, options);
    if (current.equals(previous)) return { stable: true, bytes: current, attempts: attempt + 1 };
    previous = current;
  }
  return { stable: false, bytes: previous, attempts: 40 };
}

export async function collectStructure(page, selector) {
  return page.evaluate(({ selector: rootSelector, properties }) => {
    const root = rootSelector ? document.querySelector(rootSelector) : document.body;
    if (!root) return null;
    const origin = root.getBoundingClientRect();
    const round = (value) => Math.round(value * 100) / 100;
    const skipped = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "LINK", "META", "HELMET"]);
    const elements = [];
    const walk = (element, trail) => {
      if (skipped.has(element.tagName)) return;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const aria = {};
      for (const attribute of element.attributes) {
        if (attribute.name.startsWith("aria-")) aria[attribute.name] = attribute.value;
      }
      const text = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      // A closed select's options have no layout box, so their rectangle is all
      // zeros and "relative to the region" would only record where the region
      // sits on its page, which differs between the design and the app.
      const select = element.closest("select");
      const boxless = select !== null && select !== element && element.getClientRects().length === 0;
      elements.push({
        path: trail,
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute("role") ?? "",
        text,
        aria,
        box: boxless ? { x: 0, y: 0, width: 0, height: 0 } :
          { x: round(rect.x - origin.x), y: round(rect.y - origin.y), width: round(rect.width), height: round(rect.height) },
        // Embedded pictures become fresh blob: URLs on every load; their pixels are compared at level 2.
        style: Object.fromEntries(properties.map((property) => [property,
          style.getPropertyValue(property).replace(/blob:[^")]+/g, "blob:")])),
      });
      let index = 0;
      for (const child of element.children) {
        walk(child, `${trail}>${child.tagName.toLowerCase()}:${index}`);
        index += 1;
      }
    };
    walk(root, root.tagName.toLowerCase());
    return elements;
  }, { selector, properties: STYLE_PROPERTIES });
}

async function focusDescriptor(page) {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return "body";
    const name = element.getAttribute("aria-label") ?? element.textContent?.replace(/\s+/g, " ").trim().slice(0, 60) ?? "";
    return `${element.tagName.toLowerCase()}[role=${element.getAttribute("role") ?? ""}] ${name}`;
  });
}

async function ariaSnapshot(page, selector) {
  const locator = regionLocator(page, selector) ?? page.locator("body");
  return locator.ariaSnapshot();
}

// Chromium can rasterize identical rounded controls differently depending on
// their enclosing compositor phase. Give both locked Z41 footers the same
// paint surface for the base raster only; never change their layout or the
// DOM measured by the structural and interaction checks.
async function settleZ41Footer(page, region, selector, viewport, options) {
  if (region.status !== "locked" ||
      !["s03.dfz-z41-footer-used-single.default", "s03.dfz-z41-footer-used-multiple.default"].includes(region.id) ||
      !["1280x800", "1024x768"].includes(viewport)) return settle(page, selector, options);
  const restore = await regionLocator(page, selector).evaluateHandle(footer => {
    const style = footer.style;
    const hadStyle = footer.hasAttribute("style");
    const original = style.getPropertyValue("will-change");
    const priority = style.getPropertyPriority("will-change");
    const box = element => {
      if (!element) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height];
    };
    const geometry = () => JSON.stringify([box(footer), box(footer.querySelector("[data-fplace]"))]);
    const reset = () => {
      if (original) style.setProperty("will-change", original, priority);
      else style.removeProperty("will-change");
      if (!hadStyle && style.length === 0) {
        // Flush Chromium’s pending CSSOM attribute serialization before removal.
        footer.getAttribute("style");
        footer.removeAttribute("style");
      }
    };
    const before = geometry();
    try {
      style.setProperty("will-change", "transform", "important");
      if (geometry() !== before) throw new Error("Z41 footer compositing changed geometry");
    } catch (error) {
      reset();
      throw error;
    }
    return () => {
      const during = geometry();
      reset();
      if (geometry() !== during) throw new Error("Z41 footer compositing changed geometry on restoration");
    };
  });
  try {
    return await settle(page, selector, options);
  } finally {
    await restore.evaluate(reset => reset()).finally(() => restore.dispose());
  }
}

/** One side (design or app) in the requested state: base capture, then each interaction route. */
export async function captureSide(page, region, side, viewport, advance) {
  const selector = side === "design" ? region.design.selector ?? null : region.app.selector ?? null;
  await pauseClock(page);
  const viewportOnly = side === "app" && isClipBreakerState(region.app.state) && region.app.state !== "clip-breaker-offer";
  const options = { alignPageY: region.alignPageY === true, viewportOnly, ...(advance ? { advance } : {}) };
  const settled = await settleZ41Footer(page, region, selector, viewport, options);
  const base = {
    stable: settled.stable,
    bytes: settled.bytes,
    png: PNG.sync.read(settled.bytes),
    structure: await collectStructure(page, selector),
  };
  const routes = [];
  for (const route of region.routes ?? []) {
    const steps = [];
    for (const step of route.steps) {
      const outcome = await runStep(page, step, side, viewport);
      if (outcome !== "done") {
        steps.push({ outcome });
        if (outcome === "unmapped") break;
        continue;
      }
      const after = await settle(page, selector, options);
      steps.push({
        outcome,
        stable: after.stable,
        png: PNG.sync.read(after.bytes),
        bytes: after.bytes,
        focus: await focusDescriptor(page),
        aria: await ariaSnapshot(page, selector),
      });
    }
    routes.push({ name: route.name, steps });
  }
  return { base, routes };
}

/** Every page starts at the same fixed time; the clock is paused once the state is reached. */
async function installClock(page) {
  await page.clock.install({ time: FIXED_TIME });
}

export async function pauseClock(page) {
  if (frozenDesigns.has(page)) return;
  // The page clock keeps running between reading it and pausing it; on a busy
  // machine more than a second can pass, and pauseAt refuses a time in the past.
  for (let attempt = 1; ; attempt += 1) {
    const now = await page.evaluate(() => Date.now());
    try {
      await page.clock.pauseAt(now + 1_000);
      return;
    } catch (error) {
      if (attempt >= 5 || !/to the past/.test(String(error?.message))) throw error;
    }
  }
}

/**
 * Open a design in one state (plan 5.1, the state book): its own URL options,
 * then its viewport control, then the state's steps. The file is served unmodified.
 */
/**
 * Wait for the design's screen. The clock is paused, so a design that only draws its
 * screen after a timer gets the clock advanced in fixed steps; one that draws it at
 * once never has its clock touched here.
 */
async function waitForScreen(page, selector) {
  const screen = page.locator(selector).first();
  try {
    await screen.waitFor({ state: "visible", timeout: 10_000 });
    return;
  } catch {
    // Fall through: advance the paused clock until the screen appears.
  }
  for (let step = 0; step < 60; step += 1) {
    await page.clock.runFor(500);
    if (await screen.isVisible()) return;
  }
  await screen.waitFor({ state: "visible", timeout: 1_000 });
}

/**
 * Chromium photographs an area below the fold by making the window 1x1 for a moment. When a design's
 * resize handler ran in that moment, it laid itself out for a 1 px window: r36's Clip player took 18 to
 * over 30 seconds and was left in another place. No design is measured at that size, so the design is
 * not told of it; the resize back to its real size still arrives.
 */
export async function hideCaptureWindow(page) {
  await page.addInitScript(() => window.addEventListener("resize", (event) => {
    if (window.innerWidth <= 1 && window.innerHeight <= 1) event.stopImmediatePropagation();
  }, true));
}

export async function openDesign(browser, server, references, staged, side, viewportName, waitSelector) {
  const viewport = VIEWPORTS[viewportName];
  const window = side.window ?? { width: viewport.width, height: viewport.height };
  const context = await browser.newContext({ ...CONTEXT_OPTIONS, viewport: window });
  const log = { errors: [], blocked: new Set(), unmapped: new Set() };
  await routeDesignNetwork(context, references, log);
  const page = await context.newPage();
  await hideCaptureWindow(page);
  watchPage(page, log);
  // The clock runs until it is paused, and pauseAt refuses a time in the past, so
  // install it a minute early: a busy machine can take over a second to get here.
  await page.clock.install({ time: new Date(FIXED_TIME.getTime() - 60_000) });
  // Pause before the design loads, so none of its start-up timers fire on the real
  // clock. On a busy machine a real-time start-up runs further before the pause, and
  // r36's start-up scrolls then landed in a different order (the script page was left
  // at its end in some renders and at its top in others).
  await page.clock.pauseAt(new Date(FIXED_TIME.getTime() + 1_000));
  const design = references.designs.find((candidate) => candidate.id === side.design);
  const entry = design.entries[side.entry];
  await page.goto(`${repositoryUrl(server.baseUrl, path.join(staged.get(design.id), entry))}${side.query ?? ""}`, { waitUntil: "load" });
  if (waitSelector) await waitForScreen(page, waitSelector);
  // Designs run their own start-up timers (r36 replays a fixture). Let them finish on the
  // paused clock before the first step, and give every step the same fixed time after it,
  // so a step never lands at a different moment of the design's own timeline.
  const steps = [...(side.viewportSetup?.[viewportName] ?? []), ...(side.setup ?? [])];
  if (steps.length) {
    await pauseClock(page);
    await page.clock.runFor(SETTLE_CLOCK_MS);
    for (const step of steps) {
      await runStep(page, step, "design", viewportName);
      await page.clock.runFor(step.freezeAfterMs ?? STEP_CLOCK_MS);
      if (step.freezeAfterMs !== undefined) frozenDesigns.add(page);
    }
  }
  if (design.id === "clip-breaker-r2" || design.id === "table-card-r3") {
    try {
      const frame = page.locator(waitSelector);
      assertApprovedRevisionFrame(design.id, viewport, await frame.count(), await frame.first().boundingBox());
    } catch (error) {
      await context.close();
      throw error;
    }
  }
  return { context, page, log };
}

/**
 * One render of a state: settle once on the state's screen, then capture the
 * screen and every region of the state from that same render.
 */
export async function captureState(page, screenSelector, regions) {
  await pauseClock(page);
  const settled = await settle(page, screenSelector);
  const screen = { stable: settled.stable, bytes: settled.bytes, png: PNG.sync.read(settled.bytes), structure: null };
  const captures = new Map();
  for (const region of regions) {
    try {
      const selector = region.design.selector ?? null;
      // Use the settled raster for the whole screen and its contained regions.
      // A second raster can decode a thumbnail differently (#1245).
      const wholeScreen = selector === screenSelector;
      const crop = !wholeScreen && screenSelector && selector ? cropFromScreen(screen.png,
        wholePixelClip(await regionBox(page, screenSelector)), wholePixelClip(await regionBox(page, selector))) : null;
      const bytes = wholeScreen ? screen.bytes : crop ? PNG.sync.write(crop) : await screenshotRegion(page, selector);
      captures.set(region.id, {
        base: { stable: settled.stable, bytes, png: wholeScreen ? screen.png : crop ?? PNG.sync.read(bytes), structure: await collectStructure(page, selector) },
        routes: [],
      });
    } catch (error) {
      captures.set(region.id, { error: (error instanceof Error ? error.message : String(error)).split("\n")[0] });
    }
  }
  return { screen, captures };
}

// #1768: Producer approved removing the reference's mock browser chrome. These are the
// r36 regions whose height is the window's: the frame itself, and the script page and
// side panels under the header, which gain the strip's 30 px. After the unmodified state
// and all its regions are recorded, they are captured again with only the drawn strip
// hidden. No pixel masks or size waivers.
const CHROME_FREE = [
  { id: /^s03\.dfz-next-frame\.default$/, width: { "1280x800": 1280, "1024x768": 1024 }, whole: true },
  { id: /^s03\.dfz-page-scroller\.default$/, width: { "1280x800": 933, "1024x768": 717 } },
  { id: /^s03\.dfz-(?:z45-comments\.comments|z40-library\.[\w-]+)$/, width: { "1280x800": 340, "1024x768": 300 } },
];
const chromeFree = (region) => region.reference?.design === "s03-r36" && region.state?.startsWith("s03.")
  ? CHROME_FREE.find(({ id }) => id.test(region.id)) : undefined;
export const needsChromeFreeReference = (region) => chromeFree(region) !== undefined;

/** Hide the drawn strip once and prove each region moved by exactly its 30 px. Sizes are by region id. */
export async function reflowChromeFreeReference(page, regions, viewport) {
  const targets = regions.map((region) => {
    const { width, whole = false } = chromeFree(region);
    return { id: region.id, selector: region.design.selector, width: width[viewport], whole };
  });
  return page.evaluate(({ targets, width, height }) => {
    const check = (condition, message) => { if (!condition) throw new Error(`#1768: ${message}`); };
    const frame = document.querySelector('[data-frame="1"]');
    const nav = frame?.querySelector(':scope > [data-product-nav="1"]');
    const strip = nav?.previousElementSibling;
    check(frame && nav && strip, "missing reference frame, nav or strip");
    check(strip.style.height === "var(--titlebar-h)" && strip.getBoundingClientRect().height === 30 &&
      strip.textContent.includes("vera.suite / script-to-timeline / harbor-lights-explainer"), "unexpected mock chrome");
    const measured = targets.map((target) => {
      const node = document.querySelector(target.selector);
      check(node && frame.contains(node), `missing reference region ${target.id}`);
      return { ...target, node, before: node.getBoundingClientRect() };
    });
    const sized = (rect) => rect.width === width && rect.height === height;
    check(sized(frame.getBoundingClientRect()), "unexpected reference viewport");
    // Match wholePixelClip's CSS-pixel raster dimensions. The r36 flex layout
    // has a fractional height; keep the exact layout deltas checked below.
    const raster = (rect) => ({ width: Math.round(rect.width), height: Math.round(rect.height) });
    for (const { id, before, whole, width: expected } of measured) {
      const { width: w, height: h } = raster(before);
      check(w === expected && h === (whole ? height : height === 800 ? 610 : 580), `unexpected original geometry of ${id}: ${w}x${h}`);
    }
    strip.style.setProperty("display", "none", "important");
    check(sized(frame.getBoundingClientRect()), "the reference viewport changed");
    return Object.fromEntries(measured.map(({ id, node, before, whole }) => {
      const after = node.getBoundingClientRect();
      const grown = whole ? 0 : 30;
      check(after.width === before.width && after.height === before.height + grown && after.y === before.y - grown &&
        after.x === before.x, `${id} did not reflow by exactly the approved 30 px`);
      return [id, { original: raster(before), reflowed: raster(after) }];
    }));
  }, { targets, ...VIEWPORTS[viewport] });
}

/**
 * What proves the design renders the same twice. A second raster after the reflow can decode a
 * thumbnail differently (#1245), so a pending region proves it on its original, unmodified
 * capture. A locked region must also repeat exactly below the strip, where it is compared.
 */
export const selfCheckSide = (region, capture) =>
  capture.original && region.status !== "locked" ? { base: capture.original, routes: [] } : capture;

/** Replace the captures of a state's full-height regions with ones taken below the drawn strip. */
async function captureChromeFree(page, regions, viewport, captures) {
  const originals = new Map(regions.map((region) => [region.id, captures.get(region.id)?.base]));
  try {
    for (const [id, original] of originals) if (!original) throw new Error(`#1768: original capture missing for ${id}`);
    const reflows = await reflowChromeFreeReference(page, regions, viewport);
    for (const region of regions) {
      const original = originals.get(region.id);
      const reflow = reflows[region.id];
      const { selector } = region.design;
      const matches = (png, size) => png.width === size.width && png.height === size.height;
      invariant(matches(original.png, reflow.original), `#1768: the original capture of ${region.id} changed size`);
      // Already settled above; do not advance reference fixture timers again.
      const settled = await settle(page, selector, { advance: async () => {} });
      const png = PNG.sync.read(settled.bytes);
      invariant(matches(png, reflow.reflowed), `#1768: the reflowed capture of ${region.id} changed size`);
      captures.set(region.id, { base: { stable: settled.stable && original.stable, bytes: settled.bytes, png,
        structure: await collectStructure(page, selector) }, routes: [], original, reflow });
    }
  } catch (error) {
    for (const [id, original] of originals) captures.set(id, { error: errorLine(error), original });
  }
}

export async function selectNextCaptureApp(app, plan) {
  if (plan?.seedVariant === "f19") {
    if (!app.f19 || typeof app.readSaved !== "function") throw Error("F19 capture requires its isolated saved fixture");
    const selected = { projectId: app.projectId, saved: app.saved, verifySaved: async () =>
      assert.deepEqual(await app.readSaved(), app.saved, "F19 capture preserves the saved receipt") };
    await selected.verifySaved();
    return { ...app, selected };
  }
  if (plan?.provisionFixture === undefined) return app;
  if (plan.signedIn || !app.selectFixture) throw Error("selected fixture needs the enrolled seed");
  const selected = await app.selectFixture(plan);
  return { ...app, projectId: selected.projectId, revision: selected.saved.revision, selected };
}

// Probe the real account before resolving a Viewer state. The actual capture
// opens a fresh isolated context with that same storage and verifies again.
export async function viewerCaptureSession(browser, app, region) {
  const { requiredRoleAccount, withRequiredSession } = await import("./df-lift/measure-seed.mjs");
  const { headerRoleAccount } = await import("./df-lift/z10-header.measure-state.mjs");
  const required = requiredRoleAccount(region);
  if (!required || !app[required] && !headerRoleAccount(region)) return undefined;
  return withRequiredSession(browser, app, region, ({ role }) => ({ role }));
}

export async function captureAccount(app, region, plan) {
  const { requiredRoleAccount } = await import("./df-lift/measure-seed.mjs");
  const { headerRoleAccount } = await import("./df-lift/z10-header.measure-state.mjs");
  const required = requiredRoleAccount(region);
  if (required && required !== "viewer") {
    const label = required === "editor" ? "Editor" : "Researcher", account = app[required];
    if (!account?.storageState || !account.actorId || account.origin === app.origin)
      throw new Error(label + " capture needs a separate seeded account");
    if (headerRoleAccount(region) && (plan?.signedIn || plan?.provisionFixture !== undefined))
      throw new Error("Role capture cannot use the Producer account or enrolled fixture");
    return account;
  }
  if (required === "viewer") {
    if (!app.viewer?.storageState || !app.viewer.actorId || app.viewer.origin === app.origin)
      throw new Error("Viewer capture needs a separate seeded account");
    if (plan?.signedIn) throw new Error("Viewer capture cannot use the Producer account");
    if (plan?.provisionFixture !== undefined) throw Error("selected fixture needs the enrolled seed");
    return app.viewer;
  }
  if (plan?.signedIn) {
    if (!app.account) throw new Error("signed-in capture needs the seeded account");
    return app.account;
  }
  return null;
}

async function openApp(browser, appStorage, app, region, viewportName, plan) {
  const viewport = VIEWPORTS[viewportName];
  const account = await captureAccount(app, region, plan);
  if (region.app.state === "next-project") app = await selectNextCaptureApp(app, plan);
  if (account) {
    appStorage = account.storageState;
    app = { ...app, origin: account.origin };
  }
  const context = await newAppPageContext(browser, appStorage);
  const page = await context.newPage();
  const log = { errors: [], blocked: new Set(), unmapped: new Set() };
  watchPage(page, log);
  const selectedTraffic = app.selected ? recordNextRequests(page, app.origin) : null;
  const { headerRoleAccount } = await import("./df-lift/z10-header.measure-state.mjs");
  const roleTraffic = headerRoleAccount(region) ? recordNextRequests(page, app.origin) : null;
  try {
    const clipBreaker = await openAppState(page, app, region, viewport, viewportName, plan);
    return { context, page, log, selected: app.selected, selectedTraffic, clipBreaker, roleTraffic, origin: app.origin };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

// #1384, #1394: /next/ waits for the visible Library's chained Research reads or, on
// hidden tabs, up to four 12 s session stages followed by a 60 s badge read.
// Allow another 12 s for mounting. The wait ends as soon as the frame is ready.
export const NEXT_READY_TIMEOUT_MS = 120_000;

async function openAppState(page, app, region, viewport, viewportName, plan) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await installClock(page);
  let clipBreaker;
  if (isClipBreakerState(region.app.state)) {
    clipBreaker = await openClipBreakerState(page, app, region.app.state);
  } else if (region.app.state === "new-project") {
    await page.goto(new URL("/classic", app.origin).href, { waitUntil: "load" });
    await page.locator("#new-project-title").fill(region.app.title);
    await page.locator("#new-project-form button[type=submit]").click();
    await page.locator("#script-rows").waitFor({ state: "visible", timeout: 30_000 });
  } else if (region.app.state === "youtube-presentation") {
    await page.goto(nextProjectUrl(app, undefined, "/"), { waitUntil: "load" });
    await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: NEXT_READY_TIMEOUT_MS });
  } else if (region.app.state === "next-project") {
    await page.goto(nextProjectUrl(app, plan?.query, region.app.entryPath), { waitUntil: "load" });
    await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: NEXT_READY_TIMEOUT_MS });
    // Card pictures arrive after the frame is ready. Wait until their reads finish; captureSide then
    // waits for identical paints. (Not requestAnimationFrame: under the gate's page clock it can stall.)
    await page.waitForLoadState("networkidle", { timeout: 60_000 });
    if (app.selected) await assertReceipt(page, app.selected.projectId, app.selected.saved);
    else if (region.app.entryPath === "/") await assertReceipt(page, app.projectId, app.saved);
    await plan?.setup?.({ page, viewport: viewportName });
    await plan?.verify?.({ page, viewport: viewportName });
  } else if (region.app.state === "home") {
    await page.goto(app.origin, { waitUntil: "load" });
    await page.locator("#home-view").waitFor({ state: "visible", timeout: 30_000 });
  } else {
    throw new Error(`region ${region.id}: unknown app state ${region.app.state}`);
  }
  for (const step of region.app.setup ?? []) await runStep(page, step, "app", viewportName);
  await clipBreaker?.verify();
  return clipBreaker;
}

/**
 * One app page's own browser context. Playwright's page.clock belongs to the context, not the
 * page: on a shared context one worker's install, pauseAt and runFor reach every other worker's
 * open page, so a page settled 20 s ahead made the next pauseAt fail ("Cannot fast-forward to
 * the past") and a page still loading had its timers paused under it.
 */
export async function newAppPageContext(browser, storageState) {
  const context = await browser.newContext({ ...CONTEXT_OPTIONS, viewport: { width: 1280, height: 800 },
    ...(storageState ? { storageState } : {}) });
  await context.route(/^https?:\/\//, (route) => {
    const { hostname } = new URL(route.request().url());
    return hostname === "127.0.0.1" ? route.continue() : route.abort("blockedbyclient");
  });
  return context;
}

/** The browser storage an app page starts from: enrolled once, then copied into each page's context. */
async function enrollAppStorage(browser, app) {
  // The seeded /next/ host enrolled this browser storage while seeding.
  if (app.storageState) return app.storageState;
  const context = await newAppPageContext(browser, null);
  try {
    const page = await context.newPage();
    await page.goto(`${app.origin}/#launch=${app.launchCode}`);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64, null, { timeout: 60_000 });
    if (app.presentationHighlights) {
      const document = app.presentationDocument;
      const { projectId, title } = document;
      const row = document.activeDraft.blocks.find(block => block.type === "visual_only");
      const session = new AppSession(page, app.origin);
      await session.request("/authoring/projects", "POST", {
        projectId, title, clientRequestId: seedId("youtube-presentation-create", projectId), document,
      });
      // Project creation cannot supply authored presentation state. Use the trusted
      // save route to pin the capture and validate the saved geometry and timing.
      for (const edit of [{ kind: "set_enabled", enabled: true },
        { kind: "set_authored", frames: [], groups: app.presentationHighlights }]) {
        const head = await session.request(`/authoring/projects/${projectId}/document`);
        const savedRow = head.document.activeDraft.blocks.find(block => block.id === row.id);
        await session.request("/authoring/youtube-presentation", "POST", {
          timelineProjectId: projectId, clientMutationId: seedId(edit.kind, projectId),
          expectedRevision: head.revision, expectedDigest: head.digest,
          expectedRowEditRevision: head.document.rowEditRevision ?? 0,
          command: { kind: "edit_youtube_presentation", rowId: row.id, payloadId: row.payload.payloadId, expectedRowVersion: savedRow.version,
            expectedSequenceVersion: null, expectedSlotVersion: null, edit },
        });
      }
    }
    return await context.storageState();
  } finally {
    await context.close();
  }
}

function blankPng(width, height, color) {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) png.data.set([...color, 255], index);
  return png;
}

/**
 * DFZ G (#1201): the design is rendered twice and the renders must match at 0 px. When they
 * do not, a third render breaks the tie: it passes if it matches either earlier render
 * exactly (still 0 px, no tolerance). Inputs are compareRgba results; the third render's
 * comparisons are null until it exists. Returns whether a third render is needed and the
 * outcome, with `keep` naming the pair of renders (indexes 0, 1, 2) to use afterwards.
 */
export function decideSelfRender({ firstSecond, thirdFirst = null, thirdSecond = null }) {
  if (firstSecond.pixelIdentical) return { needsRetry: false, pass: true, retried: false, keep: [0, 1] };
  if (!thirdFirst && !thirdSecond) return { needsRetry: true, pass: false, retried: false, keep: [0, 1] };
  const matchesFirst = Boolean(thirdFirst?.pixelIdentical);
  const matchesSecond = Boolean(thirdSecond?.pixelIdentical);
  return {
    needsRetry: false,
    pass: matchesFirst || matchesSecond,
    retried: true,
    matched: matchesFirst ? "first" : matchesSecond ? "second" : null,
    keep: matchesFirst ? [0, 2] : matchesSecond ? [1, 2] : [0, 1],
  };
}

/**
 * #122 evidence images: a 50/50 overlay and a magenta difference mask. A pixel only one side has is
 * painted (blue app-only, red design-only) unless `rectangles` covers it (#1465: an accepted size's
 * masked strip).
 */
export function evidenceImages(source, candidate, rectangles = []) {
  const width = Math.max(source.width, candidate.width);
  const height = Math.max(source.height, candidate.height);
  const overlay = blankPng(width, height, [242, 243, 245]);
  const diff = blankPng(width, height, [246, 247, 248]);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const outputOffset = (y * width + x) * 4;
      const inSource = x < source.width && y < source.height;
      const inCandidate = x < candidate.width && y < candidate.height;
      if (!inSource || !inCandidate) {
        if (inRectangles(rectangles, x, y)) continue;
        const color = inSource ? [222, 57, 57] : [55, 114, 220];
        overlay.data.set([...color, 255], outputOffset);
        diff.data.set([...color, 255], outputOffset);
        continue;
      }
      const sourceOffset = (y * source.width + x) * 4;
      const candidateOffset = (y * candidate.width + x) * 4;
      let maximumDelta = 0;
      for (let channel = 0; channel < 3; channel += 1) {
        const sourceChannel = source.data[sourceOffset + channel];
        const candidateChannel = candidate.data[candidateOffset + channel];
        maximumDelta = Math.max(maximumDelta, Math.abs(sourceChannel - candidateChannel));
        overlay.data[outputOffset + channel] = Math.round((sourceChannel + candidateChannel) / 2);
      }
      if (maximumDelta > 0) {
        const strength = Math.max(72, maximumDelta);
        diff.data[outputOffset] = 255;
        diff.data[outputOffset + 1] = 255 - strength;
        diff.data[outputOffset + 2] = 255 - Math.round(strength / 2);
      }
    }
  }
  return { overlay, diff };
}

/** Compare two captures of the same region at all three levels. */
export function compareCaptures(left, right, { rectangles = [], ignoreProperties = [], sizes = [], exactWidths = [], exactStyles = [], limits = [], omitDesignOptions = [] } = {}) {
  const leftPng = rectangles.length ? maskRectangles(left.base.png, rectangles) : left.base.png;
  const rightPng = rectangles.length ? maskRectangles(right.base.png, rectangles) : right.base.png;
  const pixels = compareRgba(leftPng, rightPng, { sizes, rectangles });
  const maskLimits = checkMaskLimits(left.base.png, right.base.png, limits, { acceptedSize: pixels.acceptedSize });
  const structure = left.base.structure && right.base.structure ?
    compareStructure(left.base.structure, right.base.structure, { ignoreProperties, exactWidths, exactStyles, omitDesignOptions }) :
    { match: false, differenceCount: 1, differences: [{ property: "region root", design: Boolean(left.base.structure), app: Boolean(right.base.structure) }] };
  const routes = (left.routes ?? []).map((route, index) => {
    const other = right.routes?.[index];
    const steps = route.steps.map((step, stepIndex) => {
      const otherStep = other?.steps[stepIndex];
      if (step.outcome !== "done" || otherStep?.outcome !== "done") {
        return { pass: step.outcome === "skipped" && otherStep?.outcome === "skipped", outcome: `${step.outcome} / ${otherStep?.outcome ?? "missing"}` };
      }
      const stepPixels = compareRgba(step.png, otherStep.png);
      return {
        pass: stepPixels.pixelIdentical && step.focus === otherStep.focus && step.aria === otherStep.aria,
        changedPixels: stepPixels.changedPixels ?? null,
        geometryMatch: stepPixels.geometryMatch,
        focus: step.focus === otherStep.focus ? "same" : { design: step.focus, other: otherStep.focus },
        aria: step.aria === otherStep.aria ? "same" : "differs",
      };
    });
    return { name: route.name, pass: steps.every((step) => step.pass), steps };
  });
  const stable = left.base.stable && right.base.stable;
  const pass = stable && pixels.pixelIdentical && structure.match && routes.every((route) => route.pass) &&
    maskLimits.every((limit) => limit.pass);
  // #1465: mask the evidence strips only for an accepted size pair; a rejected size still shows its extra rows.
  const evidenceRectangles = pixels.acceptedSize ? rectangles : [];
  return { pass, stable, pixels, structure, routes, maskLimits, images: evidenceImages(leftPng, rightPng, evidenceRectangles) };
}

function summarize(comparison) {
  if (!comparison.pixels.geometryMatch) {
    const { source, candidate } = comparison.pixels;
    return `size ${source.width}×${source.height} vs ${candidate.width}×${candidate.height}`;
  }
  const parts = [`${comparison.pixels.changedPixels} px changed`, `${comparison.structure.differenceCount} structure differences`];
  const routeFailures = comparison.routes.filter((route) => !route.pass).length;
  if (comparison.routes.length) parts.push(`${routeFailures}/${comparison.routes.length} routes differ`);
  if (!comparison.stable) parts.push("never settled");
  for (const limit of comparison.maskLimits ?? []) {
    if (!limit.pass) {
      parts.push(`${limit.id} over its accepted limit (${limit.changedPixels} px, max delta ${limit.maxChannelDelta}; ` +
        `allowed ${limit.limit.changedPixels} px, ${limit.limit.maxChannelDelta})`);
    }
  }
  return parts.join(", ");
}

export async function writePng(file, png) {
  await writeFile(file, PNG.sync.write(png));
}

export async function writeAppEvidence(regionPath, { evidence, ...report }) {
  for (const [name, write] of [
    ["app.png", file => writeFile(file, evidence.bytes)],
    ["app-overlay.png", file => writePng(file, evidence.overlay)],
    ["app-diff.png", file => writePng(file, evidence.diff)],
  ]) {
    const file = path.join(regionPath, name);
    try {
      await write(file);
    } catch (error) {
      throw new Error(`Evidence write error for ${file}: ${error.message}`, { cause: error });
    }
  }
  return report;
}

export function htmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function contactSheet(viewportName, results) {
  const sections = results.map((result) => {
    const folder = encodeURIComponent(result.region);
    const app = result.app;
    const appCaption = app?.measured ? `${htmlEscape(app.summary)}` : htmlEscape(app?.reason ?? "no app side");
    const figures = [
      `<figure><figcaption>Design (${htmlEscape(result.reference)})</figcaption><img src="${folder}/design.png"></figure>`,
      app?.measured ?
        `<figure><figcaption>App</figcaption><img src="${folder}/app.png"></figure><figure><figcaption>50/50 overlay</figcaption><img src="${folder}/app-overlay.png"></figure><figure><figcaption>Difference</figcaption><img src="${folder}/app-diff.png"></figure>` :
        `<figure class="empty"><figcaption>App</figcaption><p>${appCaption}</p></figure>`,
    ].join("");
    return `<section><h2>${htmlEscape(result.region)} <small>${htmlEscape(result.kind)} · ${htmlEscape(result.status)} · authority ${htmlEscape(result.authority)}</small></h2><p>Design vs itself: <b class="${result.selfCheck.pass ? "ok" : "bad"}">${htmlEscape(result.selfCheck.summary)}</b>${app?.measured ? ` · Design vs app: <b>${appCaption}</b>` : app?.captureFailed ? ` · Design vs app: <b class="bad">${appCaption}</b>` : ""}</p><div class="grid">${figures}</div></section>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${viewportName} fidelity contact sheet</title><style>body{margin:24px;background:#11151b;color:#eef1f5;font:14px/1.45 Inter,system-ui,sans-serif}h1{font-size:22px}h2{margin:28px 0 2px;font-size:16px}small{font-weight:400;color:#9aa3b0}p{margin:0 0 8px;color:#b7bec9}.ok{color:#7fd69a}.bad{color:#ff8a8a}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}figure{margin:0;padding:10px;background:#202631;border:1px solid #394252;border-radius:6px}figure.empty{grid-column:span 3}figcaption{margin-bottom:7px;font-weight:700}img{display:block;width:100%;height:auto;background:#fff}</style></head><body><h1>Design fidelity · ${viewportName}</h1><p>Each row: the locked design, the app in the same state, a 50/50 overlay and the difference (magenta marks any changed pixel; red or blue marks a size mismatch). Pending regions report only; locked regions block a merge.</p>${sections}</body></html>`;
}

async function writeContactSheet(browser, viewportPath, viewportName, results) {
  const htmlPath = path.join(viewportPath, "contact-sheet.html");
  await writeFile(htmlPath, contactSheet(viewportName, results));
  const page = await browser.newPage({ viewport: { width: 1800, height: 1200 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load" });
  // A long sheet is past what one screenshot can hold; the HTML sheet is the record then.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  if (height <= 16_000) {
    await page.screenshot({ path: path.join(viewportPath, "contact-sheet.png"), fullPage: true, animations: "disabled", caret: "hide", scale: "css" });
  }
  await page.close();
}

export function summaryMarkdown(report) {
  const attempts = report.results.filter(({ app }) => app?.measured === true || app?.captureFailed === true);
  const lines = [
    `## Design fidelity gate: ${report.pass ? "pass" : "FAIL"}`,
    "",
    `References: ${report.references.pass ? `${report.references.checked.length} designs hash-checked` : "**hash drift**"}. ` +
      `Inter bundled: ${report.font.interAvailable ? "yes" : "**no**"}. Chromium ${report.environment.chromium} (revision ${report.environment.chromiumRevision}).`,
    "",
    ...(attempts.length && attempts.every(({ app }) => !app.measured && app.captureFailed) ?
      [`**Warning: All attempted app captures failed (${attempts.length}).** No app comparison was measured.`, ""] : []),
    ...(report.states?.length ? [
      `### State book: ${report.states.filter((state) => state.selfCheck.pass).length} of ${report.states.length} state renders reproduce with 0 px`,
      "",
      "| State | Viewport | Screen | Governing design | Rendered twice |",
      "| --- | --- | --- | --- | --- |",
      ...report.states.map((state) => `| ${state.state} | ${state.viewport} | ${state.screen}: ${state.name} | ${state.governing} | ${state.selfCheck.pass ? "0 px, identical" : `**${state.selfCheck.summary}**`} |`),
      "",
      "### Regions",
      "",
    ] : []),
    "| Region | Viewport | Status | Design vs itself | Design vs app |",
    "| --- | --- | --- | --- | --- |",
    ...report.results.map((result) => `| ${result.region} | ${result.viewport} | ${result.status} | ${result.selfCheck.pass ? "0 px, identical" : `**${result.selfCheck.summary}**`} | ${result.app?.measured ? result.app.summary : result.app?.captureFailed ? `**${result.app.reason}**` : result.app?.reason ?? "n/a"} |`),
    "",
  ];
  if (report.failures.length) lines.push("### Blocking failures", "", ...report.failures.map((failure) => `- ${failure}`), "");
  return `${lines.join("\n")}\n`;
}

export async function environment(browser) {
  const packageMetadata = JSON.parse(await readFile(path.join(REPOSITORY_ROOT, "node_modules/playwright/package.json"), "utf8"));
  const revision = /(?:chromium|headless_shell)-(\d+)/.exec(chromium.executablePath());
  return {
    node: process.versions.node,
    playwright: packageMetadata.version,
    chromium: browser.version(),
    chromiumRevision: revision?.[1] ?? "unavailable",
    platform: platform(),
    release: release(),
    arch: arch(),
    deviceScaleFactor: 1,
    colorProfile: "sRGB",
    lcdText: false,
    locale: CONTEXT_OPTIONS.locale,
    timezone: CONTEXT_OPTIONS.timezoneId,
    reducedMotion: CONTEXT_OPTIONS.reducedMotion,
    fixedTime: FIXED_TIME.toISOString(),
  };
}

export async function fontCheck(browser) {
  const page = await browser.newPage();
  await page.setContent("<p style=\"font-family: Inter\">Inter</p>");
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    return { interAvailable: document.fonts.check("16px Inter") && document.fonts.check("bold 16px Inter") };
  });
  // fonts.check() is true for any family the browser can fall back from; confirm the width really is Inter's.
  const widths = await page.evaluate(() => {
    const measure = (family) => {
      const span = document.createElement("span");
      span.style.cssText = `font: 40px ${family}; position: absolute; white-space: nowrap`;
      span.textContent = "Harbor Lights 0123456789 Wwmm";
      document.body.append(span);
      const width = span.getBoundingClientRect().width;
      span.remove();
      return width;
    };
    return { inter: measure("Inter, monospace"), fallback: measure("monospace") };
  });
  await page.close();
  return { interAvailable: result.interAvailable && widths.inter !== widths.fallback, widths };
}

/** Run `worker` over `items`, at most `size` at a time, keeping the input order in the output. */
export async function pool(items, size, worker) {
  const output = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      output[index] = await worker(items[index], index);
    }
  });
  await Promise.all(lanes);
  return output;
}

function errorLine(error) {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0];
}

/**
 * The render groups for one viewport. A state is rendered once per pass and
 * every region in it is cropped from that render. A region with interaction
 * routes or its own reveal step, or one without a state (the DF-01 form), gets a render of its own.
 */
function renderGroups(viewportName, selectedStates, selectedRegions, book) {
  const groups = [];
  const alignedRegions = [];
  for (const state of selectedStates.filter((candidate) => candidate.viewports.includes(viewportName))) {
    groups.push({
      key: state.id,
      state,
      side: designSideOf({ state: state.id }, book),
      screen: state.frame ?? null,
      regions: selectedRegions.filter((region) => region.state === state.id && !region.alignPageY && !region.routes?.length &&
        !region.design?.setup?.length && region.viewports.includes(viewportName)),
    });
  }
  for (const region of selectedRegions.filter((candidate) => candidate.viewports.includes(viewportName) &&
    (!candidate.state || candidate.alignPageY || candidate.routes?.length || candidate.design?.setup?.length))) {
    const state = region.state ? book.states.find((candidate) => candidate.id === region.state) : null;
    // Wait for the state screen when setup or phase alignment needs its own capture.
    const separateAlignment = state && region.alignPageY && !region.routes?.length && !region.design.setup?.length;
    const screen = ((region.design.setup?.length || separateAlignment) ? state?.frame : region.design.selector) ?? null;
    const group = { key: region.id, state, side: designSideOf(region, book), screen, regions: [region], routed: true };
    // Append newly split captures to retain the existing groups' shard indices.
    (separateAlignment ? alignedRegions : groups).push(group);
  }
  return [...groups, ...alignedRegions];
}

/** Preserve the per-viewport render group order, including empty state groups, for CI shards. */
export function planRenderWork(selectedStates, selectedRegions, book, { onlyViewports, shard } = {}) {
  return Object.keys(VIEWPORTS).filter((name) => !onlyViewports || onlyViewports.includes(name))
    .map((viewportName) => ({
      viewportName,
      groups: renderGroups(viewportName, selectedStates, selectedRegions, book)
        .filter((_, index) => !shard || index % shard.count === shard.index - 1),
    }));
}

export function appHostsForWork(work, skipApp = false) {
  return appHostsFor(skipApp ? [] : work.flatMap(({ groups }) => groups.flatMap(({ regions }) => regions)));
}

export function youtubeMeasurementFailures(work, results, skipApp = false) {
  if (skipApp) return [];
  const failures = [];
  for (const { viewportName, groups } of work) {
    for (const region of groups.flatMap(group => group.regions)) {
      if (region.app?.state !== "youtube-presentation") continue;
      const app = results.find(result => result.region === region.id && result.viewport === viewportName)?.app;
      if (!app?.measured) failures.push(`${region.id} at ${viewportName}: ${app?.reason ?? "YouTube app capture missing"}`);
    }
  }
  return failures;
}

async function verifyYouTubeCapture(page, region) {
  const lane = page.locator('[aria-label="Highlight lane"]');
  const fades = region.id === "s16-youtube.highlight-fades";
  const expected = [
    lane.getByRole("button", { name: /^A(?: ·|$)/u, ...(fades ? { pressed: true } : {}) }),
    lane.getByRole("button", { name: /^B(?: ·|$)/u }),
    ...(fades ? [
      page.getByText("Fade in: 0.1 s", { exact: true }),
      page.getByText("Fade out: 0.1 s", { exact: true }),
      page.getByRole("button", { name: "Increase fade in", exact: true }),
      page.getByRole("button", { name: "Increase fade out", exact: true }),
    ] : [page.locator(".yt-viewport__draft:not([hidden])")]),
  ];
  for (const locator of expected) {
    const inView = await locator.evaluate(element => new Promise(resolve => {
      const observer = new window.IntersectionObserver(([entry]) => {
        observer.disconnect();
        resolve(entry.intersectionRatio >= 0.99 && element.checkVisibility({ visibilityProperty: true }));
      });
      observer.observe(element);
    }), undefined, { timeout: 5_000 });
    assert.ok(inView, `${region.id}: ${locator} is clipped or hidden`);
  }
}

export async function runGate({ evidencePath, onlyRegions, onlyStates, onlyViewports, skipApp = false, shard,
  workers = Number(process.env.FIDELITY_WORKERS ?? 2) }) {
  const { references, states: book, regions, exceptions } = await loadFidelityInputs();
  const verification = await verifyReferences(references);
  await rm(evidencePath, { recursive: true, force: true });
  invariant(verification.pass, `locked design references failed their hash check:\n${verification.problems.join("\n")}`);
  await mkdir(evidencePath, { recursive: true });
  const selfRenderRetries = [];
  const failures = [];
  const selectedRegions = regions.regions.filter((region) => (!onlyRegions || onlyRegions.includes(region.id)) &&
    (!onlyStates || onlyStates.includes(region.state)));
  const selectedStates = book.states.filter((state) => onlyStates ? onlyStates.includes(state.id) :
    !onlyRegions || selectedRegions.some((region) => region.state === state.id));
  invariant(selectedRegions.length + selectedStates.length > 0, "no region or state selected");

  const work = planRenderWork(selectedStates, selectedRegions, book, { onlyViewports, shard });
  const staged = new Map();
  await rm(STAGING_ROOT, { recursive: true, force: true });
  const ids = new Set([...selectedRegions.map((region) => region.reference.design), ...selectedStates.map((state) => state.design)]);
  for (const id of ids) {
    const design = references.designs.find((candidate) => candidate.id === id);
    staged.set(id, await stageDesign(design, { stagingRoot: STAGING_ROOT }));
  }

  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  let app;
  let appStorage;
  let youtubeApp;
  let youtubeStorage;
  let nextApp;
  let nextStorage;
  let twoBedApp;
  let twoBedStorage;
  let f19App;
  let f19Storage;
  const results = [];
  const stateResults = [];
  try {
    const font = await fontCheck(browser);
    if (!font.interAvailable) failures.push("the bundled Inter font is not installed for this browser (see design/fidelity/README.md)");
    const hosts = appHostsForWork(work, skipApp);
    if (hosts.classic) {
      app = await startAppHost({ clipBreaker: work.some(({ groups }) => groups.some(group =>
        group.regions.some(region => isClipBreakerState(region.app?.state)))) });
      appStorage = await enrollAppStorage(browser, app);
    }
    if (hosts.youtube) {
      youtubeApp = await startHost({ VERA_FIDELITY_YOUTUBE_PRESENTATION: "highlights" });
      youtubeApp.projectId = youtubeApp.presentationDocument.projectId;
      youtubeStorage = await enrollAppStorage(browser, youtubeApp);
    }
    if (hosts.next) {
      const { requestedRoleAccounts, withF19Seed } = await import("./df-lift/measure-seed.mjs");
      const { isF19Capture } = await import("./df-lift/z36-range-update.measure-state.mjs");
      const selected = work.flatMap(({ groups }) => groups.flatMap(group => group.regions));
      if (selected.some(region => region.app?.state === "next-project" && !isF19Capture(region))) {
        nextApp = await startSeededApp(undefined, requestedRoleAccounts(selected));
        nextStorage = await enrollAppStorage(browser, nextApp);
      }
      if (selected.some(isF19Capture)) {
        f19App = await startSeededApp(withF19Seed);
        f19Storage = await enrollAppStorage(browser, f19App);
      }
      // Z23's audio over a visuals-only row needs the separate two-bed project.
      const { isZ23AudioVisualOnly } = await import("./df-lift/z23-music-brackets.measure-state.mjs");
      if (work.some(({ groups }) => groups.some(group => group.regions.some(isZ23AudioVisualOnly)))) {
        const { withSeed } = await import("./df-lift/measure-seed.mjs");
        twoBedApp = await startSeededApp((use, options) => withSeed(use, { ...options, audioVisualOnly: true }));
        twoBedStorage = await enrollAppStorage(browser, twoBedApp);
      }
    }
    for (const { viewportName, groups } of work) {
      const viewportPath = path.join(evidencePath, viewportName);
      const grouped = await pool(groups, workers, (group) => runGroup(group, viewportName, viewportPath));
      const viewportResults = grouped.flatMap((outcome) => outcome.regions);
      stateResults.push(...grouped.flatMap((outcome) => outcome.state ? [outcome.state] : []));
      results.push(...viewportResults);
      if (viewportResults.length) {
        await mkdir(viewportPath, { recursive: true });
        await writeContactSheet(browser, viewportPath, viewportName, viewportResults);
      }
    }
    failures.push(...blockingFailures(results));
    failures.push(...clipBreakerMeasurementFailures(work, results, skipApp));
    failures.push(...youtubeMeasurementFailures(work, results, skipApp));
    // Pending F19 differences remain report-only, but a missing capture is
    // not a successful evidence run.
    const { f19MeasurementFailures } = await import("./df-lift/z36-range-update.measure-state.mjs");
    failures.push(...f19MeasurementFailures(work, results, skipApp));
    for (const state of stateResults) {
      if (!state.selfCheck.pass) failures.push(`state ${state.state} at ${state.viewport}: ${state.selfCheck.summary}`);
    }
    const report = {
      schemaVersion: 1,
      issue: 1110,
      pass: failures.length === 0,
      command: "npm run fidelity:gate",
      environment: await environment(browser),
      font,
      references: verification,
      failures,
      selfRenderRetries,
      states: stateResults,
      results,
    };
    await writeFile(path.join(evidencePath, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(path.join(evidencePath, "summary.md"), summaryMarkdown(report));
    process.stdout.write(summaryMarkdown(report));
    return report.pass ? 0 : 1;
  } finally {
    await browser.close();
    await app?.stop();
    await youtubeApp?.stop();
    await nextApp?.stop();
    await twoBedApp?.stop();
    await f19App?.stop();
    await server.close();
  }

  /** Render one group twice, compare the two renders, then measure the app for each region. */
  async function runGroup(group, viewportName, viewportPath) {
    const renders = [];
    let reachError = null;
    const renderOnce = async () => {
      let opened;
      try {
        opened = await openDesign(browser, server, references, staged, group.side, viewportName, group.screen);
        let capture;
        if (group.routed) {
          const region = group.regions[0];
          const side = await captureSide(opened.page, region, "design", viewportName);
          capture = { screen: side.base, captures: new Map([[region.id, side]]) };
        } else {
          capture = await captureState(opened.page, group.screen, group.regions);
          const chromeFreeRegions = group.regions.filter(needsChromeFreeReference);
          if (chromeFreeRegions.length) await captureChromeFree(opened.page, chromeFreeRegions, viewportName, capture.captures);
        }
        renders.push({ ...capture, log: opened.log });
      } catch (error) {
        reachError = `the state could not be reached: ${errorLine(error)}`;
      } finally {
        await opened?.context.close().catch(() => undefined);
      }
    };
    for (let pass = 0; pass < 2 && !reachError; pass += 1) await renderOnce();
    // DFZ G (#1201): the two renders of a state differ, so render a third time and keep the matching pair.
    let retry = null;
    if (group.state && !group.routed && !reachError && renders.length === 2) {
      const firstSecond = compareRgba(renders[0].screen.png, renders[1].screen.png);
      if (decideSelfRender({ firstSecond }).needsRetry) {
        await renderOnce();
        if (!reachError) {
          const thirdFirst = compareRgba(renders[2].screen.png, renders[0].screen.png);
          const thirdSecond = compareRgba(renders[2].screen.png, renders[1].screen.png);
          const decision = decideSelfRender({ firstSecond, thirdFirst, thirdSecond });
          const count = (pixels) => pixels.geometryMatch ? pixels.changedPixels : "size differs";
          retry = { state: group.state.id, viewport: viewportName, firstVsSecond: count(firstSecond),
            thirdVsFirst: count(thirdFirst), thirdVsSecond: count(thirdSecond), matched: decision.matched, pass: decision.pass };
          process.stdout.write(`${viewportName} state ${group.state.id}: RETRY first vs second ${retry.firstVsSecond} px; third vs first ${retry.thirdVsFirst} px, vs second ${retry.thirdVsSecond} px: ${decision.pass ? `third render matched the ${decision.matched}` : "no match, failing"}\n`);
          selfRenderRetries.push(retry);
          if (decision.pass) renders.splice(0, 3, ...decision.keep.map((index) => renders[index]));
        }
      }
    }
    const designLog = {
      errors: renders.flatMap((render) => render.log.errors),
      blocked: [...new Set(renders.flatMap((render) => [...render.log.blocked]))],
      unmapped: [...new Set(renders.flatMap((render) => [...render.log.unmapped]))],
    };

    let stateOutcome = null;
    if (group.state && !group.routed) {
      const statePath = path.join(viewportPath, "states", group.state.id);
      await mkdir(statePath, { recursive: true });
      let selfCheck;
      if (reachError) selfCheck = { pass: false, summary: reachError };
      else {
        const [first, second] = renders;
        await writeFile(path.join(statePath, "screen.png"), first.screen.bytes);
        await writeFile(path.join(statePath, "screen-repeat.png"), second.screen.bytes);
        const pixels = compareRgba(first.screen.png, second.screen.png);
        if (!pixels.pixelIdentical) await writePng(path.join(statePath, "self-diff.png"), evidenceImages(first.screen.png, second.screen.png).diff);
        const stable = first.screen.stable && second.screen.stable;
        const pass = pixels.pixelIdentical && stable && designLog.unmapped.length === 0;
        selfCheck = {
          pass,
          summary: designLog.unmapped.length ? `requested unlocked resources: ${designLog.unmapped.join(", ")}` :
            pass ? (retry?.pass ? `0 px, identical after a retry (third render matched the ${retry.matched})` : "0 px, identical") : !pixels.geometryMatch ? "the two renders differ in size" :
              `${pixels.changedPixels} px changed${stable ? "" : ", never settled"}`,
          pixels,
          ...(retry ? { retry } : {}),
        };
      }
      stateOutcome = {
        state: group.state.id,
        viewport: viewportName,
        screen: group.state.screen,
        name: group.state.name,
        design: group.state.design,
        governing: group.state.governing,
        regions: group.regions.map((region) => region.id),
        image: path.posix.join(viewportName, "states", group.state.id, "screen.png"),
        selfCheck,
      };
      process.stdout.write(`${viewportName} state ${group.state.id}: ${selfCheck.summary}\n`);
    }

    const regionResults = [];
    for (const region of group.regions) {
      const regionPath = path.join(viewportPath, region.id);
      await mkdir(regionPath, { recursive: true });
      const firstCapture = renders[0]?.captures.get(region.id);
      const secondCapture = renders[1]?.captures.get(region.id);
      if (firstCapture?.original) await writeFile(path.join(regionPath, "design-original.png"), firstCapture.original.bytes);
      if (secondCapture?.original) await writeFile(path.join(regionPath, "design-original-repeat.png"), secondCapture.original.bytes);
      let selfCheck;
      if (reachError || !firstCapture || !secondCapture || firstCapture.error || secondCapture.error) {
        selfCheck = { pass: false, summary: reachError ?? `the region could not be captured: ${firstCapture?.error ?? secondCapture?.error ?? "missing"}` };
      } else {
        const self = compareCaptures(selfCheckSide(region, firstCapture), selfCheckSide(region, secondCapture));
        await writeFile(path.join(regionPath, "design.png"), firstCapture.base.bytes);
        await writeFile(path.join(regionPath, "design-repeat.png"), secondCapture.base.bytes);
        if (!self.pixels.pixelIdentical) await writePng(path.join(regionPath, "self-diff.png"), self.images.diff);
        selfCheck = {
          pass: self.pass && designLog.unmapped.length === 0,
          summary: designLog.unmapped.length ? `requested unlocked resources: ${designLog.unmapped.join(", ")}` :
            self.pass ? `0 px, 0 structure differences${self.routes.length ? `, ${self.routes.length} routes identical` : ""}` : summarize(self),
          pixels: self.pixels,
          structure: { match: self.structure.match, differenceCount: self.structure.differenceCount, differences: self.structure.differences },
          routes: self.routes,
          stable: self.stable,
        };
      }

      const onNext = region.app?.state === "next-project";
      const { isZ23AudioVisualOnly } = await import("./df-lift/z23-music-brackets.measure-state.mjs");
      const { isF19Capture } = await import("./df-lift/z36-range-update.measure-state.mjs");
      const [regionApp, regionStorage] = region.app?.state === "youtube-presentation" ? [youtubeApp, youtubeStorage]
        : !onNext ? [app, appStorage]
        : isF19Capture(region) ? [f19App, f19Storage]
        : isZ23AudioVisualOnly(region) ? [twoBedApp, twoBedStorage] : [nextApp, nextStorage];
      let appResult;
      if (region.app === null) appResult = { measured: false, reason: "not reachable in the app yet" };
      else if (!regionStorage) appResult = { measured: false, reason: skipApp ? "app skipped (--no-app)" : "app not started" };
      else if (!firstCapture?.base) appResult = { measured: false, reason: "the design side failed, so the app was not measured" };
      else appResult = await captureRegionApp(region, async (plan) => {
        let opened;
        let appCapture;
        try {
          opened = await openApp(browser, regionStorage, regionApp, region, viewportName, plan);
          const { requiredRoleAccount, assertReceipt } = await import("./df-lift/measure-seed.mjs");
          const member = requiredRoleAccount(region) !== null;
          if (member) await assertReceipt(opened.page, regionApp.projectId, regionApp.saved);
          appCapture = await captureSide(opened.page, region, "app", viewportName, opened.clipBreaker?.advance);
          if (region.app.state === "youtube-presentation") await verifyYouTubeCapture(opened.page, region);
          await opened.clipBreaker?.verify();
          if (opened.selected) {
            await assertReceipt(opened.page, opened.selected.projectId, opened.selected.saved);
            assert.deepEqual(unexpectedCaptureRequests(opened.selectedTraffic.requests, regionApp.origin, plan), [],
              "selected capture loads only same-origin GETs");
            await opened.selected.verifySaved();
            if (isF19Capture(region)) {
              await plan.verify({ page: opened.page, viewport: viewportName });
              assert.deepEqual(opened.log.errors.filter(message => message.startsWith("pageerror:")), [], "F19 capture has no uncaught browser errors");
            }
          }
          if (member) {
            await assertReceipt(opened.page, regionApp.projectId, regionApp.saved);
            await plan.verify({ page: opened.page, viewport: viewportName });
          }
          if (opened.roleTraffic) {
            assert.ok(opened.roleTraffic.requests.every(req => req.method === "GET" && new URL(req.url).origin === opened.origin),
              "role header capture loads only same-origin GETs");
          }
        } finally {
          await opened?.context.close().catch(() => undefined);
        }
        const allowed = exceptionsFor(exceptions, region.id, viewportName, {
          design: firstCapture.base.png, app: appCapture.base.png,
        });
        const comparison = compareCaptures(firstCapture, appCapture, allowed);
        return {
          measured: true,
          pass: comparison.pass,
          summary: comparison.pass ? "identical" : summarize(comparison),
          pixels: comparison.pixels,
          structure: { match: comparison.structure.match, elements: comparison.structure.elements,
            differenceCount: comparison.structure.differenceCount, differences: comparison.structure.differences },
          routes: comparison.routes,
          stable: comparison.stable,
          exceptionsApplied: allowed.ids,
          maskLimits: comparison.maskLimits,
          log: { errors: opened.log.errors },
          evidence: { bytes: appCapture.base.bytes, ...comparison.images },
        };
      }, undefined, result => writeAppEvidence(regionPath, result), region => viewerCaptureSession(browser, regionApp, region));
      const result = {
        region: region.id,
        kind: region.kind,
        status: region.status,
        authority: region.authority,
        reference: `${region.reference.design}/${region.reference.entry}`,
        state: region.state ?? null,
        viewport: viewportName,
        ...(firstCapture?.reflow ? { referenceReflow: firstCapture.reflow } : {}),
        selfCheck,
        designLog,
        app: appResult,
      };
      await writeFile(path.join(regionPath, "metrics.json"), `${JSON.stringify(result, null, 2)}\n`);
      regionResults.push(result);
      process.stdout.write(`${viewportName} ${region.id}: self ${selfCheck.summary}; app ${appResult.measured ? appResult.summary : appResult.reason}\n`);
    }
    return { state: stateOutcome, regions: regionResults };
  }
}
