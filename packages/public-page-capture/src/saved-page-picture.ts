/** The picture of a page saved in Research, read from its strips (#2141).
 *
 * Every coordinate here is a whole pixel of the joined picture. A strip is placed
 * only by its own `top`, so a crop reads across a join as if there were none. */
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import type { ResearchSavedPageSourceV2 } from "@vera/contracts/v2";
import { SAVED_PAGE_LIMITS, SavedPageMismatchError, verifySavedPageStrip, type SavedPage, type SavedPagePinV1,
  type SavedPageStrip } from "@vera/contracts/saved-page";
import { sha256 } from "./crypto.js";
import { verifyPng } from "./raster.js";

/** Part of every frozen picture's identity: a different decoder may differ by a shade. */
export const SAVED_PAGE_PROFILE = "saved-page-strips/v1";
export const SAVED_PAGE_DECODER = "jpeg-js-0.4.4+pngjs-7.0.0";
/** Decoded strips kept for the next frame. A move usually needs the same ones. */
const CACHE_PIXELS = 75_000_000;
const OVERVIEW_SIDE = 1280;

export interface PixelBlock { readonly width: number; readonly height: number; readonly data: Uint8Array }
/** `x` and `y` are where the crop starts. Each output pixel is the average of
 * `step` by `step` picture pixels, or of those that exist at the page's edge. */
export interface SavedPageCrop { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly step: number }

function decodeStrip(bytes: Buffer, strip: SavedPageStrip): Uint8Array {
  const { width, height } = strip, count = width * height;
  try {
    if (strip.mimeType === "image/jpeg") {
      const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: false, tolerantDecoding: false,
        maxResolutionInMP: SAVED_PAGE_LIMITS.stripPixels / 1e6 + 1, maxMemoryUsageInMB: 512 });
      if (decoded.width !== width || decoded.height !== height || decoded.data.length !== count * 3) throw new Error();
      return decoded.data;
    }
    const verified = verifyPng(bytes, { expectedWidth: width, expectedHeight: height,
      maxBytes: SAVED_PAGE_LIMITS.stripBytes, maxPixels: SAVED_PAGE_LIMITS.stripPixels });
    if (verified.alpha !== "opaque") throw new Error();
    const { data } = PNG.sync.read(bytes), rgb = new Uint8Array(count * 3);
    for (let i = 0, from = 0, to = 0; i < count; i++, from += 4) {
      rgb[to++] = data[from]!; rgb[to++] = data[from + 1]!; rgb[to++] = data[from + 2]!;
    }
    return rgb;
  } catch { throw new SavedPageMismatchError(); }
}

export class SavedPagePicture {
  private readonly decoded = new Map<number, Uint8Array>();
  private pixels = 0;
  /** `readStrip` may return anything: its bytes are checked before decoding. */
  constructor(readonly page: SavedPage, private readonly readStrip: (index: number) => Promise<Buffer>) {}

  private async strip(index: number): Promise<Uint8Array> {
    const known = this.decoded.get(index);
    if (known) {
      this.decoded.delete(index); this.decoded.set(index, known); // most recently used last
      return known;
    }
    const strip = this.page.strips[index]!, size = strip.width * strip.height;
    for (const [old] of this.decoded) {
      if (this.pixels + size <= CACHE_PIXELS) break;
      this.pixels -= this.page.strips[old]!.width * this.page.strips[old]!.height;
      this.decoded.delete(old);
    }
    const bytes = await this.readStrip(index);
    verifySavedPageStrip(bytes, this.page, index);
    const rgb = decodeStrip(bytes, strip);
    this.decoded.set(index, rgb); this.pixels += size;
    return rgb;
  }

