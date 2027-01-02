/**
 * Development-only bridge to the local Research API.
 * The bearer is deliberately confined to loopback HTTP requests and is never
 * included in errors or returned values.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  ResearchClipSnapshotV2,
  ResearchPlainClipSnapshotV2,
  ResearchQuotePassageV2,
  ResearchQuotePictureV2,
  ResearchStillAssetV2,
} from "./generated/contracts-v2.js";
import {
  snapshotResearchCandidateV2,
  type ResearchLoggedCandidateInputV2,
} from "./authoring-v2-research-snapshot.js";
import { readResearchImportProvenance, readResearchLibraryItem, readResearchLibrarySource, type ResearchImportProvenance, type ResearchLibraryItemKind } from "./research-library-records.js";
import {
  MAX_RESEARCH_AUDIO_BYTES, readAudioAsset, readAudioSelection, readMusicAsset, readMusicSelection,
  type AudioSelection, type ResearchAudioChoice,
  type MusicSelection, type ResearchMusicChoice,
} from "./research-music-records.js";
import { describeResearchQuote, readResearchQuote, type ResearchQuoteRecord } from "./research-quote-records.js";
import {
  readKeptOriginalAsset, readKeptStillManifest, readStillItem, readStillChoice,
  UnsupportedKeptStillError, type ResearchStillChoice,
} from "./research-still-records.js";

import { exactResearchPage, latestResearchPage, pageRevisionPath, MAX_PAGE_RASTER_BYTES,
  MAX_PAGE_PIXELS, type ResearchPageKey } from "./research-page-records.js";
import { PDF_PAGE_MAX_BYTES, readResearchPdfPagePin, verifyResearchPdfPageManifest,
  verifyResearchPdfPageBytes, type ResearchPdfPagePinV1 } from "./pdf-page-representation.js";
import { SAVED_PAGE_LIMITS, savedPagePath, verifySavedPage, verifySavedPageStrip, verifySavedPageWords,
  type SavedPagePinV1 } from "./saved-page.js";
export { readResearchImportProvenance, type ResearchImportProvenance } from "./research-library-records.js";
export { pageSource, type ResearchPageKey } from "./research-page-records.js";

export type { ResearchAudioChoice, ResearchAudioRole, AudioSelection, VerifiedAudioSelection } from "./research-music-records.js";

export { publicResearchQuote, type ResearchQuoteChoice, type ResearchQuoteRecord } from "./research-quote-records.js";

export interface ResearchProject {
  id: string;
  name: string;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const DEFAULT_ORIGIN = "http://127.0.0.1:43111";
const STILL_PAGE_SIZE = 12;
const MUSIC_PAGE_SIZE = 12;
const QUOTE_PAGE_SIZE = 20;
const MAX_LIBRARY_OFFSET = 100_000;
const EXTENSION_CAPTURE_PAGE_SIZE = 50;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

const nonnegativeMs = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const positiveInt = (value: unknown): value is number => nonnegativeMs(value) && value > 0;
const nonblank = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const timingPrecisions = ["word", "cue", "estimated"];

function validResearchTimestamp(value: unknown): boolean {
  return typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function validNoSpeechAttestation(value: unknown): boolean {
  if (!record(value) || value.schemaVersion !== 1 ||
      Object.keys(value).some(key => !["schemaVersion", "actor", "attestedAt"].includes(key)) ||
      !record(value.actor) ||
      Object.keys(value.actor).some(key => !["id", "handle", "displayName"].includes(key)) ||
      !validId(value.actor.id) || typeof value.actor.handle !== "string" ||
      !nonblank(value.actor.displayName) || value.actor.displayName.trim().length > 160 ||
      !validResearchTimestamp(value.attestedAt)) return false;
  // Research normalizes handles before applying its ASCII identifier rule.
  const handle = value.actor.handle.trim();
  return handle.length >= 3 && handle.length <= 33 &&
    /^[a-z][a-z0-9_]{2,31}$/.test(handle.replace(/^@/u, "").normalize("NFKC").toLocaleLowerCase("en-US"));
}

function validPlayerSelection(selection: Record<string, unknown>):
  selection is Record<string, unknown> & { sourceStartMs: number; sourceEndMs: number } {
  const { sourceStartMs, sourceEndMs, exportStartMs, exportEndMs, speechStatus } = selection;
  if (!nonnegativeMs(sourceStartMs) || !positiveInt(sourceEndMs) ||
      !nonnegativeMs(exportStartMs) || !positiveInt(exportEndMs) ||
      sourceEndMs <= sourceStartMs || exportStartMs > sourceStartMs || exportEndMs < sourceEndMs ||
      selection.origin !== "manual_player" ||
      !["speech", "no_speech", "transcript_unavailable"].some(status => status === speechStatus)) return false;
  // Research's player selection is strict: transcript-only fields are never valid here.
  const keys = ["selectionType", "sourceStartMs", "sourceEndMs", "exportStartMs", "exportEndMs",
    "origin", "speechStatus", "transcriptAttachment", "noSpeechAttestation"];
  if (Object.keys(selection).some(key => !keys.includes(key))) return false;
  if (speechStatus === "no_speech" ? !validNoSpeechAttestation(selection.noSpeechAttestation) :
      selection.noSpeechAttestation !== undefined) return false;
  const t = selection.transcriptAttachment;
  if (t !== undefined && (speechStatus !== "speech" || !record(t) ||
      (t.selectionType !== undefined && t.selectionType !== "transcript_range") ||
      !validId(t.trackId) || !positiveInt(t.transcriptVersion) ||
      !validId(t.firstSegmentId) || !validId(t.lastSegmentId) ||
      (t.firstTokenId !== undefined && !validId(t.firstTokenId)) ||
      (t.lastTokenId !== undefined && !validId(t.lastTokenId)) ||
      !nonnegativeMs(t.transcriptStartMs) || !positiveInt(t.transcriptEndMs) ||
      t.transcriptStartMs < sourceStartMs || t.transcriptEndMs > sourceEndMs ||
      t.transcriptEndMs <= t.transcriptStartMs ||
      t.exportStartMs !== exportStartMs || t.exportEndMs !== exportEndMs ||
      !nonblank(t.text) || !timingPrecisions.some(precision => precision === t.timingPrecision) ||
      (t.endTiming !== undefined && (t.endTiming !== "derived" ||
        t.timingPrecision !== "estimated" || !validId(t.firstTokenId) || !validId(t.lastTokenId))))) return false;
  return true;
}

function validPlayerEnvelope(item: Record<string, unknown>): item is Record<string, unknown> & {
  catalogVideoId: string; video: { youtubeVideoId: string; canonicalUrl: string; title: string };
} {
  const video = item.video;
  return validId(item.catalogVideoId) && record(video) &&
    nonblank(video.youtubeVideoId) && video.youtubeVideoId.length <= 64 &&
    typeof video.canonicalUrl === "string" && URL.canParse(video.canonicalUrl) &&
    nonblank(video.title) && video.title.trim().length <= 500 &&
    (video.channel === undefined || (nonblank(video.channel) && video.channel.trim().length <= 300)) &&
    (video.sourceLanguage === undefined || nonblank(video.sourceLanguage)) &&
    (item.createdBy === undefined || validId(item.createdBy)) &&
    (item.createdAt === undefined || validResearchTimestamp(item.createdAt)) &&
    (item.updatedAt === undefined || validResearchTimestamp(item.updatedAt)) &&
    (item.rangeRevision === undefined || positiveInt(item.rangeRevision)) &&
    (item.englishText === undefined || (typeof item.englishText === "string" && item.englishText.length > 0)) &&
    (item.originalText === undefined || (typeof item.originalText === "string" && item.originalText.length > 0));
}

function readLibraryClip(item: Record<string, unknown>, projectId: string) {
  const { id, version, source, startMs, endMs, hidden } = item;
  if (item.form !== "library_item" || !validId(id) || !positiveInt(version) ||
      !validId(item.projectId) || item.projectId.toLowerCase() !== projectId.toLowerCase() ||
      !record(source) || !validId(source.id) || typeof hidden !== "boolean" ||
      !nonnegativeMs(startMs) || !positiveInt(endMs) || startMs >= endMs) {
    throw new Error("Research returned an invalid Library clip.");
  }
  const { localFile } = source;
  let file: ResearchPlainClipSnapshotV2["source"]["localFile"];
  if (localFile !== undefined) {
    if (!record(localFile) || typeof localFile.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(localFile.sha256) || !positiveInt(localFile.byteSize)) {
      throw new Error("Research returned an invalid local file identity.");
    }
    file = { sha256: localFile.sha256, byteSize: localFile.byteSize };
  }
  const optionalText = <K extends string>(owner: Record<string, unknown>, key: K) => {
    const value = owner[key];
    return (typeof value === "string" && value.length ? { [key]: value } : {}) as Partial<Record<K, string>>;
  };
  const clip: ResearchPlainClipSnapshotV2 = {
    form: "library_item", transcriptEvidence: "none", researchProjectId: item.projectId,
    clipId: id, clipVersion: version, sourceId: source.id,
    source: { ...optionalText(source, "title"), ...optionalText(source, "url"), ...(file ? { localFile: file } : {}) },
    startMs, endMs, ...optionalText(item, "title"), ...optionalText(item, "text"),
    ...optionalText(item, "originalText"), ...optionalText(item, "speaker"),
  };
  return { kind: "plain" as const, clip, hidden };
}

export interface ResearchMemberName {
  userId: string;
  displayName: string;
}

export function boundedResearchMemberName(value: unknown): string | undefined {
  // Reject forbidden characters before trimming; do not silently repair names.
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Surrogate}]/u.test(value)) return undefined;
  const name = value.trim();
  return name.length > 0 && name.length <= 80 ? name : undefined;
}

function readResearchMemberNames(value: unknown, projectId: string): ResearchMemberName[] {
  const invalidRoster = () => new Error("Research returned an invalid member list.");
  if (!Array.isArray(value)) throw invalidRoster();
  const result: ResearchMemberName[] = [];
  const seen = new Set<string>();
  for (const row of value as unknown[]) {
    // The nested user summary is available to all roles; Owner-only fields are ignored.
    if (!record(row) || !validId(row.projectId) ||
        row.projectId.toLowerCase() !== projectId.toLowerCase() ||
        !validId(row.userId) || !record(row.user) ||
        !validId(row.user.id) || row.user.id.toLowerCase() !== row.userId.toLowerCase() ||
        typeof row.user.displayName !== "string") {
      throw invalidRoster();
    }
    const userId = row.userId.toLowerCase();
    if (seen.has(userId)) throw invalidRoster();
    seen.add(userId);
    const displayName = boundedResearchMemberName(row.user.displayName);
    if (displayName !== undefined) result.push({ userId, displayName });
  }
  return result;
}

async function readKeptImage(response: Response, asset: ResearchStillAssetV2, signal?: AbortSignal): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Research returned an empty kept image.");
  const bytes = new Uint8Array(asset.byteCount);
  let offset = 0;
  try {
    const length = response.headers.get("content-length");
    if (response.status !== 200 || response.headers.get("content-type") !== asset.mimeType ||
        (length !== null && length !== String(asset.byteCount))) throw new Error("Invalid Research image headers.");
    for (;;) {
      const { done, value } = await (signal ? abortable(reader.read(), signal) : reader.read());
      if (done) break;
      if (offset + value.length > bytes.length) throw new Error("Research image exceeds its kept size.");
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    if (signal) {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    } else await reader.cancel().catch(() => undefined);
  }
  signal?.throwIfAborted();
  if (offset !== bytes.length || createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
    throw new Error("Research image does not match the kept copy.");
  }
  return bytes;
}

export class ResearchReadError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type LibraryUpdate = { expectedVersion: number } & ({ content: object } | { latestDisplayText: string } | { notes: string; tags: string[] });

export type ResearchLabelAction = "add" | "remove";
export interface ResearchLabelReceipt {
  version: number;
  label: string;
}
const labelKey = (value: string) => value.trim().normalize("NFKC").toLocaleLowerCase("en-US");
export function validResearchLabel(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 80 &&
    !/[\p{Cc}\p{Surrogate}]/u.test(value);
}
function canonicalClipMetadata(candidate: ResearchLoggedCandidateInputV2) {
  const { notes, tags } = candidate as ResearchLoggedCandidateInputV2 & { notes?: unknown; tags?: unknown };
  // Do not reconstruct metadata from the bounded Library projection. If a
  // legacy response is incomplete or cannot round-trip, refuse the write.
  if (typeof notes !== "string" || notes !== notes.trim() || notes.length > 20_000 ||
      !Array.isArray(tags) || tags.length > 50 || !tags.every(tag =>
        typeof tag === "string" && tag === tag.trim() && tag.length > 0 && tag.length <= 80 &&
        !Array.from(tag).some(char => char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127)) ||
      new Set(tags.map(labelKey)).size !== tags.length) {
    throw new ResearchReadError(422, "Research clip metadata cannot be safely edited.");
  }
  return { notes, tags: tags as string[] };
}

export function isResearchId(value: string): boolean {
  return UUID.test(value);
}

/** Refuse remote, credential-bearing, or path-extended service URLs. */
export function researchOrigin(raw = DEFAULT_ORIGIN): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Research URL must be a bare loopback HTTP origin.");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !LOOPBACK_HOSTS.has(url.hostname) ||
    url.username !== "" || url.password !== "" ||
    url.pathname !== "/" || url.search !== "" || url.hash !== ""
  ) {
    throw new Error("Research URL must be a bare loopback HTTP origin.");
  }
  return url.origin;
}

