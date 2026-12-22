// DF-31 (#1146): the Producer said yes to all of PR #1370's named differences
// on 2026-12-09. Only the narrated card at 1280x800 is fully explained by
// them today (exceptions 1-3), so only that pair is recorded. These tests pin
// the entries exactly, so widening a mask, adding an ignored property or
// locking a z31 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRgba, exceptionsFor, loadFidelityInputs, maskRectangles } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7573112690";
const NRQ30 = "s03.dfz-z31-nrq30.default";
// Measured on 2026-12-11: the changed pixels grown by 1 px, one rectangle per connected patch.
const EXPECTED = {
  "z31-footage-title-real-1280": {
    rectangles: [{ x: 128, y: 37, width: 83, height: 14 }, { x: 213, y: 37, width: 31, height: 12 }, { x: 128, y: 53, width: 102, height: 14 }],
    ignoreProperties: ["div aria.aria-label", "div>div:1>div:1>span:0>span:0 text", "div>div:1>div:1>span:0>span:0 box.width"],
  },
  "z31-footage-picture-real-1280": {
    rectangles: [{ x: 11, y: 34, width: 111, height: 63 }],
    ignoreProperties: ["div>div:1>span:0 style.background-image"],
  },
  "z31-footage-excerpt-real-1280": {
    rectangles: [],
    ignoreProperties: ["div>div:1>span:0 aria.aria-label"],
  },
};
// The narrated card at 1280x800, and its picture and headline areas in that crop.
const CARD = { x: 0, y: 0, width: 267, height: 115 };
const PICTURE = { x: 11, y: 34, width: 111, height: 63 };
const HEADLINE = { x: 128, y: 37, width: 116, height: 30 };

const inside = (r, box) => r.x >= box.x && r.y >= box.y && r.x + r.width <= box.x + box.width && r.y + r.height <= box.y + box.height;

const inputs = await loadFidelityInputs();
const all = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z31-"));
const z31 = all.filter((entry) => !entry.id.startsWith("z31-size-") && !/^z31-k[12]-/u.test(entry.id));
const polish = all.filter(entry => /^z31-k[12]-/u.test(entry.id));

test("every z31 region stays pending: no card is fully explained at both sizes", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z31-"));
  assert.equal(regions.length, 16);
  for (const region of regions) assert.equal(region.status, "pending", region.id);
});

test("exceptions 1-3: the narrated card at 1280x800 only, linked to the Producer's yes", () => {
  assert.deepEqual(z31.map((exception) => exception.id), Object.keys(EXPECTED));
  for (const exception of z31) {
    const expected = EXPECTED[exception.id];
    assert.equal(exception.region, NRQ30);
    assert.equal(exception.viewport, "1280x800");
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.deepEqual(exception.pixels?.rectangles ?? [], expected.rectangles);
    assert.deepEqual(exception.structure?.ignoreProperties ?? [], expected.ignoreProperties);
    for (const property of exception.structure.ignoreProperties) {
      assert.match(property, /^div(>\S+)? \S+$/u, "every ignored property is scoped to one element");
    }
    for (const r of exception.pixels?.rectangles ?? []) assert.ok(inside(r, CARD));
  }
});

test("the masks cover only the picture and the headline", () => {
  const byId = Object.fromEntries(z31.map((exception) => [exception.id, exception]));
  for (const r of byId["z31-footage-picture-real-1280"].pixels.rectangles) assert.ok(inside(r, PICTURE));
  for (const r of byId["z31-footage-title-real-1280"].pixels.rectangles) assert.ok(inside(r, HEADLINE));
});

// CI run 48770785934. The size alone never excuses a pixel or a structural difference.
const pairs = [
  ["fpr1.default", "1024x768", 226, 140, 233],
  ["fpr2.default", "1024x768", 226, 163, 233],
  ["fpr3.default", "1024x768", 226, 163, 233],
  ["nrq30.default", "1024x768", 204, 143, 126],
  ["fpr1.default", "1280x800", 297, 132, 248],
  ["fpr2.default", "1280x800", 297, 155, 248],
  ["fpr3.default", "1280x800", 297, 155, 248],
];

