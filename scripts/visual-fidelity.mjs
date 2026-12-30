#!/usr/bin/env node

// Design-fidelity gate (DF-01, #1109), revived from the #122 pilot (efe0059).
// The protocol is design/fidelity/README.md. This file holds the pure checks
// (reference hashes, region map, exceptions, comparisons) and the command line.
// Browser work lives in visual-fidelity-capture.mjs.

import { Buffer } from "node:buffer";
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, URL } from "node:url";

const execFile = promisify(execFileCallback);
const SHA256 = /^[0-9a-f]{64}$/;
export const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const FIDELITY_DIRECTORY = "design/fidelity";
export const VIEWPORTS = {
  "1280x800": { width: 1280, height: 800, label: "1280 × 800" },
  "1024x768": { width: 1024, height: 768, label: "1024 × 768" },
};
const UNZIP_BUFFER = 64 * 1024 * 1024;

// Production-entry evidence opts in explicitly; existing locked compatibility
// captures keep their original /next/ entry.
export function nextProjectUrl(app, query = {}, entryPath = "/next/") {
  if (entryPath !== "/" && entryPath !== "/next/") throw Error("unsupported rebuilt entry path");
  if (Object.hasOwn(query, "project")) throw Error("state query cannot select a project");
  const url = new URL(entryPath, app.origin);
  url.searchParams.set("project", app.projectId);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.href;
}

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

function validateHashEntry(label, entry) {
  invariant(entry && typeof entry === "object", `${label} needs a size and SHA-256`);
  invariant(Number.isSafeInteger(entry.size) && entry.size > 0, `${label} must have a positive size`);
  invariant(SHA256.test(entry.sha256), `${label} SHA-256 must be 64 lowercase hex characters`);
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

function sizeBox(box) {
  if (!Array.isArray(box)) return box;
  return box.length === 2 ? { width: box[0], height: box[1] } : undefined;
}

/** The approved size difference that matches both measured sizes exactly, if any (#1449). */
export function acceptedSize(sizes, design, app) {
  return sizes.find((size) => {
    const left = sizeBox(size.design);
    const right = sizeBox(size.app);
    return left?.width === design.width && left.height === design.height &&
      right?.width === app.width && right.height === app.height;
  });
}

export const inRectangles = (rectangles, x, y) =>
  rectangles.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);

/**
 * Exact RGB comparison. Different sizes fail ("sizes differ") unless an approved
 * exception names both exact sizes (`sizes`, source = design, candidate = app).
 * Then the images are compared top-left aligned over the larger box: the overlap
 * exactly, and every pixel only one side has counts as changed unless one of the
 * exception's `rectangles` covers it. A corner neither side has (narrower and
 * taller) has nothing to compare and is skipped. No tolerance anywhere.
 */
export function compareRgba(source, candidate, { sizes = [], rectangles = [] } = {}) {
  const size = source.width === candidate.width && source.height === candidate.height ?
    undefined : acceptedSize(sizes, source, candidate);
  if (!size && (source.width !== candidate.width || source.height !== candidate.height)) {
    return {
      geometryMatch: false,
      source: { width: source.width, height: source.height },
      candidate: { width: candidate.width, height: candidate.height },
      pixelIdentical: false,
    };
  }

  const width = Math.max(source.width, candidate.width);
  const height = Math.max(source.height, candidate.height);
  const pixels = width * height;
  let changedPixels = 0;
  let channelDelta = 0;
  let maxChannelDelta = 0;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const inSource = x < source.width && y < source.height;
    const inCandidate = x < candidate.width && y < candidate.height;
    if (!inSource || !inCandidate) {
      if ((inSource || inCandidate) && !inRectangles(rectangles, x, y)) changedPixels += 1;
      continue;
    }
    const sourceOffset = (y * source.width + x) * 4;
    const candidateOffset = (y * candidate.width + x) * 4;
    let changed = false;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(source.data[sourceOffset + channel] - candidate.data[candidateOffset + channel]);
      channelDelta += delta;
      maxChannelDelta = Math.max(maxChannelDelta, delta);
      changed ||= delta !== 0;
    }
    if (changed) changedPixels += 1;
  }

  const round = (value) => Number(value.toFixed(6));
  return {
    geometryMatch: true,
    ...(size ? { acceptedSize: size } : {}),
    width,
    height,
    pixels,
    changedPixels,
    changedPercent: round((changedPixels / pixels) * 100),
    meanAbsoluteChannelDelta: round(channelDelta / (pixels * 3)),
    maxChannelDelta,
    pixelIdentical: changedPixels === 0,
  };
}

/** Paint declared media rectangles one flat colour in both images (plan 5.1: the only masks allowed). */
export function maskRectangles(image, rectangles) {
  const masked = { width: image.width, height: image.height, data: Uint8Array.from(image.data) };
  for (const { x, y, width, height } of rectangles) {
    for (let row = Math.max(0, y); row < Math.min(image.height, y + height); row += 1) {
      for (let column = Math.max(0, x); column < Math.min(image.width, x + width); column += 1) {
        masked.data.set([255, 0, 255, 255], (row * image.width + column) * 4);
      }
    }
  }
  return masked;
}

/**
 * A masked difference the Producer accepted with limits (for example "at most
 * 21 pixels, each off by at most 9/255") stays measured: inside that
 * exception's own rectangles, at most `changedPixels` pixels may differ, none
 * by more than `maxChannelDelta` in any colour channel. Checked on the
 * unmasked captures, so the mask never hides more than was accepted. With an
 * approved exact size (#1449) the overlap is measured the same way, and a pixel
 * only one side has counts as changed by 255.
 */
export function checkMaskLimits(source, candidate, limits, { acceptedSize } = {}) {
  if (!acceptedSize && (source.width !== candidate.width || source.height !== candidate.height)) return [];
  const width = Math.max(source.width, candidate.width);
  const height = Math.max(source.height, candidate.height);
  return limits.map(({ id, rectangles, changedPixels: allowedPixels, maxChannelDelta: allowedDelta }) => {
    const counted = new Set();
    let maxChannelDelta = 0;
    for (const { x, y, width: boxWidth, height: boxHeight } of rectangles) {
      for (let row = Math.max(0, y); row < Math.min(height, y + boxHeight); row += 1) {
        for (let column = Math.max(0, x); column < Math.min(width, x + boxWidth); column += 1) {
          const inSource = column < source.width && row < source.height;
          const inCandidate = column < candidate.width && row < candidate.height;
          if (!inSource && !inCandidate) continue;
          let delta = 255;
          if (inSource && inCandidate) {
            const sourceOffset = (row * source.width + column) * 4;
            const candidateOffset = (row * candidate.width + column) * 4;
            delta = 0;
            for (let channel = 0; channel < 3; channel += 1) {
              delta = Math.max(delta, Math.abs(source.data[sourceOffset + channel] - candidate.data[candidateOffset + channel]));
            }
          }
          if (delta === 0) continue;
          counted.add(row * width + column);
          maxChannelDelta = Math.max(maxChannelDelta, delta);
        }
      }
    }
    const changedPixels = counted.size;
    return { id, changedPixels, maxChannelDelta, limit: { changedPixels: allowedPixels, maxChannelDelta: allowedDelta },
      pass: changedPixels <= allowedPixels && maxChannelDelta <= allowedDelta };
  });
}

