import { layoutNames, tableCheck, tableSummary } from "./z73-table-model.js";
import { pinnedTableSchema } from "./z73-pinned-schema.js";

export function el(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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
  card.append(el(document, "span", "z73-badge", "GRAPHIC · TABLE"),
    el(document, "strong", "z73-card-title", "EV24 Table · revision 1 · pinned"),
    el(document, "span", "z73-card-summary", tableSummary(values)),
    el(document, "span", "z73-card-meta", layoutNames[layout] + " · size " + values.tableTextSize));
  if (writable) {
    const edit = el(document, "button", "z73-card-edit", "Edit table");
    edit.type = "button";
    edit.setAttribute("data-z73-edit", graphic.id);
    edit.setAttribute("aria-haspopup", "dialog");
    if (pinnedTableSchema?.revision !== graphic.table.templateRevision) {
      edit.disabled = true;
      edit.title = "The pinned Table template is unavailable.";
    }
    card.append(edit);
  }
  return card;
}
