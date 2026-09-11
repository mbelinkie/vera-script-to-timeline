#!/usr/bin/env node
/* global document, getComputedStyle */

import { Buffer } from "node:buffer";
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  access,
  mkdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { arch, platform, release } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, URL } from "node:url";

import { chromium } from "playwright";
import { PNG } from "pngjs";

const execFile = promisify(execFileCallback);
const SHA256 = /^[0-9a-f]{64}$/;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function isSafeArchivePath(name) {
  if (!name || name.includes("\\") || name.includes("\0") || path.posix.isAbsolute(name)) return false;
  const parts = name.replace(/\/$/, "").split("/");
  return parts.every((part) => part && part !== "." && part !== "..");
}

export function validateArchiveEntries(names, attributes) {
  const seen = new Set();
  for (const name of names) {
    invariant(isSafeArchivePath(name), `unsafe archive path: ${name}`);
    invariant(!seen.has(name), `duplicate archive member: ${name}`);
    invariant(attributes.get(name) !== "l", `link archive member: ${name}`);
    seen.add(name);
  }
}

export function validateSourceLock(lock) {
  invariant(lock && typeof lock === "object", "source lock must be an object");
  invariant(lock.archive && typeof lock.archive.name === "string", "source lock needs an archive name");
  invariant(Number.isSafeInteger(lock.archive.size) && lock.archive.size > 0, "archive must have a positive size");
  invariant(SHA256.test(lock.archive.sha256), "archive SHA-256 must be 64 lowercase hex characters");
  invariant(lock.members && typeof lock.members === "object", "source lock needs members");
  invariant(Object.keys(lock.members).length > 0, "source lock needs at least one member");
  for (const [name, member] of Object.entries(lock.members)) {
    invariant(isSafeArchivePath(name), `unsafe locked member path: ${name}`);
    invariant(Number.isSafeInteger(member.size) && member.size > 0, `${name} must have a positive size`);
    invariant(SHA256.test(member.sha256), `${name} SHA-256 must be 64 lowercase hex characters`);
  }
}

export function compareRgba(source, candidate) {
  if (source.width !== candidate.width || source.height !== candidate.height) {
    return {
      geometryMatch: false,
      source: { width: source.width, height: source.height },
      candidate: { width: candidate.width, height: candidate.height },
      pixelIdentical: false,
    };
  }

  const pixels = source.width * source.height;
  let changedPixels = 0;
  let channelDelta = 0;
  let maxChannelDelta = 0;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    let changed = false;
    for (let channel = 0; channel < 3; channel += 1) {
      const offset = pixel * 4 + channel;
      const delta = Math.abs(source.data[offset] - candidate.data[offset]);
      channelDelta += delta;
      maxChannelDelta = Math.max(maxChannelDelta, delta);
      changed ||= delta !== 0;
    }
    if (changed) changedPixels += 1;
  }

  const round = (value) => Number(value.toFixed(6));
  return {
    geometryMatch: true,
    width: source.width,
    height: source.height,
    pixels,
    changedPixels,
    changedPercent: round((changedPixels / pixels) * 100),
    meanAbsoluteChannelDelta: round(channelDelta / (pixels * 3)),
    maxChannelDelta,
    pixelIdentical: changedPixels === 0,
  };
}

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function sha256Buffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function archiveAttributes(longListing) {
  const attributes = new Map();
  for (const line of longListing.split(/\r?\n/)) {
    const match = /^([dl-])\S*\s+.*?\s+\d{2}-[A-Za-z]{3}-\d{2}\s+\d{2}:\d{2}\s+(.*)$/.exec(line);
    if (match) attributes.set(match[2], match[1]);
  }
  return attributes;
}