  /** Opaque RGBA. Decodes only the strips this crop touches, one at a time. */
  async crop({ x, y, width, height, step }: SavedPageCrop): Promise<PixelBlock> {
    const { raster, strips } = this.page;
    if (![x, y, width, height, step].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1 || step < 1 ||
        width * height > SAVED_PAGE_LIMITS.stripPixels || x + (width - 1) * step >= raster.width || y + (height - 1) * step >= raster.height)
      throw new Error("Invalid saved page crop.");
    const right = Math.min(raster.width, x + width * step), bottom = Math.min(raster.height, y + height * step);
    const sums = new Uint32Array(width * 3), data = new Uint8Array(width * height * 4);
    let out = 0;
    for (const { index, top, height: tall } of strips) {
      const from = Math.max(y, top), to = Math.min(bottom, top + tall);
      if (from >= to) continue;
      const rgb = await this.strip(index);
      for (let row = from; row < to; row++) {
        let at = ((row - top) * raster.width + x) * 3;
        if (step === 1) {
          for (let column = x; column < right; column++) {
            data[out++] = rgb[at++]!; data[out++] = rgb[at++]!; data[out++] = rgb[at++]!; data[out++] = 255;
          }
          continue;
        }
        for (let column = x; column < right; column++) {
          const cell = Math.floor((column - x) / step) * 3;
          sums[cell]! += rgb[at++]!; sums[cell + 1]! += rgb[at++]!; sums[cell + 2]! += rgb[at++]!;
        }
        // A cell may start in one strip and end in the next.
        if ((row - y) % step !== step - 1 && row !== bottom - 1) continue;
        const rows = (row - y) % step + 1;
        for (let cell = 0; cell < width; cell++) {
          const count = rows * Math.min(step, right - x - cell * step);
          for (let channel = 0; channel < 3; channel++) data[out++] = Math.round(sums[cell * 3 + channel]! / count);
          data[out++] = 255;
        }
        sums.fill(0);
      }
    }
    return { width, height, data };
  }

  /** A small picture of the whole page, the same bytes every time. It registers
   * the page as one still for provenance. No Build shows it. */
  async overview(): Promise<{ bytes: Buffer; digest: string; width: number; height: number }> {
    const { raster } = this.page, step = Math.ceil(Math.max(raster.width, raster.height) / OVERVIEW_SIDE);
    const picture = await this.crop({ x: 0, y: 0, step, width: Math.ceil(raster.width / step), height: Math.ceil(raster.height / step) });
    const bytes = storedPng(picture);
    return { bytes, digest: sha256(bytes), width: picture.width, height: picture.height };
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1;
  return n;
});
/** An uncompressed RGB PNG. Its digest is part of the script, so it cannot
 * depend on which compression library happens to write it. */
function storedPng({ width, height, data }: PixelBlock): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let a = 1, b = 0;
  for (let y = 0, at = 0, from = 0; y < height; y++) {
    at++; // no filter
    for (let x = 0; x < width; x++, from += 4) for (let c = 0; c < 3; c++) raw[at++] = data[from + c]!;
  }
  for (const byte of raw) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  const blocks: Buffer[] = [Buffer.from([0x78, 0x01])];
  for (let at = 0; at < raw.length; at += 65535) {
    const part = raw.subarray(at, at + 65535), head = Buffer.alloc(5);
    head[0] = at + 65535 >= raw.length ? 1 : 0;
    head.writeUInt16LE(part.length, 1); head.writeUInt16LE(~part.length & 0xffff, 3);
    blocks.push(head, part);
  }
  const check = Buffer.alloc(4); check.writeUInt32BE((b * 65536 + a) >>> 0);
  const chunk = (type: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(type, "ascii"), body]), size = Buffer.alloc(4), crc = Buffer.alloc(4);
    let value = 0xffffffff;
    for (const byte of named) value = crcTable[(value ^ byte) & 0xff]! ^ value >>> 8;
    size.writeUInt32BE(body.length); crc.writeUInt32BE((value ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, named, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("IDAT", Buffer.concat([...blocks, check])), chunk("IEND", Buffer.alloc(0))]);
}

/** What a script stores to name this exact page. */
export async function savedPageSource(pin: SavedPagePinV1, picture: SavedPagePicture): Promise<ResearchSavedPageSourceV2> {
  const { raster } = picture.page, { digest, width, height } = await picture.overview();
  return { kind: "research_saved_page", researchProjectId: pin.researchProjectId, sourceId: pin.sourceId,
    savedPageId: pin.savedPageId, savedPageDigest: pin.digest, pictureWidth: raster.width, pictureHeight: raster.height,
    rasterDigest: digest, width, height };
}
export const savedPagePin = (source: ResearchSavedPageSourceV2): SavedPagePinV1 => ({ researchProjectId: source.researchProjectId,
  sourceId: source.sourceId, savedPageId: source.savedPageId, digest: source.savedPageDigest });
