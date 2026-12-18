import assert from "node:assert/strict";
import { test } from "node:test";
import { findDragOrigin, inspectDragGeometry } from "./z53-seed-origin.mjs";

const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
const inside = (box, x, y) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;
const viewport = rect(0, 0, 1024, 768);
const cardSelector = "[data-next-card-slot][data-next-card-payload],[data-z41-card]";
const interactive = "button,a,input,select,textarea,[contenteditable=true],[role=button],[data-z52-drag]";
function fixture({ bounds = rect(10, 10, 110, 110), clips = [], library = false, covered = false,
  control = null, connected = true, hitAt, nestedCard = false, attributes = {} } = {}) {
  const points = [];
  const other = { closest: () => null };
  const node = {
    isConnected: connected,
    getAttribute: name => attributes[name] ?? null,
    getBoundingClientRect: () => bounds,
    hasAttribute: name => name === "data-z41-card" && library,
    contains: hit => hit === node || hit === child,
    closest: selector => { assert.equal(selector, interactive); return control === "self" ? node : null; },
  };
  const child = { closest: selector => {
    if (selector === cardSelector) return nestedCard ? other : node;
    assert.equal(selector, interactive);
    return control === "self" ? node : control;
  } };
  node.ownerDocument = {
    documentElement: { clientWidth: viewport.right, clientHeight: viewport.bottom },
    elementFromPoint(x, y) {
      points.push([x, y]);
      if (![viewport, bounds, ...clips].every(box => inside(box, x, y))) return null;
      if (covered) return other;
      return hitAt ? hitAt(x, y, child, other) : child;
    },
  };
  return { node, points };
}
const control = name => ({ matches: selector => selector.split(",").includes(name) });

test("a card clipped to a five-pixel viewport strip still has a real origin", () => {
  const { node, points } = fixture({ bounds: rect(10, -95, 110, 5) });
  const point = findDragOrigin(node);
  assert.ok(point, "visible non-control strip must be sampled");
  assert.ok(inside(rect(10, 0, 110, 5), ...point));
  assert.ok(points.every(p => inside(viewport, ...p)));
});

test("sample the intersection of independent horizontal and vertical scroll clips", () => {
  const clips = [rect(104, 0, 500, 768), rect(0, 106, 1024, 200)];
  const { node, points } = fixture({ clips });
  const point = findDragOrigin(node, clips);
  const intersection = rect(104, 106, 110, 110);
  assert.ok(point, "visible corner inside both scroll clips must be sampled");
  assert.ok(inside(intersection, ...point));
  assert.ok(points.every(p => inside(intersection, ...p)));
});

test("an overlay intercepting all points is never accepted", () => {
  const { node, points } = fixture({ covered: true });
  assert.equal(findDragOrigin(node), null);
  assert.ok(points.length > 0, "the negative must exercise real hit testing");
});

test("a partly covered card can use another real hit but not the overlay", () => {
  const { node } = fixture({ hitAt: (x, y, child, other) => x < 85 ? other : child });
  const point = findDragOrigin(node);
  assert.ok(point && point[0] >= 85);
});

test("nested title and thumbnail controls are legal only for Library cards", () => {
  for (const name of ["[data-ftitle]", "[data-fthumb]"]) {
    assert.equal(findDragOrigin(fixture({ control: control(name) }).node), null);
    assert.ok(findDragOrigin(fixture({ library: true, control: control(name) }).node));
  }
});

test("other nested controls remain forbidden, including on Library cards", () => {
  for (const name of interactive.split(",")) {
    for (const library of [false, true]) {
      assert.equal(findDragOrigin(fixture({ library, control: control(name) }).node), null);
    }
  }
});

test("a card that is itself the closest control remains a legal origin", () => {
  for (const library of [false, true]) {
    assert.ok(findDragOrigin(fixture({ library, control: "self" }).node));
  }
});