// #1568: the only approved missing nodes are design sample options under
// Logged by and Label. Paths use the collector's exact child-index grammar.
const OMITTED_OPTION_PATH = /^(?:[a-z][a-z0-9-]*)(?:>[a-z][a-z0-9-]*:\d+)*>select:\d+>option:[1-9]\d*(?:>span:0)?$/u;
const ANY_OPTIONS = new Map([["Logged by", "Any logger"], ["Label", "Any label"]]);
const OPTION_OMISSION_REGIONS = new Set(["default", "library-quotes", "library-footage",
  "library-unavailable", "quote-caret", "quote-select"].map(state => "s03.dfz-z40-filters." + state));

function validOmissionPaths(paths) {
  return Array.isArray(paths) && paths.length > 0 &&
    paths.every(path => typeof path === "string" && OMITTED_OPTION_PATH.test(path)) &&
    new Set(paths).size === paths.length;
}

function omitApprovedDesignOptions(design, app, paths) {
  if (!validOmissionPaths(paths)) return { reason: "invalid or duplicate omitted option paths" };
  const index = rows => new Map(rows.map(row => [row.path, row]));
  const left = index(design);
  const right = index(app);
  if (left.size !== design.length || right.size !== app.length) return { reason: "duplicate structure path" };
  const parents = new Set();
  // The design holds an option's text in its span, not on the option itself.
  const textOf = (rows, option) => rows.get(option + ">span:0")?.text || rows.get(option)?.text;
  for (const path of paths) {
    // The design wraps each option's text in a span. The span is listed too,
    // and only goes with its own listed option.
    const span = path.endsWith(">span:0");
    const option = span ? path.slice(0, path.lastIndexOf(">")) : path;
    const parent = option.slice(0, option.lastIndexOf(">"));
    const label = left.get(parent)?.aria?.["aria-label"];
    const expected = ANY_OPTIONS.get(label);
    const first = parent + ">option:0";
    if (!expected || left.get(parent)?.tag !== "select" || right.get(parent)?.tag !== "select" ||
        right.get(parent)?.aria?.["aria-label"] !== label ||
        left.get(first)?.tag !== "option" || textOf(left, first) !== expected ||
        right.get(first)?.tag !== "option" || textOf(right, first) !== expected ||
        left.get(option)?.tag !== "option" || (span && (left.get(path)?.tag !== "span" || !paths.includes(option))) ||
        right.has(path)) {
      return { reason: "not an absent sample option: " + path };
    }
    parents.add(parent);
  }
  // A populated app dropdown is a new state, not an Any-only exception.
  for (const parent of parents) {
    const first = parent + ">option:0";
    if (app.some(row => row.path.startsWith(parent + ">") && row.path !== first && row.path !== first + ">span:0")) {
      return { reason: "app select is not Any-only: " + parent };
    }
  }
  const omitted = new Set(paths);
  const retained = design.filter(row => !omitted.has(row.path));
  if (retained.length !== app.length || retained.some((row, i) => row.path !== app[i]?.path)) {
    return { reason: "retained structure paths differ" };
  }
  return { retained };
}

/**
 * Level 1: structure and values. Each side is the ordered list of elements in
 * the region (tag, role, aria attributes, own text, box and computed styles).
 * An ignored property is either region-wide ("text") or scoped to one element
 * by its design path ("div>span:0 text"), so an accepted difference on one
 * element never hides the same property on the others.
 */
export function compareStructure(design, app, { ignoreProperties = [], exactWidths = [], exactStyles = [], limit = 40, omitDesignOptions = [] } = {}) {
  if (!Array.isArray(omitDesignOptions) || omitDesignOptions.length) {
    const elements = { design: design.length, app: app.length };
    const { retained, reason } = ignoreProperties.length ?
      { reason: "option omission cannot be combined with ignored properties" } :
      omitApprovedDesignOptions(design, app, omitDesignOptions);
    if (reason) return { match: false, elements, differenceCount: 1,
      differences: [{ property: "approved option omission", design: reason, app: null }] };
    return { ...compareStructure(retained, app, { exactWidths, exactStyles, limit }), elements };
  }
  const ignored = new Set(ignoreProperties);
  const differences = [];
  let count = 0;
  const note = (difference) => {
    count += 1;
    if (differences.length < limit) differences.push(difference);
  };
  if (design.length !== app.length && !ignored.has("element count")) {
    note({ index: -1, property: "element count", design: design.length, app: app.length });
  }
  const length = Math.min(design.length, app.length);
  for (let index = 0; index < length; index += 1) {
    const left = design[index];
    const right = app[index];
    const skip = (property) => ignored.has(property) || ignored.has(`${left.path} ${property}`);
    for (const key of ["tag", "role", "text"]) {
      if (!skip(key) && left[key] !== right[key]) {
        note({ index, path: left.path, property: key, design: left[key], app: right[key] });
      }
    }
    for (const group of ["aria", "box", "style"]) {
      const keys = new Set([...Object.keys(left[group] ?? {}), ...Object.keys(right[group] ?? {})]);
      for (const key of [...keys].sort()) {
        const property = `${group}.${key}`;
        if (skip(property)) continue;
        const designValue = left[group]?.[key];
        const appValue = right[group]?.[key];
        if (property === "box.width" && exactWidths.some((width) =>
          width.path === left.path && (width.appPath ?? width.path) === right.path &&
          width.design === designValue && width.app === appValue)) continue;
        if (group === "style" && exactStyles.some((style) =>
          style.property === key && style.path === left.path && style.appPath === right.path &&
          style.design === designValue && style.app === appValue)) continue;
        if (designValue !== appValue) note({ index, path: left.path, property, design: designValue, app: appValue });
      }
    }
  }
  return { match: count === 0, elements: { design: design.length, app: app.length }, differenceCount: count, differences };
}

