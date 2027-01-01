import { layoutNames, tableCheck, tableSummary } from "./z73-table-model.js";
import { pinnedTableSchema } from "./z73-pinned-schema.js";

export function el(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function control(document, label, action, key, disabled = false) {
  const button = el(document, "button", "", label);
  button.type = "button";
  button.disabled = disabled;
  if (key) button.dataset.z73Key = key;
  button.addEventListener("click", action);
  return button;
}

// Only a Table with its actual editor mounted gets a second activation target.
// Keep the explicit Edit table button and all card geometry as designed.
export function setTableCardOpen(card, enabled) {
  const button = card.querySelector("[data-z73-edit]");
  if (enabled && button && !button.disabled) {
    if (card.hasAttribute("data-z73-open")) return;
    card.setAttribute("data-z73-open", "");
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.setAttribute("aria-label", "Edit table · " + card.querySelector(".z73-card-summary").textContent);
  } else if (card.hasAttribute("data-z73-open")) {
    for (const attribute of ["data-z73-open", "role", "tabindex", "aria-label"]) card.removeAttribute(attribute);
  }
}

// Do not turn a press on the card's other controls (including comments or
// menus) into an editor open. Key presses belong only to the focused root;
// the native Edit button already emits its own click.
export function tableCardOpenTarget(event, root) {
  if (event.defaultPrevented || !["click", "keydown"].includes(event.type)) return null;
  const card = event.target.closest?.("[data-z73-open][data-z73-row]");
  if (!card || !root.contains(card)) return null;
  const button = card.querySelector("[data-z73-edit]");
  if (!button || button.disabled) return null;
  const rowId = card.getAttribute("data-z73-row"), overlayId = card.getAttribute("data-z33-card"), payloadId = card.getAttribute("data-z33-payload");
  if (!rowId || !overlayId || !payloadId || card.closest("[data-rowid]")?.getAttribute("data-rowid") !== rowId ||
      button.getAttribute("data-z73-edit") !== overlayId) return null;
  if (event.type === "keydown") {
    if (event.target !== card || !["Enter", " "].includes(event.key) || event.isComposing) return null;
  }
  const control = event.target.closest?.("button, a, input, select, textarea, summary, [role=button], [role=link], [role=menuitem], [data-vmore], [data-cmt-marker]");
  if (control && control !== card && control !== button) return null;
  return { rowId, overlayId, payloadId, fromCard: control !== button };
}

export function createTableCard(document, graphic, viewport, writable) {
  const card = el(document, "div", "z73-card");
  const values = graphic.table.values;
  const check = tableCheck(values, pinnedTableSchema);
  const layout = check.ok ? check.layout : values.layout;
  card.setAttribute("data-slot", graphic.id);
  card.setAttribute("data-z33-card", graphic.id);
  card.setAttribute("data-z33-payload", graphic.payloadId);
  card.setAttribute("data-z33-kind", graphic.kind);
  card.setAttribute("data-z33-template-revision", graphic.table.templateRevision);
  if (graphic.source?.kind === "graphic_revision") {
    card.setAttribute("data-z33-graphic", graphic.source.graphicId);
    card.setAttribute("data-z33-revision", graphic.source.revisionId);
  }
  card.setAttribute("data-z73-row", graphic.rowId);
  card.setAttribute("data-df-variant", viewport);
  const type = el(document, "div");
  type.append(el(document, "span", "z73-badge", "GRAPHIC · TABLE"));
  card.append(type, el(document, "span", "z73-card-title", "EV24 Table · revision 1 · pinned"),
    el(document, "span", "z73-card-summary", tableSummary(values)),
    el(document, "span", "z73-card-meta", layoutNames[layout] + " · size " + values.tableTextSize));
  if (writable) {
    const edit = el(document, "button", "z73-card-edit", "Edit table");
    edit.type = "button";
    edit.setAttribute("data-z73-edit", graphic.id);
    if (pinnedTableSchema?.revision !== graphic.table.templateRevision) {
      edit.disabled = true;
      edit.title = "The pinned Table template is unavailable.";
    }
    card.append(edit);
  }
  return card;
}
