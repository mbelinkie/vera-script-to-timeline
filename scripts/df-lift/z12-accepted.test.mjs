// DF-12 (#1140): the footer locks with the Producer's three named differences.
// 1-2 (2026-12-09, #1140#issuecomment-7573106640): Runtime shows r36's no-pace
//   wording, and picture changes read 50 against 52 (seed row s11).
// 3 (2026-12-10, #1140#issuecomment-7603918895): footer corner antialiasing,
//   at most 21 pixels, each off by at most 9/255.
// These tests pin each entry exactly, so widening a mask, an ignored property
// or the corner limits fails here first. The gate itself enforces the corner
// limits inside their rectangles (checkMaskLimits).
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const REGION = "s03.dfz-footer.default";
const VALUES = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1140#issuecomment-7573106640";
const CORNERS = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1140#issuecomment-7603918895";
const PRODUCER_LIMIT = { changedPixels: 21, maxChannelDelta: 9 };
// The footer crop at each size, and the right-hand zone (picture count and runtime button).
const SIZES = {
  "1280x800": { footer: { width: 1278, height: 55 }, zone: { x: 628, width: 533 } },
  "1024x768": { footer: { width: 1022, height: 53 }, zone: { x: 386, width: 533 } },
};
// Measured 2026-12-11 on main 00310209: changed pixels grown by 1 px. #1921's approved Preview button (89 px, in the empty
// fifth zone) moves the zone left by its width; each mask moved with it and kept its size.
const MASKS = {
  "1280x800": { count: { x: 628, y: 21, width: 237, height: 15 }, runtime: { x: 846, y: 8, width: 307, height: 40 } },
  "1024x768": { count: { x: 386, y: 21, width: 229, height: 15 }, runtime: { x: 596, y: 7, width: 307, height: 40 } },
};
const ZONE = "div>div:3";
const RUNTIME = [
  "div>div:1 box.width", "div>div:1>div:0 box.width", "div>div:2 box.x",
  `${ZONE} box.width`, `${ZONE} box.x`,
  `${ZONE}>p:0 box.x`, `${ZONE}>p:0>span:0 box.x`, `${ZONE}>p:0>span:0>span:0 box.x`,
  `${ZONE}>button:1 aria.aria-label`, `${ZONE}>button:1 box.width`, `${ZONE}>button:1 box.x`,
  `${ZONE}>button:1>span:0 box.width`, `${ZONE}>button:1>span:0 box.x`,
  `${ZONE}>button:1>span:0>span:0 text`, `${ZONE}>button:1>span:0>span:0 box.width`, `${ZONE}>button:1>span:0>span:0 box.x`,
  `${ZONE}>button:1>span:1 box.width`, `${ZONE}>button:1>span:1 box.x`,
  `${ZONE}>button:1>span:1>span:0 text`, `${ZONE}>button:1>span:1>span:0 box.width`, `${ZONE}>button:1>span:1>span:0 box.x`,
];
const PICTURE = [`${ZONE}>p:0 box.width`, `${ZONE}>p:0>span:0 box.width`, `${ZONE}>p:0>span:0>span:0 text`, `${ZONE}>p:0>span:0>span:0 box.width`];

const inputs = await loadFidelityInputs();
const z12 = inputs.exceptions.exceptions.filter((exception) => exception.region === REGION || exception.id.startsWith("z12-"));
const byId = Object.fromEntries(z12.map((exception) => [exception.id, exception]));
const tag = (viewport) => viewport.split("x")[0];
const inside = (r, box) => r.x >= box.x && r.y >= box.y && r.x + r.width <= box.x + box.width && r.y + r.height <= box.y + box.height;

test("the footer and section stay locked; scroller and row frame remain pending until both sizes match", () => {
  const status = (id) => inputs.regions.regions.find((region) => region.id === id)?.status;
  assert.equal(status(REGION), "locked");
  assert.equal(status("s03.dfz-z20-section.default"), "locked");
  assert.equal(status("s03.dfz-page-scroller.default"), "pending");
  assert.equal(status("s03.dfz-z20-row-frame.default"), "pending");
});

test("#1649 scroller and row frame have no approved exceptions", () => {
  const regions = new Set(["s03.dfz-page-scroller.default", "s03.dfz-z20-row-frame.default"]);
  assert.deepEqual(inputs.exceptions.exceptions.filter((exception) => regions.has(exception.region)), []);
});

test("the footer has exactly the three accepted differences at each size, linked to the Producer", () => {
  assert.deepEqual(Object.keys(byId).sort(), Object.keys(SIZES).flatMap((viewport) => [
    `z12-footer-corner-antialiasing-${tag(viewport)}`,
    `z12-footer-picture-changes-seed-s11-${tag(viewport)}`,
    `z12-footer-runtime-no-pace-${tag(viewport)}`,
  ]).sort());
  for (const exception of z12) {
    assert.equal(exception.region, REGION, exception.id);
    assert.ok(Object.hasOwn(SIZES, exception.viewport), `${exception.id} applies at one size only`);
    const link = exception.id.includes("corner") ? CORNERS : VALUES;
    assert.deepEqual(exception.approval, { by: "Producer", link }, exception.id);
  }
});

test("differences 1 and 2: the runtime and the picture count, masked inside the right-hand zone only", () => {
  for (const [viewport, { footer, zone }] of Object.entries(SIZES)) {
    const runtime = byId[`z12-footer-runtime-no-pace-${tag(viewport)}`];
    const picture = byId[`z12-footer-picture-changes-seed-s11-${tag(viewport)}`];
    assert.deepEqual(runtime.pixels, { rectangles: [MASKS[viewport].runtime] });
    assert.deepEqual(picture.pixels, { rectangles: [MASKS[viewport].count] });
    assert.deepEqual(runtime.structure, { ignoreProperties: RUNTIME });
    assert.deepEqual(picture.structure, { ignoreProperties: PICTURE });
    for (const r of [MASKS[viewport].runtime, MASKS[viewport].count]) {
      assert.ok(inside(r, { x: zone.x, y: 0, width: zone.width, height: footer.height }), `${viewport}: inside the zone`);
    }
    for (const property of [...RUNTIME, ...PICTURE]) {
      assert.match(property, /^div>\S+ \S+$/u, "every ignored property is scoped to one element");
    }
  }
});

test("difference 3: corner antialiasing, both bottom corners, at most 21 px each off by at most 9/255", () => {
  for (const [viewport, { footer }] of Object.entries(SIZES)) {
    const corners = byId[`z12-footer-corner-antialiasing-${tag(viewport)}`];
    assert.equal(corners.structure, undefined, "pixels only");
    assert.deepEqual(corners.pixels.limit, PRODUCER_LIMIT, "exactly the Producer's limits, never wider");
    assert.deepEqual(corners.pixels.rectangles, [
      { x: 0, y: footer.height - 9, width: 7, height: 9 },
      { x: footer.width - 7, y: footer.height - 9, width: 7, height: 9 },
    ]);
  }
});
