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
    [-9000, -9000, -280, -140],
    [9000, -9000, 1240, -140],
    [-9000, 9000, -280, 2840],
    [9000, 9000, 1240, 2840],
  ])("moves past the page but keeps 40 units of it for displacement (%s, %s)", (dx, dy, x, y) => {
    expect(drag(crop, "body", dx, dy)).toEqual({ x, y, width: 320 });
  });

  it("moves a full-width frame past any edge and skips saturated movement", () => {
    const full = { x: 0, y: 0, width: 1280 };
    expect(drag(full, "body", 500)).toEqual({ x: 500, y: 0, width: 1280 });
    expect(drag(full, "body", -500, -90)).toEqual({ x: -500, y: -90, width: 1280 });
    expect(drag({ x: 0, y: 0, width: 160.5 }, "body", 9000, 9000)).toEqual({ x: 1240, y: 2840, width: 160.5 });
    expect(drag({ x: 1240, y: 2840, width: 320 }, "body", 90, 90)).toBeNull();
    // A saved frame that shows less than that can still be brought back, never pushed further.
    const sliver = { x: 1270, y: 0, width: 320 };
    expect(drag(sliver, "body", 5)).toBeNull();
    expect(drag(sliver, "body", -100)).toEqual({ x: 1170, y: 0, width: 320 });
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
    ["nw", -9000, -1760, -60],
    ["ne", 9000, 480, -60],
    ["sw", -9000, -1760, 1200],
    ["se", 9000, 480, 1200],
  ] as const)("grows %s past the page up to 2560 without moving the opposite corner", (role, dx, x, y) => {
    const max = { x, y, width: 2560 };
    expect(drag(crop, role, dx)).toEqual(max);
    expect(drag(max, role, dx)).toBeNull();
  });

  it.each([
    ["nw", { x: -200, y: 100, width: 320 }, 9000, { x: -200, y: 100, width: 320 }],
    ["ne", { x: -200, y: 100, width: 320 }, -9000, { x: -200, y: 145, width: 240 }],
    ["sw", { x: 1160, y: 100, width: 320 }, 9000, { x: 1240, y: 100, width: 240 }],
    ["se", { x: 100, y: -140, width: 320 }, -9000, { x: 100, y: -140, width: 320 }],
  ] as const)("never shrinks %s until the page has left the frame", (role, original, dx, expected) => {
    const result = drag(original, role, dx) ?? original;
    if (role === "nw") expect(result).toEqual({ x: -40, y: 190, width: 160 });
    else expect(result).toEqual(expected);
  });

  it("preserves fractional anchor and width without rounding", () => {
    expect(drag({ x: 200.25, y: 100.125, width: 320.5 }, "nw", -20.25))
      .toEqual({ x: 180, y: 88.734375, width: 340.75 });
    expect(drag({ x: 200, y: 2700.125, width: 160 }, "se", 180.5)).toEqual({ x: 200, y: 2700.125, width: 340.5 });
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
      { ...crop, width: 159 }, { ...crop, width: 2561 },
      { ...crop, x: -320 }, { ...crop, y: -180 },
      { ...crop, x: 1280 }, { ...crop, y: 2880 },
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
        crop: { x: 480, y: 623, width: 320 }, guideX: 640, guideY: null,
      });
      expect(cropProposal(original, "body", start, far, { scale }).guideX).toBeNull();
      const bypass = cropProposal(original, "body", start, near, { scale, metaKey: true });
      expect(bypass.guideX).toBeNull();
      expect(bypass.crop?.x).toBeCloseTo(480 + side * 8 / scale);
      expect(bypass.crop?.y).toBe(623);
    }
  });

  it("can show a catch without a changed crop, never snaps an idle or malformed sample", () => {
    expect(cropProposal(crop, "body", start, point(2), { scale: 4 })).toEqual({ crop: null, guideX: 640, guideY: null });
    expect(cropProposal(crop, "body", start, start, { scale: 4 })).toEqual({ crop: null, guideX: null, guideY: null });
    for (const scale of [0, NaN, Infinity, -1]) {
      expect(cropProposal(crop, "body", start, point(2), { scale })).toEqual({
        crop: { x: 482, y: 1200, width: 320 }, guideX: null, guideY: null,
      });
    }
    expect(cropProposal({ ...crop, width: 0 }, "body", start, point(2), { scale: 4 }))
      .toEqual({ crop: null, guideX: null, guideY: null });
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

  it.each([.15, .5, 1, 4])("catches up and down at the middle of the video on its own at scale %s", scale => {
    const original = { x: 100, y: 600, width: 320 }, videoCenterY = 592; // a 4:3 player's middle
    for (const side of [-1, 1]) {
      const near = point(23, -98 + side * 8 / scale), far = point(23, -98 + side * 10 / scale);
      expect(cropProposal(original, "body", start, near, { scale, videoCenterY }))
        .toEqual({ crop: { x: 123, y: 502, width: 320 }, guideX: null, guideY: 592 });
      expect(cropProposal(original, "body", start, far, { scale, videoCenterY }).guideY).toBeNull();
      expect(cropProposal(original, "body", start, near, { scale, videoCenterY, metaKey: true }).guideY).toBeNull();
      expect(cropProposal(original, "body", start, near, { scale }).guideY).toBeNull();
    }
    expect(cropProposal(original, "body", start, point(380, -98), { scale, videoCenterY }))
      .toEqual({ crop: { x: 480, y: 502, width: 320 }, guideX: 640, guideY: 592 });
  });

  it.each(roles)("Option grows %s past the page to 2560 around its own center", role => {
    const dx = role.endsWith("e") ? 9000 : -9000;
    expect(proposedCrop({ x: 100, y: 600, width: 320 }, role, start, point(dx), { altKey: true }))
      .toEqual({ x: -1020, y: -30, width: 2560 });
    // Centered beyond the left edge, it stops shrinking while 40 units of page still show.
    expect(proposedCrop({ x: -400, y: 600, width: 640 }, role, start, point(-dx), { altKey: true }))
      .toEqual({ x: -200, y: 712.5, width: 240 });
  });
});

it("uses the actual article page bounds for movement and centered resizing", () => {
  const page = { pageWidth: 1280, pageHeight: 4800 };
  const articleCrop = { x: 480, y: 3900, width: 320 };
  expect(proposedCrop(articleCrop, "body", start, point(0, 9000), page))
    .toEqual({ x: 480, y: 4760, width: 320 });
  expect(proposedCrop(articleCrop, "se", start, point(80), { ...page, altKey: true }))
    .toEqual({ x: 400, y: 3855, width: 480 });
  expect(proposedCrop(articleCrop, "body", start, point(0, 20))).toBeNull();
});

it("can move and resize an all-highlights article crop wider than the YouTube limit", () => {
  const page = { pageWidth: 1280, pageHeight: 4800, maxCameraWidth: 12800 };
  const wide = { x: -2360, y: 0, width: 6000 };
  expect(proposedCrop(wide, "body", start, point(0, 100), page))
    .toEqual({ x: -2360, y: 100, width: 6000 });
  expect(proposedCrop(wide, "se", start, point(100), page))
    .toEqual({ x: -2360, y: 0, width: 6100 });
  expect(proposedCrop(wide, "se", start, point(10000), page)?.width).toBe(12800);
  expect(proposedCrop(wide, "body", start, point(0, 100))).toBeNull();
});