// ---------------------------------------------------------------------------
// Locked references

/**
 * A supplement is a committed file a design loads at run time but its own files
 * leave out (r36 imports `S03 Comment Discussion r32`, #1165; S04 links the
 * shared system's stylesheet, #1181). It is hash-locked like a member and staged at `stageAs`, beside the design, so the
 * design's own import finds it. It never replaces a locked member.
 */
export function validateSupplements(design) {
  const supplements = design.supplements;
  if (supplements === undefined) return;
  invariant(["repo-zip", "repo-files"].includes(design.source?.kind), `${design.id}: only a committed design can carry supplements`);
  invariant(supplements.kind === "repo-files" && isSafeArchivePath(supplements.root ?? ""), `${design.id}: supplements need a safe repo-files root`);
  invariant(Object.keys(supplements.files ?? {}).length > 0, `${design.id}: supplements list no files`);
  const members = design.source.members ?? design.source.files ?? {};
  for (const [name, entry] of Object.entries(supplements.files)) {
    invariant(isSafeArchivePath(name), `${design.id}: unsafe supplement ${name}`);
    validateHashEntry(`${design.id} supplement ${name}`, entry);
    invariant(typeof entry.stageAs === "string" && isSafeArchivePath(entry.stageAs), `${design.id}: unsafe stageAs for ${name}`);
    invariant(!Object.hasOwn(members, entry.stageAs), `${design.id}: supplement ${name} would replace ${entry.stageAs}, already a locked file`);
  }
}

