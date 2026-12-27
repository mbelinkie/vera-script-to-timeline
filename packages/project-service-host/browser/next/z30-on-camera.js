import { showPresenterOnCards } from "./presenter-image.js";
import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { insertCard } from "./z20-card-order.js";
import * as wide from "./z30-oc-wide.generated.js";
import * as tight from "./z30-oc-tight.generated.js";
import * as viewerWide from "./z30-oc-viewer-wide.generated.js";
import * as viewerTight from "./z30-oc-viewer-tight.generated.js";
import { fullCameraCards } from "./z30-on-camera-data.js";
import { z20Blocks } from "./z20-model.js";

export const cameraViewer = savedProject => isAuthoringReadOnly(scriptPageRole(savedProject));
export const cameraTemplates = viewer => viewer ? [viewerWide, viewerTight] : [wide, tight];

// r36's presenter picture for each framing (SIL_WIDE, SIL_TIGHT and svgUri in S03
// Integrated Authoring r36). It is the design's own drawing of the framing, not sample media.
const svgUri = inner => "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90">' + inner + "</svg>");
export const PRESENTER = {
  wide: svgUri('<rect width="160" height="90" fill="#2b3038"/><path d="M0 71h160" stroke="#3f4650" stroke-width="2"/>' +
    '<path d="M9 9h13M9 9v11M151 9h-13M151 9v11M9 81h13M151 81h-13" stroke="#4b525c" stroke-width="2" fill="none"/>' +
    '<circle cx="80" cy="33" r="9" fill="#626b78"/><path d="M63 90c0-12 7.6-19 17-19s17 7 17 19z" fill="#626b78"/>'),
  tight: svgUri('<rect width="160" height="90" fill="#2b3038"/><circle cx="80" cy="29" r="24" fill="#626b78"/>' +
    '<path d="M26 90c0-23 24-35 54-35s54 12 54 35z" fill="#626b78"/>'),
};

// The ⋯ menu and Wide/Tight look exactly as designed but are not wired yet. Each
// says "Not available yet" on hover or keyboard focus (z30-on-camera.css) and does nothing.
export function renderCamera(document, viewport, card, viewer, rowId, rowName) {
  const tight = card.framing === "tight";
  const template = cameraTemplates(viewer)[tight ? 1 : 0];
  const label = tight ? "Tight" : "Wide";
  const values = {
    "0:data-slot": card.slotId, "0:aria-label": "On Camera",
    "0.0.0.0.0:text": "On Camera", "0.1.0:aria-label": "On Camera",
  };
  if (viewer) {
    Object.assign(values, { "0.1.1.0:data-r32framing": "1", "0.1.1.0.0:text": "Framing: ", "0.1.1.0.1.0:text": label });
  } else {
    Object.assign(values, {
      "0.0.2:data-vmore": card.slotId, "0.0.2:aria-haspopup": "menu",
      "0.0.2:aria-label": "Visual actions: Change type, Comment, Delete", "0.0.2.0:text": "⋯",
      "0.1.1.0:aria-label": "Camera framing for “" + rowName +
        "” On Camera — picture only, the presenter recording and dialogue continue",
      "0.1.1.0.0:data-frame": rowId + ":" + card.slotId + ":frame:wide", "0.1.1.0.0:aria-label": "Wide",
      "0.1.1.0.0.0.0:text": (tight ? "" : "✓ ") + "Wide",
      "0.1.1.0.1:data-frame": rowId + ":" + card.slotId + ":frame:tight", "0.1.1.0.1:aria-label": "Tight",
      "0.1.1.0.1.0.0:text": (tight ? "✓ " : "") + "Tight",
    });
  }
  const root = template.instantiate(document, viewport, values);
  root.setAttribute("data-z30-card", card.slotId + ":" + card.startTokenIndex);
  root.setAttribute("data-z30-framing", card.framing);
  root.setAttribute("data-z30-end", String(card.endTokenIndexExclusive));
  root.children[1].children[0].style.backgroundImage = 'url("' + PRESENTER[tight ? "tight" : "wide"] + '")';
  for (const control of root.querySelectorAll("button")) control.setAttribute("data-z30-unwired", "");
  return root;
}

export function mountCamera(root, savedDocument, viewport, viewer, presenter) {
  if (root.id !== "z20-script" || root.querySelector("[data-z30-card]")) throw Error("Invalid or populated Z30 root");
  const expected = new Map();
  for (const row of savedDocument.activeDraft.blocks) {
    if (row.type !== "narration") continue;
    if (typeof row.id !== "string" || !row.id || expected.has(row.id)) throw Error("Invalid saved narration identity");
    expected.set(row.id, row);
  }
  const seen = new Set(), joined = new Map();
  for (const block of root.children) {
    const id = block.getAttribute("data-z20-block");
    if (!id || seen.has(id)) throw Error("Invalid Z20 block identity");
    seen.add(id);
    const narration = block.getAttribute("data-z20-kind") === "row" &&
      block.getAttribute("data-z20-row-kind") === "narration";
    if (!narration && !expected.has(id)) continue;
    const cells = [...block.children].filter(cell => cell.getAttribute("data-z20-mount") === "right");
    const right = cells[0];
    if (!narration || !expected.has(id) || block.getAttribute("data-rowband") !== id ||
      cells.length !== 1 || right.getAttribute("data-rowid") !== id) throw Error("Invalid Z30 row slot: " + id);
    const strips = [...right.children].filter(child => child.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id) throw Error("Invalid Z30 row strip: " + id);
    joined.set(id, right);
  }
  if (joined.size !== expected.size) throw Error("Missing Z30 row slot");
  const names = new Map(z20Blocks(savedDocument).map(block => [block.id, block.name]));
  const mounts = [...expected.values()].flatMap(row => fullCameraCards(row).map(card => ({
    right: joined.get(row.id), card,
    element: renderCamera(root.ownerDocument, viewport, card, viewer, row.id, names.get(row.id)),
  })));
  const stopPictures = showPresenterOnCards(presenter, mounts.map(({ element, card }) =>
    ({ frame: element.children[1].children[0], framing: card.framing })));
  const dispose = () => {
    stopPictures();
    for (const { element } of mounts) element.remove();
  };
  try {
    for (const { right, card, element } of mounts) {
      insertCard(right, savedDocument, "z30", card.slotId, element);
    }
  } catch (error) { dispose(); throw error; }
  return { dispose, resize(size) {
    for (const { element } of mounts) element.setAttribute("data-df-variant", size);
  } };
}