async function writeLockedFile(destination, bytes) {
  await mkdir(path.dirname(destination), { recursive: true });
  try {
    await access(destination);
    const current = await readFile(destination);
    invariant(current.equals(bytes), `refusing to overwrite changed staged file: ${destination}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await writeFile(destination, bytes, { flag: "wx" });
  }
}

async function ingest({ packagePath, lockPath, outputPath }) {
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  validateSourceLock(lock);

  const packageInfo = await stat(packagePath);
  invariant(packageInfo.isFile(), `package is not a regular file: ${packagePath}`);
  invariant(packageInfo.size === lock.archive.size, `package size drift: expected ${lock.archive.size}, received ${packageInfo.size}`);
  const packageSha = await sha256File(packagePath);
  invariant(packageSha === lock.archive.sha256, `package SHA-256 drift: expected ${lock.archive.sha256}, received ${packageSha}`);

  const [{ stdout: namesOutput }, { stdout: longOutput }] = await Promise.all([
    execFile("unzip", ["-Z1", packagePath], { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 }),
    execFile("unzip", ["-Z", "-l", packagePath], { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 }),
  ]);
  const names = namesOutput.split(/\r?\n/).filter(Boolean);
  validateArchiveEntries(names, archiveAttributes(longOutput));
  const inventory = new Set(names);

  const extracted = {};
  for (const [name, expected] of Object.entries(lock.members)) {
    invariant(inventory.has(name), `missing locked archive member: ${name}`);
    const { stdout } = await execFile("unzip", ["-p", packagePath, name], {
      encoding: "buffer",
      maxBuffer: Math.max(2 * 1024 * 1024, expected.size + 1024),
    });
    invariant(Buffer.isBuffer(stdout), `failed to read archive member as bytes: ${name}`);
    invariant(stdout.length === expected.size, `${name} size drift: expected ${expected.size}, received ${stdout.length}`);
    const sha256 = sha256Buffer(stdout);
    invariant(sha256 === expected.sha256, `${name} SHA-256 drift: expected ${expected.sha256}, received ${sha256}`);
    await writeLockedFile(path.join(outputPath, name), stdout);
    extracted[name] = { size: stdout.length, sha256 };
  }

  const receipt = {
    schemaVersion: 1,
    command: "visual-fidelity ingest",
    package: { ...lock.archive },
    extracted,
  };
  await writeLockedFile(
    path.join(outputPath, "ingest-receipt.json"),
    Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`),
  );
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
}

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VIEWPORTS = {
  "1280x800": { width: 1280, height: 800, sourceLabel: "1280 × 800" },
  "1024x768": { width: 1024, height: 768, sourceLabel: "1024 × 768" },
};
const REGIONS = [
  "whole-row",
  "spoken",
  "visuals",
  "wide-control",
  "cutaway",
  "tight-return",
  "tight-control",
];

async function verifyStagedSource(sourcePath, lockPath) {
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  validateSourceLock(lock);
  for (const [name, expected] of Object.entries(lock.members)) {
    const stagedPath = path.join(sourcePath, name);
    const stagedInfo = await stat(stagedPath);
    invariant(stagedInfo.isFile(), `staged member is not a regular file: ${name}`);
    invariant(stagedInfo.size === expected.size, `staged member size drift: ${name}`);
    invariant((await sha256File(stagedPath)) === expected.sha256, `staged member SHA-256 drift: ${name}`);
  }
  const receipt = JSON.parse(await readFile(path.join(sourcePath, "ingest-receipt.json"), "utf8"));
  invariant(receipt.package?.sha256 === lock.archive.sha256, "ingest receipt does not match source lock");
  return lock;
}

function mimeType(file) {
  return {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
  }[path.extname(file).toLowerCase()] || "application/octet-stream";
}

async function startStaticServer(root) {
  const resolvedRoot = path.resolve(root);
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      const requested = path.resolve(resolvedRoot, `.${pathname}`);
      invariant(requested === resolvedRoot || requested.startsWith(`${resolvedRoot}${path.sep}`), "path escapes repository root");
      const info = await stat(requested);
      invariant(info.isFile(), "requested path is not a file");
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": mimeType(requested),
      });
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
  const address = server.address();
  invariant(address && typeof address === "object", "static server did not return an address");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function repositoryUrl(baseUrl, file) {
  const relative = path.relative(REPOSITORY_ROOT, path.resolve(file));
  invariant(relative && !relative.startsWith("..") && !path.isAbsolute(relative), `file is outside repository: ${file}`);
  return `${baseUrl}/${relative.split(path.sep).map(encodeURIComponent).join("/")}`;
}

function roundBox(box) {
  return Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Number(value.toFixed(6))]));
}

