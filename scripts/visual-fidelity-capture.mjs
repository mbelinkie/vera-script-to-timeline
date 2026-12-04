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

import {
  REPOSITORY_ROOT,
  VIEWPORTS,
  blockingFailures,
  captureAppSide,
  compareRgba,
  compareStructure,
  exceptionsFor,
  loadFidelityInputs,
  maskRectangles,
  stageDesign,
  verifyReferences,
} from "./visual-fidelity.mjs";

// Plan 5.2: a fixed clock, en-US, sRGB, no LCD text, reduced motion, scale 1.
const FIXED_TIME = new Date("2026-12-04T15:00:00.000Z");
const SETTLE_CLOCK_MS = 20_000;
const CONTEXT_OPTIONS = {
  deviceScaleFactor: 1,
  colorScheme: "light",
  locale: "en-US",
  timezoneId: "America/New_York",
  reducedMotion: "reduce",
};
const LAUNCH_ARGS = ["--disable-lcd-text", "--force-color-profile=srgb", "--font-render-hinting=none"];
const STAGING_ROOT = path.join(REPOSITORY_ROOT, "out", "fidelity-staged");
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

async function startStaticServer(root) {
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
async function startAppHost() {
  const child = spawn(process.execPath, ["--import", "tsx", APP_HOST], {
    cwd: REPOSITORY_ROOT,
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

async function runStep(page, step, side, viewport) {
  if (step.viewport && step.viewport !== viewport) return "skipped";
  const target = side === "design" ? step.design ?? step.target : step.app === undefined ? step.target : step.app;
  if (step.action === "press") {
    if (target) await targetLocator(page, target).press(step.key);
    else await page.keyboard.press(step.key);
    return "done";
  }
  if (!target) return "unmapped";
  const locator = targetLocator(page, target);
  if (step.action === "click") await locator.click();
  else if (step.action === "hover") await locator.hover();
  else if (step.action === "focus") await locator.focus();
  return "done";
}

function regionLocator(page, selector) {
  return selector ? page.locator(selector).first() : null;
}

async function screenshotRegion(page, selector) {
  const options = { animations: "disabled", caret: "hide", scale: "css" };
  const locator = regionLocator(page, selector);
  if (!locator) return page.screenshot(options);
  // Whole-pixel clip: a design frame placed at a half pixel must not gain a row.
  // Page coordinates, since a full-page clip is measured from the document's corner.
  const box = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height };
  });
  invariant(box.width > 0 && box.height > 0, `region ${selector} has no visible box`);
  const clip = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
  return page.screenshot({ ...options, clip, fullPage: true });
}

/**
 * The page clock is paused (plan 5.2: a fixed clock). Run it forward so
 * timed toasts, measuring passes and transitions finish the same way every
 * time, then wait until the region paints the same twice running.
 */
async function settle(page, selector) {
  await page.evaluate(() => document.fonts.ready);
  await page.clock.runFor(SETTLE_CLOCK_MS);
  let previous = await screenshotRegion(page, selector);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await page.waitForTimeout(250);
    const current = await screenshotRegion(page, selector);
    if (current.equals(previous)) return { stable: true, bytes: current, attempts: attempt + 1 };
    previous = current;
  }
  return { stable: false, bytes: previous, attempts: 40 };
}