test("approved card heights are directional and scoped to the measured viewport", () => {
  assert.equal(all.length, z31.length + polish.length + pairs.length);
  for (const [card, viewport, width, design, app] of pairs) {
    const id = "z31-size-" + card + "-" + viewport;
    const entry = all.find((item) => item.id === id);
    assert.ok(entry, id);
    assert.equal(entry.region, "s03.dfz-z31-" + card);
    assert.equal(entry.viewport, viewport);
    assert.deepEqual(entry.approval, { by: "Producer", link: APPROVAL });
    assert.equal(entry.pixels, undefined);
    assert.equal(entry.structure, undefined);
    const allowed = exceptionsFor(inputs.exceptions, entry.region, viewport);
    assert.deepEqual(allowed.sizes, [{ design: [width, design], app: [width, app] }]);
  }
});

// Use the actual configured exceptions and the same mask/comparison sequence
// as the fidelity capture. These synthetic images are not visual evidence.
const image = (width, height) => ({ width, height, data: new Uint8Array(width * height * 4) });

for (const [card, viewport, width, designHeight, appHeight] of pairs) {
  test(`${card} ${viewport}: exact size does not excuse strips or corner pixels`, () => {
    const region = "s03.dfz-z31-" + card;
    const { sizes, rectangles } = exceptionsFor(inputs.exceptions, region, viewport);
    const compare = (design, app) => compareRgba(maskRectangles(design, rectangles),
      maskRectangles(app, rectangles), { sizes, rectangles });
    const design = image(width, designHeight);
    const app = image(width, appHeight);
    const strip = width * Math.abs(appHeight - designHeight);
    const exact = compare(design, app);
    assert.equal(exact.geometryMatch, true);
    assert.deepEqual(exact.acceptedSize, { design: [width, designHeight], app: [width, appHeight] });
    assert.equal(exact.changedPixels, strip);
    assert.equal(exact.pixelIdentical, false);

    // RGB changes in the two top corners remain unapproved, not masked.
    app.data[0] = 1;
    app.data[(width - 1) * 4] = 1;
    const corners = compare(design, app);
    assert.equal(corners.changedPixels, strip + 2);
    assert.equal(corners.pixelIdentical, false);

    assert.equal(compare(design, image(width, appHeight + 1)).geometryMatch, false);
    assert.equal(compare(design, image(width + 1, appHeight)).geometryMatch, false);
    assert.equal(compare(image(width, designHeight + 1), app).geometryMatch, false);
    assert.equal(compare(app, design).geometryMatch, false);
    const otherViewport = viewport === "1280x800" ? "1024x768" : "1280x800";
    const other = exceptionsFor(inputs.exceptions, region, otherViewport);
    assert.equal(compareRgba(design, app, other).geometryMatch, false);
  });
}

