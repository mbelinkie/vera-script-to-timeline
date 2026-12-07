import * as returnDefault from "./z35-return-default.generated.js";
import * as returnViewer from "./z35-return-viewer.generated.js";
import * as addDefault from "./z35-addzone-default.generated.js";
import * as addViewer from "./z35-addzone-viewer.generated.js";
import * as addVisual from "./z35-addzone-add-visual.generated.js";
import { compactReturns, eligibleVisualRow, projectReturnCards } from "./z35-data.js";
import { z20Blocks } from "./z20-model.js";

// A query may reduce the visible chrome or select an inert hover presentation;
// it never confers permissions when the authoritative role is absent or viewer.
export function z35Templates(receipt, params) {
  const editable = ["producer", "editor"].includes(receipt.headerContext?.role) &&
    params.get("z35-state") !== "viewer";
  return {
    returned: editable ? returnDefault : returnViewer,
    add: editable ? addDefault : addViewer,
    highlightedRow: editable && params.get("z35-state") === "add-visual" ? params.get("z35-row") : null,
    editable,
  };
}

const shortNames = {
  clip: "FOOTAGE", image: "STILL", capture: "WEB CAPTURE", graphic: "GRAPHIC",
  wall_of_text: "WALL OF TEXT", intentional_placeholder: "PLACEHOLDER",
  unresolved_visual: "NEED TO FIND",
};
function returnLabel(item) {
  if (item.kind === "on_camera") return "↩ OC RESUMES";
  const name = item.kind === "undefined" ? "UNDEFINED" : shortNames[item.payload.pictureKind] ?? "VISUAL";
  return "↩ " + name + (item.humanOrdinal === null ? "" : " " + item.humanOrdinal) + " RESUMES";
}

function inert(button) {
  button.setAttribute("aria-disabled", "true");
  button.setAttribute("tabindex", "-1");
  button.removeAttribute("aria-haspopup");
  // These are type=button controls with no event listeners or form actions.
}

export function createReturn(document, viewport, item, templates) {
  const framing = item.framing === "tight" ? "Tight" : "Wide";
  const label = returnLabel(item);
  const bindings = {
    "0:data-anchor": item.key,
    "0.1.1:aria-label": "Image unavailable",
    "0.1.2.0.0:text": label,
    ...(templates.editable ? {
      "0.1.3:aria-label": "Camera framing — picture only",
      "0.1.3.0:data-frame": "wide",
      "0.1.3.0:aria-label": "Wide framing",
      "0.1.3.0.0.0:text": (framing === "Wide" ? "✓ " : "") + "WIDE",
      "0.1.3.1:data-frame": "tight",
      "0.1.3.1:aria-label": "Tight framing",
      "0.1.3.1.0.0:text": (framing === "Tight" ? "✓ " : "") + "TIGHT",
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
  root.setAttribute("aria-label", label);
  const gap = root.children[0], chip = root.children[1];
  gap.setAttribute("data-z35-gap", item.key);
  // No authorized saved presenter thumbnail is available through this receipt.
  // Retain the lifted empty thumbnail box, but do not present it as an image.
  chip.children[1].removeAttribute("role");
  chip.children[1].removeAttribute("aria-label");
  if (item.kind === "on_camera") {
    root.setAttribute("data-z35-framing", item.framing);
    for (const button of chip.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.getAttribute("data-frame") === item.framing));
      inert(button);
    }
  } else {
    // The captured return is OC; reuse its shell without OC-specific controls
    // for a non-camera resumption. Exact non-OC geometry is a follow-up.
    chip.children[3].remove();
  }
  return root;
}

export function z35StyleStates(templates) {
  return [templates.returned, templates.add, ...(templates.highlightedRow ? [addVisual] : [])];
}

export function createAddzone(document, viewport, row, templates) {
  const template = templates.highlightedRow === row.id ? addVisual : templates.add;
  const root = template.instantiate(document, viewport, {
    "0:data-addzone": row.id,
    "0.0:data-addvisual": row.id,
    "0.0:aria-haspopup": "menu",
    "0.0:aria-label": "Add visual",
    "0.0.0:text": "+ Visual",
  });
  root.setAttribute("data-z35-addzone", row.id);
  for (const button of root.querySelectorAll("button")) inert(button);
  return root;
}

// Validate the whole row join before publishing any owned element. Other
// regions own the row frame, strip, full cards and their insertion gaps.
export function mountZ35(root, savedDocument, viewport, templates) {
  if (root.id !== "z20-script" || root.querySelector("[data-z35-return]") ||
      root.querySelector("[data-z35-addzone]")) throw Error("Invalid or already populated Z35 root");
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
      ...compactReturns(row, projectReturnCards(row, blocks)).map(item => createReturn(root.ownerDocument, viewport, item, templates)),
      createAddzone(root.ownerDocument, viewport, row, templates),
    ],
  }));
  const dispose = () => { for (const { nodes } of mounts) for (const node of nodes) node.remove(); };
  try {
    for (const { right, nodes } of mounts) {
      // No sibling full-card anchors exist on the retained base. If a card
      // owner provides its real start index, insert before the next appearance;
      // otherwise keep owned returns ordered after the strip, addzone last.
      for (const node of nodes) {
        const start = node.getAttribute("data-z35-start");
        const next = start === null ? undefined : [...right.children].find(child => {
          const value = child.getAttribute("data-start-token-index");
          return value !== null && /^\d+$/u.test(value) && Number(value) > Number(start);
        });
        if (next) right.insertBefore(node, next);
        else right.append(node);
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