function regionLocators(page, kind) {
  const source = kind === "source";
  return {
    "whole-row": source ? page.locator("[data-leftcell='r6']").locator("..") : page.locator("[data-fidelity-region='whole-row']"),
    spoken: page.locator("[data-leftcell='r6']"),
    visuals: page.locator("[data-rowid='r6']"),
    "wide-control": page.locator("[data-frame-group='r6:v6a:frame']"),
    cutaway: page.locator("[data-slot='v6b']"),
    "tight-return": source ? page.locator("[data-frame-group='r6:v6b:returnFrame']").locator("..") : page.locator("[data-fidelity-region='tight-return']"),
    "tight-control": page.locator("[data-frame-group='r6:v6b:returnFrame']"),
  };
}

async function stabilizePage(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({
    content: "*, *::before, *::after { animation: none !important; caret-color: transparent !important; transition: none !important; }",
  });
}

async function openReferencePage(page, url, viewport) {
  await page.goto(url, { waitUntil: "load" });
  await page.getByRole("button", { name: viewport.sourceLabel, exact: true }).click();
  await page.locator("[data-leftcell='r6']").waitFor({ state: "visible" });
  await stabilizePage(page);
}

async function openCandidatePage(page, url, viewportName, revision) {
  const candidateUrl = new URL(url);
  candidateUrl.searchParams.set("viewport", viewportName);
  candidateUrl.searchParams.set("revision", revision);
  await page.goto(candidateUrl.href, { waitUntil: "load" });
  await page.locator("[data-fidelity-region='whole-row']").waitFor({ state: "visible" });
  await stabilizePage(page);
}

async function captureRegions(page, kind, outputPath, label) {
  const captures = {};
  const locators = regionLocators(page, kind);
  await mkdir(outputPath, { recursive: true });
  for (const region of REGIONS) {
    const locator = locators[region];
    invariant(await locator.count() === 1, `${kind} ${region} locator must resolve exactly once`);
    const box = await locator.boundingBox();
    invariant(box && box.width > 0 && box.height > 0, `${kind} ${region} has no visible geometry`);
    const bytes = await locator.screenshot({ animations: "disabled", caret: "hide", scale: "css" });
    const filename = `${region}-${label}.png`;
    await writeFile(path.join(outputPath, filename), bytes);
    captures[region] = {
      box: roundBox(box),
      bytes,
      filename,
      png: PNG.sync.read(bytes),
    };
  }
  return captures;
}

function blankPng(width, height, color) {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = color[0];
    png.data[index + 1] = color[1];
    png.data[index + 2] = color[2];
    png.data[index + 3] = 255;
  }
  return png;
}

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

function geometryComparison(sourceBox, candidateBox) {
  const delta = {};
  for (const dimension of ["width", "height"]) {
    delta[dimension] = Number((candidateBox[dimension] - sourceBox[dimension]).toFixed(6));
  }
  return {
    match: delta.width === 0 && delta.height === 0,
    source: { width: sourceBox.width, height: sourceBox.height },
    candidate: { width: candidateBox.width, height: candidateBox.height },
    delta,
  };
}

async function compareCaptures(first, second, outputPath, firstLabel, secondLabel) {
  const result = {};
  for (const region of REGIONS) {
    const metrics = compareRgba(first[region].png, second[region].png);
    const geometry = geometryComparison(first[region].box, second[region].box);
    const images = evidenceImages(first[region].png, second[region].png);
    const overlay = `${region}-${firstLabel}-to-${secondLabel}-overlay.png`;
    const diff = `${region}-${firstLabel}-to-${secondLabel}-diff.png`;
    await writeFile(path.join(outputPath, overlay), PNG.sync.write(images.overlay));
    await writeFile(path.join(outputPath, diff), PNG.sync.write(images.diff));
    result[region] = {
      geometry,
      pixels: metrics,
      classification: geometry.match && metrics.pixelIdentical ? "controlled-reference pixel-identical" : "Producer visual review required",
      files: {
        first: first[region].filename,
        second: second[region].filename,
        overlay,
        diff,
      },
    };
  }
  return result;
}

