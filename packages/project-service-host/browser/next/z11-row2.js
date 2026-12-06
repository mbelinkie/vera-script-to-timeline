import * as editor from "./z11-row2-default.generated.js";
import * as producer from "./z11-row2-role-producer.generated.js";
import * as viewer from "./z11-row2-role-viewer.generated.js";
import * as stash from "./z11-row2-stash.generated.js";
import * as comments from "./z11-row2-comments.generated.js";
import { row2Bindings, row2State } from "./z11-row2-data.js";

const templates = new Map([
  ["default", editor], ["role-producer", producer], ["role-viewer", viewer],
  ["stash", stash], ["comments", comments],
]);

// The live mount's template, so the region loads exactly the delta it will render.
export function row2StyleStates(state) { return [templates.get(row2State(state))]; }

export function renderRow2(document, viewport, state, savedDocument) {
  const selected = row2State(state);
  const template = templates.get(selected);
  const values = row2Bindings(selected, savedDocument);
  const root = template.instantiate(document, viewport, values);
  // Preserve the selected visual state, but do not advertise non-existent
  // panel targets or enable any draft action (including keyboard activation).
  for (const button of root.querySelectorAll("button")) {
    button.setAttribute("aria-disabled", "true");
    button.removeAttribute("aria-controls");
    button.removeAttribute("aria-haspopup");
    button.setAttribute("tabindex", "-1");
  }
  return root;
}

// One mount and one media-query listener; no network or mutation of the receipt.
export function mountRow2(host, savedDocument, state, media) {
  let renderedViewport;
  const update = () => {
    const viewport = media.matches ? "1024x768" : "1280x800";
    if (viewport === renderedViewport) return;
    host.replaceChildren(renderRow2(host.ownerDocument, viewport, state, savedDocument));
    renderedViewport = viewport;
  };
  update();
  media.addEventListener("change", update);
  return () => {
    media.removeEventListener("change", update);
    host.replaceChildren();
  };
}
