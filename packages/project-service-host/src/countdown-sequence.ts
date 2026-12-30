import { crc32, inflateSync } from "node:zlib";
import { PNG } from "pngjs";

/** The six r7 product refusals, the clip size limit, plus invalid/unreadable PNG input. */
export type CountdownRefusal =
  | "no_pngs" | "numbering_gap" | "mixed_sizes" | "no_transparency"
  | "two_sequences" | "different_shape" | "too_large" | "invalid_png";

export class CountdownInvalid extends Error {
  constructor(readonly code: CountdownRefusal, message: string = code) {
    super(message);
    this.name = "CountdownInvalid";
  }
}

export interface NumberedFrame {
  name: string;
  index: bigint;
}

/** Only immediate basenames are accepted; never use these as storage paths. */
export function orderedCountdownNames(names: readonly string[]): NumberedFrame[] {
  const frames: NumberedFrame[] = [];
  let prefix: string | undefined;
  for (const name of names) {
    if (!/\.png$/iu.test(name)) continue;
    if (name.includes("/") || name.includes("\\") ||
        Array.from(name).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
      throw new CountdownInvalid("invalid_png");
    }
    const match = /^(.*?)([0-9]+)\.png$/iu.exec(name);
    if (!match) throw new CountdownInvalid("numbering_gap");
    const nextPrefix = match[1]!;
    if (prefix !== undefined && prefix !== nextPrefix) throw new CountdownInvalid("two_sequences");
    prefix = nextPrefix;
    frames.push({ name, index: BigInt(match[2]!) });
  }
  if (!frames.length) throw new CountdownInvalid("no_pngs");
  frames.sort((a, b) => a.index < b.index ? -1 : a.index > b.index ? 1 : 0);
  for (let i = 1; i < frames.length; i++) {
    const previous = frames[i - 1]!.index;
    const current = frames[i]!.index;
    if (current === previous) throw new CountdownInvalid("two_sequences");
    if (current !== previous + 1n) throw new CountdownInvalid("numbering_gap");
  }
  return frames;
}

export interface FrameFacts {
  width: number;
  height: number;
  hasAlpha: boolean;
  fullyOpaque: boolean;
}

type Size = Pick<FrameFacts, "width" | "height">;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

// Per-frame operational limits, not product length limits. A 4K 16-bit RGBA
// frame fits comfortably. Check before allocating decoded pixels or inflating.
export const MAX_COUNTDOWN_PNG_BYTES = 128 * 1024 * 1024;
export const MAX_COUNTDOWN_PNG_PIXELS = 16 * 1024 * 1024;
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
};

function malformed(): never {
  throw new CountdownInvalid("invalid_png", "The PNG frame is malformed or unreadable.");
}

