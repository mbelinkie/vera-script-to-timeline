import { describe, expect, it } from "vitest";

import {
  deriveSpotlightMatte,
  derivePdfSpotlightMatte,
  type PdfMatteInput,
  type ConfirmedOcrEvidence,
  type DerivationInput,
} from "../src/spotlight-matte.js";

const CAPTURE_HASH = `sha256:${"a".repeat(64)}`;
const DIFFERENT_CAPTURE_HASH = `sha256:${"b".repeat(64)}`;

describe("PDF Spotlight masks on the delivered pixel grid", () => {
  const base = {
    pdfDigest: DIFFERENT_CAPTURE_HASH, pageIndex: 2,
    pageBox: { x: 0, y: 0, width: 1440, height: 810 },
    logicalToPdf: { scaleX: 0.75, scaleY: 0.75, translateX: 0, translateY: 0 },
    logicalToRaster: { scaleX: 2, scaleY: 2, translateX: 0, translateY: 0 },
    words: [{ id: "word", x: 720.375, y: 405.1875, width: 9.375, height: 4.6875 }],
  } satisfies Omit<PdfMatteInput, "picture" | "mapping">;

  function check(input: PdfMatteInput, edges: readonly [number, number, number, number]) {
    const result = derivePdfSpotlightMatte(input);
    const [left, top, right, bottom] = edges;
    const expected = { id: "word", x: Math.floor(left), y: Math.floor(top),
      width: Math.ceil(right) - Math.floor(left), height: Math.ceil(bottom) - Math.floor(top) };
    expect(result.receipt.openings).toEqual([expected]);
    expect(result.matte.width).toBe(input.picture.width);
    expect(result.matte.height).toBe(input.picture.height);
    const { alpha, width } = result.matte;
    for (let y = expected.y; y < expected.y + expected.height; y++) {
      expect(alpha.subarray(y * width + expected.x, y * width + expected.x + expected.width).every(a => a === 0)).toBe(true);
    }
    expect(alpha[expected.y * width + expected.x - 1]).toBe(191);
    expect(alpha[expected.y * width + expected.x + expected.width]).toBe(191);
    return result;
  }

  for (const density of [1, 2]) {
    it(`recomputes wide and tight fractional effective crops at ${1080 * density}p`, () => {
      const picture = { hash: CAPTURE_HASH, width: 1920 * density, height: 1080 * density };
      const wide = check({ ...base, picture, mapping: { kind: "still", effectiveCrop: { x: 0, y: 0, width: 1920, height: 1080 } } },
        [960.5 * density, 540.25 * density, 973 * density, 546.5 * density]);
      const tight = check({ ...base, picture, mapping: { kind: "still", effectiveCrop: { x: 900.25, y: 500.125, width: 160, height: 90 } } },
        [60.25 * 12 * density, 40.125 * 12 * density, 72.75 * 12 * density, 46.375 * 12 * density]);
      expect(wide.matte.sha256).not.toBe(tight.matte.sha256);
    });

    it(`uses each sequence frame's evaluated camera at ${1080 * density}p`, () => {
      const picture = { hash: CAPTURE_HASH, width: 1920 * density, height: 1080 * density };
      const compositor = { x: 0, y: 0, width: picture.width, height: picture.height };
      const authorizedSource = { x: 0, y: 0, width: 3840, height: 2160 };
      const frame = (source: PdfMatteInput["pageBox"]) => ({ ...base, picture,
        mapping: { kind: "sequence" as const, source, compositor, footprint: compositor, authorizedSource } });
      const first = check(frame(authorizedSource), [960.5 * density, 540.25 * density, 973 * density, 546.5 * density]);
      const second = check(frame({ x: 1800.5, y: 1000.25, width: 320, height: 180 }),
        [120.5 * 6 * density, 80.25 * 6 * density, 145.5 * 6 * density, 92.75 * 6 * density]);
      expect(first.matte.sha256).not.toBe(second.matte.sha256);
      const offscreen = derivePdfSpotlightMatte(frame({ x: 0, y: 0, width: 320, height: 180 }));
      expect(offscreen.receipt.openings).toEqual([]);
      expect(offscreen.matte.alpha.every(a => a === 191)).toBe(true);
    });
  }

  it("clips a selected word at a fractional crop edge and refuses foreign geometry", () => {
    const input = { ...base, picture: { hash: CAPTURE_HASH, width: 1920, height: 1080 },
      mapping: { kind: "still" as const, effectiveCrop: { x: 961.125, y: 540.375, width: 160, height: 90 } } };
    const result = derivePdfSpotlightMatte(input);
    expect(result.receipt.openings).toEqual([{ id: "word", x: 0, y: 0, width: 143, height: 74 }]);
    expect(result.matte.alpha[0]).toBe(0);
    expect(result.matte.alpha[143]).toBe(191);
    expect(() => derivePdfSpotlightMatte({ ...input, words: [{ ...base.words[0]!, x: -1 }] })).toThrow("Invalid selected PDF word rectangle");
    expect(() => derivePdfSpotlightMatte({ ...input, logicalToPdf: { ...base.logicalToPdf, scaleX: 0 } })).toThrow("Invalid PDF Spotlight picture or page geometry");
  });
});

