import { isAuthoringReadOnly } from "./authoring-role.js";
import { cssZoom } from "./css-zoom.js";
import { wordElement } from "./narration-region.js";
import { fullCardTarget, insertRightChrome } from "./z20-card-order.js";
import { z20Blocks } from "./z20-model.js";
import { savedConnectors } from "./z34-connector-data.js";
import * as primary from "./z34-lane-primary.generated.js";
import * as footage from "./z34-lane-footage.generated.js";
import * as overlay from "./z34-lane-overlay.generated.js";
import * as open from "./z34-overlay-open-default.generated.js";
import * as close from "./z34-overlay-close-default.generated.js";
import * as viewerOpen from "./z34-overlay-open-role-viewer.generated.js";
import * as viewerClose from "./z34-overlay-close-role-viewer.generated.js";

export const capTemplates = role => isAuthoringReadOnly(role) ? [viewerOpen, viewerClose] : [open, close];
const exact = (nodes, attr, value) => {
  const matches = [...nodes].filter(node => node.getAttribute(attr) === value);
  return matches.length === 1 ? matches[0] : null;
};
const child = (root, attr, value) => exact(root.children, attr, value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// r36 moves each card's [data-anchor] slot down by a margin (alignPass). The
// slot's 10 px insertion zone above the card is Z35's [data-z35-card-gap]; the
// offset is this region's own element, placed above that zone.
const ALIGNED = new Set(["z30", "z31", "z32", "z33"]);
const zoneAbove = card => card.previousElementSibling?.getAttribute("data-z35-card-gap") === card.getAttribute("data-next-card-slot")
  ? card.previousElementSibling : null;

// r36 overlayMark aria, after stripAria names the row (cmRowName) instead of its number.
export function overlayCapLabel(rowName, ordinal, edge, word) {
  return "“" + rowName + "”, Graphic " + ordinal + (edge === "open" ? " starts on “" : " ends on “") + word + "”.";
}

// Use the full row and direct right-cell identity. Nested card controls and
// foreign/duplicate occurrence ids are not endpoints. A first full card is
// the target of the aggregate bracket, not a compact return chip.
export function connectorTargets(root, range, undo) {
  const block = child(root, "data-z20-block", range.rowId);
  if (!block || block.getAttribute("data-rowband") !== range.rowId ||
      block.getAttribute("data-z20-row-kind") !== "narration") return null;
  const left = child(block, "data-z20-mount", "left"), right = child(block, "data-z20-mount", "right");
  if (left?.getAttribute("data-leftcell") !== range.rowId || right?.getAttribute("data-rowid") !== range.rowId) return null;
  const prose = child(left, "data-prose", range.rowId);
  if (!prose) return null;
  const first = wordElement(prose, range.startTokenId, undo);
  const last = wordElement(prose, range.lastTokenId, undo);
  if (!first || !last) return null;
  const card = fullCardTarget(right, range.occurrenceId, range.payloadId, range.start);
  // r36 measures from the element with id cap-<slot>: the range's first open
  // bracket (Z22) or overlay cap (this region). Never a word or an estimate.
  const caps = [...prose.querySelectorAll(range.kind === "overlay" ? "[data-z34-cap]" : "[data-z22-cap]")]
    .filter(node => range.kind === "overlay"
      ? node.getAttribute("data-z34-cap") === range.occurrenceId && node.getAttribute("data-overlay-cap") === "open"
      : node.getAttribute("data-z22-slot") === range.occurrenceId && node.getAttribute("data-z22-cap") === "start");
  return { left, right, prose, first, last, card, anchor: caps[0] ?? null };
}

// r36 alignPass: each anchored card slot moves down to 14px above its cap, and
// never closer than 6px below the previous anchored slot (18px more when it has
// an in-row transition point). `items` are in card
// order with zero offsets: `top` and `height` of the slot (its zone plus the card) and
// `capTop`, all in screen pixels; `scale` is the script zoom. Returns offsets
// in CSS pixels. Each offset also moves every later slot down.
export function alignOffsets(items, scale = 1) {
  let shift = 0, floor = null;
  return items.map(item => {
    const natural = item.top + shift;
    // A card with an in-row transition point keeps 18px of room above it.
    const room = floor === null ? null : floor + (item.transition ? 18 * scale : 0);
    const target = room === null ? item.capTop - 14 * scale : Math.max(item.capTop - 14 * scale, room);
    const offset = Math.max(0, Math.round((target - natural) / scale));
    shift += offset * scale;
    floor = natural + offset * scale + item.height + 6 * scale;
    return offset;
  });
}

// r36 pins: the pin is 3px below the cap's top and the port 14px below the
// slot's top, both measured from the right cell's border box in CSS pixels.
export function pinInputs({ capTop, slotTop, cardLeft, cell, scale = 1 }) {
  const height = Math.round(cell.height / scale);
  const pinTop = Math.max(0, Math.min(height - 18, Math.round((capTop - cell.top) / scale + 3)));
  const port = Math.max(pinTop, Math.min(height - 6, Math.round((slotTop - cell.top) / scale + 14)));
  return { pinTop, port, edge: Math.round((cardLeft - cell.left) / scale) };
}

// Orthogonal lane topology and rank/nudge rules from the locked S03 renderer.
// Input geometry is measured relative to the actual right cell, in CSS pixels.
export function laneGeometry(entries, rowHeight) {
  const sorted = [...entries].sort((a, b) => Math.abs(a.pinTop - b.pinTop) < 8
    ? a.ordinal - b.ordinal : a.pinTop - b.pinTop);
  const hi = Math.min(...sorted.map(entry => entry.edge)) - 9;
  const step = sorted.length > 1 ? clamp(Math.floor((hi - 17) / (sorted.length - 1)), 2, 8) : 0;
  let previous = -999;
  return sorted.map((entry, index) => {
    const nudge = Math.max(0, Math.round(previous + 18) - entry.pinTop);
    const top = entry.pinTop + nudge;
    const stem = index === 0 ? 3 : Math.max(3, previous + 16 + 2 - entry.pinTop);
    const stemHeight = Math.max(0, nudge - stem);
    const track = sorted.length === 1 ? 19 : hi - index * step;
    const dot = Math.max(track + 3, entry.edge - 6);
    const port = clamp(entry.port, entry.pinTop, Math.max(entry.pinTop, rowHeight - 6));
    const inset = clamp(entry.pinTop + 8 + nudge - port, 5, 18);
    const elbow = Math.max(0, port + inset - entry.pinTop - 8 - nudge);
    previous = top;
    return { ...entry, top, nudge, stem, stemHeight, track, dot, elbow, width: dot + 9 };
  });
}
const px = (node, properties) => {
  for (const [key, value] of Object.entries(properties)) node.style[key] = value + "px";
};

// r36 draws "word " then the close mark: it follows the word's trailing space,
// which Z21 keeps as the word's own gap element (Z22 places its brackets so too).
function trailingGap(outer) {
  const gap = outer.nextElementSibling;
  return gap && gap.getAttribute("data-w") == null && !gap.querySelectorAll("[data-w]").length &&
    /^\s+$/u.test(gap.textContent) ? gap : null;
}
// A word Z22 wrapped in a comment highlight is placed as that wrapper.
const outerWord = word => word.parentElement?.getAttribute("data-z22-highlight") != null ? word.parentElement : word;

// The lifted cap is r36's button with its glyph span. In the read-only prose it
// is an inert span, and the glyph is generated content, so the prose text still
// equals the saved text (as Z22's brackets).
function makeCap(document, range, viewport, template, edge, label) {
  const glyph = edge === "open" ? "│" + range.ordinal : range.ordinal + "│";
  const lifted = template.instantiate(document, viewport, {
    "0:data-cap": range.occurrenceId, "0:data-overlay-cap": edge, "0:aria-label": label,
    "0.0.0:text": "", ...(edge === "open" ? { "0:id": "cap-" + range.occurrenceId } : {}),
  });
  const node = document.createElement("span");
  for (const attr of [...lifted.attributes]) if (attr.name !== "type") node.setAttribute(attr.name, attr.value);
  for (const part of [...lifted.childNodes ?? lifted.children]) node.append(part);
  node.firstElementChild?.setAttribute("data-z34-glyph", glyph);
  node.setAttribute("data-z34-cap", range.occurrenceId);
  node.setAttribute("data-z34-token", edge === "open" ? range.startTokenId : range.lastTokenId);
  return node;
}

function placeCaps(root, ranges, templates, names, viewport) {
  const document = root.ownerDocument;
  const owned = [], undo = [];
  const mark = (node, attr) => {
    if (node.getAttribute(attr) != null) return;
    node.setAttribute(attr, "");
    undo.push(() => node.removeAttribute(attr));
  };
  for (const range of ranges) {
    if (range.kind !== "overlay") continue;
    const targets = connectorTargets(root, range, undo);
    if (!targets) continue;
    for (const [index, edge] of ["open", "close"].entries()) {
      const word = index ? targets.last : targets.first;
      const after = (index ? range.endAffinity : range.startAffinity) === "after";
      const node = makeCap(document, range, viewport, templates[index], edge,
        overlayCapLabel(names.get(range.rowId), range.ordinal, edge, word.textContent));
      const outer = outerWord(word);
      if (!after) outer.before(node);
      else if (trailingGap(outer)) trailingGap(outer).after(node);
      else {
        // r36 gives the row's last word a trailing space too (Z22 may already draw it).
        if (word.getAttribute("data-z22-tail") == null) mark(word, "data-z34-tail");
        outer.after(node);
      }
      owned.push(node);
      undo.push(() => node.remove());
      // r36 wrapStyle: a word that carries an overlay mark does not wrap inside it.
      if (node.parentElement !== targets.prose) mark(node.parentElement, "data-z34-nowrap");
    }
  }
  return { owned, undo };
}

function makeLane(document, range, viewport) {
  const template = { primary, footage, overlay }[range.lane ?? range.kind];
  const node = template.instantiate(document, viewport, {
    "0:data-lane": range.occurrenceId, "0.1.0.0:text": String(range.ordinal),
  });
  for (const [attr, value] of Object.entries({ "data-z34-lane": range.occurrenceId,
    "data-z34-row": range.rowId, "data-z34-start": range.startTokenId,
    "data-z34-last": range.lastTokenId, "data-z34-appearance": String(range.start),
    "data-z34-payload": range.payloadId })) node.setAttribute(attr, value);
  node.setAttribute("aria-hidden", "true");
  return node;
}
const stemOpacity = (drawn, lit) => drawn ? lit ? "0.9" : "0.45" : "0";
function paint(node, g) {
  const [stem, pin, rail, drop, port, dot] = node.children;
  px(node, { top: g.pinTop, width: g.width });
  px(stem, { top: g.stem, height: g.stemHeight });
  stem.style.opacity = stemOpacity(g.stemHeight > 1, node.hasAttribute("data-z34-lit"));
  px(pin, { top: g.nudge });
  px(rail, { top: g.nudge + 8, width: Math.max(0, g.track - 16) });
  px(drop, { left: g.track, top: g.nudge + 8, height: g.elbow });
  px(port, { left: g.track, top: g.nudge + 8 + g.elbow, width: Math.max(0, g.dot + 7 - g.track) });
  px(dot, { left: g.dot, top: g.nudge + 5 + g.elbow });
}
const usable = box => [box.top, box.left, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0;

// Z52 can move a cap while the saved document and mounted cards stay intact.
// Refresh just that row's geometry; never remount or resolve saved words again.
const mountedRows = new WeakMap();
export function refreshConnectorRow(root, rowId) {
  mountedRows.get(root)?.(rowId);
}

function measureOffsets(items, scale) {
  let shift = 0;
  return alignOffsets(items.map(item => {
    const slot = item.slot.getBoundingClientRect(), card = item.card.getBoundingClientRect();
    // Remove the flow contribution of this and all preceding spacers to
    // recover the natural slot position without resetting the live DOM.
    shift += item.offset * scale;
    return { top: slot.top - shift, height: card.bottom - slot.top, capTop: item.cap.getBoundingClientRect().top,
      transition: item.range.transition };
  }), scale);
}
function applyOffsets(items, offsets, initialize = false) {
  items.forEach((item, i) => {
    if (initialize || item.offset !== offsets[i]) item.spacer.style.height = offsets[i] + "px";
    item.offset = offsets[i];
  });
}
function measureLanes(right, scale, items) {
  const box = right.getBoundingClientRect();
  const entries = items.flatMap(item => {
    const card = item.card.getBoundingClientRect(), cap = item.cap.getBoundingClientRect();
    if (!usable(card) || !Number.isFinite(cap.top)) return [];
    const pin = pinInputs({ capTop: cap.top, slotTop: item.slot.getBoundingClientRect().top, cardLeft: card.left, cell: box, scale });
    return pin.edge < 25 ? [] : [{ range: item.range, ordinal: item.range.ordinal, offset: item.offset, ...pin }];
  });
  return entries.length ? laneGeometry(entries, Math.round(box.height / scale)) : [];
}

export function mountConnectors(root, saved, viewport, role, { inspectionRowId } = {}) {
  const validRoot = inspectionRowId === undefined ? root.id === "z20-script" :
    isAuthoringReadOnly(role) && root.getAttribute("data-z56-detail") === inspectionRowId &&
    root.children.length === 1 && root.firstElementChild.getAttribute("data-z20-block") === inspectionRowId;
  if (!validRoot || root.querySelectorAll("[data-z34-cap], [data-z34-lane], [data-z34-offset]").length) {
    throw Error("Invalid or populated Z34 root");
  }
  const ranges = savedConnectors(saved).filter(range => inspectionRowId === undefined || range.rowId === inspectionRowId);
  const names = new Map(z20Blocks(saved).filter(item => item.kind === "row").map(item => [item.id, item.name]));
  const caps = placeCaps(root, ranges, capTemplates(role), names, viewport);
  const owned = [];
  const rowsById = new Map();
  const clear = () => {
    rowsById.clear();
    for (const node of owned.splice(0)) node.remove();
  };
  const dispose = () => {
    mountedRows.delete(root);
    clear();
    while (caps.undo.length) caps.undo.pop()();
    caps.owned.length = 0;
  };
  function render(size) {
    clear();
    for (const node of caps.owned) node.setAttribute("data-df-variant", size);
    const rows = new Map();
    for (const range of ranges) {
      const targets = connectorTargets(root, range, caps.undo);
      if (!targets?.card || !targets.anchor || !ALIGNED.has(targets.card.getAttribute("data-next-card-owner"))) continue;
      const slot = zoneAbove(targets.card) ?? targets.card;
      const spacer = root.ownerDocument.createElement("div");
      spacer.setAttribute("data-z34-offset", targets.card.getAttribute("data-next-card-slot"));
      spacer.setAttribute("aria-hidden", "true");
      spacer.style.height = "0px";
      slot.before(spacer);
      owned.push(spacer);
      if (!rows.has(targets.right)) rows.set(targets.right, []);
      rows.get(targets.right).push({ range, card: targets.card, slot, spacer, cap: targets.anchor, offset: 0 });
    }
    // Measure every row, then write every row, then measure again: a write
    // between two rows' reads restyles the whole script once per row (#1876).
    // A row's numbers are all relative to its own cell, so rows are independent.
    const measured = [];
    for (const [right, found] of rows) {
      const cell = right.getBoundingClientRect();
      if (!usable(cell) || !(right.offsetWidth > 0)) continue;
      const scale = cssZoom(right, cell);
      const order = [...right.children];
      const items = found.sort((a, b) => order.indexOf(a.card) - order.indexOf(b.card));
      const offsets = measureOffsets(items, scale);
      measured.push({ right, scale, items, offsets });
    }
    for (const { items, offsets } of measured) applyOffsets(items, offsets, true);
    const lanes = measured.map(({ right, scale, items }) =>
      ({ right, items, geometry: measureLanes(right, scale, items) }));
    for (const { right, items, geometry } of lanes) {
      const nodes = new Map();
      rowsById.set(items[0].range.rowId, { right, items, nodes });
      for (const g of geometry) {
        const node = makeLane(root.ownerDocument, g.range, size);
        paint(node, g);
        owned.push(node);
        nodes.set(g.range.occurrenceId, node);
        // A settled or resized row may already have its Z35 add-visual zone.
        // Keep that flow element last; lanes are absolute-positioned siblings.
        insertRightChrome(right, node);
      }
    }
  }
  try {
    render(viewport);
    mountedRows.set(root, rowId => {
      const row = rowsById.get(rowId);
      if (!row?.nodes.size) return;
      const { right, items, nodes } = row;
      const cell = right.getBoundingClientRect();
      if (!usable(cell) || !(right.offsetWidth > 0)) return;
      const scale = cssZoom(right, cell);
      applyOffsets(items, measureOffsets(items, scale));
      for (const g of measureLanes(right, scale, items)) {
        const node = nodes.get(g.range.occurrenceId);
        if (node) paint(node, g);
      }
    });
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    resize(size) {
      try { render(size); } catch (error) { dispose(); throw error; }
    },
    // Light the lane of one saved occurrence, or none. The stem's opacity is set inline by paint().
    light(occurrenceId) {
      for (const { nodes } of rowsById.values()) for (const [id, node] of nodes) {
        const lit = id === occurrenceId;
        if (lit === node.hasAttribute("data-z34-lit")) continue;
        if (lit) node.setAttribute("data-z34-lit", ""); else node.removeAttribute("data-z34-lit");
        const stem = node.children[0];
        stem.style.opacity = stemOpacity(stem.style.opacity !== "0", lit);
      }
    },
    dispose,
  };
}
