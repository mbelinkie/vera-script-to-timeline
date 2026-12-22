import { crc32, deflateSync } from "node:zlib";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  CountdownInvalid, countdownSeconds, countdownThumbnailOrdinal, decodeCountdownPng,
  orderedCountdownNames, sameCountdownShape, validateCountdownFacts, type CountdownRefusal,
} from "../src/countdown-sequence.js";

const small = { width: 16, height: 9 };
function frame(alpha: number, width = 16, height = 9, withAlpha = true): Buffer {
  const png = new PNG({ width, height });
  png.data.fill(255);
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = alpha;
  return PNG.sync.write(png, { colorType: withAlpha ? 6 : 2 });
}

function chunk(name: string, data: Buffer): Buffer {
  const part = Buffer.alloc(data.length + 12);
  part.writeUInt32BE(data.length, 0);
  part.write(name, 4, 4, "ascii");
  data.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, part.length - 4)), part.length - 4);
  return part;
}

/** Build tiny real PNGs with exact sample values (including 16-bit and Adam7). */
function rawPng(width: number, height: number, depth: number, color: number,
  pixels: Buffer, interlace = 0, extra: Buffer[] = []): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = color;
  header[12] = interlace;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), ...extra, chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

function refusal(fn: () => unknown, code: CountdownRefusal) {
  expect(fn).toThrow(CountdownInvalid);
  try { fn(); } catch (error) { expect(error).toMatchObject({ code }); }
}

describe("countdown sequence ordering", () => {
  it("ignores non-PNGs, accepts any start/padding and sorts numeric values without precision loss", () => {
    expect(orderedCountdownNames(["clip10.PNG", "README", "clip008.png", "clip9.png"]))
      .toEqual([{ name: "clip008.png", index: 8n }, { name: "clip9.png", index: 9n }, { name: "clip10.PNG", index: 10n }]);
    expect(orderedCountdownNames(["000.png"])).toEqual([{ name: "000.png", index: 0n }]);
    expect(orderedCountdownNames(["f9007199254740993.png", "f9007199254740992.png"]).map(f => f.index))
      .toEqual([9007199254740992n, 9007199254740993n]);
  });

  it("refuses no PNGs, unnumbered or gapped sequences, distinct prefixes and duplicate numeric frames", () => {
    refusal(() => orderedCountdownNames(["README.txt"]), "no_pngs");
    refusal(() => orderedCountdownNames(["still.png"]), "numbering_gap");
    refusal(() => orderedCountdownNames(["f01.png", "f03.png"]), "numbering_gap");
    refusal(() => orderedCountdownNames(["f01.png", "g02.png"]), "two_sequences");
    refusal(() => orderedCountdownNames(["f01.png", "f1.png"]), "two_sequences");
    for (const path of ["../f1.png", "a/f1.png", "a\\f1.png", "a\nf1.png"]) {
      refusal(() => orderedCountdownNames([path]), "invalid_png");
    }
  });
});

describe("decoded countdown PNG facts", () => {
  it("distinguishes real alpha channels, fully opaque pixels, partial and fully transparent pixels", () => {
    expect(decodeCountdownPng(frame(255))).toEqual({ ...small, hasAlpha: true, fullyOpaque: true });
    expect(decodeCountdownPng(frame(0))).toEqual({ ...small, hasAlpha: true, fullyOpaque: false });
    expect(decodeCountdownPng(frame(127))).toEqual({ ...small, hasAlpha: true, fullyOpaque: false });
    expect(decodeCountdownPng(frame(0, 16, 9, false))).toEqual({ ...small, hasAlpha: false, fullyOpaque: true });
    // RGB + tRNS contains transparent pixels but no explicit alpha channel.
    const transparentRgb = rawPng(1, 1, 8, 2, Buffer.from([0, 255, 255, 255]), 0,
      [chunk("tRNS", Buffer.from([0, 255, 0, 255, 0, 255]))]);
    expect(decodeCountdownPng(transparentRgb)).toEqual({ width: 1, height: 1, hasAlpha: false, fullyOpaque: false });
    // A single one-bit difference must not round up to opaque.
    const almostOpaque = rawPng(1, 1, 16, 6, Buffer.from([0, 255, 255, 255, 255, 255, 255, 255, 254]));
    expect(decodeCountdownPng(almostOpaque)).toEqual({ width: 1, height: 1, hasAlpha: true, fullyOpaque: false });
    const packedGray = rawPng(1, 1, 1, 0, Buffer.from([0, 128]));
    expect(decodeCountdownPng(packedGray)).toEqual({ width: 1, height: 1, hasAlpha: false, fullyOpaque: true });
    const grayAlpha = rawPng(1, 1, 8, 4, Buffer.from([0, 128, 255]));
    expect(decodeCountdownPng(grayAlpha)).toEqual({ width: 1, height: 1, hasAlpha: true, fullyOpaque: true });
    const interlaced = rawPng(2, 1, 8, 6, Buffer.from([0, 255, 255, 255, 255, 0, 255, 255, 255, 0]), 1);
    expect(decodeCountdownPng(interlaced)).toEqual({ width: 2, height: 1, hasAlpha: true, fullyOpaque: false });
  });

  it("refuses malformed PNGs and oversized dimensions/scanlines before uncontrolled inflate", () => {
    const valid = frame(0);
    const brokenCrc = Buffer.from(valid);
    brokenCrc[29] = brokenCrc[29]! ^ 1;
    for (const invalid of [
      Buffer.from("not a png"), valid.subarray(0, valid.length - 1), brokenCrc,
      Buffer.concat([valid, Buffer.from([0])]),
      rawPng(1, 1, 8, 6, Buffer.alloc(6)), // one extra inflated byte
      rawPng(1, 1, 8, 6, Buffer.alloc(4)), // missing pixel byte
      rawPng(1, 1, 8, 6, Buffer.alloc(100_000), 1),
      rawPng(100_000, 100_000, 8, 6, Buffer.alloc(1)),
    ]) refusal(() => decodeCountdownPng(invalid), "invalid_png");
  });
});

