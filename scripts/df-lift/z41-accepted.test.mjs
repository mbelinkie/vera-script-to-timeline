// DF-41 (#1152): the Producer accepted PR #1413's named differences E1 to E6 on
// 2026-12-10, E5's first-logged label-colour rule included. These tests pin each
// one exactly, both the exception that records it and the app behaviour behind
// it, so widening a mask, ignoring another property or changing the rule fails
// here first. Exact sizes admit comparison, but do not mask differing pixels.
// E3 (the real logged date and newest-first order) shares the meta line's text
// with E2 and E4, so it is recorded in E2's entries and pinned by behaviour.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exceptionsFor, loadFidelityInputs } from "../visual-fidelity.mjs";
import { footageCatalogCards, labelColors, loggedDate } from "../../packages/project-service-host/browser/next/z41-library-data.js";
import { cardText } from "../../packages/project-service-host/browser/next/z41-library-footage.js";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1152#issuecomment-7585821994";
const THUMB = "div>div:0>button:0";
const META = "div>div:0>div:1>span:1>span:0";
// Measured on 2026-12-11 (Chromium 1243, bundled Inter, no hinting): the changed
// pixels grown by 1 px and merged.
const E6 = {"z41-e6-subpixel-rows-footer-used-multiple-1280":[{"x":11,"y":5,"width":31,"height":13},{"x":43,"y":5,"width":43,"height":13},{"x":0,"y":19,"width":299,"height":5}],"z41-e6-subpixel-rows-footer-used-multiple-1024":[{"x":0,"y":19,"width":259,"height":5}],"z41-e6-subpixel-rows-transcript-used-single-plain-1280":[{"x":0,"y":18,"width":22,"height":13},{"x":48,"y":18,"width":29,"height":13},{"x":97,"y":18,"width":22,"height":13},{"x":137,"y":18,"width":20,"height":13},{"x":158,"y":18,"width":32,"height":13},{"x":191,"y":18,"width":23,"height":13},{"x":250,"y":18,"width":37,"height":13},{"x":215,"y":19,"width":33,"height":12},{"x":23,"y":20,"width":24,"height":11},{"x":78,"y":20,"width":18,"height":11},{"x":121,"y":20,"width":15,"height":11}],"z41-e6-subpixel-rows-transcript-unlabeled-plain-1280":[{"x":0,"y":18,"width":16,"height":13},{"x":17,"y":18,"width":35,"height":15},{"x":71,"y":18,"width":4,"height":4},{"x":77,"y":18,"width":24,"height":13},{"x":119,"y":18,"width":30,"height":13},{"x":150,"y":18,"width":25,"height":12},{"x":186,"y":18,"width":52,"height":13},{"x":239,"y":18,"width":23,"height":13},{"x":263,"y":18,"width":19,"height":13},{"x":54,"y":20,"width":15,"height":11},{"x":103,"y":20,"width":15,"height":11},{"x":176,"y":20,"width":8,"height":11},{"x":71,"y":27,"width":4,"height":3},{"x":0,"y":35,"width":50,"height":13},{"x":52,"y":35,"width":10,"height":13},{"x":64,"y":35,"width":20,"height":13},{"x":86,"y":35,"width":38,"height":15},{"x":126,"y":35,"width":38,"height":13},{"x":166,"y":35,"width":19,"height":13},{"x":187,"y":35,"width":33,"height":15},{"x":222,"y":35,"width":4,"height":4},{"x":228,"y":35,"width":49,"height":15},{"x":222,"y":44,"width":4,"height":3},{"x":0,"y":68,"width":48,"height":13},{"x":49,"y":68,"width":20,"height":13},{"x":113,"y":68,"width":48,"height":13},{"x":163,"y":68,"width":38,"height":15},{"x":203,"y":68,"width":39,"height":15},{"x":243,"y":68,"width":22,"height":13},{"x":70,"y":70,"width":41,"height":12},{"x":0,"y":85,"width":61,"height":15},{"x":63,"y":85,"width":33,"height":13},{"x":98,"y":85,"width":49,"height":15},{"x":148,"y":85,"width":18,"height":13},{"x":167,"y":85,"width":19,"height":13},{"x":220,"y":85,"width":51,"height":15},{"x":188,"y":87,"width":31,"height":11}],"z41-e6-subpixel-rows-transcript-unlabeled-plain-1024":[{"x":0,"y":18,"width":30,"height":13},{"x":32,"y":18,"width":16,"height":13},{"x":50,"y":18,"width":35,"height":15},{"x":104,"y":18,"width":4,"height":4},{"x":110,"y":18,"width":24,"height":13},{"x":152,"y":18,"width":30,"height":13},{"x":183,"y":18,"width":25,"height":12},{"x":87,"y":20,"width":15,"height":11},{"x":136,"y":20,"width":15,"height":11},{"x":209,"y":20,"width":8,"height":11},{"x":104,"y":27,"width":4,"height":3},{"x":9,"y":68,"width":31,"height":13},{"x":41,"y":68,"width":35,"height":14},{"x":78,"y":68,"width":22,"height":13},{"x":102,"y":68,"width":4,"height":4},{"x":108,"y":68,"width":31,"height":13},{"x":171,"y":68,"width":49,"height":13},{"x":221,"y":68,"width":20,"height":13},{"x":0,"y":70,"width":7,"height":11},{"x":140,"y":70,"width":29,"height":11},{"x":102,"y":77,"width":4,"height":3}]};
// Every structure exception, exactly.
const STRUCTURE = {"z41-e1-no-picture-multiple-labels.default":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width"],"z41-e2-meta-line-multiple-labels.default":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-multiple-labels.default":["div>span:1>span:0 box.height","div>span:1>span:0 box.width","div>span:1>span:0 text"],"z41-e5-label-colour-multiple-labels.default":["div>div:0>div:1>div:2>span:0>span:0 style.background-color","div>div:0>div:1>div:2>span:1>span:0 style.background-color"],"z41-e1-no-picture-unlabeled-plain.default":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width","div>div:0>button:0 style.box-shadow"],"z41-e2-meta-line-unlabeled-plain.default":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-unlabeled-plain.default":["div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.y","div>span:1>span:2 box.y"],"z41-e1-no-picture-unlabeled.default":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width"],"z41-e2-meta-line-unlabeled.default":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-unlabeled.default":["div>span:1>mark:1 box.height","div>span:1>mark:1 box.width","div>span:1>mark:1 box.x","div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.height","div>span:1>mark:1>span:0 box.width","div>span:1>mark:1>span:0 box.x","div>span:1>mark:1>span:0 box.y","div>span:1>mark:1>span:0 text","div>span:1>span:0 box.height","div>span:1>span:0 box.width","div>span:1>span:0 text","div>span:1>span:2 box.height","div>span:1>span:2 box.width","div>span:1>span:2 text"],"z41-e1-no-picture-unused.default":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width"],"z41-e2-meta-line-unused.default":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-unused.default":["div>span:1>mark:1 box.height","div>span:1>mark:1 box.width","div>span:1>mark:1 box.x","div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.height","div>span:1>mark:1>span:0 text","div>span:1>span:0 box.height","div>span:1>span:0 box.width","div>span:1>span:0 text"],"z41-e5-label-colour-unused.default":["div>div:0>div:1>div:2>span:0>span:0 style.background-color"],"z41-e1-no-picture-unused.library-footage":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width"],"z41-e2-meta-line-unused.library-footage":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-unused.library-footage":["div>span:1>mark:1 box.height","div>span:1>mark:1 box.width","div>span:1>mark:1 box.x","div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.height","div>span:1>mark:1>span:0 text","div>span:1>span:0 box.height","div>span:1>span:0 box.width","div>span:1>span:0 text"],"z41-e5-label-colour-unused.library-footage":["div>div:0>div:1>div:2>span:0>span:0 style.background-color"],"z41-e1-no-picture-used-multiple.default":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width"],"z41-e2-meta-line-used-multiple.default":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-used-multiple.default":["div>div:0>button:0 aria.aria-label","div>div:0>div:1>button:0 aria.aria-label","div>span:1>mark:1 box.height","div>span:1>mark:1 box.width","div>span:1>mark:1 box.x","div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.height","div>span:1>mark:1>span:0 box.width","div>span:1>mark:1>span:0 box.x","div>span:1>mark:1>span:0 box.y","div>span:1>mark:1>span:0 text","div>span:1>span:0 box.height","div>span:1>span:0 box.width","div>span:1>span:0 text","div>span:1>span:2 box.width","div>span:1>span:2 box.x","div>span:1>span:2 text"],"z41-e1-no-picture-used-multiple.library-footage":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width"],"z41-e2-meta-line-used-multiple.library-footage":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-used-multiple.library-footage":["div>div:0>button:0 aria.aria-label","div>div:0>div:1>button:0 aria.aria-label","div>span:1>mark:1 box.height","div>span:1>mark:1 box.width","div>span:1>mark:1 box.x","div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.height","div>span:1>mark:1>span:0 box.width","div>span:1>mark:1>span:0 box.x","div>span:1>mark:1>span:0 box.y","div>span:1>mark:1>span:0 text","div>span:1>span:0 box.height","div>span:1>span:0 box.width","div>span:1>span:0 text","div>span:1>span:2 box.width","div>span:1>span:2 box.x","div>span:1>span:2 text"],"z41-e1-no-picture-used-single-plain.default":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width","div>div:0>button:0 style.box-shadow"],"z41-e2-meta-line-used-single-plain.default":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-used-single-plain.default":["div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.y","div>span:1>span:2 box.y"],"z41-e5-label-colour-used-single-plain.default":["div>div:0>div:1>div:2>span:0>span:0 style.background-color"],"z41-e1-no-picture-used-single.default":["div>div:0>button:0 style.background-color","div>div:0>button:0 style.background-image","div>div:0>button:0 style.border-bottom-color","div>div:0>button:0 style.border-bottom-style","div>div:0>button:0 style.border-bottom-width","div>div:0>button:0 style.border-left-color","div>div:0>button:0 style.border-left-style","div>div:0>button:0 style.border-left-width","div>div:0>button:0 style.border-right-color","div>div:0>button:0 style.border-right-style","div>div:0>button:0 style.border-right-width","div>div:0>button:0 style.border-top-color","div>div:0>button:0 style.border-top-style","div>div:0>button:0 style.border-top-width"],"z41-e2-meta-line-used-single.default":["div>div:0>div:1>span:1>span:0 box.width","div>div:0>div:1>span:1>span:0 text"],"z41-e4-logged-range-used-single.default":["div>span:1>mark:1 box.height","div>span:1>mark:1 box.width","div>span:1>mark:1 box.x","div>span:1>mark:1 box.y","div>span:1>mark:1>span:0 box.height","div>span:1>mark:1>span:0 text","div>span:1>span:0 box.height","div>span:1>span:0 box.width","div>span:1>span:0 text"],"z41-e5-label-colour-used-single.default":["div>div:0>div:1>div:2>span:0>span:0 style.background-color"]};

