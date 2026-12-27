import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { AuthoringProjectSettingsV2 } from "@vera/contracts/v2";
import { CountdownInvalid, decodeCountdownPng, MAX_COUNTDOWN_PNG_BYTES,
  orderedCountdownNames, validateCountdownFacts } from "./countdown-sequence.js";

export type CountdownDescriptor = NonNullable<AuthoringProjectSettingsV2["wallOfTextCountdown"]>;
export const COUNTDOWN_CHUNK_BYTES = 256 * 1024;
/** Product limit for one clip, all frames together: 1 GB as Finder counts it.
 * browser/next/countdown-settings.js repeats it to refuse before copying. */
export const MAX_COUNTDOWN_CLIP_BYTES = 1_000_000_000;
const uuid = (value: string) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const digest = (bytes: Buffer | string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const basename = (name: string) => typeof name === "string" && name.length > 0 && name.length <= 1024 &&
  name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\") &&
  Array.from(name).every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);
type Size = { width: number; height: number };
type Stage = { projectId: string; actorId: string; assetId: string; folderName: string; frameCount: number };
type Frame = { name: string; length: number };
type ManifestFrame = Frame & { file: string; hash: string };
type Manifest = Stage & Size & { frames: ManifestFrame[] };
export class CountdownStoreError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
const invalid = () => new CountdownStoreError("invalid_request", 400);
const missing = () => new CountdownStoreError("countdown_not_found", 404);
const conflict = () => new CountdownStoreError("countdown_upload_conflict", 409);
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value), { flag: "wx", mode: 0o600 });
const fileSize = (path: string) => {
  const stat = lstatSync(path);
  if (!stat.isFile()) throw missing();
  return stat.size;
};
function flush(path: string) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
const canonicalFile = (ordinal: number) => String(ordinal).padStart(16, "0") + ".png";

/** A private, host-owned root (not browser-served). All paths derive from UUIDs
 * and server ordinals; uploaded names are display/ordering data only. */