describe("countdown sequence validation and format facts", () => {
  const opaque = decodeCountdownPng(frame(255));
  const transparent = decodeCountdownPng(frame(0));

  it("accepts either endpoint transparent, including empty last frames and a single frame", () => {
    expect(validateCountdownFacts([opaque, transparent], small)).toEqual({ ...small, frameCount: 2, scale: "none" });
    expect(validateCountdownFacts([transparent, opaque], small)).toEqual({ ...small, frameCount: 2, scale: "none" });
    expect(validateCountdownFacts([transparent], small)).toEqual({ ...small, frameCount: 1, scale: "none" });
  });

  it("refuses mixed size, missing alpha on any frame, both endpoints opaque, and different shape", () => {
    refusal(() => validateCountdownFacts([], small), "no_pngs");
    refusal(() => validateCountdownFacts([transparent, decodeCountdownPng(frame(0, 32, 18))], small), "mixed_sizes");
    refusal(() => validateCountdownFacts([transparent, decodeCountdownPng(frame(0, 16, 9, false)), transparent], small), "no_transparency");
    refusal(() => validateCountdownFacts([opaque, transparent, opaque], small), "no_transparency");
    refusal(() => validateCountdownFacts([opaque], small), "no_transparency");
    refusal(() => validateCountdownFacts([transparent], { width: 16, height: 10 }), "different_shape");
  });

  it("compares shape exactly and warns only on same-shape size mismatch", () => {
    expect(validateCountdownFacts([transparent], { width: 1920, height: 1080 }).scale).toBe("up");
    expect(validateCountdownFacts([decodeCountdownPng(frame(0, 32, 18))], small).scale).toBe("down");
  });

  it("computes exact rate duration and one-based thumbnail independently of filenames", () => {
    expect(sameCountdownShape({ width: 3840, height: 2160 }, { width: 1920, height: 1080 })).toBe(true);
    expect(sameCountdownShape({ width: 9007199254740991, height: 9007199254740990 },
      { width: 9007199254740990, height: 9007199254740989 })).toBe(false);
    expect(countdownSeconds(120, { numerator: 24000, denominator: 1001 })).toBeCloseTo(5.005, 10);
    expect(countdownSeconds(120, { numerator: 30000, denominator: 1001 })).toBeCloseTo(4.004, 10);
    expect(countdownSeconds(120, { numerator: 25, denominator: 1 })).toBe(4.8);
    expect(countdownSeconds(120, { numerator: 30, denominator: 1 })).toBe(4);
    expect(countdownThumbnailOrdinal(120)).toBe(60);
    expect(countdownThumbnailOrdinal(1)).toBe(1);
    expect(countdownThumbnailOrdinal(5)).toBe(3);
    expect(countdownThumbnailOrdinal(120, 120)).toBe(120);
    for (const bad of [0, -1, 1.5, 121, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => countdownThumbnailOrdinal(120, bad)).toThrow(RangeError);
    }
    expect(() => countdownSeconds(0, { numerator: 24, denominator: 1 })).toThrow(RangeError);
    expect(() => countdownSeconds(120, { numerator: 0, denominator: 1 })).toThrow(RangeError);
  });
});
