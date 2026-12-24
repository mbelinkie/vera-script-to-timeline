import { describe, expect, it } from "vitest";
import { cropProposal, proposedCrop } from "../browser/next/youtube-camera-crop.js";
import type { CameraCrop, CameraDragRole } from "../browser/next/youtube-camera-crop.js";

const crop = Object.freeze({ x: 480, y: 1200, width: 320 });
const start = Object.freeze({ x: 500.25, y: 1220.5 });
const point = (dx: number, dy = 0) => Object.freeze({ x: start.x + dx, y: start.y + dy });
const roles = ["nw", "ne", "sw", "se"] as const;

function drag(original: CameraCrop, role: CameraDragRole, dx: number, dy = 0) {
  return proposedCrop(Object.freeze(original), role, start, point(dx, dy));
}

describe("camera body translation", () => {
  it("preserves size and fractional coordinates on both axes", () => {
    expect(drag({ x: 480.25, y: 1200.125, width: 320.5 }, "body", 12.125, -15.375))
      .toEqual({ x: 492.375, y: 1184.75, width: 320.5 });
  });

  it.each([
    [-9000, -9000, 0, 0],
    [9000, -9000, 960, 0],
    [-9000, 9000, 0, 2700],
    [9000, 9000, 960, 2700],
  ])("clamps both axes for displacement (%s, %s)", (dx, dy, x, y) => {
    expect(drag(crop, "body", dx, dy)).toEqual({ x, y, width: 320 });
  });

  it("honors fractional width at the right and bottom and skips saturated movement", () => {
    const full = { x: 0, y: 0, width: 1280 };
    expect(drag(full, "body", 500)).toBeNull();
    expect(drag(full, "body", -500, 9000)).toEqual({ x: 0, y: 2160, width: 1280 });
    expect(drag({ x: 0, y: 0, width: 160.5 }, "body", 9000, 9000))
      .toEqual({ x: 1119.5, y: 2789.71875, width: 160.5 });
    expect(drag({ x: 960, y: 2700, width: 320 }, "body", 90, 90)).toBeNull();
  });
});

describe("camera corner resize", () => {
  it.each([
    ["nw", -80, 400, 1155],
    ["ne", 80, 480, 1155],
    ["sw", -80, 400, 1200],
    ["se", 80, 480, 1200],
  ] as const)("expands %s from horizontal movement only", (role, dx, x, y) => {
    expect(drag(crop, role, dx, 9000)).toEqual({ x, y, width: 400 });
    expect(drag(crop, role, dx, -9000)).toEqual({ x, y, width: 400 });
    expect(drag(crop, role, 0, 9000)).toBeNull();
  });

  it.each([
    ["nw", 9000, 640, 1290],
    ["ne", -9000, 480, 1290],
    ["sw", 9000, 640, 1200],
    ["se", -9000, 480, 1200],
  ] as const)("does not flip %s when crossing the anchor", (role, dx, x, y) => {
    const min = { x, y, width: 160 };
    expect(drag(crop, role, dx)).toEqual(min);
    expect(drag(min, role, dx)).toBeNull();
  });

  it.each([
    ["nw", -9000, 90, 320, 0],
    ["ne", 9000, 90, 480, 0],
    ["sw", -9000, 2610, 320, 2610],
    ["se", 9000, 2610, 480, 2610],
  ] as const)("limits %s by vertical room before horizontal room", (role, dx, y, resultX, resultY) => {
    const original = { x: 480, y, width: 320 };
    const limited = { x: resultX, y: resultY, width: 480 };
    expect(drag(original, role, dx)).toEqual(limited);
    expect(drag(limited, role, dx)).toBeNull();
  });

  it.each([
    ["nw", -9000, 80, 0, 1155],
    ["ne", 9000, 880, 880, 1155],
    ["sw", -9000, 80, 0, 1200],
    ["se", 9000, 880, 880, 1200],
  ] as const)("limits %s by horizontal room before vertical room", (role, dx, x, resultX, resultY) => {
    expect(drag({ x, y: 1200, width: 320 }, role, dx))
      .toEqual({ x: resultX, y: resultY, width: 400 });
  });

  it.each(roles)("allows the full 1280 width for %s without moving the opposite corner", (role) => {
    const east = role.endsWith("e");
    const north = role.startsWith("n");
    const original = { x: east ? 0 : 960, y: 1200, width: 320 };
    const max = { x: 0, y: north ? 660 : 1200, width: 1280 };
    expect(drag(original, role, east ? 9000 : -9000)).toEqual(max);
    expect(drag(max, role, east ? 9000 : -9000)).toBeNull();
  });

  it("preserves fractional anchor and width without rounding", () => {
    expect(drag({ x: 200.25, y: 100.125, width: 320.5 }, "nw", -20.25))
      .toEqual({ x: 180, y: 88.734375, width: 340.75 });
    // The vertical limit itself may be fractional.
    const limited = drag({ x: 200, y: 2700.125, width: 160 }, "se", 9000);
    expect(limited?.width).toBeCloseTo(179.875 * 16 / 9, 12);
    expect(limited?.x).toBe(200);
    expect(limited?.y).toBe(2700.125);
    expect(limited!.y + limited!.width * 9 / 16).toBeCloseTo(2880, 12);
  });
});

