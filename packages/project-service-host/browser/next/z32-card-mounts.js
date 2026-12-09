import { insertCard } from "./z20-card-order.js";
import { z32Rows } from "./z32-card-model.js";
import { createZ32Card } from "./z32-card-renderer.js";
import * as reselect from "./z32-reselect.generated.js";

// r36 shows "Reselect range" on the narrated Still card the pointer is over or that has focus
// (r19Hov, set from pointerover and focusin anywhere; r19CanRe; editors only). Not wired yet.
function reselectButton(document, card, viewport) {
  const button = reselect.instantiate(document, viewport, {
    "0:data-reselect": card.occurrenceId,
    "0:aria-label": "Reselect the words this footage covers in “" + card.rowName + "”",
    "0.0.0:text": "Reselect range",
  });
  button.setAttribute("data-z32-unwired", "");
  return button;
}

export function mountZ32Cards(root, savedDocument, viewport, role) {
  const rows = z32Rows(savedDocument);
  const expected = new Map(rows.map(row => [row.id, row]));
  if (root.id !== "z20-script" || root.querySelector("[data-z32-occurrence]")) {
    throw Error("Invalid or already populated Z32 root");
  }
  const seen = new Set(), joined = new Map();
  for (const block of root.children) {
    const id = block.getAttribute("data-z20-block");
    if (!id || seen.has(id)) throw Error("Invalid or duplicate Z20 block identity");
    seen.add(id);
    const type = block.getAttribute("data-z20-row-kind");
    const eligible = block.getAttribute("data-z20-kind") === "row" &&
      ["narration", "visual_only"].includes(type);
    if (!eligible && !expected.has(id)) continue;
    const row = expected.get(id);
    const cells = side => [...block.children].filter(node => node.getAttribute("data-z20-mount") === side);
    const lefts = cells("left"), rights = cells("right");
    if (!eligible || !row || row.type !== type || block.getAttribute("data-rowband") !== id ||
        lefts.length !== 1 || lefts[0].getAttribute("data-leftcell") !== id ||
        rights.length !== 1 || rights[0].getAttribute("data-rowid") !== id) {
      throw Error("Invalid Z32 row slot: " + id);
    }
    const right = rights[0];
    const strips = [...right.children].filter(node => node.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id) {
      throw Error("Invalid Z32 row strip: " + id);
    }
    joined.set(id, right);
  }
  if (joined.size !== expected.size) throw Error("Missing Z32 row slot");

  // Construct every root off-DOM first, then publish only our owned children.
  const mounts = rows.flatMap(row => row.cards.map(card => ({
    right: joined.get(row.id), card, element: createZ32Card(root.ownerDocument, card, viewport, role),
  })));
  const editor = role === "producer" || role === "editor";
  const reselectable = new Map(mounts.filter(({ card }) => editor && card.kind === "still" &&
    card.placement === "content" && card.rowWords).map(mount => [mount.element, mount]));
  let size = viewport, shown = null;
  const hover = event => {
    const target = event.target?.closest?.("[data-slot]") ?? null;
    if (shown?.card === target) return;
    shown?.button.remove();
    const mount = reselectable.get(target);
    shown = mount ? { card: target, button: reselectButton(root.ownerDocument, mount.card, size) } : null;
    shown?.card.insertBefore(shown.button, shown.card.children[1]);
  };
  const events = ["pointerover", "focusin"];
  const dispose = () => {
    for (const type of events) root.ownerDocument.removeEventListener(type, hover);
    shown?.button.remove();
    shown = null;
    for (const { element } of mounts) element.remove();
  };
  try {
    for (const { right, card, element } of mounts) insertCard(right, savedDocument, "z32", card.occurrenceId, element);
  } catch (error) {
    dispose();
    throw error;
  }
  for (const type of events) root.ownerDocument.addEventListener(type, hover);
  return {
    dispose,
    resize(next) {
      if (!["1280x800", "1024x768"].includes(next)) throw Error("Unsupported Z32 viewport");
      // Captured tree and binding schemas are identical across both sizes.
      for (const { element } of mounts) element.setAttribute("data-df-variant", next);
      shown?.button.setAttribute("data-df-variant", next);
      size = next;
    },
  };
}