const OCR_INPUT: DerivationInput & { evidence: ConfirmedOcrEvidence } = {
  capture: { hash: CAPTURE_HASH, width: 8, height: 6 },
  evidence: {
    kind: "confirmed_ocr",
    captureHash: CAPTURE_HASH,
    confirmation: "confirmed",
    boxes: [
      { id: "word-second", granularity: "word", x: 4, y: 3, width: 2, height: 2 },
      { id: "line-first", granularity: "line", x: 1, y: 1, width: 2, height: 1 },
    ],
  },
  parameters: { dimAlpha: 191, paddingPx: 0 },
};

const OCR_ALPHA_GOLDEN = Uint8Array.from([
  191, 191, 191, 191, 191, 191, 191, 191,
  191, 0, 0, 191, 191, 191, 191, 191,
  191, 191, 191, 191, 191, 191, 191, 191,
  191, 191, 191, 191, 0, 0, 191, 191,
  191, 191, 191, 191, 0, 0, 191, 191,
  191, 191, 191, 191, 191, 191, 191, 191,
]);

const OCR_RECEIPT_GOLDEN = `{
  "captureHash": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "derivationVersion": "vera.spotlight-matte.alpha8.v1",
  "dimensions": {
    "height": 6,
    "width": 8
  },
  "geometry": {
    "boxes": [
      {
        "granularity": "line",
        "height": 1,
        "id": "line-first",
        "width": 2,
        "x": 1,
        "y": 1
      },
      {
        "granularity": "word",
        "height": 2,
        "id": "word-second",
        "width": 2,
        "x": 4,
        "y": 3
      }
    ],
    "kind": "confirmed_ocr"
  },
  "matte": {
    "format": "alpha8-inverse-v1",
    "height": 6,
    "width": 8
  },
  "matteSha256": "sha256:517293353440e0b868ac119635a965456124cebec3ce300fe51a7765c8c278c0",
  "parameters": {
    "dimAlpha": 191,
    "paddingPx": 0
  },
  "source": {
    "boxIds": [
      "line-first",
      "word-second"
    ],
    "kind": "confirmed_ocr"
  }
}
`;

function expectSuccess(input: DerivationInput) {
  const result = deriveSpotlightMatte(input);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.diagnostics.map((item) => item.code).join(", "));
  return result;
}