async function candidateInteractionEvidence(page) {
  const layout = await page.evaluate(() => {
    const describe = (selector) => {
      const element = document.querySelector(selector);
      const rect = element.getBoundingClientRect();
      return {
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        width: Number(rect.width.toFixed(6)),
        height: Number(rect.height.toFixed(6)),
        noHorizontalOverflow: element.scrollWidth <= element.clientWidth,
      };
    };
    const row = document.querySelector("[data-fidelity-region='whole-row']").getBoundingClientRect();
    const spoken = document.querySelector("[data-leftcell='r6']").getBoundingClientRect();
    return {
      documentNoHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      row: describe("[data-fidelity-region='whole-row']"),
      spoken: describe("[data-leftcell='r6']"),
      visuals: describe("[data-rowid='r6']"),
      spokenPercent: Number(((spoken.width / row.width) * 100).toFixed(6)),
      visualPercent: Number((((row.width - spoken.width) / row.width) * 100).toFixed(6)),
      font: {
        interReady: document.fonts.check("10px Inter"),
        bodyFamily: getComputedStyle(document.body).fontFamily,
      },
    };
  });

  const groups = page.locator("[role='radiogroup']");
  invariant(await groups.count() === 2, "candidate must contain exactly two framing radiogroups");
  const keyboard = [];
  for (let index = 0; index < 2; index += 1) {
    const group = groups.nth(index);
    const initial = await group.getAttribute("data-frame-value");
    const selected = group.locator("[role='radio'][aria-checked='true']");
    invariant(await selected.count() === 1, `radiogroup ${index + 1} must have one selected option`);
    await selected.focus();
    const key = initial === "wide" ? "ArrowRight" : "ArrowLeft";
    await selected.press(key);
    const afterArrow = await group.getAttribute("data-frame-value");
    const focusedAfterArrow = await page.evaluate(() => document.activeElement?.getAttribute("data-frame"));
    await group.locator("[role='radio'][aria-checked='true']").press("End");
    const afterEnd = await group.getAttribute("data-frame-value");
    keyboard.push({
      label: await group.getAttribute("aria-label"),
      initial,
      key,
      afterArrow,
      focusedAfterArrow,
      afterEnd,
      optionLabels: await group.locator("[role='radio']").evaluateAll((options) => options.map((option) => ({
        accessibleName: option.getAttribute("aria-label"),
        visibleText: option.textContent,
      }))),
    });
  }
  const expected = [
    { initial: "wide", afterArrow: "tight" },
    { initial: "tight", afterArrow: "wide" },
  ];
  const keyboardPass = keyboard.every((entry, index) =>
    entry.initial === expected[index].initial &&
    entry.afterArrow === expected[index].afterArrow &&
    entry.focusedAfterArrow === expected[index].afterArrow &&
    entry.afterEnd === "tight" &&
    entry.optionLabels.map((option) => option.accessibleName).join(",") === "Wide,Tight" &&
    entry.optionLabels.every((option) => /Wide|Tight/.test(option.visibleText))
  );
  const overflowPass = layout.documentNoHorizontalOverflow && [layout.row, layout.spoken, layout.visuals].every((entry) => entry.noHorizontalOverflow);
  const ratioPass = Math.abs(layout.spokenPercent - 60) < 0.001 && Math.abs(layout.visualPercent - 40) < 0.001;
  return {
    pass: keyboardPass && overflowPass && ratioPass && layout.font.interReady,
    keyboardPass,
    overflowPass,
    ratioPass,
    layout,
    keyboard,
  };
}

function htmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function contactSheet(viewportName, comparisons) {
  const figures = REGIONS.map((region) => {
    const comparison = comparisons[region];
    const changed = comparison.pixels.changedPercent ?? "geometry mismatch";
    return `<section><h2>${htmlEscape(region)}</h2><p>${htmlEscape(comparison.classification)} · changed ${htmlEscape(changed)}${typeof changed === "number" ? "%" : ""}</p><div class="grid"><figure><figcaption>Locked source</figcaption><img src="base/${comparison.files.first}" /></figure><figure><figcaption>Pilot</figcaption><img src="base/${comparison.files.second}" /></figure><figure><figcaption>50/50 overlay</figcaption><img src="base/${comparison.files.overlay}" /></figure><figure><figcaption>Difference mask</figcaption><img src="base/${comparison.files.diff}" /></figure></div></section>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${viewportName} fidelity contact sheet</title><style>body{margin:24px;background:#11151b;color:#eef1f5;font:14px/1.45 Inter,system-ui,sans-serif}h1{font-size:24px}h2{margin:28px 0 2px;font-size:17px}p{margin:0 0 8px;color:#b7bec9}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}figure{margin:0;padding:10px;background:#202631;border:1px solid #394252;border-radius:6px}figcaption{margin-bottom:7px;font-weight:700}img{display:block;width:100%;height:auto;background:#fff;image-rendering:auto}</style></head><body><h1>Issue 122 · ${viewportName} · base comparison</h1><p>Magenta in a difference mask marks any changed RGB pixel. Red or blue marks missing geometry.</p>${figures}</body></html>`;
}

async function writeContactSheet(browser, baseUrl, evidencePath, viewportName, comparisons) {
  const viewportPath = path.join(evidencePath, viewportName);
  const htmlPath = path.join(viewportPath, "contact-sheet.html");
  await writeFile(htmlPath, contactSheet(viewportName, comparisons));
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: 1 });
  await page.goto(repositoryUrl(baseUrl, htmlPath), { waitUntil: "load" });
  await page.locator("img").last().waitFor({ state: "visible" });
  await page.screenshot({ path: path.join(viewportPath, "contact-sheet.png"), fullPage: true, animations: "disabled", caret: "hide", scale: "css" });
  await page.close();
}

