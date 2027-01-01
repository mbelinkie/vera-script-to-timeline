import { scriptPageRole } from "./authoring-role.js";
import { showPresenterOnCards } from "./presenter-image.js";
import { condition, markUnavailable } from "./unavailable-control.js";
import { cardOwner, insertCard, insertRightChrome, z32Kind } from "./z20-card-order.js";
import { PRESENTER, wireFraming } from "./z30-on-camera.js";
import { cameraAppearances } from "./z30-on-camera-data.js";
import * as returnDefault from "./z35-return-default.generated.js";
import * as returnViewer from "./z35-return-viewer.generated.js";
import * as addDefault from "./z35-addzone-default.generated.js";
import * as addViewer from "./z35-addzone-viewer.generated.js";
import { compactReturns, eligibleVisualRow, projectReturnCards } from "./z35-data.js";
import { z20Blocks } from "./z20-model.js";

// Editing chrome follows only the authoritative role; no query changes it.
export function z35Templates(receipt) {
  const editable = ["producer", "editor"].includes(scriptPageRole(receipt));
  return {
    returned: editable ? returnDefault : returnViewer,
    add: editable ? addDefault : addViewer,
    editable,
  };
}

// r36's chip names and colours for the visual a return resumes (SHORT_NAME and
// TYPE_THEME in S03 Integrated Authoring r36), keyed by r36's visual kinds.
const SHORT_NAME = { clip: "Footage", still: "Still Image", capture: "Web Capture", graphic: "Graphic",
  placeholder: "Placeholder", needfind: "Need to Find", oc: "On Camera", undefined: "Undefined" };
const TYPE_THEME = {
  oc: { border: "#c9ab68", wash: "#fff8e7" }, clip: { border: "#6b98b5", wash: "#eef7fc" },
  still: { border: "#4f9aa3", wash: "#ebf7f8" }, capture: { border: "#4f9aa3", wash: "#ebf7f8" },
  graphic: { border: "#9879ad", wash: "#f7f0fa" }, needfind: { border: "#8b929e", wash: "#f5f6f7" },
  placeholder: { border: "#8b929e", wash: "#f5f6f7" }, undefined: { border: "#c9cdd3", wash: "#f5f6f7" },
};
const R36_KIND = { still: "still", "web-capture": "capture", placeholder: "placeholder",
  "need-to-find": "needfind", undefined: "undefined" };
function r36Kind(item) {
  if (item.kind === "on_camera") return "oc";
  const owner = cardOwner(item.payload);
  if (owner === "z31") return "clip";
  if (owner === "z33") return "graphic";
  return R36_KIND[z32Kind(item.payload)] ?? null;
}

// Not wired yet: the control keeps r36's semantics and look, and says
// "Not available yet" only on hover or keyboard focus (z35-visual-chrome.css).


export function createReturn(document, viewport, item, templates, rowName) {
  const kind = r36Kind(item);
  const camera = kind === "oc";
  const framing = item.framing === "tight" ? "Tight" : "Wide";
  const label = camera ? "↩ OC resumes"
    : "↩ " + (SHORT_NAME[kind] || "Visual") + " " + (item.humanOrdinal || "") + " resumes";
  const frame = value => item.rowId + ":" + item.slotId + ":returnFrame:" + value;
  const bindings = {
    "0:data-anchor": item.key,
    // The saved project names no presenter; r36's label keeps its framing.
    "0.1.1:aria-label": "Configured presenter, " + framing + " framing",
    "0.1.2.0.0:text": label,
    ...(templates.editable ? {
      "0.1.3:aria-label": "Camera framing for “" + rowName +
        "” On Camera resumes — picture only, the presenter recording and dialogue continue",
      "0.1.3.0:data-frame": frame("wide"),
      "0.1.3.0:aria-label": "Wide",
      "0.1.3.0.0.0:text": (framing === "Wide" ? "✓ " : "") + "Wide",
      "0.1.3.1:data-frame": frame("tight"),
      "0.1.3.1:aria-label": "Tight",
      "0.1.3.1.0.0:text": (framing === "Tight" ? "✓ " : "") + "Tight",
    } : {
      "0.1.3:data-r32framing": "1",
      "0.1.3.0:text": "Framing:",
      "0.1.3.1.0:text": framing,
    }),
  };
  const root = templates.returned.instantiate(document, viewport, bindings);
  root.setAttribute("data-z35-return", item.key);
  root.setAttribute("data-z35-row", item.rowId);
  root.setAttribute("data-z35-slot", item.slotId);
  root.setAttribute("data-z35-start", String(item.start));
  root.setAttribute("data-z35-end", String(item.end));
  root.setAttribute("data-z35-kind", item.kind);
  const gap = root.children[0], chip = root.children[1];
  gap.setAttribute("data-z35-gap", item.key);
  const [, thumb, , group] = chip.children;
  if (camera) {
    root.setAttribute("data-z35-framing", item.framing);
    // r36's own drawing of the presenter at this framing (presenterPic), not sample media.
    thumb.style.backgroundImage = 'url("' + PRESENTER[item.framing === "tight" ? "tight" : "wide"] + '")';
    // A compact return is a chip, not a full preview card in r36.
    thumb.setAttribute("data-view-thumbnail", "design");
    for (const button of chip.querySelectorAll("button")) {
      const on = button.getAttribute("data-frame") === frame(item.framing);
      button.setAttribute("aria-pressed", String(on));
      button.setAttribute("tabindex", on ? "0" : "-1");
      markUnavailable(button, "data-z35-unwired", condition("script.card.camera.not-editing"));
    }
  } else {
    // r36 draws a non-camera return in its parent's colours, with no framing
    // control and no picture unless the parent has an image (chipThumb).
    const theme = TYPE_THEME[kind] || TYPE_THEME.oc;
    chip.style.borderColor = theme.border;
    chip.style.background = theme.wash;
    group.remove();
    thumb.remove();
  }
  return root;
}

