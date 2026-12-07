import * as wide from "./z30-oc-wide.generated.js";
import * as tight from "./z30-oc-tight.generated.js";
import * as viewerWide from "./z30-oc-viewer-wide.generated.js";
import * as viewerTight from "./z30-oc-viewer-tight.generated.js";
import { fullCameraCards } from "./z30-on-camera-data.js";

export const cameraViewer = (savedProject, params) =>
  savedProject.headerContext?.role === "viewer" || params.get("z30-state") === "role-viewer";
export const cameraTemplates = viewer => viewer ? [viewerWide, viewerTight] : [wide, tight];

export function renderCamera(document, viewport, card, viewer) {
  const template = cameraTemplates(viewer)[card.framing === "tight" ? 1 : 0];
  const framing = card.framing === "tight" ? "Tight" : "Wide";
  const key = card.slotId + ":" + card.startTokenIndex;
  const root = template.instantiate(document, viewport, {
    "0:data-slot": card.slotId, "0:aria-label": "On Camera",
    "0.0.0.0.0:text": "On Camera", "0.1.0:aria-label": "On Camera — preview unavailable",
    "0.0.2:data-vmore": key, "0.0.2:aria-haspopup": "menu",
    "0.0.2:aria-label": "On Camera menu", "0.0.2.0:text": "⋯",
    "0.1.1.0:aria-label": "On Camera framing",
    "0.1.1.0.0:data-frame": "wide", "0.1.1.0.0:aria-label": "Wide",
    "0.1.1.0.0.0.0:text": "Wide",
    "0.1.1.0.1:data-frame": "tight", "0.1.1.0.1:aria-label": "Tight",
    "0.1.1.0.1.0.0:text": "Tight",
    "0.1.1.0:data-r32framing": key, "0.1.1.0.0:text": "Framing:",
    "0.1.1.0.1.0:text": framing,
  });
  root.setAttribute("data-z30-card", key);
  root.setAttribute("data-z30-framing", card.framing);
  root.setAttribute("data-next-card-start", String(card.startTokenIndex));
  root.setAttribute("data-z30-end", String(card.endTokenIndexExclusive));
  // Preserve lifted layout and selection while not offering a working action.
  for (const control of [root, ...root.querySelectorAll("button")]) {
    control.setAttribute("aria-disabled", "true");
    control.setAttribute("tabindex", "-1");
    control.removeAttribute("aria-haspopup");
  }
  return root;
}

export function mountCamera(root, savedDocument, viewport, viewer) {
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
  const mounts = [...expected.values()].flatMap(row => fullCameraCards(row).map(card => ({
    right: joined.get(row.id), card, element: renderCamera(root.ownerDocument, viewport, card, viewer),
  })));
  const dispose = () => { for (const { element } of mounts) element.remove(); };
  try {
    for (const { right, card, element } of mounts) {
      const later = [...right.children].find(child => child.hasAttribute("data-next-card-start") &&
        Number(child.getAttribute("data-next-card-start")) > card.startTokenIndex);
      right.insertBefore(element, later ?? null);
    }
  } catch (error) { dispose(); throw error; }
  return { dispose, resize(size) {
    for (const { element } of mounts) element.setAttribute("data-df-variant", size);
  } };
}