function safeProjectLabel(project: ResearchProject): string {
  // API data can become CLI output, so never emit control characters/ANSI escapes.
  const name = [...project.name].map((char) => {
    const code = char.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159) ||
      /[\p{Cf}\p{Zl}\p{Zp}]/u.test(char) ? " " : char;
  }).join("");
  return `${name} (${project.id})`;
}

/** A UUID is passed straight to the server (which enforces project access). */
export function resolveProjectName(nameOrId: string, visible: readonly ResearchProject[]): string {
  if (UUID.test(nameOrId)) return nameOrId.toLowerCase();
  const matches = visible.filter((project) =>
    project.name.toLocaleLowerCase("en-US") === nameOrId.toLocaleLowerCase("en-US"));
  if (matches.length === 1) return matches[0]!.id;
  const choices = (matches.length > 0 ? matches : visible).map(safeProjectLabel).join(", ") || "(none)";
  if (matches.length > 1) {
    throw new Error(`Several Research projects have that name; use an ID: ${choices}.`);
  }
  throw new Error(`No visible Research project matches that name; visible projects: ${choices}.`);
}

/** Bound even injected transports that do not honor AbortSignal. Observe late rejection. */
function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new Error("Research read cancelled."));
    };
    signal.addEventListener("abort", abort, { once: true });
    operation.then(value => { signal.removeEventListener("abort", abort); resolve(value); },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error instanceof Error ? error : new Error("Research read failed."));
      });
    if (signal.aborted) abort();
  });
}