const inputs = await loadFidelityInputs();
const all = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z41-"));
const z41 = all.filter((entry) => !entry.id.startsWith("z41-size-"));
const byId = Object.fromEntries(z41.map((exception) => [exception.id, exception]));
const cards = ["used-multiple.default", "used-single.default", "used-single-plain.default", "unused.default",
  "unlabeled.default", "unlabeled-plain.default", "multiple-labels.default", "used-multiple.library-footage",
  "unused.library-footage"].map((part) => "s03.dfz-z41-footage-" + part);
const ofKind = (kind) => z41.filter((exception) => exception.id.startsWith("z41-" + kind + "-"));

test("the footer and transcript parts are locked; whole cards still have differences outside E1–E6", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z41-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    ...Object.fromEntries(cards.map((id) => [id, "pending"])),
    "s03.dfz-z41-footer-used-multiple.default": "locked",
    // 1px shift from DF-42's quote cards (PR #1573); relock under #1592.
    "s03.dfz-z41-footer-used-single.default": "pending",
    "s03.dfz-z41-transcript-used-single-plain.default": "locked",
    "s03.dfz-z41-transcript-unlabeled-plain.default": "locked",
  });
});

test("only the accepted differences, each linked to the Producer's yes", () => {
  assert.deepEqual(Object.keys(byId).sort(), [...Object.keys(STRUCTURE), ...Object.keys(E6)].sort());
  for (const exception of z41) assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
  for (const [id, properties] of Object.entries(STRUCTURE)) {
    assert.equal(byId[id].viewport, undefined, id);
    assert.equal(byId[id].pixels, undefined, id + " masks no pixels");
    assert.deepEqual(byId[id].structure.ignoreProperties, properties, id);
  }
});

