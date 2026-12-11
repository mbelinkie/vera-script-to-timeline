// DF-34 (#1149): the Producer accepted PR #1383's named differences on
// 2026-12-09 ("Yes to all"). Differences 1-5 are recorded here, each scoped to
// the regions it was named on. These tests pin them exactly, so widening a
// mask, ignoring another property or element, moving a difference to another
// region, or locking Text small fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1149#issuecomment-7573113362";
const SIZES = { "1280x800": "1280", "1024x768": "1024" };
// Region part -> exception name part. Caps are 18x14, lane pins 16x16 (both sizes, both sides).
const CAPS = { "overlay-open.default": "open", "overlay-close.default": "close", "overlay-open.thumbs-off": "open-thumbs-off", "overlay-close.thumbs-off": "close-thumbs-off" };
const PINS = { "lane-primary.default": "pin-primary", "lane-overlay.default": "pin-overlay", "lane-footage.default": "pin-footage" };
const SIZE = { cap: [18, 14], pin: [16, 16] };

// Measured on 2026-12-11 in Playwright's Chromium 153 (CI) and Chromium 158:
// the changed pixels grown by 1 px and merged. Difference 3 is what 153 adds.
const OPEN_153 = [{ x: 3, y: 0, width: 4, height: 14 }, { x: 8, y: 0, width: 10, height: 12 }];
const CLOSE_153 = [{ x: 11, y: 0, width: 5, height: 14 }, { x: 0, y: 1, width: 10, height: 11 }];
const CLOSE_SUBPIXEL = [{ x: 1, y: 0, width: 9, height: 12 }];
const PIN_DIGIT = [{ x: 5, y: 3, width: 7, height: 9 }];
const C3_DIGIT_1024 = [{ x: 5, y: 2, width: 7, height: 9 }];
const RECTANGLES = {
  "z34-overlay-close-subpixel": { close: CLOSE_SUBPIXEL, "close-thumbs-off": CLOSE_SUBPIXEL },
  "z34-lane-pin-subpixel": {
    "pin-primary-1280": [{ x: 0, y: 0, width: 4, height: 3 }, { x: 5, y: 0, width: 11, height: 16 }, { x: 0, y: 13, width: 4, height: 3 }],
    "pin-overlay-1280": [{ x: 0, y: 0, width: 4, height: 4 }, { x: 5, y: 0, width: 11, height: 16 }, { x: 0, y: 12, width: 4, height: 4 }],
  },
  "z34-r36-1024-stale-alignment": {
    "pin-primary-1024": [{ x: 0, y: 0, width: 4, height: 3 }, { x: 12, y: 0, width: 4, height: 4 }, { x: 12, y: 12, width: 4, height: 4 }, { x: 0, y: 13, width: 4, height: 3 }],
    "pin-overlay-1024": [{ x: 0, y: 0, width: 4, height: 4 }, { x: 12, y: 0, width: 4, height: 4 }, { x: 0, y: 12, width: 4, height: 4 }, { x: 12, y: 12, width: 4, height: 4 }],
  },
  "z34-chromium153-text-subpixel": {
    open: OPEN_153, "open-thumbs-off": OPEN_153, close: CLOSE_153, "close-thumbs-off": CLOSE_153,
    "pin-primary-1280": [{ x: 6, y: 4, width: 5, height: 5 }],
    "pin-overlay-1280": [{ x: 7, y: 3, width: 3, height: 3 }],
    "pin-primary-1024": C3_DIGIT_1024, "pin-overlay-1024": C3_DIGIT_1024,
    "pin-footage-1280": PIN_DIGIT, "pin-footage-1024": PIN_DIGIT,
  },
};

const inputs = await loadFidelityInputs();
const z34 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z34-"));
const byId = Object.fromEntries(z34.map((exception) => [exception.id, exception]));
const regionOf = (part) => `s03.dfz-z34-${part}`;

/** The ids this PR records, in file order: per size, per region, by difference. */
function expectedIds() {
  const ids = [];
  for (const size of Object.values(SIZES)) {
    for (const name of Object.values(CAPS)) {
      ids.push(`z34-overlay-cap-inert-mark-${name}-${size}`);
      if (name.startsWith("close")) ids.push(`z34-overlay-close-subpixel-${name}-${size}`);
      ids.push(`z34-chromium153-text-subpixel-${name}-${size}`);
    }
    for (const name of Object.values(PINS)) {
      if (name !== "pin-footage") ids.push(`z34-${size === "1280" ? "lane-pin-subpixel" : "r36-1024-stale-alignment"}-${name}-${size}`);
      ids.push(`z34-chromium153-text-subpixel-${name}-${size}`);
    }
  }
  return ids;
}