export function z35StyleStates(templates) {
  return [templates.returned, templates.add];
}

export function createAddzone(document, viewport, row, templates, rowName) {
  const template = templates.add;
  const root = template.instantiate(document, viewport, {
    "0:data-addzone": row.id,
    "0.0:data-addvisual": row.id,
    "0.0:aria-haspopup": "menu",
    "0.0:aria-label": "Add a visual to “" + rowName + "”. Opens the visual types, Footage first",
    "0.0.0:text": "+ Visual",
  });
  root.setAttribute("data-z35-addzone", row.id);
  for (const button of root.querySelectorAll("button")) markUnavailable(button, "data-z35-unwired", condition("script.row.add-visual.not-editing"));
  return root;
}

// r36 opens every visual's slot with a 10 px insertion gap (insZoneStyle). The
// card regions mount their cards directly, so the gap is a sibling before each
// card (z35-visual-chrome.css); a return chip carries its own.
function cardGaps(right) {
  return [...right.children].filter(node => node.hasAttribute("data-next-card-slot") &&
    node.getAttribute("data-next-card-owner") !== "z35").map(card => {
    const gap = right.ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "div");
    gap.setAttribute("data-z35-card-gap", card.getAttribute("data-next-card-slot"));
    return { card, gap };
  });
}

// Validate the whole row join before publishing any owned element. Other
// regions own the row frame, strip, full cards and their insertion gaps.
export function mountZ35(root, savedDocument, viewport, templates, edits, presenter) {
  if (root.id !== "z20-script" || root.querySelector("[data-z35-return]") ||
      root.querySelector("[data-z35-addzone]") || root.querySelector("[data-z35-card-gap]")) throw Error("Invalid or already populated Z35 root");
  const blocks = savedDocument.activeDraft.blocks;
  const expected = new Map(z20Blocks(savedDocument).map(block => [block.id, block]));
  const rows = new Map(blocks.filter(eligibleVisualRow).map(row => [row.id, row]));
  const joined = new Map(), seen = new Set();
  for (const node of root.children) {
    const id = node.getAttribute("data-z20-block");
    const block = expected.get(id);
    if (!block || seen.has(id) || node.getAttribute("data-z20-kind") !== block.kind) {
      throw Error("Invalid or duplicate Z20 block identity");
    }
    seen.add(id);
    if (block.kind !== "row") continue;
    const cells = side => [...node.children].filter(cell => cell.getAttribute("data-z20-mount") === side);
    const left = cells("left"), right = cells("right");
    if (node.getAttribute("data-z20-row-kind") !== block.type || node.getAttribute("data-rowband") !== id ||
        left.length !== 1 || left[0].getAttribute("data-leftcell") !== id ||
        right.length !== 1 || right[0].getAttribute("data-rowid") !== id) throw Error("Invalid Z35 row slot: " + id);
    const strips = [...right[0].children].filter(child => child.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id ||
        right[0].querySelector("[data-addzone]")) throw Error("Invalid Z35 strip or addzone collision: " + id);
    if (rows.has(id)) joined.set(id, right[0]);
  }
  if (seen.size !== expected.size || joined.size !== rows.size) throw Error("Missing Z35 row slot");
  const mounts = [...rows.values()].map(row => ({
    right: joined.get(row.id),
    nodes: [
      ...compactReturns(row, projectReturnCards(row, blocks)).map(item =>
        createReturn(root.ownerDocument, viewport, item, templates, expected.get(row.id).name)),
      ...(row.payload?.pictureKind === "wall_of_text" ? [] :
        [createAddzone(root.ownerDocument, viewport, row, templates, expected.get(row.id).name)]),
    ],
  }));
  let disposed = false;
  if (templates.editable && edits?.writable) for (const { nodes } of mounts) for (const element of nodes) {
    if (!element.hasAttribute("data-z35-framing")) continue;
    const rowId = element.getAttribute("data-z35-row"), start = Number(element.getAttribute("data-z35-start"));
    const card = cameraAppearances(rows.get(rowId)).find(item => item.compact && item.startTokenIndex === start &&
      item.slotId === element.getAttribute("data-z35-slot"));
    if (card) wireFraming({ element, edits, savedDocument, rowId, card, stopped: () => disposed,
      within: '[data-z35-return=' + JSON.stringify(element.getAttribute("data-z35-return")) + ']' });
  }
  const frames = mounts.flatMap(({ nodes }) => nodes.filter(node => node.hasAttribute("data-z35-framing"))
    .map(node => ({ frame: node.children[1].children[1], framing: node.getAttribute("data-z35-framing") })));
  const stopPictures = showPresenterOnCards(presenter, frames);
  const gaps = [];
  const dispose = () => {
    disposed = true;
    stopPictures();
    for (const { nodes } of mounts) for (const node of nodes) node.remove();
    for (const { gap } of gaps.splice(0)) gap.remove();
  };
  try {
    for (const { right, nodes } of mounts) {
      for (const node of nodes) {
        if (node.hasAttribute("data-z35-return")) insertCard(right, savedDocument, "z35",
          node.getAttribute("data-z35-slot"), node, Number(node.getAttribute("data-z35-start")));
        else insertRightChrome(right, node);
      }
    }
    // After the returns, so each gap sits directly before its own card.
    for (const { right } of mounts) {
      for (const item of cardGaps(right)) {
        gaps.push(item);
        right.insertBefore(item.gap, item.card);
      }
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    resize(size) {
      for (const { nodes } of mounts) for (const node of nodes) node.setAttribute("data-df-variant", size);
    },
  };
}