export function createResearchClient(options: {
  bearer: string | (() => Promise<string>) | undefined;
  url?: string;
  request?: typeof fetch;
}) {
  const origin = researchOrigin(options.url);
  const bearer = options.bearer;
  if (typeof bearer !== "function" && (!bearer?.trim() || /[\r\n]/.test(bearer))) {
    throw new Error("Set VERA_RESEARCH_BEARER before accessing Research.");
  }
  const request = options.request ?? fetch;

  async function send(path: string, accept: string, update?: LibraryUpdate, timeoutMs = 10_000, signal?: AbortSignal, quoteId?: string): Promise<Response> {
    const clipEdit = update && "tags" in update;
    signal?.throwIfAborted();
    const token = typeof bearer === "function" ? await bearer() : bearer;
    let response: Response;
    try {
      signal?.throwIfAborted();
      const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
      const pending = request(new URL(path, origin), {
        method: update ? "PATCH" : "GET",
        redirect: "manual",
        headers: {
          Accept: accept, Authorization: `Bearer ${token}`,
          ...(quoteId ? { "X-Vera-Quote-Id": quoteId } : {}),
          ...(update ? { "Content-Type": "application/json" } : {}),
        },
        ...(update ? { body: JSON.stringify(update) } : {}),
        signal: stop,
      });
      // A late response from a noncooperative transport must not keep its body open.
      if (signal) void pending.then(late => {
        if (stop.aborted) void late.body?.cancel().catch(() => undefined);
      }, () => undefined);
      response = signal ? await abortable(pending, stop) : await pending;
    } catch {
      // Fetch errors may embed the full request URL or headers, including secrets.
      throw new Error(clipEdit ? "Research could not confirm the label edit. Reload the clip to check its current version."
        : update ? "Research could not confirm the quote edit. Reload the quote to check its current version."
        : "Research is unavailable on this Mac.");
    }
    if (response.status >= 300 && response.status < 400 || response.redirected) {
      throw new Error(update ? "Research redirected the edit; no redirect was followed."
        : "Research redirected the read-only request; no redirect was followed.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ResearchReadError(response.status, "Research refused the credential or project access.");
    }
    if (response.status === 404) {
      throw new ResearchReadError(404, (path.includes("/clips") || path.includes("/clip-catalog")) ? "Research project or clip was not found."
        : "Research project or record was not found.");
    }
    if (update && response.status === 409) {
      throw new ResearchReadError(409, clipEdit ? "Research clip changed before the label edit was saved." :
        "Research quote changed before the edit was saved. Reload the quote and retry.");
    }
    if (!update && response.status === 409 && path.includes("/library-clips/")) {
      throw new ResearchReadError(409, "Research clip changed.");
    }
    if (response.status === 400 && path.includes("/clip-catalog?") && path.includes("includeLibraryClips=true")) {
      throw new ResearchReadError(400, "Research did not accept the Library clip catalog parameter.");
    }
    if (!response.ok) {
      throw new Error(clipEdit ? "Research could not confirm the label edit. Reload the clip to check its current version."
        : update ? "Research could not confirm the quote edit. Reload the quote to check its current version."
        : "Research could not complete this read-only request.", { cause: response.status });
    }
    return response;
  }

  async function requestJson(path: string, update?: LibraryUpdate, signal?: AbortSignal, maxBytes?: number): Promise<unknown> {
    const response = await send(path, "application/json", update, 10_000, signal);
    try {
      if (!signal) return await response.json() as unknown;
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Missing Research JSON.");
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const part = await abortable(reader.read(), signal);
          if (part.done) break;
          size += part.value.byteLength;
          if (maxBytes !== undefined && size > maxBytes) throw new Error("Research JSON exceeds its read limit.");
          chunks.push(part.value);
        }
        signal.throwIfAborted();
        return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as unknown;
      } finally {
        void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch {
      throw new Error("Research returned invalid JSON.");
    }
  }

  const get = (path: string, signal?: AbortSignal) => requestJson(path, undefined, signal);

  async function boundedPageBody(path: string, mime: string, max: number, signal?: AbortSignal): Promise<Buffer> {
    const timeout = AbortSignal.timeout(20_000);
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await send(path, mime, undefined, 20_000, stop);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing Research Page response.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      const length = response.headers.get("content-length");
      if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== mime ||
          (length !== null && (!/^\d+$/u.test(length) || Number(length) > max))) throw new Error();
      for (;;) {
        const part = await abortable(reader.read(), stop);
        if (part.done) break;
        size += part.value.byteLength;
        if (size > max) throw new Error();
        chunks.push(part.value);
      }
      stop.throwIfAborted();
      if (!size || (length !== null && size !== Number(length))) throw new Error();
      return Buffer.concat(chunks, size);
    } catch {
      throw new Error("Invalid or unavailable bounded Research Page response.");
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  function parsePageJson(bytes: Buffer): unknown {
    try { return JSON.parse(bytes.toString("utf8")) as unknown; }
    catch { throw new Error("Research returned invalid Page JSON."); }
  }
  async function exactPageRevision(key: ResearchPageKey, signal?: AbortSignal) {
    const bytes = await boundedPageBody(pageRevisionPath(key), "application/json", 4 * 1024 * 1024, signal);
    return exactResearchPage(parsePageJson(bytes), key);
  }
  async function exactPageRaster(key: ResearchPageKey, signal?: AbortSignal) {
    const revision = await exactPageRevision(key, signal);
    if (revision.capture.width > MAX_PAGE_PIXELS / revision.capture.height) throw new Error("Research Page raster exceeds pixel limit.");
    const bytes = await boundedPageBody(pageRevisionPath(key, true), "image/png", MAX_PAGE_RASTER_BYTES, signal);
    if ("sha256:" + createHash("sha256").update(bytes).digest("hex") !== revision.capture.rasterDigest) {
      throw new Error("Pinned Research Page raster changed.");
    }
    // The public-page-capture adapter performs strict PNG decoding before use.
    return { revision, bytes };
  }
  /** Explicit versioned read: legacy clients never request these routes. A
   * missing/denied representation is not permission to read a newer Page. */
  async function exactPagePdf(expected: ResearchPdfPagePinV1, signal?: AbortSignal) {
    const pin = readResearchPdfPagePin(expected);
    const [path, query] = pageRevisionPath(pin.source).split("?");
    const scope = `${query}&manifestDigest=${encodeURIComponent(pin.manifestDigest)}`;
    const { revision, bytes } = await exactPageRaster(pin.source, signal);
    const manifest = verifyResearchPdfPageManifest(parsePageJson(await boundedPageBody(
      `${path}/pdf-representation?${scope}`, "application/json", 64 * 1024, signal)), pin);
    // The opaque artifact ID comes from an independently pinned manifest; do
    // not follow object URLs, redirects, or an ID from an unverified envelope.
    const pdfBytes = await boundedPageBody(`${path}/pdf-representation/artifacts/${pin.pdfArtifactId}?${scope}`,
      "application/pdf", PDF_PAGE_MAX_BYTES, signal);
    verifyResearchPdfPageBytes(manifest, pin, bytes, pdfBytes);
    return { revision, bytes, manifest, pdfBytes };
  }
  /** One saved page at its pinned version. A missing, denied or different page
   * is refused; no newer save is ever read in its place. */
  async function exactSavedPage(pin: SavedPagePinV1, signal?: AbortSignal) {
    return verifySavedPage(parsePageJson(await boundedPageBody(savedPagePath(pin), "application/json",
      SAVED_PAGE_LIMITS.detailsBytes, signal)), pin);
  }
  async function exactSavedPageWords(pin: SavedPagePinV1, signal?: AbortSignal) {
    const page = await exactSavedPage(pin, signal);
    const bytes = await boundedPageBody(savedPagePath(pin, "/words"), "application/json", page.words.byteCount, signal);
    return { page, text: verifySavedPageWords(bytes, page), bytes };
  }
  async function exactSavedPageStrip(pin: SavedPagePinV1, index: number, signal?: AbortSignal) {
    const page = await exactSavedPage(pin, signal);
    const strip = page.strips[index];
    if (!strip) throw new ResearchReadError(422, "The saved page has no such strip.");
    const bytes = await boundedPageBody(savedPagePath(pin, `/strips/${index}`), strip.mimeType, strip.byteCount, signal);
    verifySavedPageStrip(bytes, page, index);
    return { page, strip, bytes };
  }
  async function latestPage(projectId: string, sourceId: string, signal?: AbortSignal) {
    if (!UUID.test(projectId) || !UUID.test(sourceId)) throw new Error("Invalid Research Page source.");
    const bytes = await boundedPageBody(`/api/projects/${projectId}/sources/${sourceId}/page`, "application/json", 4 * 1024 * 1024, signal);
    return latestResearchPage(parsePageJson(bytes), projectId, sourceId);
  }

  const manifest = async (projectId: string, itemId: string) =>
    readKeptStillManifest(await get(`${libraryPath(projectId, "stills", itemId)}/assets`));

  async function keptStill(projectId: string, itemId: string, version: number) {
    const item = readStillItem(await get(libraryPath(projectId, "items", itemId)), projectId, itemId);
    if (item.itemVersion !== version) throw new ResearchReadError(409, "The saved still has changed.");
    try {
      return { item, kept: await manifest(projectId, itemId) };
    } catch (error) {
      if (error instanceof UnsupportedKeptStillError) throw new ResearchReadError(422, error.message);
      throw error;
    }
  }

  async function audioAsset<T extends MusicSelection>(selection: T, fullManifest: boolean) {
    const { researchProjectId, sourceId } = selection;
    const path = libraryPath(researchProjectId, "audio", sourceId);
    const [sourceRecord, asset] = fullManifest
      ? [await get(libraryPath(researchProjectId, "sources", sourceId)), await get(path)]
      : await Promise.all([get(libraryPath(researchProjectId, "sources", sourceId)), get(path)]);
    readResearchLibrarySource(sourceRecord, researchProjectId, sourceId);
    if (!record(sourceRecord) || sourceRecord.kind !== "audio" ||
        typeof sourceRecord.version !== "number" || !Number.isSafeInteger(sourceRecord.version) || sourceRecord.version < 1) {
      throw new ResearchReadError(422, "Research Music has no valid audio source.");
    }
    const manifest = fullManifest ? readAudioAsset(asset, selection) : readMusicAsset(asset, selection);
    if (manifest.status !== "candidate") return manifest;
    return { ...manifest, selection: { ...selection, sourceVersion: sourceRecord.version, playbackHash: manifest.playbackHash } };
  }

  async function audioPlayback(projectId: string, sourceId: string, mimeType: string, playbackHash: string) {
    const response = await send(libraryPath(projectId, "audio", sourceId) + "/playback", mimeType, undefined, 60_000);
    const reader = response.body?.getReader();
    if (!reader) throw new ResearchReadError(422, "Missing kept Research audio.");
    const chunks: Uint8Array[] = [];
    const hash = createHash("sha256");
    let byteCount = 0;
    try {
      if (response.status !== 200 || response.headers.get("content-type") !== mimeType ||
          Number(response.headers.get("content-length")) > MAX_RESEARCH_AUDIO_BYTES) {
        throw new ResearchReadError(422, "Invalid kept Research audio headers.");
      }
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        byteCount += value.length;
        if (byteCount > MAX_RESEARCH_AUDIO_BYTES) throw new ResearchReadError(422, "Kept Research audio exceeds its size limit.");
        hash.update(value);
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    if (byteCount === 0 || "sha256:" + hash.digest("hex") !== playbackHash) {
      throw new ResearchReadError(422, "Kept Research audio did not match its verified hash.");
    }
    return Buffer.concat(chunks, byteCount);
  }

  async function verifiedAudioChoice(selection: AudioSelection, verifyUnassignedPlayback = false): Promise<ResearchAudioChoice> {
    const asset = await audioAsset(selection, true);
    if (asset.status !== "candidate") return { status: asset.status, selection };
    if (selection.role === undefined && !verifyUnassignedPlayback) {
      return { status: "unassigned", selection: { ...selection, sourceVersion: asset.selection.sourceVersion } };
    }
    await audioPlayback(selection.researchProjectId, selection.sourceId, asset.mimeType, asset.playbackHash);
    const current = readAudioSelection(await get(libraryPath(selection.researchProjectId, "items", selection.itemId)),
      selection.researchProjectId, selection.itemId);
    if (!isDeepStrictEqual(current, selection) ||
        !isDeepStrictEqual(await audioAsset(selection, true), asset)) {
      throw new ResearchReadError(409, "The saved Audio selection changed.");
    }
    return selection.role === undefined ? { status: "unassigned", selection: asset.selection } :
      { status: "candidate", selection: { ...asset.selection, role: selection.role } };
  }

  function validatedCandidate(input: unknown): ResearchCatalogCandidate {
    try {
      // Snapshot validation is shape-based; an explicit incompatible discriminator
      // must never masquerade as a transcript candidate, including on detail reads.
      if (!record(input) || !record(input.selection) ||
          (input.selection.selectionType !== undefined && input.selection.selectionType !== "transcript_range")) {
        throw new Error("Invalid transcript selection");
      }
      snapshotResearchCandidateV2(input as unknown as ResearchLoggedCandidateInputV2);
      const { importProvenance: rawProvenance, ...candidate } = input;
      const clip = candidate as unknown as ResearchLoggedCandidateInputV2;
      const importProvenance = readResearchImportProvenance(rawProvenance, clip.projectId, clip.id);
      return { ...clip, ...(importProvenance === undefined ? {} : { importProvenance }) };
    } catch {
      // Never forward upstream data or validation errors to CLI stderr.
      throw new Error("Research returned an invalid logged clip.");
    }
  }

  // Preserve the #1832 classifier for both complete catalog projections.
  function classifyClipCandidate(item: unknown, projectId: string, includePlain = false): CatalogEntry {
    if (includePlain && record(item) && item.form === "library_item") return readLibraryClip(item, projectId);
    if (record(item) && record(item.selection) && item.selection.selectionType === "player_time_range") {
      if (!validId(item.id) || !validId(item.projectId) ||
          item.projectId.toLowerCase() !== projectId.toLowerCase() || !positiveInt(item.version) ||
          !validPlayerEnvelope(item) || !validPlayerSelection(item.selection)) {
        throw new Error("Research returned an invalid player-marked clip.");
      }
      if (!includePlain) return { kind: "unsupported", clipId: item.id, clipVersion: item.version };
      const { youtubeVideoId, canonicalUrl, title } = item.video;
      return { kind: "plain", hidden: false, clip: {
        form: "player_range", transcriptEvidence: "none", researchProjectId: item.projectId,
        clipId: item.id, clipVersion: item.version, sourceId: item.catalogVideoId,
        source: { youtubeVideoId, url: canonicalUrl, title },
        startMs: item.selection.sourceStartMs, endMs: item.selection.sourceEndMs,
      } };
    }
    const clip = validatedCandidate(item);
    if (clip.projectId.toLowerCase() !== projectId.toLowerCase()) {
      throw new Error("Research returned a clip from another project.");
    }
    return { kind: "transcript", candidate: clip };
  }

  async function readPlainClip(projectId: string, clipId: string, version: number,
    form: ResearchPlainClipSnapshotV2["form"], signal?: AbortSignal, options?: { allowHidden?: boolean }) {
    if (!validId(projectId) || !validId(clipId) || !positiveInt(version)) {
      throw new Error("Invalid Research clip identity.");
    }
    const path = form === "library_item"
      ? `/api/authoring/projects/${projectId}/library-clips/${clipId}?version=${version}`
      : `/api/projects/${projectId}/clips/${clipId}`;
    const entry = classifyClipCandidate(await get(path, signal), projectId, true);
    if (entry.kind !== "plain" || entry.clip.form !== form ||
        entry.clip.clipId.toLowerCase() !== clipId.toLowerCase() || entry.clip.clipVersion !== version) {
      throw new ResearchReadError(409, "Research clip changed.");
    }
    if (entry.hidden && !options?.allowHidden) throw new ResearchReadError(404, "Research clip is hidden.");
    return entry.clip;
  }

  async function localClipPreview(projectId: string, sourceId: string, signal?: AbortSignal) {
    if (!validId(projectId) || !validId(sourceId)) throw new Error("Invalid Research source identity.");
    const deadline = AbortSignal.timeout(10_000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const response = await send(`/api/projects/${projectId}/local-files/${sourceId}/preview`, "video/mp4", undefined, 10_000, stop);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing Research clip preview.");
    try {
      const limit = 1024 * 1024; // Research's local video preview limit.
      if (response.headers.get("content-type") !== "video/mp4" || Number(response.headers.get("content-length")) > limit) {
        throw new Error("Invalid Research clip preview.");
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const part = await abortable(reader.read(), stop);
        if (part.done) break;
        size += part.value.byteLength;
        if (size > limit) throw new Error("Research clip preview exceeds its size limit.");
        chunks.push(part.value);
      }
      if (!size) throw new Error("Missing Research clip preview.");
      return Buffer.concat(chunks, size);
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  async function readClipCandidates(projectId: string, signal?: AbortSignal, includePlain = false): Promise<CatalogEntry[]> {
    if (!UUID.test(projectId)) throw new Error("Research project ID must be a UUID.");
    const expected = projectId.toLowerCase();
    const limit = 50;
    const out: CatalogEntry[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | null = null;
    let basis: string | undefined;
    const deadline = AbortSignal.timeout(60_000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let includeLibrary = includePlain;
    for (let page = 0; page < 2000; page++) {
      stop.throwIfAborted();
      const params = new URLSearchParams({ limit: String(limit) });
      if (cursor !== null) params.set("cursor", cursor);
      if (includeLibrary) params.set("includeLibraryClips", "true");
      const pageStop = AbortSignal.any([stop, AbortSignal.timeout(10_000)]);
      const readPage = () => requestJson(`/api/authoring/projects/${expected}/clip-catalog?${params}`,
        undefined, pageStop, 32 * 1024 * 1024);
      const result = await readPage().catch(error => {
        if (!includeLibrary || cursor !== null || !(error instanceof ResearchReadError) || error.status !== 400) throw error;
        includeLibrary = false;
        params.delete("includeLibraryClips");
        return readPage();
      });
      pageStop.throwIfAborted();
      if (!record(result) || Object.keys(result).some(key => !["projectId", "clips", "nextCursor", "syncCursor"].includes(key)) ||
          !validId(result.projectId) || result.projectId.toLowerCase() !== expected ||
          !Array.isArray(result.clips) || result.clips.length > limit ||
          (cursor !== null && result.clips.length === 0) ||
          typeof result.syncCursor !== "string" || !/^(0|[1-9][0-9]*)$/u.test(result.syncCursor) ||
          (basis !== undefined && basis !== result.syncCursor) ||
          !(result.nextCursor === null ||
            (typeof result.nextCursor === "string" && /^[A-Za-z0-9_-]{10,1024}$/u.test(result.nextCursor) &&
              result.clips.length === limit && !cursors.has(result.nextCursor)))) {
        throw new Error("Research returned an invalid clip list.");
      }
      basis = result.syncCursor;
      for (const row of result.clips as unknown[]) {
        const entry = classifyClipCandidate(row, expected, includePlain);
        const id = (entry.kind === "transcript" ? entry.candidate.id :
          entry.kind === "plain" ? entry.clip.clipId : entry.clipId).toLowerCase();
        if (seen.has(id)) throw new Error("Research returned a duplicate clip identity.");
        seen.add(id);
        out.push(entry);
      }
      stop.throwIfAborted();
      // Exact sub-millisecond keyset ordering is enforced by Research; its
      // wire timestamps are rounded, so do not infer UUID tie order here.
      if (result.nextCursor === null) return out;
      cursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    throw new Error("Research clip catalog exceeded the read limit.");
  }

  async function item(projectId: string, itemId: string, kind: ResearchLibraryItemKind) {
    const path = libraryPath(projectId, "items", itemId);
    return readResearchLibraryItem(await get(path), projectId, itemId, kind);
  }

  // The video's current workspace, or the exact version a cut was made from; no
  // acquisition or guessed word timing. Bound the response before parsing JSON.
  async function readClipTranscript(pin: ResearchClipSnapshotV2, signal?: AbortSignal,
    transcriptVersionId?: string): Promise<unknown> {
    if (!UUID.test(pin.researchProjectId) || !UUID.test(pin.catalogVideoId)) return null;
    const timeout = AbortSignal.timeout(10_000);
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const read = (query: string) => send(
      `/api/projects/${pin.researchProjectId}/videos/${pin.catalogVideoId}/transcript?preferredLanguage=en${query}`,
      "application/json", undefined, 10_000, stop,
    );
    let response: Response;
    if (transcriptVersionId === undefined || !UUID.test(transcriptVersionId)) response = await read("");
    else {
      try { response = await read(`&transcriptVersionId=${transcriptVersionId}`); }
      catch (error) {
        // An older Research refuses the parameter, and a version can be gone. The current
        // transcript may still be the cut's own; the caller matches its version and track.
        const status = error instanceof ResearchReadError ? error.status : error instanceof Error ? error.cause : undefined;
        if (status !== 400 && status !== 404) throw error;
        response = await read("");
      }
    }
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        stop.throwIfAborted();
        const part = await abortable(reader.read(), stop);
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 4 * 1024 * 1024) {
          return null;
        }
        chunks.push(part.value);
      }
      stop.throwIfAborted();
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      return null;
    } finally {
      // cancel() settles outstanding reads; do not wait for a hostile underlying cancel hook.
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  async function matchedClipCues(pin: ResearchClipSnapshotV2): Promise<ResearchClipCue[] | null> {
    return matchingResearchClipCues(await readClipTranscript(pin), pin);
  }

  async function matchedCutTranscript(pin: ResearchClipSnapshotV2, clock: ResearchCutTranscriptClock, signal?: AbortSignal) {
    return matchingResearchCutTranscript(await readClipTranscript(pin, signal, clock.transcriptVersionId), pin, clock);
  }

  async function source(projectId: string, sourceId: string, signal?: AbortSignal) {
    return readResearchLibrarySource(
      await get(libraryPath(projectId, "sources", sourceId), signal), projectId, sourceId,
    );
  }

  async function quotePicture(projectId: string, quote: ResearchQuoteRecord, thumbnail = false, signal?: AbortSignal) {
    if (!validId(projectId) || projectId.toLowerCase() !== quote.researchProjectId ||
        !validId(quote.sourceId) || !validId(quote.itemId)) {
      throw new Error("Research picture owner does not match the quote.");
    }
    projectId = projectId.toLowerCase();
    const project = `/api/projects/${projectId}`;
    // Original pins remain optional. For thumbnails, remember failed reads so
    // exhaustion is distinguishable from a genuinely absent picture. A later
    // verified fallback can still succeed; permission failures always stop.
    // One deadline for discovery, fallback, body reads and revision recheck.
    const deadline = thumbnail ? AbortSignal.timeout(8_000) : undefined;
    const stop = deadline && signal ? AbortSignal.any([deadline, signal]) : deadline;
    const unavailable = () => new Error("Research quote picture is unavailable.");
    let thumbnailFailed = false;
    async function optional<T>(read: () => T | Promise<T>, allowMissing = false): Promise<T | null> {
      try {
        if (stop?.aborted) throw unavailable();
        const result = await read();
        if (stop?.aborted) throw unavailable();
        return result;
      } catch (error) {
        if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
        if (stop?.aborted) throw unavailable();
        if (thumbnail && !(allowMissing && error instanceof ResearchReadError && error.status === 404)) {
          thumbnailFailed = true;
        }
        return null;
      }
    }

    async function top(): Promise<ResearchQuotePictureV2 | null> {
      const path = `${project}/sources/${quote.sourceId}/extension-captures`;
      for (let offset = 0; offset <= MAX_LIBRARY_OFFSET; offset += EXTENSION_CAPTURE_PAGE_SIZE) {
        const result = await optional(async () => ({ page: await get(`${path}?offset=${offset}`, stop) }), true);
        if (result === null) return null;
        const { page } = result;
        if (!thumbnail && page === null) return null;
        if (!Array.isArray(page) || page.length > EXTENSION_CAPTURE_PAGE_SIZE) {
          throw new Error("Invalid Research article picture list.");
        }
        for (const receipt of page as unknown[]) {
          if (!record(receipt) || receipt.sourceId !== quote.sourceId || !validId(receipt.captureId) ||
              !Array.isArray(receipt.assets)) throw new Error("Research article picture has a different source.");
          const asset = (receipt.assets as unknown[]).find((candidate): candidate is Record<string, unknown> =>
            record(candidate) && candidate.role === "top");
          if (!asset) continue;
          if (!validId(asset.revisionId) || asset.mimeType !== "image/png" ||
              !record(asset.provenance) || asset.provenance.kind !== "user_supplied" ||
              asset.provenance.source !== "browser_extension") throw new Error("Invalid Research article picture revision.");
          const original = await optional(() => readKeptOriginalAsset(asset));
          if (original) return { researchProjectId: projectId, ownerKind: "web_capture",
            ownerId: receipt.captureId.toLowerCase(), revisionId: asset.revisionId.toLowerCase(), original };
        }
        if (page.length < EXTENSION_CAPTURE_PAGE_SIZE) return null;
      }
      return null;
    }

    async function reference(ownerKind: "source" | "quote", ownerId: string) {
      const path = `${project}/library-reference-pictures/${ownerKind}/${ownerId}`;
      // Only discovery can establish absence. A missing advertised asset or
      // failed post-read verification is an unsuccessful thumbnail retrieval.
      const result = await optional(async () => ({ manifest: await get(path, stop) }), true);
      if (!result) return null;
      const { manifest } = result;
      return optional(async () => {
        if (!record(manifest) || !validId(manifest.revisionId) || !record(manifest.assets)) {
          throw new Error("Invalid Research attached picture revision.");
        }
        const picture: ResearchQuotePictureV2 = { researchProjectId: projectId, ownerKind, ownerId,
          revisionId: manifest.revisionId.toLowerCase(), original: readKeptOriginalAsset(manifest.assets.original) };
        const asset = thumbnail ? readKeptOriginalAsset(manifest.assets.thumbnail) : picture.original;
        const bytes = await readKeptImage(
          await send(`${path}/${thumbnail ? "thumbnail" : "original"}`, asset.mimeType, undefined, 10_000, stop), asset, stop,
        );
        const after = await get(path, stop);
        if (!record(after) || after.revisionId !== manifest.revisionId || !record(after.assets) ||
            JSON.stringify(readKeptOriginalAsset(after.assets.original)) !== JSON.stringify(picture.original) ||
            (thumbnail && JSON.stringify(readKeptOriginalAsset(after.assets.thumbnail)) !== JSON.stringify(asset))) {
          throw new Error("The attached picture changed while its kept bytes were read.");
        }
        return { picture, bytes, mimeType: asset.mimeType };
      });
    }

    if (quote.sourceKind === "web_page") {
      const picture = await optional(top);
      if (picture) {
        const { ownerId, revisionId, original } = picture;
        const retained = await optional(async () => ({ picture, mimeType: original.mimeType,
          bytes: await readKeptImage(
            await send(`${project}/extension-captures/${ownerId}/assets/top?revisionId=${revisionId}`, original.mimeType, undefined, 10_000, stop),
            original, stop,
          ) }));
        if (retained) return retained;
      }
    }
    const attached = await reference("quote", quote.itemId) ?? await reference("source", quote.sourceId);
    if (!attached && thumbnailFailed) throw new Error("Research quote picture is unavailable.");
    return attached;
  }

  async function readQuotePassage(projectId: string, quote: ResearchQuoteRecord) {
    if (!validId(projectId) || projectId !== quote.researchProjectId || !validId(quote.sourceId) || !validId(quote.itemId)) {
      throw new Error("Research passage owner does not match the quote.");
    }
    const project = `/api/projects/${projectId}`;
    const stop = AbortSignal.timeout(10_000);
    const response = await send(`${project}/sources/${quote.sourceId}/extension-captures?role=top`,
      "application/json", undefined, 10_000, stop, quote.itemId);
    const manifest: unknown = await abortable(response.json(), stop);
    // RS#1225 adds the quote-specific manifest. The older receipt array cannot
    // identify the selected quote's passage.
    const asset = record(manifest) ? manifest.passagePicture : null;
    if (!record(asset) || asset.state !== "available" ||
        typeof asset.path !== "string" || !asset.path.startsWith(project + "/")) return null;
    const original = readKeptOriginalAsset(asset);
    const path = new URL(asset.path, origin);
    const relative = path.pathname.slice(project.length);
    const extension = /^\/extension-captures\/([0-9a-f-]+)\/assets\/passage$/u.exec(relative);
    const strip = /^\/saved-pages\/([0-9a-f-]+)\/strips\/(?:0|[1-9][0-9]*)$/u.exec(relative);
    const pdf = new RegExp(`^/pdfs/${quote.sourceId}/pages/[1-9][0-9]*/picture$`, "u").test(relative);
    if (original.mimeType !== "image/png" && !(strip && original.mimeType === "image/jpeg")) return null;
    const query = extension && validId(extension[1]) && validId(asset.revisionId)
      ? new URLSearchParams({ revisionId: asset.revisionId })
      : !extension && (validId(strip?.[1]) || pdf)
        ? new URLSearchParams({ quoteId: quote.itemId, versionId: original.versionId, sha256: original.sha256 })
        : null;
    if (!query || asset.path !== `${project}${relative}?${query}`) return null;
    if (!Array.isArray(asset.pixelRectangles) || asset.pixelRectangles.length === 0 ||
        asset.pixelRectangles.length > 200) return null;
    const rectangles: ResearchQuotePassageV2["rectangles"][number][] = [];
    for (const box of asset.pixelRectangles as unknown[]) {
      if (!record(box) || !nonnegativeMs(box.x) || !nonnegativeMs(box.y) || !positiveInt(box.width) ||
          !positiveInt(box.height) || box.x + box.width > original.width || box.y + box.height > original.height) return null;
      rectangles.push({ x: box.x, y: box.y, width: box.width, height: box.height });
    }
    // The kept-picture store requires a UUID. Strip and PDF pins have a version
    // and checksum but no revision UUID, so give that exact image a stable key.
    const key = createHash("sha256").update(asset.path).digest("hex");
    const revisionId = extension && validId(asset.revisionId) ? asset.revisionId.toLowerCase()
      : `${key.slice(0, 8)}-${key.slice(8, 12)}-${key.slice(12, 16)}-${key.slice(16, 20)}-${key.slice(20, 32)}`;
    const picture: ResearchQuotePictureV2 = { researchProjectId: projectId, ownerKind: "quote", ownerId: quote.itemId, revisionId, original };
    const [first, ...remaining] = rectangles;
    if (!first) return null;
    const bytes = await readKeptImage(await send(asset.path, original.mimeType, undefined, 10_000, stop), original, stop);
    const passage: ResearchQuotePassageV2 = { picture, rectangles: [first, ...remaining] };
    return { passage, bytes };
  }

  return {
    readQuotePassage,
    exactPageRevision, exactPageRaster, exactPagePdf, latestPage,
    exactSavedPage, exactSavedPageWords, exactSavedPageStrip,
    item,
    matchedClipCues,
    matchedCutTranscript,
    source,
    readQuotePicture: quotePicture,

    async myRoleChangedBy(projectId: string, membershipVersion: number): Promise<unknown> {
      if (!UUID.test(projectId) || !Number.isInteger(membershipVersion) || membershipVersion < 1 ||
          membershipVersion > 2_147_483_647) throw new Error("Invalid Research membership.");
      const result = await requestJson(
        `/api/authoring/projects/${projectId}/my-role-changed-by?membershipVersion=${membershipVersion}`,
        undefined, AbortSignal.timeout(3_000), 4096);
      return object(result) ? result.roleChangedBy : undefined;
    },

    async quotes(projectId: string, offset: number): Promise<{ quotes: ResearchQuoteRecord[]; nextOffset: number | null }> {
      if (!UUID.test(projectId) || !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_LIBRARY_OFFSET) {
        throw new Error("Invalid Research quote page.");
      }
      const params = new URLSearchParams({ kind: "quote", limit: String(QUOTE_PAGE_SIZE + 1), offset: String(offset) });
      const page = await get(`/api/projects/${projectId}/items?${params}`);
      if (!Array.isArray(page) || page.length > QUOTE_PAGE_SIZE + 1) throw new Error("Invalid Research quote page.");
      const choices = page.slice(0, QUOTE_PAGE_SIZE).map((value: unknown) => readResearchQuote(value, projectId));
      const sources = new Map([...new Set(choices.map(({ sourceId }) => sourceId))]
        .map((sourceId) => [sourceId, source(projectId, sourceId)]));
      const quotes = await Promise.all(choices.map(async (choice) =>
        describeResearchQuote(choice, await sources.get(choice.sourceId)!)));
      const more = offset + QUOTE_PAGE_SIZE;
      return { quotes, nextOffset: page.length > QUOTE_PAGE_SIZE && more <= MAX_LIBRARY_OFFSET ? more : null };
    },

    async quote(projectId: string, quoteId: string, signal?: AbortSignal): Promise<ResearchQuoteRecord> {
      const quote = readResearchQuote(await get(libraryPath(projectId, "items", quoteId), signal), projectId, quoteId);
      return describeResearchQuote(quote, await source(projectId, quote.sourceId, signal));
    },

    /** Only an exact item GET's 404 is evidence of removal. A missing
     * source record (or any other failed read) is not a removed quote. */
    async quoteForReview(projectId: string, quoteId: string, signal?: AbortSignal): Promise<ResearchQuoteRecord | null> {
      let raw: unknown;
      try { raw = await get(libraryPath(projectId, "items", quoteId), signal); }
      catch (error) {
        if (error instanceof ResearchReadError && error.status === 404) return null;
        throw error;
      }
      const quote = readResearchQuote(raw, projectId, quoteId);
      return describeResearchQuote(quote, await source(projectId, quote.sourceId, signal));
    },

    async setQuoteDisplayText(this: void, projectId: string, quoteId: string, expectedVersion: number, latestDisplayText: string) {
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
          typeof latestDisplayText !== "string" || latestDisplayText.length > 20_000 ||
          /[\0\p{Surrogate}]/u.test(latestDisplayText)) {
        throw new Error("Research display text is invalid or too long.");
      }
      const response = await requestJson(libraryPath(projectId, "items", quoteId), { expectedVersion, latestDisplayText });
      const saved = readResearchLibraryItem(response, projectId, quoteId, "quote");
      if (saved.version <= expectedVersion || saved.content.latestDisplayText !== latestDisplayText) {
        throw new Error("Research could not confirm the quote display edit.");
      }
    },

    async setQuoteCitation(projectId: string, quoteId: string, text: string | undefined) {
      if (text !== undefined && (text.length > 20_000 || /[\0\p{Surrogate}]/u.test(text))) {
        throw new Error("Research citation text is invalid or too long.");
      }
      const quote = await item(projectId, quoteId, "quote");
      if (text === quote.content.citationOverride) return;
      const content = { ...quote.content };
      delete content.latestDisplayText;
      if (text === undefined) delete content.citationOverride;
      else content.citationOverride = text;
      const result = await requestJson(libraryPath(projectId, "items", quoteId), {
        expectedVersion: quote.version, content,
      });
      const saved = readResearchLibraryItem(result, projectId, quoteId, "quote");
      if (saved.sourceId !== quote.sourceId || saved.content.citationOverride !== text) {
        throw new Error("Research could not confirm the quote edit. Reload the quote to check its current citation.");
      }
    },

    async projects(signal?: AbortSignal): Promise<ResearchProject[]> {
      const result = await get("/api/projects", signal);
      if (!Array.isArray(result) || !result.every((project: unknown) =>
        project !== null && typeof project === "object" && !Array.isArray(project) &&
        UUID.test(String((project as ResearchProject).id)) &&
        typeof (project as ResearchProject).name === "string" &&
        (project as ResearchProject).name.trim().length > 0)) {
        throw new Error("Research returned an invalid project list.");
      }
      return result as ResearchProject[];
    },

    async members(projectId: string): Promise<ResearchMemberName[]> {
      if (!validId(projectId)) throw new Error("Research project ID must be a UUID.");
      // Enrichment is optional: do not delay an already-authorized catalog on a slow roster.
      const deadline = AbortSignal.timeout(1_000);
      const response = await send(`/api/projects/${projectId.toLowerCase()}/members`,
        "application/json", undefined, 1_000, deadline);
      let body: unknown;
      try {
        body = await abortable(response.json(), deadline);
      } catch {
        throw new Error("Research returned invalid or unavailable member JSON.");
      }
      return readResearchMemberNames(body, projectId);
    },

    async clips(projectId: string, signal?: AbortSignal): Promise<ResearchCatalogCandidate[]> {
      const entries = await readClipCandidates(projectId, signal);
      return entries.flatMap(entry => entry.kind === "transcript" ? [entry.candidate] : []);
    },

    /** Preserve explicit unsupported identities for read-only overlap counts. */
    async countCandidates(projectId: string, signal?: AbortSignal): Promise<ResearchCountCandidate[]> {
      return (await readClipCandidates(projectId, signal)).filter(entry => entry.kind !== "plain");
    },

    async placementCatalog(projectId: string, signal?: AbortSignal) {
      const entries = await readClipCandidates(projectId, signal, true);
      return {
        clips: entries.flatMap(entry => entry.kind === "transcript" ? [entry.candidate] : []),
        plainClips: entries.flatMap(entry => entry.kind === "plain" && !entry.hidden ? [entry.clip] : []),
      };
    },

    plainClip: readPlainClip,
    localClipPreview,

    async clip(projectId: string, clipId: string): Promise<ResearchCatalogCandidate> {
      if (!UUID.test(projectId) || !UUID.test(clipId)) {
        throw new Error("Research project and clip IDs must be UUIDs.");
      }
      const clip = validatedCandidate(await get(`/api/projects/${projectId}/clips/${clipId}`));
      if (clip.projectId.toLowerCase() !== projectId.toLowerCase() ||
          clip.id.toLowerCase() !== clipId.toLowerCase()) {
        throw new Error("Research returned a different clip identity.");
      }
      return clip;
    },

    /** A narrow edit under this client's credential; never retry a lost PATCH. */
    async setClipLabel(projectId: string, clipId: string, expectedVersion: number,
      action: ResearchLabelAction, label: string, beforeWrite?: () => Promise<void>): Promise<ResearchLabelReceipt> {
      if (!UUID.test(projectId) || !UUID.test(clipId) || !Number.isSafeInteger(expectedVersion) ||
          expectedVersion < 1 || expectedVersion >= Number.MAX_SAFE_INTEGER ||
          (action !== "add" && action !== "remove") || !validResearchLabel(label)) {
        throw new ResearchReadError(400, "Invalid Research label edit.");
      }
      const path = `/api/projects/${projectId}/clips/${clipId}`;
      const read = (value: unknown) => {
        const candidate = validatedCandidate(value);
        if (candidate.projectId.toLowerCase() !== projectId.toLowerCase() ||
            candidate.id.toLowerCase() !== clipId.toLowerCase()) {
          throw new ResearchReadError(409, "Research returned a different clip identity.");
        }
        return candidate;
      };
      const current = read(await get(path));
      if (current.version !== expectedVersion) throw new ResearchReadError(409, "Research clip changed.");
      const { notes, tags } = canonicalClipMetadata(current);
      const normalized = labelKey(label);
      const prior = tags.find(tag => labelKey(tag) === normalized);
      if (action === "add" ? prior !== undefined || tags.length === 50 : prior !== label) {
        throw new ResearchReadError(409, "Research label changed or limit reached.");
      }
      const retained = tags.filter(tag => labelKey(tag) !== normalized);
      const desired = action === "add" ? [...tags, label] : retained;
      // Past the write, a surprise means unconfirmed, never "nothing changed".
      const confirm = (saved: ResearchLoggedCandidateInputV2) => {
        const metadata = canonicalClipMetadata(saved);
        const added = metadata.tags.find(tag => labelKey(tag) === normalized);
        if (saved.version !== expectedVersion + 1 || metadata.notes !== notes ||
            metadata.tags.length !== desired.length ||
            retained.some(tag => !metadata.tags.includes(tag)) ||
            (action === "add" ? added === undefined || !validResearchLabel(added) : added !== undefined)) {
          throw new Error("Research could not confirm the exact label edit.");
        }
        return { version: saved.version, label: action === "add" ? added! : label };
      };
      await beforeWrite?.();
      const receipt = confirm(read(await requestJson(path, { expectedVersion, notes, tags: desired })));
      const checked = confirm(read(await get(path)));
      if (checked.label !== receipt.label) throw new Error("Research could not confirm the exact label edit.");
      return checked;
    },

    async audioSelection(projectId: string, itemId: string, expectedVersion?: number,
      { verifyUnassignedPlayback = false } = {}): Promise<ResearchAudioChoice> {
      const raw = await get(libraryPath(projectId, "items", itemId));
      const selection = readAudioSelection(raw, projectId, itemId);
      if (!selection || expectedVersion !== undefined && selection.itemVersion !== expectedVersion) {
        throw new ResearchReadError(409, "The saved Audio selection changed.");
      }
      const importProvenance = record(raw) ? readResearchImportProvenance(raw.importProvenance, projectId, itemId) : undefined;
      return { ...await verifiedAudioChoice(selection, verifyUnassignedPlayback),
        ...(importProvenance === undefined ? {} : { importProvenance }) };
    },

    // Host-only preparation read. The occurrence role is chosen separately;
    // the immutable WAV identity retains the shipped Music pin projection.
    async audioPreparationSelection(projectId: string, itemId: string, expectedVersion: number) {
      const selection = readAudioSelection(await get(libraryPath(projectId, "items", itemId)), projectId, itemId);
      if (!selection || selection.itemVersion !== expectedVersion) {
        throw new ResearchReadError(409, "The saved Audio selection changed.");
      }
      const asset = await audioAsset(selection, true);
      if (asset.status !== "candidate") {
        throw new ResearchReadError(422, "The saved Audio selection has no verified kept original.");
      }
      const { researchProjectId, sourceId, itemVersion, title, startMs, endMs, sourceVersion, playbackHash } = asset.selection;
      return { role: selection.role, mimeType: asset.mimeType, selection: {
        researchProjectId, sourceId, itemId: selection.itemId, itemVersion, title, startMs, endMs, sourceVersion, playbackHash,
      } };
    },

    async audioSelections(projectId: string, offset: number): Promise<{ audio: ResearchAudioChoice[]; nextOffset: number | null }> {
      if (!UUID.test(projectId) || !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_LIBRARY_OFFSET) {
        throw new Error("Invalid Research Audio page.");
      }
      const items = await get("/api/projects/" + projectId + "/items?kind=audio&limit=" + (MUSIC_PAGE_SIZE + 1) + "&offset=" + offset);
      if (!Array.isArray(items) || items.length > MUSIC_PAGE_SIZE + 1) throw new Error("Invalid Research Audio page.");
      const audio: ResearchAudioChoice[] = [];
      // Sequential verification bounds retained playback bytes to one selection.
      for (const entry of items.slice(0, MUSIC_PAGE_SIZE)) {
        if (!record(entry) || !validId(entry.id)) continue;
        let selection: AudioSelection | null;
        try {
          selection = readAudioSelection(entry, projectId, entry.id);
        } catch {
          continue;
        }
        if (!selection) continue;
        const importProvenance = readResearchImportProvenance(entry.importProvenance, projectId, entry.id);
        const display = importProvenance === undefined ? {} : { importProvenance };
        try {
          audio.push({ ...await verifiedAudioChoice(selection), ...display });
        } catch (error) {
          if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
          audio.push({ status: "unavailable", selection, ...display });
        }
      }
      const more = offset + MUSIC_PAGE_SIZE;
      return { audio, nextOffset: items.length > MUSIC_PAGE_SIZE && more <= MAX_LIBRARY_OFFSET ? more : null };
    },

    async musicSelections(projectId: string, offset: number): Promise<{ music: ResearchMusicChoice[]; nextOffset: number | null }> {
      if (!UUID.test(projectId) || !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_LIBRARY_OFFSET) {
        throw new Error("Invalid Research Music page.");
      }
      const items = await get("/api/projects/" + projectId + "/items?kind=audio&limit=" + (MUSIC_PAGE_SIZE + 1) + "&offset=" + offset);
      if (!Array.isArray(items) || items.length > MUSIC_PAGE_SIZE + 1) throw new Error("Invalid Research Music page.");
      const music = await Promise.all(items.slice(0, MUSIC_PAGE_SIZE).map(async (entry): Promise<ResearchMusicChoice | null> => {
        if (!record(entry) || !validId(entry.id)) return null;
        let selection: MusicSelection | null;
        try {
          selection = readMusicSelection(entry, projectId, entry.id);
        } catch {
          return null;
        }
        if (!selection) return null;
        try {
          const asset = await audioAsset(selection, false);
          return asset.status === "candidate" ? { status: "candidate", selection: asset.selection } :
            { status: asset.status, selection };
        } catch (error) {
          if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
          return { status: "unavailable", selection };
        }
      }));
      const more = offset + MUSIC_PAGE_SIZE;
      return { music: music.filter((choice) => choice !== null),
        nextOffset: items.length > MUSIC_PAGE_SIZE && more <= MAX_LIBRARY_OFFSET ? more : null };
    },

    async musicSelection(projectId: string, itemId: string) {
      const selection = readMusicSelection(await get(libraryPath(projectId, "items", itemId)), projectId, itemId);
      if (!selection) throw new ResearchReadError(409, "This is no longer a named Music selection.");
      const asset = await audioAsset(selection, false);
      if (asset.status !== "candidate") throw new ResearchReadError(422, asset.status === "relink_required" ?
        "Only a short preview was kept. Add this file to Research again." : "The saved Music selection has no kept original.");
      return asset;
    },

    musicPlayback: audioPlayback,

    async stills(projectId: string, offset: number): Promise<{ stills: ResearchStillChoice[]; nextOffset: number | null }> {
      if (!UUID.test(projectId) || !Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) {
        throw new Error("Invalid Research still page.");
      }
      const items = await get(`/api/projects/${projectId}/items?kind=still&limit=${STILL_PAGE_SIZE + 1}&offset=${offset}`);
      if (!Array.isArray(items) || items.length > STILL_PAGE_SIZE + 1) throw new Error("Invalid Research still page.");
      const sourceTitles = new Map<string, Promise<string | undefined>>();
      function sourceTitle(sourceId: string) {
        let pending = sourceTitles.get(sourceId);
        if (!pending) {
          pending = source(projectId, sourceId).then((record) => record.bibliography.title?.value).catch((error: unknown) => {
            if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
            return undefined;
          });
          sourceTitles.set(sourceId, pending);
        }
        return pending;
      }
      const choices = await Promise.all(items.slice(0, STILL_PAGE_SIZE).map(async (entry: unknown) => {
        let item: ReturnType<typeof readStillItem>;
        let choice: ResearchStillChoice;
        try {
          item = readStillItem(entry, projectId);
          choice = readStillChoice(entry, projectId);
        } catch {
          return null;
        }
        let rawManifest: unknown;
        try {
          rawManifest = await get(`${libraryPath(projectId, "stills", item.itemId)}/assets`);
        } catch (error) {
          if (error instanceof ResearchReadError && error.status === 404) return null;
          throw error;
        }
        try {
          readKeptStillManifest(rawManifest);
        } catch {
          return null;
        }
        const title = await sourceTitle(item.sourceId);
        return { ...choice, ...(title === undefined ? {} : { sourceTitle: title }) };
      }));
      const more = offset + STILL_PAGE_SIZE;
      return { stills: choices.filter((choice) => choice !== null),
        nextOffset: items.length > STILL_PAGE_SIZE && more <= 100_000 ? more : null };
    },

    async still(projectId: string, itemId: string, version: number) {
      const { item, kept } = await keptStill(projectId, itemId, version);
      return { ...item, original: kept.original, provenance: kept.provenance };
    },

    async stillThumbnail(projectId: string, itemId: string, version: number) {
      const { kept: { thumbnail } } = await keptStill(projectId, itemId, version);
      const response = await send(`${libraryPath(projectId, "stills", itemId)}/assets/thumbnail`, thumbnail.mimeType);
      return { bytes: await readKeptImage(response, thumbnail), mimeType: thumbnail.mimeType };
    },
  };
}

function libraryPath(projectId: string, kind: "items" | "sources" | "stills" | "audio", recordId: string): string {
  if (!UUID.test(projectId) || !UUID.test(recordId)) {
    throw new Error("Research project and record IDs must be UUIDs.");
  }
  return `/api/projects/${projectId}/${kind}/${recordId}`;
}


export interface ResearchClipCue {
  startMs: number;
  endMs: number;
  text: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The local-agent workspace identifies the active catalog video and track.
 * Return only the logged English clip's overlapping caption intervals.
 * Never interpret token starts/derived ends as exact word evidence. */
export function matchingResearchClipCues(value: unknown, pin: ResearchClipSnapshotV2): ResearchClipCue[] | null {
  if (!object(value) || value.schemaVersion !== 1 || value.catalogState !== "active_verified" ||
      value.projectId !== pin.researchProjectId || value.catalogVideoId !== pin.catalogVideoId ||
      value.youtubeVideoId !== pin.video.youtubeVideoId || !object(value.english)) return null;
  const { track, segments } = value.english;
  const selection = pin.loggedSelection;
  if (!object(track) || track.id !== selection.trackId || track.version !== selection.transcriptVersion ||
      track.videoId !== pin.video.youtubeVideoId || track.kind !== "english" ||
      typeof track.language !== "string" || !/^en(?:-|$)/i.test(track.language) ||
      (track.timingPrecision !== "cue" && track.timingPrecision !== "word") ||
      !Array.isArray(segments) || segments.length > 50_000) return null;
  const cues: ResearchClipCue[] = [];
  const ids = new Set<string>();
  for (const segment of segments as unknown[]) {
    if (!object(segment) || typeof segment.id !== "string" || !UUID.test(segment.id) ||
        ids.has(segment.id) || segment.trackId !== track.id ||
        !Number.isSafeInteger(segment.startMs) || !Number.isSafeInteger(segment.endMs) ||
        (segment.startMs as number) < 0 || (segment.endMs as number) <= (segment.startMs as number) ||
        typeof segment.text !== "string" || !segment.text.trim() || segment.text.length > 20_000) return null;
    ids.add(segment.id);
    const startMs = segment.startMs as number;
    const endMs = segment.endMs as number;
    if (startMs < selection.transcriptEndMs && endMs > selection.transcriptStartMs) {
      cues.push({ startMs, endMs, text: segment.text });
    }
  }
  if (!ids.has(selection.firstSegmentId) || !ids.has(selection.lastSegmentId) ||
      !cues.length || cues.length > 1000) return null;
  return cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/** Optional catalog metadata, outside the generated immutable clip snapshot. */
export type ResearchCatalogCandidate = ResearchLoggedCandidateInputV2 & { importProvenance?: ResearchImportProvenance };

/** One catalog clip as a usage count sees it: a transcript clip, or one this reader cannot count. */
export type ResearchCountCandidate =
  | { kind: "transcript"; candidate: ResearchCatalogCandidate }
  | { kind: "unsupported"; clipId: string; clipVersion: number };

type CatalogEntry = ResearchCountCandidate | ReturnType<typeof readLibraryClip>;

export interface ResearchCutTranscriptClock {
  schemaVersion: 1;
  mediaSha256: string;
  transcriptVersionId: string;
  trackId: string;
  trackVersion: number;
  trackContentSha256: string;
  alignmentFingerprint: string;
  alignmentAudioSha256: string;
  firstFrame: { numerator: number; denominator: number };
  frameDuration: { numerator: number; denominator: number };
  frameCount: number;
}

export interface ResearchTimedText {
  startFrame: number;
  endFrame: number;
  activeStartFrame?: number;
  text: string;
}

/** Exact acoustic timing, before frame quantization. End is not a presentation hold end. */
export interface ResearchAcousticWord {
  tokenId: string;
  segmentId: string;
  text: string;
  startMs: number;
  endMs: number;
}

export interface ResearchWordEvidence {
  transcriptVersionId: string;
  trackId: string;
  trackVersion: number;
  firstFrame: ResearchCutTranscriptClock["firstFrame"];
  frameDuration: ResearchCutTranscriptClock["frameDuration"];
  frameCount: number;
  words: ResearchAcousticWord[];
}

export type ResearchSourceTrackRole = "original" | "english_only" | "english_with_distinct_original";

export type ResearchCutTranscript =
  | { precision: "cue"; entries: ResearchTimedText[] }
  | { precision: "word"; entries: ResearchTimedText[]; wordEvidence: ResearchWordEvidence; sourceTrackRole: ResearchSourceTrackRole };

/** Use source milliseconds only after matching them to this exact verified cut. */
export function matchingResearchCutTranscript(
  value: unknown, pin: ResearchClipSnapshotV2, clock: ResearchCutTranscriptClock,
): ResearchCutTranscript | null {
  if (!object(value) || value.schemaVersion !== 1 || value.catalogState !== "active_verified" ||
      value.transcriptVersionId !== clock.transcriptVersionId || value.projectId !== pin.researchProjectId ||
      value.catalogVideoId !== pin.catalogVideoId || value.youtubeVideoId !== pin.video.youtubeVideoId) return null;
  const selection = pin.loggedSelection;
  if (clock.trackId !== selection.trackId || clock.trackVersion !== selection.transcriptVersion) return null;
  const transcript = [value.english, value.original].find(candidate =>
    object(candidate) && object(candidate.track) && candidate.track.id === selection.trackId);
  if (!object(transcript) || !object(transcript.track) ||
      !Array.isArray(transcript.segments) || transcript.segments.length > 50_000 ||
      !Array.isArray(transcript.tokens) || transcript.tokens.length > 100_000) return null;
  const track = transcript.track;
  const alignment = track.alignment;
  if (track.version !== selection.transcriptVersion || track.videoId !== pin.video.youtubeVideoId ||
      track.contentSha256 !== clock.trackContentSha256 ||
      !object(alignment) || alignment.fingerprint !== clock.alignmentFingerprint ||
      !object(alignment.audio) || alignment.audio.hash !== clock.alignmentAudioSha256 ||
      alignment.audio.sampleRate !== 16_000 || !Number.isSafeInteger(alignment.audio.durationSamples)) return null;

  const validTime = (time: ResearchCutTranscriptClock["firstFrame"]) =>
    Number.isSafeInteger(time.numerator) && time.numerator >= 0 &&
    Number.isSafeInteger(time.denominator) && time.denominator > 0;
  if (!validTime(clock.firstFrame) || !validTime(clock.frameDuration) ||
      clock.frameDuration.numerator <= 0 || !Number.isSafeInteger(clock.frameCount) || clock.frameCount < 2) return null;
  const firstN = BigInt(clock.firstFrame.numerator);
  const firstD = BigInt(clock.firstFrame.denominator);
  const frameN = BigInt(clock.frameDuration.numerator);
  const frameD = BigInt(clock.frameDuration.denominator);
  const lastD = firstD * frameD;
  const lastN = firstN * frameD + BigInt(clock.frameCount) * frameN * firstD;
  if (lastN * 16_000n > BigInt(alignment.audio.durationSamples as number) * lastD) return null;

  function validInterval(entry: Record<string, unknown>): entry is Record<string, unknown> &
    { startMs: number; endMs: number; text: string } {
    return Number.isSafeInteger(entry.startMs) && Number.isSafeInteger(entry.endMs) &&
      (entry.startMs as number) >= 0 && (entry.endMs as number) > (entry.startMs as number) &&
      typeof entry.text === "string" && !!entry.text.trim() && entry.text.length <= 20_000;
  }
  function interval(entry: { startMs: number; endMs: number; text: string }, acoustic = false): ResearchTimedText | undefined {
    const divisor = firstD * 1000n * frameN;
    const fromOrigin = (ms: number) => (BigInt(ms) * firstD - firstN * 1000n) * frameD;
    const start = fromOrigin(entry.startMs);
    const end = fromOrigin(entry.endMs);
    if (end <= 0n || start >= BigInt(clock.frameCount) * divisor) return;
    return {
      startFrame: start <= 0n ? 0 : Number(start / divisor),
      endFrame: Math.min(clock.frameCount, Number((end + divisor - 1n) / divisor)),
      ...(acoustic ? { activeStartFrame: start <= 0n ? 0 : Number((start + divisor - 1n) / divisor) } : {}),
      text: entry.text,
    };
  }
  const cues: ResearchTimedText[] = [];
  const relevantSegments = new Set<string>();
  const allSegments = new Set<string>();
  for (const segment of transcript.segments as unknown[]) {
    if (!object(segment) || typeof segment.id !== "string" || !segment.id.trim() || allSegments.has(segment.id) ||
        segment.trackId !== selection.trackId || !validInterval(segment)) return null;
    allSegments.add(segment.id);
    const timing = interval(segment);
    if (timing) {
      relevantSegments.add(segment.id);
      cues.push(timing);
    }
  }
  if (!allSegments.has(selection.firstSegmentId) || !allSegments.has(selection.lastSegmentId) ||
      cues.length === 0 || cues.length > 1000) return null;

  const words: ResearchTimedText[] = [];
  const acousticWords: ResearchAcousticWord[] = [];
  const withTokens = new Set<string>();
  const seenTokens = new Set<string>();
  let previousWordEndMs = 0;
  for (const token of transcript.tokens as unknown[]) {
    if (!object(token) || typeof token.segmentId !== "string" || typeof token.id !== "string" ||
        !token.id.trim() || seenTokens.has(token.id) || !allSegments.has(token.segmentId)) return null;
    seenTokens.add(token.id);
    if (!relevantSegments.has(token.segmentId)) continue;
    if (token.alignmentStatus !== "acoustic" || token.endTiming !== undefined ||
        !validInterval(token) || BigInt(token.endMs) * 16n > BigInt(alignment.audio.durationSamples as number)) {
      return { precision: "cue", entries: cues };
    }
    withTokens.add(token.segmentId);
    const timing = interval(token, true);
    if (timing) {
      if (token.startMs < previousWordEndMs) return { precision: "cue", entries: cues };
      words.push(timing);
      acousticWords.push({ tokenId: token.id, segmentId: token.segmentId,
        text: token.text, startMs: token.startMs, endMs: token.endMs });
      previousWordEndMs = token.endMs;
    }
  }
  if (withTokens.size !== relevantSegments.size || !words.length || words.length > 3000) {
    return { precision: "cue", entries: cues };
  }
  if ((selection.firstTokenId && !seenTokens.has(selection.firstTokenId)) ||
      (selection.lastTokenId && !seenTokens.has(selection.lastTokenId))) return null;
  const originalTrack = object(value.original) && object(value.original.track) ? value.original.track : null;
  const sourceTrackRole = originalTrack?.id === selection.trackId ? "original"
    : originalTrack ? "english_with_distinct_original" : "english_only";
  return { precision: "word", entries: words, sourceTrackRole, wordEvidence: {
    transcriptVersionId: clock.transcriptVersionId, trackId: clock.trackId, trackVersion: clock.trackVersion,
    firstFrame: { ...clock.firstFrame }, frameDuration: { ...clock.frameDuration }, frameCount: clock.frameCount,
    words: acousticWords,
  } };
}