test("caps and pins at rest are locked; Text small stays pending (script zoom, exact size #1449)", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z34-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z34-overlay-open.default": "locked",
    "s03.dfz-z34-overlay-close.default": "locked",
    "s03.dfz-z34-overlay-open.text-small": "pending",
    "s03.dfz-z34-overlay-close.text-small": "pending",
    "s03.dfz-z34-overlay-open.thumbs-off": "locked",
    "s03.dfz-z34-overlay-close.thumbs-off": "locked",
    "s03.dfz-z34-lane-primary.default": "locked",
    "s03.dfz-z34-lane-overlay.default": "locked",
    "s03.dfz-z34-lane-footage.default": "locked",
  });
});

test("only differences 1-5, one entry per region and size, linked to the Producer's yes", () => {
  assert.deepEqual(z34.map((exception) => exception.id), expectedIds());
  const parts = { ...CAPS, ...PINS };
  for (const exception of z34) {
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    const size = exception.id.slice(-4);
    assert.equal(SIZES[exception.viewport], size);
    const name = exception.id.replace(/^z34-(overlay-cap-inert-mark|overlay-close-subpixel|lane-pin-subpixel|r36-1024-stale-alignment|chromium153-text-subpixel)-/u, "").slice(0, -5);
    const part = Object.keys(parts).find((key) => parts[key] === name);
    assert.ok(part, exception.id);
    assert.equal(exception.region, regionOf(part));
    assert.ok(!exception.region.includes("text-small"), "Text small needs an exact-size difference (#1449), not an exception");
  }
});

test("1 overlay-cap-inert-mark: the cap's tag and its label's text only, structure only, all four cap regions", () => {
  const entries = z34.filter((exception) => exception.id.startsWith("z34-overlay-cap-inert-mark-"));
  assert.equal(entries.length, 8);
  for (const exception of entries) {
    assert.deepEqual(exception.structure, { ignoreProperties: ["button tag", "button>span:0 text"] });
    assert.equal(exception.pixels, undefined);
  }
});

test("2 overlay-close-subpixel, 4 lane-pin-subpixel, 5 r36-1024-stale-alignment: pixels only, on their named regions and sizes", () => {
  for (const [kind, table] of Object.entries(RECTANGLES)) {
    if (kind === "z34-chromium153-text-subpixel") continue;
    const entries = z34.filter((exception) => exception.id.startsWith(`${kind}-`));
    assert.equal(entries.length, kind === "z34-overlay-close-subpixel" ? 4 : 2);
    for (const exception of entries) {
      assert.equal(exception.structure, undefined, `${exception.id}: no structure is ignored`);
      const key = exception.id.slice(kind.length + 1);
      assert.deepEqual(exception.pixels.rectangles, table[key] ?? table[key.slice(0, -5)], exception.id);
    }
  }
  for (const exception of z34.filter((entry) => entry.id.startsWith("z34-overlay-close-subpixel-"))) {
    assert.match(exception.region, /overlay-close\./u);
  }
  for (const exception of z34.filter((entry) => entry.id.startsWith("z34-lane-pin-subpixel-"))) {
    assert.equal(exception.viewport, "1280x800");
    assert.match(exception.region, /lane-(primary|overlay)\.default$/u, "c3 pins only");
  }
  for (const exception of z34.filter((entry) => entry.id.startsWith("z34-r36-1024-stale-alignment-"))) {
    assert.equal(exception.viewport, "1024x768");
    assert.match(exception.region, /lane-(primary|overlay)\.default$/u, "the footage pin matches at 1024");
  }
});

test("3 chromium153-text-subpixel: the glyph boxes' sub-pixel sizes and Chromium 153's extra pixels only", () => {
  const entries = z34.filter((exception) => exception.id.startsWith("z34-chromium153-text-subpixel-"));
  assert.equal(entries.length, 14);
  for (const exception of entries) {
    const key = exception.id.slice("z34-chromium153-text-subpixel-".length);
    const table = RECTANGLES["z34-chromium153-text-subpixel"];
    assert.deepEqual(exception.pixels.rectangles, table[key] ?? table[key.slice(0, -5)], exception.id);
    assert.deepEqual(exception.structure.ignoreProperties, exception.region.includes("-lane-")
      ? ["span>span:0 box.width", "span>span:0 box.x"]
      : ["button box.width", "button>span:0 box.height", "button>span:0 box.width", "button>span:0 box.y"]);
  }
});

test("every mask stays inside its region, and together under 82% of it", () => {
  for (const region of new Set(z34.map((exception) => exception.region))) {
    for (const viewport of Object.keys(SIZES)) {
      const [width, height] = region.includes("-lane-") ? SIZE.pin : SIZE.cap;
      const covered = new Set();
      for (const exception of z34.filter((entry) => entry.region === region && entry.viewport === viewport)) {
        for (const r of exception.pixels?.rectangles ?? []) {
          assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= width && r.y + r.height <= height, exception.id);
          for (let y = r.y; y < r.y + r.height; y += 1) for (let x = r.x; x < r.x + r.width; x += 1) covered.add(y * width + x);
        }
      }
      assert.ok(covered.size * 100 < width * height * 82, `${region} ${viewport}: ${covered.size} of ${width * height} px masked`);
    }
  }
});