test("no hit test on detached, zero-area or disjoint-clipped geometry", () => {
  for (const options of [
    { connected: false },
    { bounds: rect(10, 10, 10, 110) },
    { bounds: rect(10, 10, 110, 10) },
    { bounds: rect(10, -100, 110, 0) },
    { clips: [rect(110, 0, 200, 200)] },
    { clips: [rect(0, 0, 50, 100), rect(60, 0, 100, 100)] },
  ]) {
    const { node, points } = fixture(options);
    assert.equal(findDragOrigin(node, options.clips), null);
    assert.deepEqual(points, []);
  }
});

test("the live hit must still be the pinned card, not a nested or substituted card", () => {
  const expected = { "data-z41-card": "clip-a", "data-z41-project": "project-a", "data-z41-version": "1" };
  const { node } = fixture({ library: true, attributes: expected });
  assert.ok(inspectDragGeometry(node, { expected }).point);
  assert.throws(() => inspectDragGeometry(node, { expected: { ...expected, "data-z41-version": "2" } }), /identity changed/);
  assert.equal(findDragOrigin(fixture({ nestedCard: true }).node), null);
});

test("clipping uses live ancestor client bounds and independent overflow axes", () => {
  const { node } = fixture();
  const ancestor = (box, style, parentElement = null) => ({
    getBoundingClientRect: () => box, style, parentElement,
    clientLeft: 2, clientTop: 3, clientWidth: 40, clientHeight: 40,
    scrollLeft: 4, scrollTop: 8,
  });
  const outer = ancestor(rect(0, 103, 100, 160), { overflowX: "visible", overflowY: "hidden" });
  const inner = ancestor(rect(102, 0, 160, 100), { overflowX: "auto", overflowY: "visible" }, outer);
  node.parentElement = inner;
  node.ownerDocument.defaultView = { getComputedStyle: element => element.style };
  const snapshot = inspectDragGeometry(node);
  assert.deepEqual(snapshot.source.visible, { left: 104, top: 106, right: 110, bottom: 110 });
  assert.deepEqual(snapshot.source.ancestors.map(a => a.scroll), [[4, 8], [4, 8]]);
  assert.ok(snapshot.point && inside(snapshot.source.visible, ...snapshot.point));
});

test("a hover change invalidates the actual pointer even when another legal origin exists", () => {
  let hover = false;
  const { node } = fixture({ hitAt: (x, y, child, other) => hover && x < 85 ? other : child });
  const pointer = findDragOrigin(node);
  assert.ok(inspectDragGeometry(node, { pointer }).pointerLegal);
  hover = true;
  const snapshot = inspectDragGeometry(node, { pointer });
  assert.equal(snapshot.pointerLegal, false);
  assert.ok(snapshot.point && snapshot.point[0] >= 85);
});

test("the live destination requires the same committed word offsets and an uncovered prose hit", () => {
  const { node } = fixture();
  const word = { selector: '[data-prose="row"]', text: "one two three", startOffset: 4, endOffset: 7 };
  const text = {}, prose = { isConnected: true, textContent: word.text, contains: hit => hit === text,
    getBoundingClientRect: () => rect(200, 100, 400, 150) };
  let covered = false;
  const range = { commonAncestorContainer: text, startContainer: text, endContainer: text,
    startOffset: 4, endOffset: 7, toString: () => "two",
    getClientRects: () => [rect(250, 110, 275, 125)] };
  const doc = node.ownerDocument, originHit = doc.elementFromPoint;
  doc.querySelector = selector => selector === word.selector ? prose : null;
  doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => range });
  doc.createRange = () => {
    let end;
    return { selectNodeContents: () => {}, setEnd: (element, at) => { end = at; }, toString: () => word.text.slice(0, end) };
  };
  doc.elementFromPoint = (x, y) => inside(rect(200, 100, 400, 150), x, y) ? (covered ? null : text) : originHit(x, y);
  const read = () => inspectDragGeometry(node, { word, selected: true });
  assert.deepEqual(read().wordPoint, [262.5, 117.5]);
  assert.equal(read().selectionMatches, true);
  covered = true;
  assert.equal(read().wordPoint, null);
  assert.equal(read().selectionMatches, true);
  covered = false;
  range.startOffset = 0;
  assert.equal(read().wordPoint, null);
  assert.equal(read().selectionMatches, false);
});