/** Exact filtered scanline byte count, including the seven Adam7 passes. */
function scanlineBytes(width: number, height: number, bitsPerPixel: number, interlace: number): number {
  const passes: [number, number, number, number][] = interlace === 0
    ? [[0, 0, 1, 1]]
    : [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
      [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  let total = 0;
  for (const [x, y, dx, dy] of passes) {
    const columns = Math.ceil((width - x) / dx);
    const rows = Math.ceil((height - y) / dy);
    if (columns > 0 && rows > 0) total += rows * (1 + Math.ceil(columns * bitsPerPixel / 8));
  }
  return total;
}

/**
 * Validate chunk boundaries/CRCs and bound the inflate before pngjs. Its sync
 * interlaced path otherwise inflates without a limit, and its non-interlaced
 * path can truncate excess scanlines. Do not trust client dimensions.
 */
function preflightPng(bytes: Buffer): void {
  if (bytes.length > MAX_COUNTDOWN_PNG_BYTES) {
    throw new CountdownInvalid("invalid_png", "The PNG frame exceeds the 128 MiB decode limit.");
  }
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(SIGNATURE) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR") malformed();
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!positive(width) || !positive(height)) malformed();
  if (width > MAX_COUNTDOWN_PNG_PIXELS / height) {
    throw new CountdownInvalid("invalid_png", "The PNG frame exceeds the decoded pixel limit (16,777,216 pixels).");
  }
  const depth = bytes[24]!;
  const color = bytes[25]!;
  const interlace = bytes[28]!;
  const channels = CHANNELS[color];
  if (!channels || !DEPTHS[color]?.includes(depth) ||
      bytes[26] !== 0 || bytes[27] !== 0 || (interlace !== 0 && interlace !== 1)) malformed();

  const compressed: Buffer[] = [];
  let endedIdat = false;
  let ended = false;
  let chunks = 0;
  for (let pos = 8; pos < bytes.length;) {
    if (++chunks > 65536) {
      throw new CountdownInvalid("invalid_png", "The PNG frame exceeds the chunk decode limit.");
    }
    if (bytes.length - pos < 12) malformed();
    const length = bytes.readUInt32BE(pos);
    const end = pos + 12 + length;
    if (end > bytes.length) malformed();
    const type = bytes.toString("latin1", pos + 4, pos + 8);
    if (!/^[A-Za-z]{4}$/u.test(type) ||
        crc32(bytes.subarray(pos + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) malformed();
    if (type === "IHDR" && pos !== 8) malformed();
    if (type === "IDAT") {
      if (endedIdat) malformed();
      compressed.push(bytes.subarray(pos + 8, end - 4));
    } else if (compressed.length) {
      endedIdat = true;
    }
    if (type === "IEND") {
      if (length !== 0 || end !== bytes.length) malformed();
      ended = true;
      break;
    }
    pos = end;
  }
  if (!ended || !compressed.length) malformed();
  const expected = scanlineBytes(width, height, channels * depth, interlace);
  const inflated = inflateSync(Buffer.concat(compressed), { maxOutputLength: expected });
  if (inflated.length !== expected) malformed();
}

/** Derive facts from decoded bytes. tRNS alone is not an explicit alpha channel. */
export function decodeCountdownPng(bytes: Buffer): FrameFacts {
  try {
    preflightPng(bytes);
    // Keep 16-bit samples intact: an alpha of 65534 is not fully opaque.
    const png = PNG.sync.read(bytes, { checkCRC: true, skipRescale: true });
    if (png.data.length !== png.width * png.height * 4) malformed();
    const hasAlpha = png.colorType === 4 || png.colorType === 6;
    // Palette entries are always eight-bit, even for packed palette indices.
    const opaqueSample = png.palette ? 255 : 2 ** png.depth - 1;
    let fullyOpaque = true;
    for (let i = 3; i < png.data.length; i += 4) {
      if (png.data[i] !== opaqueSample) {
        fullyOpaque = false;
        break;
      }
    }
    return { width: png.width, height: png.height, hasAlpha, fullyOpaque };
  } catch (error) {
    if (error instanceof CountdownInvalid) throw error;
    return malformed();
  }
}

export function sameCountdownShape(a: Size, b: Size): boolean {
  if (![a.width, a.height, b.width, b.height].every(positive)) return false;
  return BigInt(a.width) * BigInt(b.height) === BigInt(a.height) * BigInt(b.width);
}

/** Facts must be from real decoded PNGs in numeric order, not browser metadata. */
export function validateCountdownFacts(frames: readonly FrameFacts[], target: Size) {
  const first = frames[0];
  if (!first) throw new CountdownInvalid("no_pngs");
  if (frames.some(f => !positive(f.width) || !positive(f.height) ||
      typeof f.hasAlpha !== "boolean" || typeof f.fullyOpaque !== "boolean")) {
    throw new CountdownInvalid("invalid_png");
  }
  if (frames.some(f => f.width !== first.width || f.height !== first.height)) {
    throw new CountdownInvalid("mixed_sizes");
  }
  if (frames.some(f => !f.hasAlpha) || (first.fullyOpaque && frames[frames.length - 1]!.fullyOpaque)) {
    throw new CountdownInvalid("no_transparency");
  }
  if (!sameCountdownShape(first, target)) throw new CountdownInvalid("different_shape");
  return {
    width: first.width, height: first.height, frameCount: frames.length,
    scale: first.width === target.width ? "none" as const : first.width < target.width ? "up" as const : "down" as const,
  };
}

export function countdownThumbnailOrdinal(frameCount: number, chosen?: number): number {
  if (!positive(frameCount) || (chosen !== undefined && (!positive(chosen) || chosen > frameCount))) {
    throw new RangeError("Invalid countdown thumbnail frame");
  }
  return chosen ?? Math.ceil(frameCount / 2);
}

export function countdownSeconds(frameCount: number, rate: { numerator: number; denominator: number }): number {
  if (![frameCount, rate.numerator, rate.denominator].every(positive)) throw new RangeError("Invalid frame count/rate");
  return frameCount / rate.numerator * rate.denominator;
}