test("E1 no picture: only the thumbnail's own styles, never its focus ring; the card says media unavailable", () => {
  assert.equal(ofKind("e1").length, cards.length);
  for (const exception of ofKind("e1")) for (const property of exception.structure.ignoreProperties) {
    assert.match(property, new RegExp("^" + THUMB + " style\\.(background|border|box-shadow)"), exception.id);
  }
  const [card] = footageCatalogCards(A, [CLIP]);
  assert.equal(card.mediaUnavailable, true);
});

test("E2 no logger name: only the meta line's text and width; the line has no name", () => {
  assert.equal(ofKind("e2").length, cards.length);
  for (const exception of ofKind("e2")) assert.deepEqual(exception.structure.ignoreProperties, [META + " box.width", META + " text"]);
  const [card] = footageCatalogCards(A, [CLIP]);
  assert.equal(cardText(card).meta, "4.8s · logged 10 Dec 2026");
});

test("E3 logged date and order: the real logged day, newest first", () => {
  const cards = footageCatalogCards(A, [{ ...CLIP, id: B, notes: "Older", createdAt: "2026-12-09T10:00:00Z" }, CLIP]);
  assert.deepEqual(cards.map((card) => card.title), ["Harbor mouth", "Older"]);
  assert.equal(loggedDate(CLIP.createdAt), "10 Dec 2026");
});

