import * as template from "./z32-reselect.generated.js";
import { canReselect } from "./z51-reselect-model.js";
import { z20Blocks } from "./z20-model.js";

export function makeReselectButton(document, size, slotId, label) {
  return template.instantiate(document, size, {
    "0:data-reselect": slotId,
    "0:aria-label": label,
    "0.0.0:text": "Reselect range",
  });
}

// One shared implementation for both card renderers. A dynamic button belongs
// to the exact saved slot, not the source or the card's position in the strip.
export function mountReselectHover(root, model, mounts, viewport, writable) {
  const document = root.ownerDocument;
  const eligible = new Map(mounts.filter(m => writable && canReselect(model, m.rowId, m.slotId))
    .map(m => [m.element, m]));
  // r36's label (rsAria) ends with the row's name, so two cards' buttons can be told apart.
  let names = null;
  const rowName = id => (names ??= new Map(z20Blocks(model).map(block => [block.id, block.name]))).get(id);
  let shown = null, size = viewport;
  const hover = event => {
    const card = event.target?.closest?.("[data-slot]");
    // Entering the credit label must not insert or remove a flow-layout button.
    // Pressing label text can also focus the card itself before native click.
    if (event.target?.closest?.(".z32-still-credit") ||
        (event.type === "focusin" && event.target === card && card?.nextElementSibling?.matches(".z32-still-credit:hover"))) return;
    if (shown?.card === card || shown?.button.getAttribute("aria-pressed") === "true") return;
    // Moving the pointer away must not remove a keyboard-focused control.
    if (event.type === "pointerover" && shown && shown.button === document.activeElement) return;
    shown?.button.remove();
    shown = null;
    const mount = eligible.get(card);
    if (!mount) return;
    if (card.querySelector("[data-reselect]")) return;
    const button = makeReselectButton(document, size, mount.slotId, "Reselect the words this " + mount.kind +
      " covers in “" + rowName(mount.rowId) + "”");
    card.insertBefore(button, card.children[1]);
    shown = { card, button };
  };
  if (eligible.size) for (const name of ["pointerover", "focusin"]) document.addEventListener(name, hover);
  return {
    resize(next) { size = next; shown?.button.setAttribute("data-df-variant", size); },
    dispose() {
      if (eligible.size) for (const name of ["pointerover", "focusin"]) document.removeEventListener(name, hover);
      shown?.button.remove();
      shown = null;
    },
  };
}