export function validateReferences(references) {
  invariant(references?.schemaVersion === 1, "references.json must have schemaVersion 1");
  validateHashEntry("archive", references.archive);
  invariant(Array.isArray(references.archive.locations) && references.archive.locations.length > 0,
    "the archive must name where it is kept");
  for (const [url, entry] of Object.entries(references.runtime ?? {})) {
    invariant(/^https:\/\//.test(url), `runtime mapping must be an https URL: ${url}`);
    invariant(typeof entry.path === "string" && isSafeArchivePath(entry.path), `runtime path is unsafe: ${url}`);
    validateHashEntry(`runtime ${url}`, entry);
  }
  validateHashEntry("font", references.font);
  const ids = new Set();
  for (const design of references.designs ?? []) {
    invariant(typeof design.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(design.id), `bad design id: ${design.id}`);
    invariant(!ids.has(design.id), `duplicate design id: ${design.id}`);
    ids.add(design.id);
    invariant(["core", "feature", "inherited"].includes(design.role), `${design.id}: role must be core, feature or inherited`);
    invariant(design.accepted?.by === "Producer" && /^https:\/\/github\.com\//.test(design.accepted?.link ?? ""),
      `${design.id}: acceptance needs the Producer and a GitHub link`);
    invariant(Array.isArray(design.carries), `${design.id}: carries must be a list`);
    if (design.role !== "core") invariant(design.carries.length === 0, `${design.id}: only a core S03 design can carry another design`);
    const source = design.source;
    switch (source?.kind) {
      case "repo-files":
        invariant(isSafeArchivePath(source.root), `${design.id}: unsafe root`);
        invariant(Object.keys(source.files ?? {}).length > 0, `${design.id}: no files`);
        for (const [name, entry] of Object.entries(source.files)) {
          invariant(isSafeArchivePath(name), `${design.id}: unsafe file ${name}`);
          validateHashEntry(`${design.id} ${name}`, entry);
        }
        break;
      case "repo-zip":
        invariant(isSafeArchivePath(source.path), `${design.id}: unsafe zip path`);
        validateHashEntry(`${design.id} zip`, source);
        // falls through: the members are checked like archive members
      case "archive":
        invariant(Object.keys(source.members ?? {}).length > 0, `${design.id}: no members`);
        for (const [name, entry] of Object.entries(source.members)) {
          invariant(isSafeArchivePath(name), `${design.id}: unsafe member ${name}`);
          validateHashEntry(`${design.id} ${name}`, entry);
        }
        break;
      case "metadata-only":
        invariant(design.role === "feature" && design.carries.length === 0,
          `${design.id}: metadata-only references cannot carry design authority`);
        invariant(typeof design.revision === "string" && /^r[0-9]+(?:\.[0-9]+)?[A-Za-z]?$/.test(design.revision),
          `${design.id}: metadata-only reference needs an exact approved revision`);
        invariant(/^https:\/\/github\.com\/mbelinkie\/vera-(?:script-to-timeline|research-video-clips)\/issues\/[1-9][0-9]*(?:#issuecomment-[1-9][0-9]*)?$/.test(design.accepted.link),
          `${design.id}: metadata-only acceptance needs an exact VERA issue link`);
        invariant(typeof source.note === "string" && source.note.trim().length > 0 &&
          Object.keys(source).every((key) => ["kind", "note"].includes(key)),
          `${design.id}: metadata-only source must contain only kind and a non-renderability note`);
        for (const field of ["entries", "companions", "supplements", "viewports"]) {
          invariant(!Object.hasOwn(design, field), `${design.id}: metadata-only reference cannot have ${field}`);
        }
        break;
      case "covered-by":
      case "unlocated":
        break;
      default:
        throw new Error(`${design.id}: unknown source kind ${source?.kind}`);
    }
    validateSupplements(design);
    for (const [name, entry] of Object.entries(design.entries ?? {})) {
      const files = source.files ?? source.members ?? {};
      invariant(Object.hasOwn(files, entry), `${design.id}: entry ${name} is not a locked file`);
    }
  }
  for (const design of references.designs) {
    for (const carried of design.carries) {
      invariant(ids.has(carried), `${design.id} carries unknown design ${carried}`);
      invariant(references.designs.find((candidate) => candidate.id === carried).source.kind !== "metadata-only",
        `${design.id} cannot carry metadata-only design ${carried}`);
    }
    if (design.source.kind === "covered-by") {
      for (const id of design.source.designs) invariant(ids.has(id), `${design.id} is covered by unknown design ${id}`);
    }
  }
  return references;
}

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function sha256Buffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function readZipMember(zipPath, member, expectedSize) {
  const { stdout } = await execFile("unzip", ["-p", zipPath, member], {
    encoding: "buffer",
    maxBuffer: Math.max(UNZIP_BUFFER, expectedSize + 1024),
  });
  invariant(Buffer.isBuffer(stdout), `failed to read ${member} as bytes`);
  return stdout;
}

async function checkFile(problems, label, file, expected) {
  let info;
  try {
    info = await stat(file);
  } catch {
    problems.push(`${label}: missing (${file})`);
    return;
  }
  if (!info.isFile()) problems.push(`${label}: not a regular file`);
  else if (info.size !== expected.size) problems.push(`${label}: size drift, expected ${expected.size}, found ${info.size}`);
  else {
    const sha256 = await sha256File(file);
    if (sha256 !== expected.sha256) problems.push(`${label}: SHA-256 drift, expected ${expected.sha256}, found ${sha256}`);
  }
}

async function checkZipMembers(problems, label, zipPath, members) {
  const { stdout } = await execFile("unzip", ["-Z1", zipPath], { encoding: "utf8", maxBuffer: UNZIP_BUFFER });
  const inventory = new Set(stdout.split(/\r?\n/).filter(Boolean));
  for (const [name, expected] of Object.entries(members)) {
    if (!inventory.has(name)) {
      problems.push(`${label} ${name}: missing from the zip`);
      continue;
    }
    const bytes = await readZipMember(zipPath, name, expected.size);
    const sha256 = sha256Buffer(bytes);
    if (bytes.length !== expected.size || sha256 !== expected.sha256) {
      problems.push(`${label} ${name}: SHA-256 drift, expected ${expected.sha256}, found ${sha256}`);
    }
  }
}

/**
 * Check every locked byte the repository holds. Archive-only designs are
 * checked only when the archive itself is supplied (it is not in GitHub).
 */
export async function verifyReferences(references, { root = REPOSITORY_ROOT, archivePath } = {}) {
  validateReferences(references);
  const problems = [];
  const checked = [];
  const skipped = [];
  for (const [url, entry] of Object.entries(references.runtime ?? {})) {
    await checkFile(problems, `runtime ${url}`, path.join(root, entry.path), entry);
  }
  await checkFile(problems, "font", path.join(root, references.font.path), references.font);
  let archiveVerified = false;
  if (archivePath) {
    await checkFile(problems, "archive", archivePath, references.archive);
    archiveVerified = true;
  }
  for (const design of references.designs) {
    const { source } = design;
    if (source.kind === "repo-files") {
      for (const [name, entry] of Object.entries(source.files)) {
        await checkFile(problems, `${design.id} ${name}`, path.join(root, source.root, name), entry);
      }
    } else if (source.kind === "repo-zip") {
      const zipPath = path.join(root, source.path);
      const before = problems.length;
      await checkFile(problems, `${design.id} zip`, zipPath, source);
      if (problems.length === before) await checkZipMembers(problems, design.id, zipPath, source.members);
    } else if (source.kind === "archive") {
      if (!archiveVerified) {
        skipped.push(`${design.id}: archive-only; pass --archive to check its ${Object.keys(source.members).length} members`);
        continue;
      }
      await checkZipMembers(problems, design.id, archivePath, source.members);
    } else {
      skipped.push(`${design.id}: ${source.kind}${source.note ? ` (${source.note})` : ""}`);
      continue;
    }
    for (const [kind, group] of [["companion", design.companions], ["supplement", design.supplements]]) {
      for (const [name, entry] of Object.entries(group?.files ?? {})) {
        await checkFile(problems, `${design.id} ${kind} ${name}`, path.join(root, group.root, name), entry);
      }
    }
    checked.push(design.id);
  }
  return { pass: problems.length === 0, checked, skipped, problems };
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

/**
 * Give a renderable copy of a design: committed files are served where they
 * are, unless a supplement has to sit beside them; zipped ones are unpacked byte for byte (hash-checked) under `stagingRoot`.
 * Returns the directory that holds the design's paths.
 */
export async function stageDesign(design, { root = REPOSITORY_ROOT, stagingRoot }) {
  const { source } = design;
  if (source.kind === "repo-files" && !design.supplements) return path.join(root, source.root);
  invariant(["repo-files", "repo-zip"].includes(source.kind), `${design.id}: only committed designs can be rendered (${source.kind})`);
  const target = path.join(stagingRoot, design.id);
  for (const [name, expected] of Object.entries(source.members ?? source.files)) {
    const bytes = source.kind === "repo-zip" ? await readZipMember(path.join(root, source.path), name, expected.size) :
      await readFile(path.join(root, source.root, name));
    invariant(sha256Buffer(bytes) === expected.sha256, `${design.id} ${name}: SHA-256 drift while staging`);
    await writeLockedFile(path.join(target, name), bytes);
  }
  for (const [name, expected] of Object.entries(design.supplements?.files ?? {})) {
    const bytes = await readFile(path.join(root, design.supplements.root, name));
    invariant(bytes.length === expected.size && sha256Buffer(bytes) === expected.sha256, `${design.id} supplement ${name}: SHA-256 drift while staging`);
    await writeLockedFile(path.join(target, expected.stageAs), bytes);
  }
  return target;
}

// ---------------------------------------------------------------------------
// Region map and exception list (plan 5.1)

const ROUTE_ACTIONS = new Set(["click", "hover", "press", "focus", "select", "select-text"]);

function validateTarget(label, target) {
  invariant(target && typeof target === "object", `${label}: target must be an object`);
  invariant(typeof target.selector === "string" || (typeof target.role === "string" && typeof target.name === "string"),
    `${label}: target needs a selector, or a role and a name`);
}

/**
 * The scope-of-authority rule (plan 2.2): a region is measured only against
 * the design that owns it. The rendering reference is that design or a core
 * S03 revision that carries it unchanged. Feature designs carry nothing, so a
 * feature design can never be the reference for S03 regions.
 */
export function validateRegionMap(map, references, book = { states: [] }) {
  invariant(map?.schemaVersion === 1, "regions.json must have schemaVersion 1");
  const states = new Map(book.states.map((state) => [state.id, state]));
  invariant(Array.isArray(map.regions), "regions.json needs a regions list");
  const designs = new Map(references.designs.map((design) => [design.id, design]));
  const ids = new Set();
  for (const region of map.regions) {
    const label = `region ${region.id}`;
    invariant(typeof region.id === "string" && /^[a-z0-9][a-z0-9.-]*$/.test(region.id), `bad region id: ${region.id}`);
    invariant(!ids.has(region.id), `duplicate region id: ${region.id}`);
    ids.add(region.id);
    invariant(["region", "overview"].includes(region.kind), `${label}: kind must be region or overview`);
    invariant(["pending", "locked"].includes(region.status), `${label}: status must be pending or locked`);
    invariant(region.alignPageY === undefined || typeof region.alignPageY === "boolean",
      `${label}: alignPageY must be a boolean`);
    if (region.alignPageY === true) {
      invariant(typeof region.design?.selector === "string" && typeof region.app?.selector === "string",
        `${label}: alignPageY needs design and app selectors`);
    }
    const authority = designs.get(region.authority);
    invariant(authority && authority.role !== "inherited", `${label}: authority ${region.authority} is not an accepted design`);
    const reference = designs.get(region.reference?.design);
    invariant(reference, `${label}: unknown reference design ${region.reference?.design}`);
    invariant(authority.source.kind !== "metadata-only" && reference.source.kind !== "metadata-only",
      `${label}: metadata-only design is not a renderable authority or reference`);
    invariant(reference.id === authority.id || reference.carries.includes(authority.id),
      `${label}: scope of authority: ${reference.id} does not own or carry ${authority.id}`);
    invariant(Object.hasOwn(reference.entries ?? {}, region.reference.entry),
      `${label}: ${reference.id} has no renderable entry ${region.reference.entry}`);
    if (region.kind === "overview") {
      invariant(region.status === "pending", `${label}: an overview spans several authorities and can never be locked`);
      invariant(reference.id === authority.id, `${label}: an overview is labelled with the design it shows`);
    }
    invariant(Array.isArray(region.viewports) && region.viewports.length > 0, `${label}: needs viewports`);
    for (const viewport of region.viewports) {
      invariant(Object.hasOwn(VIEWPORTS, viewport), `${label}: unknown viewport ${viewport}`);
      const allowed = reference.viewports ?? Object.keys(VIEWPORTS);
      invariant(allowed.includes(viewport), `${label}: ${reference.id} was not designed at ${viewport}`);
    }
    invariant(region.design && typeof region.design === "object", `${label}: needs a design side`);
    for (const step of region.design.setup ?? []) validateStep(`${label} design setup`, step, region.design.selector);
    if (region.state !== undefined) {
      const state = states.get(region.state);
      invariant(state, `${label}: unknown state ${region.state}`);
      invariant(state.design === reference.id && state.entry === region.reference.entry,
        `${label}: its state ${state.id} renders ${state.design}/${state.entry}, not ${reference.id}/${region.reference.entry}`);
      // A region below the state's fold may add only a reveal of itself, in a render of its own.
      invariant((region.design.setup ?? []).every((step) => step.action === "reveal") && region.design.window === undefined,
        `${label}: a region in a state takes its window and setup from the state`);
      for (const viewport of region.viewports) {
        invariant(state.viewports.includes(viewport), `${label}: state ${state.id} is not reached at ${viewport}`);
      }
    }
    if (region.app !== null) {
      invariant(region.app && typeof region.app.state === "string", `${label}: app side needs a state (or null)`);
      if (region.app.entryPath !== undefined) invariant(region.app.state === "next-project"
        && ["/", "/next/"].includes(region.app.entryPath), `${label}: invalid rebuilt entry path`);
      for (const step of region.app.setup ?? []) {
        if (step.action === "reveal") validateStep(`${label} app setup`, step, region.app.selector);
      }
    }
    if (region.status === "locked") {
      invariant(region.app !== null, `${label}: a locked region must have an app side`);
      const allowed = reference.viewports ?? Object.keys(VIEWPORTS);
      invariant(allowed.every((viewport) => region.viewports.includes(viewport)),
        `${label}: a locked region must cover every viewport its design has`);
    }
    for (const route of region.routes ?? []) {
      invariant(typeof route.name === "string" && Array.isArray(route.steps) && route.steps.length > 0,
        `${label}: a route needs a name and steps`);
      for (const step of route.steps) {
        if (!validateRegionPointerStep(`${label} route ${route.name}`, step)) validateStep(`${label} route ${route.name}`, step);
      }
    }
  }
  return map;
}

// A real held pointer is a region interaction, not a state-book fixture or
// an arbitrary DOM script. It is also usable by the lift's transient recipe.
export function validateRegionPointerStep(label, step) {
  if (!["pointer-preview", "pointer-cancel"].includes(step?.action)) return false;
  if (step.viewport) invariant(Object.hasOwn(VIEWPORTS, step.viewport), `${label}: unknown viewport`);
  if (step.action === "pointer-preview") {
    invariant(step.target || step.design && step.app, `${label}: pointer preview needs real source targets`);
    for (const target of [step.target, step.design, step.app].filter(Boolean)) validateTarget(label, target);
    invariant([step.x, step.y].every(value => Number.isFinite(value) && value > 0 && value < 1), `${label}: pointer fractions must be inside the source`);
    invariant([step.dx, step.dy].every(value => Number.isFinite(value) && Math.abs(value) <= 100) &&
      Math.hypot(step.dx, step.dy) >= 6, `${label}: pointer preview needs a bounded drag delta`);
  } else {
    invariant(!step.target && !step.design && !step.app, `${label}: pointer cancel has no target`);
  }
  return true;
}

function validateStep(label, step, revealSelector) {
  // Only an explicit standalone region setup may reveal its own whole crop.
  // No arbitrary DOM action, alternate target, or route/state-book behavior.
  if (step?.action === "reveal" && revealSelector) {
    invariant(step.target?.selector === revealSelector && Object.keys(step.target).length === 1
      && step.design === undefined && step.app === undefined, `${label}: reveal needs the exact region selector`);
    invariant(step.center === undefined || step.center === true, `${label}: reveal center must be true when present`);
    if (step.viewport) invariant(Object.hasOwn(VIEWPORTS, step.viewport), `${label}: unknown viewport ${step.viewport}`);
    return;
  }
  invariant(ROUTE_ACTIONS.has(step?.action), `${label}: unknown action ${step?.action}`);
  if (step.viewport) invariant(Object.hasOwn(VIEWPORTS, step.viewport), `${label}: unknown viewport ${step.viewport}`);
  if (step.action === "press") invariant(typeof step.key === "string", `${label}: press needs a key`);
  if (step.action === "select") invariant(typeof step.value === "string" && step.value.length > 0, `${label}: select needs the option value`);
  if (step.action === "select-text") {
    invariant(step.target !== undefined, `${label}: select-text needs a prose target`);
    invariant(Number.isSafeInteger(step.start) && step.start >= 0 &&
      (step.end === "end" || Number.isSafeInteger(step.end) && step.end >= 0),
      `${label}: select-text needs nonnegative UTF-16 offsets (or end)`);
    if (step.endTarget !== undefined) validateTarget(`${label} end`, step.endTarget);
    else invariant(step.end === "end" || step.end > step.start, `${label}: select-text must be nonempty`);
  }
  if (step.design !== undefined) validateTarget(`${label} design`, step.design);
  if (step.app !== undefined && step.app !== null) validateTarget(`${label} app`, step.app);
  if (step.target !== undefined) validateTarget(label, step.target);
}

const APPROVAL_LINK = /^https:\/\/github\.com\/mbelinkie\/[\w.-]+\/(issues|pull)\/\d+#(issuecomment|discussion_r|pullrequestreview)-?\d+$/;

/** Every accepted difference needs the Producer's recorded approval, linked. */
export function validateExceptions(list, map) {
  invariant(list?.schemaVersion === 1, "exceptions.json must have schemaVersion 1");
  invariant(Array.isArray(list.exceptions), "exceptions.json needs an exceptions list");
  const regions = new Set(map.regions.map((region) => region.id));
  const ids = new Set();
  for (const exception of list.exceptions) {
    const label = `exception ${exception.id}`;
    invariant(typeof exception.id === "string" && !ids.has(exception.id), `${label}: needs a unique id`);
    ids.add(exception.id);
    invariant(regions.has(exception.region), `${label}: unknown region ${exception.region}`);
    // An exception with no viewport applies at every size; a mistyped one would silently apply nowhere.
    if (exception.viewport !== undefined) {
      invariant(typeof exception.viewport === "string" && Object.hasOwn(VIEWPORTS, exception.viewport),
        `${label} (region ${exception.region}): viewport ${JSON.stringify(exception.viewport)} is not an allowed size (${Object.keys(VIEWPORTS).join(", ")})`);
    }
    invariant(typeof exception.difference === "string" && exception.difference.length > 0, `${label}: say exactly what differs`);
    invariant(typeof exception.reason === "string" && exception.reason.length > 0, `${label}: needs a reason`);
    invariant(exception.approval?.by === "Producer", `${label}: needs the Producer's approval`);
    invariant(APPROVAL_LINK.test(exception.approval?.link ?? ""), `${label}: the approval needs a link to the Producer's comment`);
    for (const rectangle of exception.pixels?.rectangles ?? []) {
      invariant(["x", "y", "width", "height"].every((key) => Number.isSafeInteger(rectangle[key]) && rectangle[key] >= 0),
        `${label}: rectangles need whole-pixel x, y, width and height`);
    }
    if (exception.pixels?.limit !== undefined) {
      const { changedPixels, maxChannelDelta } = exception.pixels.limit;
      invariant(Number.isSafeInteger(changedPixels) && changedPixels >= 0 &&
        Number.isSafeInteger(maxChannelDelta) && maxChannelDelta >= 0 && maxChannelDelta <= 255,
      `${label}: a pixel limit needs whole changedPixels and maxChannelDelta (0-255)`);
      invariant((exception.pixels.rectangles ?? []).length > 0, `${label}: a pixel limit needs rectangles to apply to`);
    }
    const width = exception.structure?.exactWidth;
    if (width !== undefined) {
      invariant(exception.viewport && typeof width?.path === "string" && width.path.length > 0 &&
        (width.appPath === undefined || (typeof width.appPath === "string" && width.appPath.length > 0)) &&
        [width.design, width.app].every((value) => Number.isFinite(value) && value > 0),
      `${label}: exactWidth needs a viewport, element path and two positive widths`);
    }
    const style = exception.structure?.exactStyle;
    if (style !== undefined) {
      invariant(exception.viewport && ["path", "appPath", "property", "design", "app"].every((key) =>
        typeof style?.[key] === "string" && style[key].length > 0) && style.design !== style.app,
      `${label}: exactStyle needs a viewport, both element paths, one property and two different values`);
    }
    const omitted = exception.structure?.omitDesignOptions;
    if (omitted !== undefined) {
      invariant(exception.viewport && OPTION_OMISSION_REGIONS.has(exception.region) && validOmissionPaths(omitted),
        `${label}: omitDesignOptions needs an exact DF-40 filter region, viewport and unique concrete sample-option paths`);
    }
    for (const property of exception.structure?.ignoreProperties ?? []) {
      invariant(typeof property === "string", `${label}: ignoreProperties must be strings`);
    }
    if (exception.whenSizeMatches !== undefined) {
      invariant(exception.whenSizeMatches === true && exception.size !== undefined &&
        exception.structure?.omitDesignOptions === undefined,
      `${label}: whenSizeMatches needs an exact size pair and cannot omit options`);
    }
    if (exception.size !== undefined) {
      const whole = (box) => Number.isSafeInteger(box?.width) && box.width > 0 && Number.isSafeInteger(box?.height) && box.height > 0;
      invariant(exception.viewport !== undefined && whole(sizeBox(exception.size?.design)) && whole(sizeBox(exception.size?.app)),
        `${label}: size needs a viewport and both sides' exact whole-pixel sizes`);
    }
  }
  // Check the effective scope too: separate entries must not bypass strict
  // retained structure checking or declare the same omission twice.
  for (const entry of list.exceptions.filter(exception => exception.structure?.omitDesignOptions !== undefined)) {
    const effective = exceptionsFor(list, entry.region, entry.viewport);
    invariant(validOmissionPaths(effective.omitDesignOptions) && effective.ignoreProperties.length === 0,
      `exception ${entry.id}: omitDesignOptions cannot overlap duplicate paths or ignored properties`);
  }
  return list;
}

export function exceptionsFor(list, regionId, viewport, captures = {}) {
  const matching = list.exceptions.filter((exception) => exception.region === regionId &&
    (!exception.viewport || exception.viewport === viewport) &&
    (!exception.whenSizeMatches || (captures.design && captures.app &&
      acceptedSize([exception.size], captures.design, captures.app))));
  const exactWidths = matching.flatMap((entry) => entry.structure?.exactWidth ?? []);
  const exactStyles = matching.flatMap((entry) => entry.structure?.exactStyle ?? []);
  const omitDesignOptions = matching.flatMap((entry) => entry.structure?.omitDesignOptions ?? []);
  return {
    ...(omitDesignOptions.length ? { omitDesignOptions } : {}),
    ...(exactWidths.length ? { exactWidths } : {}),
    ...(exactStyles.length ? { exactStyles } : {}),
    rectangles: matching.flatMap((exception) => exception.pixels?.rectangles ?? []),
    ignoreProperties: matching.flatMap((exception) => exception.structure?.ignoreProperties ?? []),
    sizes: matching.flatMap((exception) => exception.size ? [exception.size] : []),
    ids: matching.map((exception) => exception.id),
    limits: matching.filter((exception) => exception.pixels?.limit).map((exception) => ({
      id: exception.id, rectangles: exception.pixels.rectangles, ...exception.pixels.limit,
    })),
  };
}

/**
 * Which failures block a merge (plan 5.3). Pending regions only report; a
 * locked region must match at every level; design-versus-itself must be exact
 * everywhere, or the measurement itself cannot be trusted.
 */
/**
 * Runs the app side of one region. A failure to reach or capture it (a renamed
 * selector, a crashed page) is reported in the result rather than thrown, so
 * a pending region stays report-only; blockingFailures still fails a locked one.
 */
export async function captureAppSide(measure) {
  try {
    return await measure();
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).split("\n")[0];
    return { measured: false, pass: false, captureFailed: true, reason: `app side could not be captured: ${message}` };
  }
}

export function blockingFailures(results) {
  const failures = [];
  for (const result of results) {
    const where = `${result.region} at ${result.viewport}`;
    if (!result.selfCheck.pass) failures.push(`${where}: the design does not render the same twice (${result.selfCheck.summary})`);
    if (result.status === "locked" && !result.app?.pass) {
      failures.push(result.app?.captureFailed ? `${where}: locked region: ${result.app.reason}` :
        `${where}: locked region no longer matches its design`);
    }
  }
  return failures;
}

export async function loadJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

/** regions.json plus every regions/*.json (one per draft ticket, so parallel tickets never edit the same file). */
export async function loadRegionMap(directory) {
  const map = await loadJson(path.join(directory, "regions.json"));
  invariant(Array.isArray(map.regions), "regions.json needs a regions list");
  const names = await readdir(path.join(directory, "regions")).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names.filter((entry) => entry.endsWith(".json")).sort()) {
    invariant(/^z\d+(?:-[a-z0-9]+)*\.json$/.test(name), `regions/${name}: name it zNN.json or zNN-word.json`);
    const extra = await loadJson(path.join(directory, "regions", name));
    invariant(extra?.schemaVersion === 1 && Array.isArray(extra.regions), `regions/${name} needs schemaVersion 1 and a regions list`);
    map.regions.push(...extra.regions);
  }
  return map;
}

export async function loadFidelityInputs(root = REPOSITORY_ROOT) {
  const directory = path.join(root, FIDELITY_DIRECTORY);
  const references = validateReferences(await loadJson(path.join(directory, "references.json")));
  const states = validateStateBook(await loadJson(path.join(directory, "states.json")), references);
  const regions = validateRegionMap(await loadRegionMap(directory), references, states);
  const exceptions = validateExceptions(await loadJson(path.join(directory, "exceptions.json")), regions);
  return { references, states, regions, exceptions };
}

// ---------------------------------------------------------------------------
// State book (DF-02, #1110; plan 5.1)

/**
 * The state book: every named state of every locked design, and how to reach
 * it with the design's own controls (its URL options, harness buttons, clicks
 * and keys). The design file itself is never edited. A region names the state
 * it is measured in; the gate renders each state twice and crops every region
 * from the same render.
 */
export function validateStateBook(book, references) {
  invariant(book?.schemaVersion === 1, "states.json must have schemaVersion 1");
  invariant(Array.isArray(book.states) && book.states.length > 0, "states.json needs a states list");
  const designs = new Map(references.designs.map((design) => [design.id, design]));
  const ids = new Set();
  for (const state of book.states) {
    const label = `state ${state?.id}`;
    invariant(typeof state.id === "string" && /^[a-z0-9][a-z0-9.-]*$/.test(state.id), `bad state id: ${state.id}`);
    invariant(!ids.has(state.id), `duplicate state id: ${state.id}`);
    ids.add(state.id);
    const design = designs.get(state.design);
    invariant(design && design.role !== "inherited", `${label}: ${state.design} is not an accepted design`);
    invariant(design.source.kind !== "metadata-only", `${label}: metadata-only design is not renderable`);
    invariant(Object.hasOwn(design.entries ?? {}, state.entry), `${label}: ${design.id} has no renderable entry ${state.entry}`);
    const governing = designs.get(state.governing);
    invariant(governing && governing.role !== "inherited", `${label}: governing design ${state.governing} is not an accepted design`);
    invariant(governing.source.kind !== "metadata-only", `${label}: metadata-only design cannot govern a rendered state`);
    invariant(governing.id === design.id || design.carries.includes(governing.id),
      `${label}: scope of authority: ${design.id} does not own or carry ${governing.id}`);
    invariant(state.frame === null || (typeof state.frame === "string" && state.frame.length > 0),
      `${label}: frame must be the selector of the design's screen, or null for the whole window`);
    invariant(typeof state.screen === "string" && state.screen.length > 0, `${label}: needs the screen it belongs to`);
    invariant(typeof state.name === "string" && state.name.length > 0, `${label}: needs a plain name`);
    if (state.query !== undefined) {
      invariant(typeof state.query === "string" && /^[?#][\w=&%.-]*$/.test(state.query),
        `${label}: query must be the design's own URL options, like ?seed=clean`);
    }
    if (state.window !== undefined) {
      invariant(Number.isSafeInteger(state.window?.width) && Number.isSafeInteger(state.window?.height),
        `${label}: window needs a whole width and height`);
    }
    invariant(Array.isArray(state.viewports) && state.viewports.length > 0, `${label}: needs viewports`);
    const allowed = design.viewports ?? Object.keys(VIEWPORTS);
    for (const viewport of state.viewports) {
      invariant(Object.hasOwn(VIEWPORTS, viewport), `${label}: unknown viewport ${viewport}`);
      invariant(allowed.includes(viewport), `${label}: ${design.id} was not designed at ${viewport}`);
    }
    for (const [viewport, steps] of Object.entries(state.viewportSetup ?? {})) {
      invariant(Object.hasOwn(VIEWPORTS, viewport), `${label}: viewportSetup names unknown viewport ${viewport}`);
      invariant(Array.isArray(steps), `${label}: viewportSetup ${viewport} must be a list of steps`);
      for (const step of steps) validateStep(`${label} viewportSetup`, step);
    }
    invariant(Array.isArray(state.setup ?? []), `${label}: setup must be a list of steps`);
    for (const step of state.setup ?? []) {
      validateStep(`${label} setup`, step);
      if (step.freezeAfterMs !== undefined) {
        invariant(step === state.setup.at(-1) && Number.isSafeInteger(step.freezeAfterMs) &&
          step.freezeAfterMs > 0 && step.freezeAfterMs < 2000, `${label}: freezeAfterMs needs a final step before 2 s`);
      }
    }
  }
  return book;
}

/** The design side of a region: its own fields, or those of the state it names. */
export function designSideOf(region, book) {
  if (!region.state) {
    return {
      key: `${region.id}`,
      design: region.reference.design,
      entry: region.reference.entry,
      query: "",
      window: region.design.window,
      viewportSetup: {},
      setup: region.design.setup ?? [],
    };
  }
  const state = book.states.find((candidate) => candidate.id === region.state);
  return {
    key: state.id,
    design: state.design,
    entry: state.entry,
    query: state.query ?? "",
    window: state.window,
    viewportSetup: state.viewportSetup ?? {},
    setup: [...(state.setup ?? []), ...(region.design?.setup ?? [])],
  };
}

// ---------------------------------------------------------------------------
// #122 ingest, kept for archive members

function archiveAttributes(longListing) {
  const attributes = new Map();
  for (const line of longListing.split(/\r?\n/)) {
    const match = /^([dl-])\S*\s+.*?\s+\d{2}-[A-Za-z]{3}-\d{2}\s+\d{2}:\d{2}\s+(.*)$/.exec(line);
    if (match) attributes.set(match[2], match[1]);
  }
  return attributes;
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
    execFile("unzip", ["-Z1", packagePath], { encoding: "utf8", maxBuffer: UNZIP_BUFFER }),
    execFile("unzip", ["-Z", "-l", packagePath], { encoding: "utf8", maxBuffer: UNZIP_BUFFER }),
  ]);
  const names = namesOutput.split(/\r?\n/).filter(Boolean);
  validateArchiveEntries(names, archiveAttributes(longOutput));
  const inventory = new Set(names);

  const extracted = {};
  for (const [name, expected] of Object.entries(lock.members)) {
    invariant(inventory.has(name), `missing locked archive member: ${name}`);
    const bytes = await readZipMember(packagePath, name, expected.size);
    invariant(bytes.length === expected.size, `${name} size drift: expected ${expected.size}, received ${bytes.length}`);
    const sha256 = sha256Buffer(bytes);
    invariant(sha256 === expected.sha256, `${name} SHA-256 drift: expected ${expected.sha256}, received ${sha256}`);
    await writeLockedFile(path.join(outputPath, name), bytes);
    extracted[name] = { size: bytes.length, sha256 };
  }

  const receipt = { schemaVersion: 1, command: "visual-fidelity ingest", package: { ...lock.archive }, extracted };
  await writeLockedFile(path.join(outputPath, "ingest-receipt.json"), Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`));
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Command line

function parseArgs(argv) {
  const command = argv[0];
  const values = {};
  for (let index = 1; index < argv.length; index += 1) {
    const key = argv[index];
    invariant(key?.startsWith("--"), `invalid argument near ${key || "end of command"}`);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) values[key.slice(2)] = true;
    else {
      values[key.slice(2)] = next;
      index += 1;
    }
  }
  return { command, values };
}

async function verifyCommand(values) {
  const references = await loadJson(path.join(REPOSITORY_ROOT, FIDELITY_DIRECTORY, "references.json"));
  const result = await verifyReferences(references, { archivePath: values.archive ? path.resolve(values.archive) : undefined });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  invariant(result.pass, `locked design references failed their hash check:\n${result.problems.join("\n")}`);
}

async function main() {
  const { command, values } = parseArgs(process.argv.slice(2));
  const parseShard = (text) => {
    const match = /^(\d+)\/(\d+)$/.exec(text);
    invariant(match && Number(match[1]) >= 1 && Number(match[1]) <= Number(match[2]), `--shard must be k/n, like 2/3: ${text}`);
    return { index: Number(match[1]), count: Number(match[2]) };
  };
  if (command === "ingest") {
    invariant(values.package && values.lock && values.output, "ingest requires --package, --lock, and --output");
    await ingest({
      packagePath: path.resolve(values.package),
      lockPath: path.resolve(values.lock),
      outputPath: path.resolve(values.output),
    });
    return;
  }
  if (command === "verify") {
    await verifyCommand(values);
    return;
  }
  if (command === "gate") {
    const { runGate } = await import("./visual-fidelity-capture.mjs");
    const exitCode = await runGate({
      evidencePath: path.resolve(values.evidence ?? "out/fidelity"),
      onlyRegions: typeof values.region === "string" ? values.region.split(",") : undefined,
      onlyStates: typeof values.state === "string" ? values.state.split(",") : undefined,
      workers: typeof values.workers === "string" ? Number(values.workers) : undefined,
      onlyViewports: typeof values.viewport === "string" ? values.viewport.split(",") : undefined,
      skipApp: values["no-app"] === true,
      shard: typeof values.shard === "string" ? parseShard(values.shard) : undefined,
    });
    process.exitCode = exitCode;
    return;
  }
  if (command === "compare-revisions") {
    const { runRevisionComparison } = await import("./visual-fidelity-revisions.mjs");
    await runRevisionComparison({
      evidencePath: path.resolve(values.evidence ?? "out/fidelity-r30-r36"),
      onlyViewports: typeof values.viewport === "string" ? values.viewport.split(",") : undefined,
      workers: typeof values.workers === "string" ? Number(values.workers) : undefined,
    });
    return;
  }
  if (command === "c0") {
    const { writeC0Sheet } = await import("./visual-fidelity-c0.mjs");
    const reports = typeof values.reports === "string" ? values.reports.split(",") : ["out/fidelity"];
    const { gaps } = await writeC0Sheet({
      reportDirectories: reports.map((directory) => path.resolve(directory)),
      comparisonDirectory: typeof values.comparison === "string" ? path.resolve(values.comparison) : undefined,
      outputPath: path.resolve(values.output ?? "out/c0"),
    });
    if (gaps.length) {
      console.error(`C0 sheet is incomplete: ${gaps.length} state render(s) missing from the reports: ${gaps.map((gap) => `${gap.state} (${gap.viewport})`).join(", ")}`);
      process.exitCode = 1;
    }
    return;
  }
  throw new Error("usage: visual-fidelity.mjs <verify [--archive zip] | gate [--evidence dir] [--region ids] [--state ids] [--viewport ids] [--workers n] [--shard k/n] [--no-app] | compare-revisions [--evidence dir] [--viewport ids] | c0 [--reports dirs] [--comparison dir] [--output dir] | ingest ...>");
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