async function compare({ sourcePath, lockPath, candidatePath, evidencePath }) {
  const lock = await verifyStagedSource(sourcePath, lockPath);
  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-lcd-text", "--force-color-profile=srgb"],
  });
  try {
    const sourceUrl = repositoryUrl(server.baseUrl, path.join(sourcePath, lock.reference.artifact));
    const candidateUrl = repositoryUrl(server.baseUrl, candidatePath);
    const viewportReports = {};
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
      const basePath = path.join(evidencePath, viewportName, "base");
      const revisionPath = path.join(evidencePath, viewportName, "localized-accent");
      const browserOptions = {
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        colorScheme: "light",
        locale: "en-US",
        reducedMotion: "reduce",
      };
      const sourcePage = await browser.newPage(browserOptions);
      const candidatePage = await browser.newPage(browserOptions);
      const revisionPage = await browser.newPage(browserOptions);
      const consoleMessages = { source: [], candidate: [], revision: [] };
      for (const [page, key] of [[sourcePage, "source"], [candidatePage, "candidate"], [revisionPage, "revision"]]) {
        page.on("console", (message) => {
          if (["warning", "error"].includes(message.type())) consoleMessages[key].push(`${message.type()}: ${message.text()}`);
        });
        page.on("pageerror", (error) => consoleMessages[key].push(`pageerror: ${error.message}`));
        page.on("response", (response) => {
          if (response.status() >= 400) consoleMessages[key].push(`response ${response.status()}: ${new URL(response.url()).pathname}`);
        });
      }

      await openReferencePage(sourcePage, sourceUrl, viewport);
      await openCandidatePage(candidatePage, candidateUrl, viewportName, "base");
      await openCandidatePage(revisionPage, candidateUrl, viewportName, "localized-accent");
      const sourceCapture = await captureRegions(sourcePage, "source", basePath, "source");
      const candidateCapture = await captureRegions(candidatePage, "candidate", basePath, "candidate");
      const revisionCapture = await captureRegions(revisionPage, "candidate", revisionPath, "localized-accent");
      for (const region of REGIONS) {
        await writeFile(path.join(revisionPath, `${region}-base.png`), candidateCapture[region].bytes);
      }
      const baseComparisons = await compareCaptures(sourceCapture, candidateCapture, basePath, "source", "candidate");
      const revisionComparisons = await compareCaptures(candidateCapture, revisionCapture, revisionPath, "base", "localized-accent");
      const interaction = await candidateInteractionEvidence(candidatePage);
      const sourceFont = await sourcePage.evaluate(() => ({
        interReady: document.fonts.check("10px Inter"),
        bodyFamily: getComputedStyle(document.body).fontFamily,
      }));

      const baseGeometryPass = Object.values(baseComparisons).every((entry) => entry.geometry.match);
      const revisionGeometryPass = Object.values(revisionComparisons).every((entry) => entry.geometry.match && entry.pixels.geometryMatch);
      const expectedChanged = ["whole-row", "spoken", "visuals", "cutaway", "tight-return"];
      const expectedUnchanged = ["wide-control", "tight-control"];
      const revisionLocalizationPass =
        expectedChanged.every((region) => revisionComparisons[region].pixels.changedPixels > 0) &&
        expectedUnchanged.every((region) => revisionComparisons[region].pixels.changedPixels === 0);
      invariant(baseGeometryPass, `${viewportName} source and pilot region geometry must match exactly`);
      invariant(interaction.pass, `${viewportName} keyboard, non-color, 60/40, font, or overflow evidence failed`);
      invariant(revisionGeometryPass && revisionLocalizationPass, `${viewportName} localized revision escaped its expected regions or changed geometry`);

      viewportReports[viewportName] = {
        pass: true,
        baseGeometryPass,
        interaction,
        sourceFont,
        consoleMessages,
        baseComparisons,
        localizedRevision: {
          pass: revisionGeometryPass && revisionLocalizationPass,
          expectedChanged,
          expectedUnchanged,
          comparisons: revisionComparisons,
        },
      };
      await writeFile(path.join(basePath, "metrics.json"), `${JSON.stringify(viewportReports[viewportName], null, 2)}\n`);
      await writeFile(path.join(revisionPath, "metrics.json"), `${JSON.stringify(viewportReports[viewportName].localizedRevision, null, 2)}\n`);
      await writeContactSheet(browser, server.baseUrl, evidencePath, viewportName, baseComparisons);
      await Promise.all([sourcePage.close(), candidatePage.close(), revisionPage.close()]);
    }

    const packageMetadata = JSON.parse(await readFile(path.join(REPOSITORY_ROOT, "node_modules/playwright/package.json"), "utf8"));
    const executablePath = chromium.executablePath();
    const revisionMatch = /(?:chromium|headless_shell)-(\d+)/.exec(executablePath);
    const report = {
      schemaVersion: 1,
      issue: 122,
      pass: Object.values(viewportReports).every((viewport) => viewport.pass),
      command: "npm run compare:visual-fidelity",
      controlledEnvironment: {
        node: process.versions.node,
        playwright: packageMetadata.version,
        chromium: await browser.version(),
        chromiumRevision: revisionMatch?.[1] || "unavailable",
        platform: platform(),
        release: release(),
        arch: arch(),
        deviceScaleFactor: 1,
        colorProfile: "sRGB",
        lcdText: false,
        locale: "en-US",
        reducedMotion: "reduce",
      },
      source: {
        archive: lock.archive,
        reference: lock.reference,
        members: lock.members,
      },
      claimBoundary: {
        controlledPixelIdentical: "Only a named region with exact geometry and zero changed RGB pixels in this pinned environment.",
        reviewDriven: "Every non-zero base difference remains a Producer visual-review decision; no similarity threshold auto-accepts it.",
        outsideClaim: "Other browsers, operating systems, font rasterizers, device scales, dynamic data/media, and unfinished S01–S03 states.",
      },
      viewports: viewportReports,
    };
    await mkdir(evidencePath, { recursive: true });
    await writeFile(path.join(evidencePath, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({
      pass: report.pass,
      environment: report.controlledEnvironment,
      viewports: Object.fromEntries(Object.entries(viewportReports).map(([name, value]) => [name, {
        pixelIdenticalRegions: REGIONS.filter((region) => value.baseComparisons[region].pixels.pixelIdentical),
        producerReviewRegions: REGIONS.filter((region) => !value.baseComparisons[region].pixels.pixelIdentical),
        interactionPass: value.interaction.pass,
        localizedRevisionPass: value.localizedRevision.pass,
      }])),
    }, null, 2)}\n`);
  } finally {
    await browser.close();
    await server.close();
  }
}

function parseArgs(argv) {
  const command = argv[0];
  const values = {};
  for (let index = 1; index < argv.length; index += 2) {
    const key = argv[index];
    invariant(key && key.startsWith("--") && argv[index + 1], `invalid argument near ${key || "end of command"}`);
    values[key.slice(2)] = argv[index + 1];
  }
  return { command, values };
}

async function main() {
  const { command, values } = parseArgs(process.argv.slice(2));
  if (command === "ingest") {
    invariant(values.package && values.lock && values.output, "ingest requires --package, --lock, and --output");
    await ingest({
      packagePath: path.resolve(values.package),
      lockPath: path.resolve(values.lock),
      outputPath: path.resolve(values.output),
    });
    return;
  }
  if (command === "compare") {
    invariant(values.source && values.lock && values.candidate && values.evidence, "compare requires --source, --lock, --candidate, and --evidence");
    await compare({
      sourcePath: path.resolve(values.source),
      lockPath: path.resolve(values.lock),
      candidatePath: path.resolve(values.candidate),
      evidencePath: path.resolve(values.evidence),
    });
    return;
  }
  throw new Error("usage: visual-fidelity.mjs <ingest|compare> [arguments]");
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