describe("Issue 29 deterministic confirmed-text Spotlight matte", () => {
  it("produces byte-identical alpha and receipt goldens for confirmed OCR evidence", () => {
    const first = expectSuccess(OCR_INPUT);
    const second = expectSuccess({
      ...OCR_INPUT,
      evidence: { ...OCR_INPUT.evidence, boxes: [...OCR_INPUT.evidence.boxes].reverse() },
    });

    expect(first.matte.alpha).toEqual(OCR_ALPHA_GOLDEN);
    expect(first.matte.alpha).toEqual(second.matte.alpha);
    expect(first.receiptJson).toBe(OCR_RECEIPT_GOLDEN);
    expect(first.receiptJson).toBe(second.receiptJson);
    expect(first.receipt.matteSha256).toBe(first.matte.sha256);
  });

  it("keeps confirmed OCR text bright and dims outside pixels in the synthetic preview", () => {
    const result = expectSuccess(OCR_INPUT);
    const composite = (alpha: number): number => 255 - alpha;

    expect(composite(result.matte.alpha[1 + 1 * 8]!)).toBe(255);
    expect(composite(result.matte.alpha[0]!)).toBe(64);
    expect(result.receipt.source).toEqual({ kind: "confirmed_ocr", boxIds: ["line-first", "word-second"] });
  });

  it("uses confirmed manual geometry as the deterministic fallback", () => {
    const result = expectSuccess({
      capture: { hash: CAPTURE_HASH, width: 5, height: 4 },
      evidence: {
        kind: "manual_geometry",
        captureHash: CAPTURE_HASH,
        confirmation: "confirmed",
        region: { x: 1, y: 1, width: 2, height: 2 },
      },
      parameters: { dimAlpha: 191, paddingPx: 0 },
    });
    const composite = (alpha: number): number => 255 - alpha;

    expect([...result.matte.alpha]).toEqual([
      191, 191, 191, 191, 191,
      191, 0, 0, 191, 191,
      191, 0, 0, 191, 191,
      191, 191, 191, 191, 191,
    ]);
    expect(composite(result.matte.alpha[1 + 1 * 5]!)).toBe(255);
    expect(composite(result.matte.alpha[0]!)).toBe(64);
    expect(result.receipt.source).toEqual({
      kind: "manual_geometry",
      region: { height: 2, width: 2, x: 1, y: 1 },
    });
  });

  it("clamps bounded derivation parameters while recording the effective values", () => {
    const result = expectSuccess({
      ...OCR_INPUT,
      parameters: { dimAlpha: 999, paddingPx: 999 },
    });

    expect(result.receipt.parameters).toEqual({ dimAlpha: 255, paddingPx: 64 });
  });

  it("rejects malformed or out-of-bounds geometry without producing an artifact", () => {
    const malformed = deriveSpotlightMatte({
      ...OCR_INPUT,
      evidence: {
        ...OCR_INPUT.evidence,
        boxes: [{ id: "bad", granularity: "word", x: 1.5, y: 1, width: 2, height: 1 }],
      },
    });
    const outOfBounds = deriveSpotlightMatte({
      ...OCR_INPUT,
      evidence: {
        ...OCR_INPUT.evidence,
        boxes: [{ id: "outside", granularity: "word", x: 7, y: 1, width: 2, height: 1 }],
      },
    });

    expect(malformed).toEqual({ ok: false, diagnostics: [expect.objectContaining({ code: "GEOMETRY_INVALID" })] });
    expect(outOfBounds).toEqual({ ok: false, diagnostics: [expect.objectContaining({ code: "GEOMETRY_OUT_OF_BOUNDS" })] });
    expect("matte" in malformed).toBe(false);
    expect("receipt" in outOfBounds).toBe(false);
  });

  it("rejects stale or changed capture evidence without producing an artifact", () => {
    const stale = deriveSpotlightMatte({
      ...OCR_INPUT,
      evidence: { ...OCR_INPUT.evidence, confirmation: "stale" },
    });
    const mismatched = deriveSpotlightMatte({
      ...OCR_INPUT,
      capture: { ...OCR_INPUT.capture, hash: DIFFERENT_CAPTURE_HASH },
    });

    expect(stale).toEqual({ ok: false, diagnostics: [expect.objectContaining({ code: "EVIDENCE_NOT_CONFIRMED" })] });
    expect(mismatched).toEqual({ ok: false, diagnostics: [expect.objectContaining({ code: "CAPTURE_HASH_MISMATCH" })] });
    expect("matte" in stale).toBe(false);
    expect("receipt" in mismatched).toBe(false);
  });
});