export class CountdownStore {
  readonly projectMediaRoot: string;
  /** Declared bytes per open upload; rebuilt from staging after a restart. */
  private readonly declared = new Map<string, number>();
  constructor(root: string, protectedRoots: readonly string[] = [],
    private readonly maxClipBytes = MAX_COUNTDOWN_CLIP_BYTES) {
    if (!isAbsolute(root)) throw invalid();
    const stat = lstatSync(root);
    if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700 ||
        (process.getuid !== undefined && stat.uid !== process.getuid())) throw invalid();
    this.projectMediaRoot = realpathSync(root);
    for (const checkout of protectedRoots) {
      const rel = relative(realpathSync(checkout), this.projectMediaRoot);
      if (rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) throw invalid();
    }
  }

  private paths(projectId: string, assetId: string) {
    if (!uuid(projectId) || !uuid(assetId)) throw invalid();
    const project = join(this.projectMediaRoot, projectId);
    const locator = "countdowns/" + assetId;
    return { project, locator, staging: join(project, "staging", assetId),
      published: join(project, locator) };
  }

  begin(projectId: string, actorId: string, folderName: string, frameCount: number): { assetId: string } {
    if (!uuid(actorId) || !basename(folderName) || !Number.isSafeInteger(frameCount) || frameCount < 0) throw invalid();
    if (frameCount === 0) throw new CountdownInvalid("no_pngs");
    const assetId = randomUUID();
    const { staging, published } = this.paths(projectId, assetId);
    mkdirSync(join(staging, ".."), { recursive: true, mode: 0o700 });
    mkdirSync(join(published, ".."), { recursive: true, mode: 0o700 });
    mkdirSync(staging, { mode: 0o700 });
    writeJson(join(staging, "stage.json"), { projectId, actorId, assetId, folderName, frameCount });
    return { assetId };
  }

  private stage(projectId: string, actorId: string, assetId: string) {
    const paths = this.paths(projectId, assetId);
    if (existsSync(paths.published)) throw conflict();
    let stage: Stage;
    try { stage = readJson<Stage>(join(paths.staging, "stage.json")); }
    catch { throw missing(); }
    if (stage.projectId !== projectId || stage.actorId !== actorId || stage.assetId !== assetId) throw missing();
    return { ...paths, stage };
  }

  private declaredBytes(staging: string, assetId: string): number {
    return this.declared.get(assetId) ?? readdirSync(staging)
      .filter(file => file.endsWith(".png.json"))
      .reduce((total, file) => total + readJson<Frame>(join(staging, file)).length, 0);
  }

  /** Append exactly at the acknowledged offset. A stale or duplicate chunk
   * cannot extend/overwrite a file. A crashed partial write is never complete. */
  append(projectId: string, actorId: string, assetId: string, ordinal: number,
    name: string, length: number, offset: number, bytes: Buffer): { nextOffset: number } {
    const { staging, stage } = this.stage(projectId, actorId, assetId);
    if (!positive(ordinal) || ordinal > stage.frameCount || !basename(name) || !/\.png$/iu.test(name) ||
        !positive(length) || !Number.isSafeInteger(offset) || offset < 0 ||
        !bytes.length || bytes.length > COUNTDOWN_CHUNK_BYTES || offset + bytes.length > length) throw invalid();
    if (length > MAX_COUNTDOWN_PNG_BYTES) throw new CountdownInvalid("invalid_png", "The PNG frame exceeds the 128 MiB decode limit.");
    const path = join(staging, canonicalFile(ordinal));
    const metadata = path + ".json";
    if (!existsSync(metadata)) {
      if (offset !== 0) throw conflict();
      // Count the whole declared frame before writing any of it. Chunks cannot
      // exceed their declared length, so staging never holds more than the limit.
      const total = this.declaredBytes(staging, assetId) + length;
      if (total > this.maxClipBytes) {
        this.declared.delete(assetId);
        rmSync(staging, { recursive: true, force: true });
        throw new CountdownInvalid("too_large");
      }
      writeJson(metadata, { name, length });
      this.declared.set(assetId, total);
    }
    const frame = readJson<Frame>(metadata);
    if (frame.name !== name || frame.length !== length || (existsSync(path) ? fileSize(path) : 0) !== offset) throw conflict();
    appendFileSync(path, bytes, { mode: 0o600 });
    return { nextOffset: offset + bytes.length };
  }

  /** Publication is all-or-nothing. Only a complete verified directory is
   * renamed into the immutable namespace; partial staging is never a reference.
   * The host owns this root exclusively; synchronous operations serialize
   * chunks and finalization within the host. */
  finish(projectId: string, actorId: string, assetId: string, target: Size): CountdownDescriptor {
    const paths = this.paths(projectId, assetId);
    if (existsSync(paths.published)) {
      const { manifest, descriptor } = this.published(projectId, assetId);
      if (manifest.actorId !== actorId) throw missing();
      return descriptor;
    }
    const { staging, stage, published } = this.stage(projectId, actorId, assetId);
    const input: (Frame & { path: string })[] = [];
    // Do not allocate based on a client-declared count; fail at the first absent ordinal.
    for (let ordinal = 1; ordinal <= stage.frameCount; ordinal++) {
      const path = join(staging, canonicalFile(ordinal));
      if (!existsSync(path + ".json") || !existsSync(path)) throw conflict();
      const frame = readJson<Frame>(path + ".json");
      if (fileSize(path) !== frame.length) throw conflict();
      input.push({ ...frame, path });
    }
    const ordered = orderedCountdownNames(input.map(frame => frame.name));
    const byName = new Map(input.map(frame => [frame.name, frame]));
    const facts = [];
    const frames: ManifestFrame[] = [];
    const sources: string[] = [];
    for (const [index, item] of ordered.entries()) {
      const frame = byName.get(item.name)!;
      const bytes = readFileSync(frame.path);
      facts.push(decodeCountdownPng(bytes));
      frames.push({ name: frame.name, length: frame.length, hash: digest(bytes), file: canonicalFile(index + 1) });
      sources.push(frame.path);
    }
    const { width, height } = validateCountdownFacts(facts, target);
    const manifest: Manifest = { ...stage, width, height, frames };
    const temporary = mkdtempSync(join(staging, "publish-"));
    try {
      for (const [index, frame] of frames.entries()) {
        const path = join(temporary, frame.file);
        linkSync(sources[index]!, path);
        flush(path);
      }
      writeJson(join(temporary, "manifest.json"), manifest);
      flush(join(temporary, "manifest.json"));
      flush(temporary);
      renameSync(temporary, published);
      flush(join(published, ".."));
      flush(paths.project);
      flush(this.projectMediaRoot);
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true });
      throw error;
    }
    this.declared.delete(assetId);
    // No subsequent append can reach these inodes, even if cleanup fails.
    try { rmSync(staging, { recursive: true, force: true }); } catch { /* harmless private staging */ }
    return this.published(projectId, assetId).descriptor;
  }

  private published(projectId: string, assetId: string, checkFiles = true) {
    const { published, locator } = this.paths(projectId, assetId);
    try {
      const raw = readFileSync(join(published, "manifest.json"), "utf8");
      const manifest = JSON.parse(raw) as Manifest;
      if (manifest.projectId !== projectId || manifest.assetId !== assetId || !uuid(manifest.actorId) ||
          !basename(manifest.folderName) || !positive(manifest.width) || !positive(manifest.height) ||
          !positive(manifest.frameCount) || manifest.frames.length !== manifest.frameCount) throw missing();
      for (const [index, frame] of manifest.frames.entries()) {
        if (frame.file !== canonicalFile(index + 1) || !positive(frame.length) ||
            frame.length > MAX_COUNTDOWN_PNG_BYTES || !/^sha256:[a-f0-9]{64}$/u.test(frame.hash) ||
            (checkFiles && fileSize(join(published, frame.file)) !== frame.length)) throw missing();
      }
      const descriptor: CountdownDescriptor = { assetId, folderName: manifest.folderName,
        projectRelativeLocator: locator, contentHash: digest(raw), frameCount: manifest.frameCount,
        width: manifest.width, height: manifest.height };
      return { manifest, descriptor, published, raw };
    } catch { throw missing(); }
  }

  verify(projectId: string, actorId: string | undefined, reference: CountdownDescriptor): boolean {
    try {
      const { manifest, descriptor, published } = this.published(projectId, reference.assetId);
      return (actorId === undefined || manifest.actorId === actorId) &&
        Object.entries(descriptor).every(([key, value]) => reference[key as keyof CountdownDescriptor] === value) &&
        (reference.thumbnailFrame === undefined || (positive(reference.thumbnailFrame) &&
          reference.thumbnailFrame <= descriptor.frameCount)) &&
        manifest.frames.every(frame => digest(readFileSync(join(published, frame.file))) === frame.hash);
    } catch { return false; }
  }

  buildBytes(projectId: string, reference: CountdownDescriptor, ordinal: number): Buffer | null {
    try {
      const { manifest, descriptor, published, raw } = this.published(projectId, reference.assetId, ordinal === 0);
      if (Object.entries(descriptor).some(([key, value]) => reference[key as keyof CountdownDescriptor] !== value)) return null;
      if (ordinal === 0) return Buffer.from(raw);
      const frame = manifest.frames[ordinal - 1];
      if (!frame) return null;
      const path = join(published, frame.file);
      if (fileSize(path) !== frame.length) return null;
      const bytes = readFileSync(path);
      return digest(bytes) === frame.hash ? bytes : null;
    } catch { return null; }
  }

  preview(projectId: string, assetId: string, ordinal: number): Buffer {
    const { manifest, published } = this.published(projectId, assetId);
    if (!positive(ordinal) || ordinal > manifest.frameCount) throw missing();
    const frame = manifest.frames[ordinal - 1]!;
    const bytes = readFileSync(join(published, frame.file));
    if (digest(bytes) !== frame.hash) throw missing();
    return bytes;
  }
}
