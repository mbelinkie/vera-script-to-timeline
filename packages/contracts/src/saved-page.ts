/** Research's saved web pages (#2141): a long page as a picture in strips, with
 * every visible word in its place. Research owns the format
 * (packages/contracts/src/saved-page.ts there, version 1). This is its reader.
 *
 * A point is one CSS pixel, measured from the page's top left. A picture pixel is
 * always `point * scale`. Never use picture width / window width for that: it
 * drifts by many pixels down a long page.
 *
 * Refusals never repeat the page's words or address. */
import { createHash } from "node:crypto";
import type { PageRect, PageSize } from "./pdf-page-representation.js";

export const SAVED_PAGE_LIMITS = Object.freeze({
  stripPixels: 25_000_000, stripSide: 16_384, strips: 40, pixels: 200_000_000,
  stripBytes: 20 * 1024 * 1024, pictureBytes: 24 * 1024 * 1024,
  words: 60_000, wordsBytes: 8 * 1024 * 1024, detailsBytes: 64 * 1024,
});
/** Research may round word positions to two decimals. */
const ROUNDING = 0.01;

/** One exact saved page. `digest` covers its sizes, scale, warnings, every strip
 * and all of its words, so nothing about the page can change under a pin. */
export type SavedPagePinV1 = Readonly<{
  researchProjectId: string; sourceId: string; savedPageId: string; digest: string;
}>;
export type SavedPageStrip = Readonly<{
  index: number; top: number; height: number; width: number;
  mimeType: "image/png" | "image/jpeg"; sha256: string; byteCount: number;
}>;
export type SavedPageWarning = Readonly<{ code: string; y?: number }>;
export type SavedPage = Readonly<{
  version: 1; id: string; projectId: string; sourceId: string; captureId: string; savedAt: string; sha256: string;
  viewportWidth: number; documentHeight: number; scale: number; raster: PageSize; captured: PageSize;
  strips: readonly SavedPageStrip[];
  words: Readonly<{ count: number; sha256: string; byteCount: number }>;
  warnings: readonly SavedPageWarning[];
}>;
export type SavedPageWord = PageRect & Readonly<{ text: string; before: string; paragraph: number; rtl: boolean }>;
/** Words are in reading order; a word's place in the list is its index. */
export type SavedPageText = Readonly<{
  version: 1; paragraphs: readonly Readonly<{ rtl: boolean }>[]; words: readonly SavedPageWord[];
}>;

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const hex = /^[0-9a-f]{64}$/u;
const warningCodes: readonly unknown[] = ["page_longer_than_capture", "page_covered", "pictures_loading",
  "join_mismatch", "stopped_early", "inner_scroll", "quote_below_capture"];
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** The page is not the exact one that was asked for, or its bytes changed. */
export class SavedPageMismatchError extends Error {
  constructor() { super("The saved page is invalid or is not the exact pinned version."); }
}
function requireValid(valid: boolean): asserts valid {
  if (!valid) throw new SavedPageMismatchError();
}
function exact(value: unknown, keys: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  requireValid(value !== null && typeof value === "object" && !Array.isArray(value));
  const own = Object.keys(value);
  requireValid(keys.every(key => Object.hasOwn(value, key)) &&
    own.every(key => keys.includes(key) || optional.includes(key)));
}
const matches = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);
const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const positive = (value: unknown): value is number => amount(value) && value > 0;
const whole = (value: unknown): value is number => amount(value) && Number.isSafeInteger(value);

export function readSavedPagePin(value: unknown): SavedPagePinV1 {
  exact(value, ["researchProjectId", "sourceId", "savedPageId", "digest"]);
  const { researchProjectId, sourceId, savedPageId, digest } = value;
  requireValid(matches(researchProjectId, uuid) && matches(sourceId, uuid) && matches(savedPageId, uuid) &&
    matches(digest, /^sha256:[0-9a-f]{64}$/u));
  return { researchProjectId, sourceId, savedPageId, digest };
}

/** Research's own digest of a whole saved page, recomputed from its parts. The
 * key order is Research's and must not change. */
function savedPageDigest(page: SavedPage): string {
  return sha(JSON.stringify({
    version: page.version, viewportWidth: page.viewportWidth, documentHeight: page.documentHeight, scale: page.scale,
    raster: { width: page.raster.width, height: page.raster.height },
    strips: page.strips.map(({ top, height, mimeType, sha256 }) => ({ top, height, mimeType, sha256 })),
    words: page.words.sha256,
    warnings: page.warnings.map(({ code, y }) => ({ code, y })),
  }));
}

/** The page's details, checked against its limits, its own digest and the pin.
 * Do this before asking for any words or strip. */