test("E4 logged range: only transcript runs and preview wording; empty mark text, 'at its logged range'", () => {
  assert.equal(ofKind("e4").length, cards.length);
  for (const exception of ofKind("e4")) for (const property of exception.structure.ignoreProperties) {
    assert.match(property, /^(div>span:1>(span:0 (text|box\.(width|height))|mark:1|span:2)|div>div:0>(div:1>)?button:0 aria\.aria-label)/, exception.id);
  }
  const [card] = footageCatalogCards(A, [CLIP]);
  assert.equal(cardText(card).preview, "Preview Harbor mouth at its logged range");
});

test("E5 label colours: only chip backgrounds; R13_HUES in the order labels were first logged", () => {
  assert.deepEqual(ofKind("e5").map((exception) => exception.region).sort(), ["multiple-labels.default", "unused.default",
    "unused.library-footage", "used-single-plain.default", "used-single.default"].map((part) => "s03.dfz-z41-footage-" + part));
  for (const exception of ofKind("e5")) for (const property of exception.structure.ignoreProperties) {
    assert.match(property, /^div>div:0>div:1>div:2>span:\d+>span:0 style\.background-color$/, exception.id);
  }
  const cards = footageCatalogCards(A, [{ ...CLIP, tags: ["Ferry", "Harbor"] },
    { ...CLIP, id: B, createdAt: "2026-12-09T10:00:00Z", tags: ["Harbor", "Sensor"] }]);
  assert.deepEqual(Object.fromEntries(labelColors(cards)), {
    Harbor: "oklch(0.56 0.12 235)", Sensor: "oklch(0.56 0.12 75)", Ferry: "oklch(0.56 0.12 20)" });
});

test("E6 rows 1 px apart: pixels only, exact masks inside each part", () => {
  const size = { "footer-used-multiple": { "1280x800": [299, 24], "1024x768": [259, 24] },
    "transcript-used-single-plain": { "1280x800": [299, 67] },
    "transcript-unlabeled-plain": { "1280x800": [299, 100], "1024x768": [259, 117] } };
  for (const [id, rectangles] of Object.entries(E6)) {
    const exception = byId[id];
    const part = exception.region.slice("s03.dfz-z41-".length, -".default".length);
    assert.equal(exception.structure, undefined, id + ": 0 structure differences");
    assert.deepEqual(exception.pixels.rectangles, rectangles, id);
    const [width, height] = size[part][exception.viewport];
    for (const r of rectangles) assert.ok(r.x + r.width <= width && r.y + r.height <= height, id + ": inside the part");
  }
});

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const CLIP = { id: "00000000-0000-4000-8000-000000000003", projectId: A, version: 1, notes: "Harbor mouth",
  englishText: "Running out through the mouth.", createdAt: "2026-12-10T10:00:00Z",
  selection: { exportStartMs: 1000, exportEndMs: 5800 }, tags: [] };

// CI run 48770785934. The size alone never excuses a pixel or a structural difference.
test("approved card heights are directional and scoped to the measured viewport", () => {
  const pairs = [
    ["footage-multiple-labels.default", "1024x768", 271, 190, 175],
    ["footage-unlabeled-plain.default", "1024x768", 271, 247, 232],
    ["footage-unlabeled.default", "1024x768", 271, 181, 166],
    ["footage-unused.default", "1024x768", 271, 207, 192],
    ["footage-unused.library-footage", "1024x768", 271, 207, 192],
    ["footage-used-multiple.default", "1024x768", 271, 231, 216],
    ["footage-used-multiple.library-footage", "1024x768", 271, 231, 216],
    ["footage-used-single-plain.default", "1024x768", 271, 231, 216],
    ["footage-used-single.default", "1024x768", 271, 231, 216],
    ["footage-multiple-labels.default", "1280x800", 311, 190, 175],
    ["footage-unlabeled-plain.default", "1280x800", 311, 214, 199],
    ["footage-unlabeled.default", "1280x800", 311, 164, 149],
    ["footage-unused.default", "1280x800", 311, 174, 159],
    ["footage-unused.library-footage", "1280x800", 311, 174, 159],
    ["footage-used-single-plain.default", "1280x800", 311, 189, 174],
    ["footage-used-single.default", "1280x800", 311, 172, 157],
  ];
  assert.equal(all.length, z41.length + pairs.length);
  for (const [card, viewport, width, design, app] of pairs) {
    const id = "z41-size-" + card + "-" + viewport;
    const entry = all.find((item) => item.id === id);
    assert.ok(entry, id);
    assert.equal(entry.region, "s03.dfz-z41-" + card);
    assert.equal(entry.viewport, viewport);
    assert.deepEqual(entry.approval, { by: "Producer", link: APPROVAL });
    assert.equal(entry.pixels, undefined);
    assert.equal(entry.structure, undefined);
    const allowed = exceptionsFor(inputs.exceptions, entry.region, viewport);
    assert.deepEqual(allowed.sizes, [{ design: [width, design], app: [width, app] }]);
  }
});