// Linux CI 49732931329; pin every named exception to the measured crop and scope.
const POLISH = {
  "z31-k1-saved-marker-1280x800": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1280x800",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 101,
          "y": 10,
          "width": 14,
          "height": 18
        }
      ]
    },
    "structure": {
      "ignoreProperties": [
        "div>div:0>button:1 aria.aria-label",
        "div>div:0>button:1 box.width",
        "div>div:0>button:1>span:0 text",
        "div>div:0>button:1>span:0 box.width",
        "div>div:0>span:2 box.width",
        "div>div:0>span:2 box.x"
      ]
    }
  },
  "z31-k1-verified-thumbnail-1280x800": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1280x800",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 11,
          "y": 36,
          "width": 109,
          "height": 61
        }
      ]
    }
  },
  "z31-k1-saved-excerpt-aria-1280x800": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1280x800",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "structure": {
      "ignoreProperties": [
        "div aria.aria-label",
        "div>div:1>span:0 aria.aria-label"
      ]
    }
  },
  "z31-k2-verified-thumbnail-1280x800": {
    "region": "s03.dfz-z31-k2.default",
    "viewport": "1280x800",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 13,
          "y": 36,
          "width": 106,
          "height": 1
        },
        {
          "x": 13,
          "y": 94,
          "width": 1,
          "height": 1
        }
      ],
      "limit": {
        "changedPixels": 107,
        "maxChannelDelta": 3
      }
    }
  },
  "z31-k2-saved-excerpt-aria-1280x800": {
    "region": "s03.dfz-z31-k2.default",
    "viewport": "1280x800",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "structure": {
      "ignoreProperties": [
        "div aria.aria-label",
        "div>div:1>span:0 aria.aria-label"
      ]
    }
  },
  "z31-k1-saved-marker-1024x768": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1024x768",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 93,
          "y": 10,
          "width": 22,
          "height": 18
        }
      ]
    },
    "structure": {
      "ignoreProperties": [
        "div>div:0>button:1 aria.aria-label",
        "div>div:0>button:1 box.width",
        "div>div:0>button:1>span:0 text",
        "div>div:0>button:1>span:0 box.width",
        "div>div:0>span:2 box.width",
        "div>div:0>span:2 box.x"
      ]
    }
  },
  "z31-k1-verified-thumbnail-1024x768": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1024x768",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 11,
          "y": 36,
          "width": 45,
          "height": 25
        }
      ]
    }
  },
  "z31-k1-saved-excerpt-aria-1024x768": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1024x768",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "structure": {
      "ignoreProperties": [
        "div aria.aria-label",
        "div>div:1>span:0 aria.aria-label"
      ]
    }
  },
  "z31-k2-verified-thumbnail-1024x768": {
    "region": "s03.dfz-z31-k2.default",
    "viewport": "1024x768",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 13,
          "y": 36,
          "width": 42,
          "height": 23
        }
      ],
      "limit": {
        "changedPixels": 61,
        "maxChannelDelta": 3
      }
    }
  },
  "z31-k2-saved-excerpt-aria-1024x768": {
    "region": "s03.dfz-z31-k2.default",
    "viewport": "1024x768",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7722070871"
    },
    "structure": {
      "ignoreProperties": [
        "div aria.aria-label",
        "div>div:1>span:0 aria.aria-label"
      ]
    }
  },
  "z31-k1-page-phase-text-1280x800": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1280x800",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7725850848"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 129,
          "y": 203,
          "width": 140,
          "height": 13
        }
      ]
    }
  },
  "z31-k1-page-phase-text-1024x768": {
    "region": "s03.dfz-z31-k1.default",
    "viewport": "1024x768",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7725850848"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 12,
          "y": 72,
          "width": 181,
          "height": 16
        },
        {
          "x": 11,
          "y": 95,
          "width": 170,
          "height": 15
        },
        {
          "x": 12,
          "y": 118,
          "width": 180,
          "height": 16
        },
        {
          "x": 12,
          "y": 141,
          "width": 178,
          "height": 16
        },
        {
          "x": 12,
          "y": 188,
          "width": 187,
          "height": 13
        },
        {
          "x": 11,
          "y": 211,
          "width": 154,
          "height": 13
        },
        {
          "x": 11,
          "y": 234,
          "width": 155,
          "height": 15
        },
        {
          "x": 12,
          "y": 257,
          "width": 169,
          "height": 16
        }
      ]
    }
  },
  "z31-k2-page-phase-text-1024x768": {
    "region": "s03.dfz-z31-k2.default",
    "viewport": "1024x768",
    "approval": {
      "by": "Producer",
      "link": "https://github.com/mbelinkie/vera-script-to-timeline/issues/1146#issuecomment-7725850848"
    },
    "pixels": {
      "rectangles": [
        {
          "x": 11,
          "y": 95,
          "width": 182,
          "height": 13
        },
        {
          "x": 12,
          "y": 211,
          "width": 143,
          "height": 16
        }
      ]
    }
  }
};
test("K1/K2 polish exceptions are exact and never cover card corners or duration labels", () => {
  const removedPagePhaseMasks = Object.keys(POLISH).filter((id) => id.includes("page-phase-text"));
  assert.deepEqual(removedPagePhaseMasks, [
    "z31-k1-page-phase-text-1280x800", "z31-k1-page-phase-text-1024x768", "z31-k2-page-phase-text-1024x768",
  ]);
  assert.deepEqual(polish.map(e => e.id), Object.keys(POLISH).filter((id) => !removedPagePhaseMasks.includes(id)));
  assert.deepEqual(inputs.regions.regions.filter((region) => ["s03.dfz-z31-k1.default", "s03.dfz-z31-k2.default"].includes(region.id))
    .map((region) => [region.id, region.alignPageY]), [["s03.dfz-z31-k1.default", true], ["s03.dfz-z31-k2.default", true]]);
  for (const e of polish) {
    const { id, difference, reason, ...pin } = e;
    assert.ok(difference && reason, id);
    assert.deepEqual(pin, POLISH[id], id);
    const width = e.viewport === "1280x800" ? 297 : 226;
    const height = e.region.includes("-k1.") ? (width === 297 ? 341 : 326) : (width === 297 ? 271 : 256);
    for (const r of e.pixels?.rectangles ?? []) {
      assert.ok(r.x > 8 && r.x + r.width < width - 8 && r.y > 8 && r.y + r.height < height - 20, id);
    }
    assert.ok(!e.structure?.ignoreProperties?.some(p => p.includes("span:1>span:0 box.") && p.includes("div>div:1")), id);
  }
});
