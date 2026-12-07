import { savedConnectors } from "./z34-connector-data.js";
import * as primary from "./z34-lane-primary.generated.js";
import * as footage from "./z34-lane-footage.generated.js";
import * as overlay from "./z34-lane-overlay.generated.js";
import * as open from "./z34-overlay-open-default.generated.js";
import * as close from "./z34-overlay-close-default.generated.js";
import * as viewerOpen from "./z34-overlay-open-role-viewer.generated.js";
import * as viewerClose from "./z34-overlay-close-role-viewer.generated.js";

export const capTemplates = role => role === "viewer" ? [viewerOpen, viewerClose] : [open, close];
const exact = (nodes, attr, value) => {
  const matches = [...nodes].filter(node => node.getAttribute(attr) === value);
  return matches.length === 1 ? matches[0] : null;
};
const byAttr = (root, attr, value) => exact(root.querySelectorAll("[" + attr + "]"), attr, value);
const child = (root, attr, value) => exact(root.children, attr, value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// Use the full row and direct right-cell identity. Nested card controls and
// foreign/duplicate occurrence ids are not endpoints. A first full card is
// the target of the aggregate bracket, not a compact return chip.
export function connectorTargets(root, range) {
  const block = child(root, "data-z20-block", range.rowId);
  if (!block || block.getAttribute("data-rowband") !== range.rowId ||
      block.getAttribute("data-z20-row-kind") !== "narration") return null;
  const left = child(block, "data-z20-mount", "left"), right = child(block, "data-z20-mount", "right");
  if (left?.getAttribute("data-leftcell") !== range.rowId || right?.getAttribute("data-rowid") !== range.rowId) return null;
  const prose = child(left, "data-prose", range.rowId);
  if (!prose) return null;
  const first = byAttr(prose, "data-w", range.startTokenId), last = byAttr(prose, "data-w", range.lastTokenId);
  if (!first || !last) return null;
  const cards = [...right.children].filter(node => node.getAttribute("data-slot") === range.occurrenceId);
  let card = cards.length === 1 ? cards[0] : null;
  if (card) {
    for (const attr of ["data-z32-payload", "data-z33-payload", "data-z31-payload", "data-next-card-payload"]) {
      const payload = card.getAttribute(attr);
      if (payload !== null && payload !== range.payloadId) card = null;
      if (!card) break;
    }
  }
  if (card && (card.getAttribute("data-z32-row") ?? range.rowId) !== range.rowId) card = null;
  if (card && (card.getAttribute("data-next-card-start") ?? String(range.start)) !== String(range.start)) card = null;
  if (card && card.hasAttribute("data-z35-return")) card = null;
  // Primary bracket owner may expose the cap id; if missing use the actual
  // exact first word, not a fabricated cap or an approximate media time.
  const cap = [...prose.querySelectorAll("[data-cap]")].filter(node =>
    !node.hasAttribute("data-overlay-cap") &&
    (node.getAttribute("id") === "cap-" + range.rowId + "-" + range.occurrenceId ||
      node.getAttribute("data-z22-slot") === range.occurrenceId && node.getAttribute("data-z22-edge") === "open"));
  return { left, right, first, last, card: cap.length > 1 ? null : card, anchor: cap.length === 1 ? cap[0] : first };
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
function makeCap(document, range, viewport, template, edge) {
  const ordinal = String(range.ordinal);
  const values = { "0:data-cap": range.occurrenceId, "0:data-overlay-cap": edge,
    "0:aria-label": "Graphic " + ordinal + (edge === "open" ? " starts" : " ends") + " (read only)",
    "0.0.0:text": edge === "open" ? "│" + ordinal : ordinal + "│" };
  if (edge === "open") values["0:id"] = "cap-" + range.rowId + "-" + range.occurrenceId;
  const node = template.instantiate(document, viewport, values);
  node.setAttribute("aria-disabled", "true");
  node.setAttribute("data-z34-cap", range.occurrenceId);
  node.setAttribute("data-z34-token", edge === "open" ? range.startTokenId : range.lastTokenId);
  // Keep saved prose and its word nodes untouched. Place the independent
  // overlay chrome at its measured word edge within the existing left cell.
  node.style.position = "absolute";
  return node;
}
function makeLane(document, range, viewport) {
  const template = { primary, footage, overlay }[range.kind];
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
function paint(node, g) {
  const [stem, pin, rail, drop, port, dot] = node.children;
  px(node, { top: g.pinTop, width: g.width });
  px(stem, { top: g.stem, height: g.stemHeight });
  stem.style.opacity = g.stemHeight > 1 ? "0.45" : "0";
  px(pin, { top: g.nudge });
  px(rail, { top: g.nudge + 8, width: Math.max(0, g.track - 16) });
  px(drop, { left: g.track, top: g.nudge + 8, height: g.elbow });
  px(port, { left: g.track, top: g.nudge + 8 + g.elbow, width: Math.max(0, g.dot + 7 - g.track) });
  px(dot, { left: g.dot, top: g.nudge + 5 + g.elbow });
}
const usable = box => [box.top, box.left, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0;

export function mountConnectors(root, saved, viewport, role) {
  if (root.id !== "z20-script" || root.querySelectorAll("[data-z34-cap], [data-z34-lane]").length) throw Error("Invalid or populated Z34 root");
  const ranges = savedConnectors(saved), templates = capTemplates(role);
  const owned = [];
  const clear = () => { for (const node of owned.splice(0)) node.remove(); };
  function render(size) {
    clear();
    try {
      const rows = new Map();
      for (const range of ranges) {
        const targets = connectorTargets(root, range);
        if (!targets) continue;
        const { left, right, first, last, card } = targets;
        let anchor = targets.anchor;
        const firstBox = first.getBoundingClientRect(), lastBox = last.getBoundingClientRect();
        if (!usable(firstBox) || !usable(lastBox)) continue;
        if (range.kind === "overlay") {
          const leftBox = left.getBoundingClientRect();
          if (!usable(leftBox)) continue;
          const leftScale = left.offsetHeight > 0 ? leftBox.height / left.offsetHeight : 1;
          for (const [i, edge] of ["open", "close"].entries()) {
            const node = makeCap(root.ownerDocument, range, size, templates[i], edge);
            owned.push(node);
            left.append(node);
            const word = i ? lastBox : firstBox, after = (i ? range.endAffinity : range.startAffinity) === "after";
            const x = after ? word.left + word.width : word.left - node.getBoundingClientRect().width;
            px(node, { left: Math.max(0, (x - leftBox.left) / leftScale), top: (word.top - leftBox.top) / leftScale });
            if (!i) anchor = node;
          }
        }
        if (!card) continue;
        const cell = right.getBoundingClientRect(), box = card.getBoundingClientRect(), cap = anchor.getBoundingClientRect();
        if (!usable(cell) || !usable(box) || !Number.isFinite(cap.top)) continue;
        const scale = right.offsetHeight > 0 ? cell.height / right.offsetHeight : 1;
        const edge = Math.round((box.left - cell.left) / scale);
        if (!Number.isFinite(scale) || scale <= 0 || edge < 25) continue;
        const rowHeight = cell.height / scale;
        const pinTop = clamp(Math.round((cap.top - cell.top) / scale + 3), 0, Math.max(0, rowHeight - 18));
        const entry = { range, ordinal: range.ordinal, pinTop, edge, port: Math.round((box.top - cell.top) / scale + 14) };
        if (!rows.has(right)) rows.set(right, { rowHeight, entries: [] });
        rows.get(right).entries.push(entry);
      }
      for (const [right, { rowHeight, entries }] of rows) for (const g of laneGeometry(entries, rowHeight)) {
        const node = makeLane(root.ownerDocument, g.range, size);
        paint(node, g);
        owned.push(node);
        // A settled or resized row may already have its Z35 add-visual zone.
        // Keep that flow element last; lanes are absolute-positioned siblings.
        const addzone = Array.from(right.children).find(child => child.hasAttribute("data-addzone"));
        if (addzone) right.insertBefore(node, addzone);
        else right.append(node);
      }
    } catch (error) {
      clear();
      throw error;
    }
  }
  render(viewport);
  return { resize: render, dispose: clear };
}