export function verifySavedPage(value: unknown, expected: SavedPagePinV1): SavedPage {
  const pin = readSavedPagePin(expected), limits = SAVED_PAGE_LIMITS;
  exact(value, ["version", "id", "projectId", "sourceId", "captureId", "savedAt", "sha256", "viewportWidth",
    "documentHeight", "scale", "raster", "captured", "strips", "words", "warnings"]);
  const { raster, captured, scale, viewportWidth, strips, words, warnings } = value;
  requireValid(value.version === 1 && value.id === pin.savedPageId && value.projectId === pin.researchProjectId &&
    value.sourceId === pin.sourceId && matches(value.captureId, uuid) && typeof value.savedAt === "string" &&
    "sha256:" + String(value.sha256) === pin.digest);
  exact(raster, ["width", "height"]); exact(captured, ["width", "height"]);
  requireValid(positive(scale) && scale <= 16 && positive(viewportWidth) && positive(value.documentHeight) &&
    whole(raster.width) && raster.width > 0 && raster.width <= limits.stripSide &&
    whole(raster.height) && raster.height > 0 && raster.width * raster.height <= limits.pixels &&
    captured.width === raster.width / scale && captured.height === raster.height / scale &&
    Math.abs(viewportWidth * scale - raster.width) < scale + 1);
  requireValid(Array.isArray(strips) && strips.length > 0 && strips.length <= limits.strips);
  let bottom = 0, bytes = 0;
  for (const [index, strip] of (strips as unknown[]).entries()) {
    exact(strip, ["index", "top", "height", "width", "mimeType", "sha256", "byteCount"]);
    const { height, byteCount } = strip;
    // Each strip starts exactly where the last one ended: no gap, no overlap.
    requireValid(strip.index === index && strip.top === bottom && strip.width === raster.width &&
      whole(height) && height > 0 && height <= limits.stripSide && raster.width * height <= limits.stripPixels &&
      (strip.mimeType === "image/png" || strip.mimeType === "image/jpeg") && matches(strip.sha256, hex) &&
      whole(byteCount) && byteCount > 0 && byteCount <= limits.stripBytes);
    bottom += height; bytes += byteCount;
  }
  requireValid(bottom === raster.height && bytes <= limits.pictureBytes);
  exact(words, ["count", "sha256", "byteCount"]);
  requireValid(whole(words.count) && words.count <= limits.words && matches(words.sha256, hex) &&
    whole(words.byteCount) && words.byteCount > 0 && words.byteCount <= limits.wordsBytes);
  requireValid(Array.isArray(warnings) && warnings.length <= 100);
  for (const warning of warnings as unknown[]) {
    exact(warning, ["code"], ["y"]);
    requireValid(warningCodes.includes(warning.code) && (warning.y === undefined || amount(warning.y)));
  }
  const page = structuredClone(value) as unknown as SavedPage;
  requireValid(savedPageDigest(page) === page.sha256);
  return page;
}

/** The page's words, from the exact bytes its verified details name. */
export function verifySavedPageWords(bytes: Uint8Array, page: SavedPage): SavedPageText {
  requireValid(bytes.byteLength === page.words.byteCount && sha(bytes) === page.words.sha256);
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { requireValid(false); }
  exact(value, ["version", "paragraphs", "words"]);
  const { paragraphs, words } = value;
  requireValid(value.version === 1 && Array.isArray(paragraphs) && Array.isArray(words) && words.length === page.words.count);
  const right = page.raster.width / page.scale + ROUNDING, end = page.raster.height / page.scale + ROUNDING;
  let paragraph = -1;
  for (const word of words as unknown[]) {
    exact(word, ["text", "x", "y", "width", "height", "before", "paragraph", "rtl"]);
    requireValid(typeof word.text === "string" && /^[^\s\0\p{Surrogate}]{1,2000}$/u.test(word.text) &&
      typeof word.before === "string" && /^[\s\u200b]{0,1000}$/u.test(word.before) && typeof word.rtl === "boolean" &&
      amount(word.x) && amount(word.y) && positive(word.width) && positive(word.height) &&
      word.x + word.width <= right && word.y + word.height <= end &&
      (word.paragraph === paragraph + 1 || (word.paragraph === paragraph && paragraph >= 0)));
    paragraph = word.paragraph;
  }
  requireValid(paragraphs.length === paragraph + 1);
  for (const item of paragraphs as unknown[]) {
    exact(item, ["rtl"]); requireValid(typeof item.rtl === "boolean");
  }
  return value as unknown as SavedPageText;
}

/** Width and height from a picture's own header, without decoding it. */
function pictureSize(bytes: Uint8Array, mimeType: SavedPageStrip["mimeType"]): PageSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mimeType === "image/png")
    return bytes.length > 32 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(12) === 0x49484452 ? { width: view.getUint32(16), height: view.getUint32(20) } : null;
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at++; continue; } // padding
    // Start of frame. C4, C8 and CC share the range but are not frames.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    if (marker === 0xd9 || marker === 0xda) return null;
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

/** One strip's exact bytes. A Build must still decode it before drawing. */
export function verifySavedPageStrip(bytes: Uint8Array, page: SavedPage, index: number): SavedPageStrip {
  const strip = page.strips[index];
  requireValid(strip !== undefined && bytes.byteLength === strip.byteCount && sha(bytes) === strip.sha256);
  const size = pictureSize(bytes, strip.mimeType);
  requireValid(size?.width === strip.width && size.height === strip.height);
  return strip;
}

/** Built from an exact pin only, so there is no route to "the latest" page. */
export function savedPagePath(pin: SavedPagePinV1, part: "" | "/words" | `/strips/${number}` = ""): string {
  const { researchProjectId, savedPageId } = readSavedPagePin(pin);
  return `/api/projects/${researchProjectId}/saved-pages/${savedPageId}${part}`;
}