describe("camera drag proposals", () => {
  it.each(["body", ...roles] as const)("recomputes %s from the original crop and returns null at origin", (role) => {
    const original = { ...crop };
    const dx = role.endsWith("w") ? -80 : 80;
    const first = drag(crop, role, dx, 40);
    expect(first).not.toBeNull();
    expect(drag(crop, role, dx * 100, 9000)).not.toEqual(first);
    expect(drag(crop, role, dx, 40)).toEqual(first);
    expect(drag(crop, role, 0)).toBeNull();
    expect(crop).toEqual(original);
    expect(start).toEqual({ x: 500.25, y: 1220.5 });
  });

  it.each(["body", ...roles] as const)("produces identical %s crops at 15%%, 100%% and 400%%", (role) => {
    const dx = role.endsWith("w") ? -80 : 80;
    const expected = drag(crop, role, dx, 40);
    expect(expected).not.toBeNull();
    for (const scale of [0.15, 1, 4]) {
      // The viewport supplies logical points; the crop model must not apply another zoom.
      expect(drag(crop, role, (dx * scale) / scale, (40 * scale) / scale)).toEqual(expected);
    }
  });

  it("ignores non-edit hits and malformed geometry without mutating inputs", () => {
    for (const role of ["", "background", "n", null, undefined]) {
      expect(proposedCrop(crop, role, start, point(80))).toBeNull();
    }
    for (const invalid of [
      { ...crop, x: NaN }, { ...crop, y: Infinity }, { ...crop, width: NaN },
      { ...crop, width: 159 }, { ...crop, width: 1281 },
      { ...crop, x: -1 }, { ...crop, y: -1 },
      { ...crop, x: 961 }, { ...crop, y: 2701 },
    ]) {
      expect(drag(invalid, "body", 80)).toBeNull();
      expect(drag(invalid, "se", 80)).toBeNull();
    }
    for (const invalid of [{ x: Infinity, y: 0 }, { x: 0, y: NaN }]) {
      expect(proposedCrop(crop, "body", invalid, point(80))).toBeNull();
      expect(proposedCrop(crop, "nw", start, invalid)).toBeNull();
    }
  });
});

describe("camera catch and modifier gestures", () => {
  it.each([.15, .5, 1, 4])("catches within nine CSS pixels at scale %s, unless Command is held", scale => {
    const original = { x: 100, y: 600, width: 320 };
    for (const side of [-1, 1]) {
      const near = point(380 + side * 8 / scale, 23);
      const far = point(380 + side * 10 / scale, 23);
      expect(cropProposal(original, "body", start, near, { scale })).toEqual({
        crop: { x: 480, y: 623, width: 320 }, guideX: 640,
      });
      expect(cropProposal(original, "body", start, far, { scale }).guideX).toBeNull();
      const bypass = cropProposal(original, "body", start, near, { scale, metaKey: true });
      expect(bypass.guideX).toBeNull();
      expect(bypass.crop?.x).toBeCloseTo(480 + side * 8 / scale);
      expect(bypass.crop?.y).toBe(623);
    }
  });

  it("can show a catch without a changed crop, never snaps an idle or malformed sample", () => {
    expect(cropProposal(crop, "body", start, point(2), { scale: 4 })).toEqual({ crop: null, guideX: 640 });
    expect(cropProposal(crop, "body", start, start, { scale: 4 })).toEqual({ crop: null, guideX: null });
    for (const scale of [0, NaN, Infinity, -1]) {
      expect(cropProposal(crop, "body", start, point(2), { scale })).toEqual({
        crop: { x: 482, y: 1200, width: 320 }, guideX: null,
      });
    }
    expect(cropProposal({ ...crop, width: 0 }, "body", start, point(2), { scale: 4 }))
      .toEqual({ crop: null, guideX: null });
  });

  it.each(roles)("Option resizes %s around the original center and recomputes when released", role => {
    const original = Object.freeze({ x: 320, y: 600, width: 640 });
    const dx = role.endsWith("e") ? 40 : -40;
    const centered = { x: 280, y: 577.5, width: 720 };
    const p = point(dx, 50);
    expect(proposedCrop(original, role, start, p, { altKey: true })).toEqual(centered);
    expect(proposedCrop(original, role, start, p, { altKey: false })?.width).toBe(680);
    expect(proposedCrop(original, role, start, p, { altKey: true })).toEqual(centered);
    expect(proposedCrop(original, role, start, point(-dx * 100), { altKey: true }))
      .toEqual({ x: 560, y: 735, width: 160 });
    expect(proposedCrop(original, role, start, start, { altKey: true })).toBeNull();
  });

  it.each(roles)("clamps centered %s to the nearer page edge without shifting its center", role => {
    const dx = role.endsWith("e") ? 9000 : -9000;
    expect(proposedCrop({ x: 100, y: 600, width: 320 }, role, start, point(dx), { altKey: true }))
      .toEqual({ x: 0, y: 543.75, width: 520 });
    expect(proposedCrop({ x: 480, y: 90, width: 320 }, role, start, point(dx), { altKey: true }))
      .toEqual({ x: 320, y: 0, width: 640 });
    expect(proposedCrop({ x: 0, y: 0, width: 320 }, role, start, point(dx), { altKey: true })).toBeNull();
  });
});