async function collectStructure(page, selector) {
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
      elements.push({
        path: trail,
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute("role") ?? "",
        text,
        aria,
        box: { x: round(rect.x - origin.x), y: round(rect.y - origin.y), width: round(rect.width), height: round(rect.height) },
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

/** One side (design or app) in the requested state: base capture, then each interaction route. */
async function captureSide(page, region, side, viewport) {
  const selector = side === "design" ? region.design.selector ?? null : region.app.selector ?? null;
  await pauseClock(page);
  const settled = await settle(page, selector);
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
      const after = await settle(page, selector);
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

async function pauseClock(page) {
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

async function openDesign(browser, server, references, staged, region, viewportName) {
  const viewport = VIEWPORTS[viewportName];
  const window = region.design.window ?? { width: viewport.width, height: viewport.height };
  const context = await browser.newContext({ ...CONTEXT_OPTIONS, viewport: window });
  const log = { errors: [], blocked: new Set(), unmapped: new Set() };
  await routeDesignNetwork(context, references, log);
  const page = await context.newPage();
  watchPage(page, log);
  await installClock(page);
  const design = references.designs.find((candidate) => candidate.id === region.reference.design);
  const entry = design.entries[region.reference.entry];
  await page.goto(repositoryUrl(server.baseUrl, path.join(staged.get(design.id), entry)), { waitUntil: "load" });
  if (region.design.selector) await page.locator(region.design.selector).first().waitFor({ state: "visible", timeout: 30_000 });
  for (const step of region.design.setup ?? []) await runStep(page, step, "design", viewportName);
  return { context, page, log };
}

async function openApp(appContext, app, region, viewportName) {
  const viewport = VIEWPORTS[viewportName];
  const page = await appContext.newPage();
  const log = { errors: [], blocked: new Set(), unmapped: new Set() };
  watchPage(page, log);
  try {
    await openAppState(page, app, region, viewport, viewportName);
  } catch (error) {
    await page.close().catch(() => undefined);
    throw error;
  }
  return { page, log };
}

async function openAppState(page, app, region, viewport, viewportName) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await installClock(page);
  if (region.app.state === "new-project") {
    await page.goto(app.origin, { waitUntil: "load" });
    await page.locator("#new-project-title").fill(region.app.title);
    await page.locator("#new-project-form button[type=submit]").click();
    await page.locator("#script-rows").waitFor({ state: "visible", timeout: 30_000 });
  } else if (region.app.state === "home") {
    await page.goto(app.origin, { waitUntil: "load" });
    await page.locator("#home-view").waitFor({ state: "visible", timeout: 30_000 });
  } else {
    throw new Error(`region ${region.id}: unknown app state ${region.app.state}`);
  }
  for (const step of region.app.setup ?? []) await runStep(page, step, "app", viewportName);
}

async function newAppContext(browser, app) {
  const context = await browser.newContext({ ...CONTEXT_OPTIONS, viewport: { width: 1280, height: 800 } });
  await context.route(/^https?:\/\//, (route) => {
    const { hostname } = new URL(route.request().url());
    return hostname === "127.0.0.1" ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  await page.goto(`${app.origin}/#launch=${app.launchCode}`);
  await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64, null, { timeout: 60_000 });
  await page.close();
  return context;
}

function blankPng(width, height, color) {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) png.data.set([...color, 255], index);
  return png;
}

/** #122 evidence images: a 50/50 overlay and a magenta difference mask. */
function evidenceImages(source, candidate) {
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
function compareCaptures(left, right, { rectangles = [], ignoreProperties = [] } = {}) {
  const leftPng = rectangles.length ? maskRectangles(left.base.png, rectangles) : left.base.png;
  const rightPng = rectangles.length ? maskRectangles(right.base.png, rectangles) : right.base.png;
  const pixels = compareRgba(leftPng, rightPng);
  const structure = left.base.structure && right.base.structure ?
    compareStructure(left.base.structure, right.base.structure, { ignoreProperties }) :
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
  const pass = stable && pixels.pixelIdentical && structure.match && routes.every((route) => route.pass);
  return { pass, stable, pixels, structure, routes, images: evidenceImages(leftPng, rightPng) };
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
  return parts.join(", ");
}

async function writePng(file, png) {
  await writeFile(file, PNG.sync.write(png));
}

function htmlEscape(value) {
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
  await page.screenshot({ path: path.join(viewportPath, "contact-sheet.png"), fullPage: true, animations: "disabled", caret: "hide", scale: "css" });
  await page.close();
}

function summaryMarkdown(report) {
  const lines = [
    `## Design fidelity gate: ${report.pass ? "pass" : "FAIL"}`,
    "",
    `References: ${report.references.pass ? `${report.references.checked.length} designs hash-checked` : "**hash drift**"}. ` +
      `Inter bundled: ${report.font.interAvailable ? "yes" : "**no**"}. Chromium ${report.environment.chromium} (revision ${report.environment.chromiumRevision}).`,
    "",
    "| Region | Viewport | Status | Design vs itself | Design vs app |",
    "| --- | --- | --- | --- | --- |",
    ...report.results.map((result) => `| ${result.region} | ${result.viewport} | ${result.status} | ${result.selfCheck.pass ? "0 px, identical" : `**${result.selfCheck.summary}**`} | ${result.app?.measured ? result.app.summary : result.app?.captureFailed ? `**${result.app.reason}**` : result.app?.reason ?? "n/a"} |`),
    "",
  ];
  if (report.failures.length) lines.push("### Blocking failures", "", ...report.failures.map((failure) => `- ${failure}`), "");
  return `${lines.join("\n")}\n`;
}

async function environment(browser) {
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

async function fontCheck(browser) {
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

export async function runGate({ evidencePath, onlyRegions, onlyViewports, skipApp = false }) {
  const { references, regions, exceptions } = await loadFidelityInputs();
  const verification = await verifyReferences(references);
  await rm(evidencePath, { recursive: true, force: true });
  await mkdir(evidencePath, { recursive: true });
  const failures = verification.pass ? [] : verification.problems.map((problem) => `reference hash check: ${problem}`);
  const selected = regions.regions.filter((region) => !onlyRegions || onlyRegions.includes(region.id));
  invariant(selected.length > 0, "no region selected");

  const staged = new Map();
  if (verification.pass) {
    await rm(STAGING_ROOT, { recursive: true, force: true });
    for (const id of new Set(selected.map((region) => region.reference.design))) {
      const design = references.designs.find((candidate) => candidate.id === id);
      staged.set(id, await stageDesign(design, { stagingRoot: STAGING_ROOT }));
    }
  }

  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  let app;
  let appContext;
  const results = [];
  try {
    const font = await fontCheck(browser);
    if (!font.interAvailable) failures.push("the bundled Inter font is not installed for this browser (see design/fidelity/README.md)");
    const wantsApp = !skipApp && selected.some((region) => region.app !== null);
    if (verification.pass && wantsApp) {
      app = await startAppHost();
      appContext = await newAppContext(browser, app);
    }
    const viewportNames = Object.keys(VIEWPORTS).filter((name) => !onlyViewports || onlyViewports.includes(name));
    for (const viewportName of viewportNames) {
      const viewportPath = path.join(evidencePath, viewportName);
      const viewportResults = [];
      for (const region of selected.filter((candidate) => candidate.viewports.includes(viewportName))) {
        if (!verification.pass) break;
        const regionPath = path.join(viewportPath, region.id);
        await mkdir(regionPath, { recursive: true });
        const allowed = exceptionsFor(exceptions, region.id, viewportName);

        // Design versus itself: two independent renders must be identical at every level.
        const first = await openDesign(browser, server, references, staged, region, viewportName);
        const firstCapture = await captureSide(first.page, region, "design", viewportName);
        const second = await openDesign(browser, server, references, staged, region, viewportName);
        const secondCapture = await captureSide(second.page, region, "design", viewportName);
        const self = compareCaptures(firstCapture, secondCapture);
        const designLog = {
          errors: [...first.log.errors, ...second.log.errors],
          blocked: [...new Set([...first.log.blocked, ...second.log.blocked])],
          unmapped: [...new Set([...first.log.unmapped, ...second.log.unmapped])],
        };
        await Promise.all([first.context.close(), second.context.close()]);
        await writeFile(path.join(regionPath, "design.png"), firstCapture.base.bytes);
        await writeFile(path.join(regionPath, "design-repeat.png"), secondCapture.base.bytes);
        if (!self.pixels.pixelIdentical) await writePng(path.join(regionPath, "self-diff.png"), self.images.diff);
        const selfCheck = {
          pass: self.pass && designLog.unmapped.length === 0,
          summary: designLog.unmapped.length ? `requested unlocked resources: ${designLog.unmapped.join(", ")}` :
            self.pass ? `0 px, 0 structure differences${self.routes.length ? `, ${self.routes.length} routes identical` : ""}` : summarize(self),
          pixels: self.pixels,
          structure: { match: self.structure.match, differenceCount: self.structure.differenceCount, differences: self.structure.differences },
          routes: self.routes,
          stable: self.stable,
        };

        let appResult;
        if (region.app === null) appResult = { measured: false, reason: "not reachable in the app yet" };
        else if (!appContext) appResult = { measured: false, reason: skipApp ? "app skipped (--no-app)" : "app not started" };
        else appResult = await captureAppSide(async () => {
          let opened;
          let appCapture;
          try {
            opened = await openApp(appContext, app, region, viewportName);
            appCapture = await captureSide(opened.page, region, "app", viewportName);
          } finally {
            await opened?.page.close().catch(() => undefined);
          }
          const comparison = compareCaptures(firstCapture, appCapture, allowed);
          await writeFile(path.join(regionPath, "app.png"), appCapture.base.bytes);
          await writePng(path.join(regionPath, "app-overlay.png"), comparison.images.overlay);
          await writePng(path.join(regionPath, "app-diff.png"), comparison.images.diff);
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
            log: { errors: opened.log.errors },
          };
        });
        const result = {
          region: region.id,
          kind: region.kind,
          status: region.status,
          authority: region.authority,
          reference: `${region.reference.design}/${region.reference.entry}`,
          viewport: viewportName,
          selfCheck,
          designLog,
          app: appResult,
        };
        await writeFile(path.join(regionPath, "metrics.json"), `${JSON.stringify(result, null, 2)}\n`);
        viewportResults.push(result);
        results.push(result);
        process.stdout.write(`${viewportName} ${region.id}: self ${selfCheck.summary}; app ${appResult.measured ? appResult.summary : appResult.reason}\n`);
      }
      if (viewportResults.length) {
        await mkdir(viewportPath, { recursive: true });
        await writeContactSheet(browser, viewportPath, viewportName, viewportResults);
      }
    }
    failures.push(...blockingFailures(results));
    const report = {
      schemaVersion: 1,
      issue: 1109,
      pass: failures.length === 0,
      command: "npm run fidelity:gate",
      environment: await environment(browser),
      font,
      references: verification,
      failures,
      results,
    };
    await writeFile(path.join(evidencePath, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(path.join(evidencePath, "summary.md"), summaryMarkdown(report));
    process.stdout.write(summaryMarkdown(report));
    return report.pass ? 0 : 1;
  } finally {
    await appContext?.close();
    await browser.close();
    await app?.stop();
    await server.close();
  }
}
