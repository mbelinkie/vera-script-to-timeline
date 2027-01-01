// Table editing uses the shared TSV parser and the server's pinned template schema.
import { parseTablePaste, checkTable } from "../table-paste.js";
import { spokenBoundary } from "./narration-data.js";
import { resolveSelection } from "./z51-selection-model.js";
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";

/** Shown when a paste is refused: what is wrong with it, and what a Table can hold. */
export function pasteRefusal(text, schema, message) {
  const { single, twoGroups } = schema.limits;
  const parsed = parseTablePaste(text), rows = parsed.rows ?? [], columns = rows[0]?.length ?? 0, body = rows.length - 1;
  const big = rows.length && rows.every(row => row.length === columns) &&
    (columns > single.maxColumns || body > twoGroups.maxRows || body > single.maxRows && columns > twoGroups.maxColumns);
  if (!big) return { title: "That paste can’t be used, so nothing changed.", lines: [message.replace(/ Nothing was changed\.$/u, "")] };
  return { title: "That paste is too big for the EV24 Table, so nothing changed.", lines: [
    "It has " + columns + " columns and " + body + " rows. One table holds up to " + single.maxColumns + " columns and " + single.maxRows +
      " rows. Two Groups holds up to " + twoGroups.maxRows + " rows, but only with " + twoGroups.minColumns + " or " + twoGroups.maxColumns + " columns.",
    "Trim the range in your sheet, copy it again, and paste."] };
}

const fail = message => ({ ok: false, message });
export const layoutNames = { auto: "Auto", single: "Single Table", two_groups: "Two Groups" };
export function blankTable(schema) {
  return { title: "", tableData: [], ...structuredClone(schema.defaults) };
}
export function tableCheck(values, schema) {
  if (!schema) return fail("Table template metadata is unavailable.");
  const check = checkTable(values.tableData, values.layout, schema.limits);
  if (!check.ok) return check;
  if (values.tableData.length < 2) return fail("Paste at least one data row below the header. Nothing was changed.");
  if (!Number.isFinite(values.tableTextSize) || values.tableTextSize <= 0) return fail("Text size must be positive.");
  if (values.columnWidths && (values.columnWidths.length !== values.tableData[0].length ||
      values.columnWidths.some(width => !Number.isFinite(width) || width <= 0))) return fail("Enter one positive width per column.");
  if (values.highlightRows.some(row => !Number.isSafeInteger(row) || row < 1 || row >= values.tableData.length))
    return fail("Choose only existing data rows.");
  return check;
}
export function pasteTable(text, previous, schema) {
  const parsed = parseTablePaste(text);
  if (parsed.ok === false) return parsed;
  const values = { ...structuredClone(previous), tableData: parsed.rows };
  // A new rectangle has no established mapping to the old highlighted cells.
  if (!same(parsed.rows, previous.tableData)) {
    values.highlightRows = [];
    delete values.columnWidths;
  }
  const check = tableCheck(values, schema);
  return check.ok ? { ok: true, values } : check;
}
export function tableGroups(values, layout) {
  const [header = [], ...rows] = values.tableData;
  const numbered = rows.map((cells, index) => ({ cells, index: index + 1 }));
  const middle = Math.ceil(rows.length / 2);
  return (layout === "two_groups" ? [numbered.slice(0, middle), numbered.slice(middle)] : [numbered])
    .map(body => ({ header, body }));
}
export function tableOccurrence(document, rowId, overlayId) {
  const row = document?.activeDraft?.blocks.find(block => block.id === rowId && block.type === "narration");
  const event = row?.overlayEvents?.find(event => event.id === overlayId && event.table);
  return row && event ? { row, event } : null;
}
export function tableBasis(document, rowId, overlayId) {
  const found = tableOccurrence(document, rowId, overlayId);
  if (!found) return null;
  return { rowId, overlayId, rowVersion: found.row.version, event: structuredClone(found.event),
    projectId: document.projectId, documentId: document.id, draftId: document.activeDraft.id };
}
// The rendered card identifies a placement, not just a reusable graphic.
export function tableCardOpenBasis(document, { rowId, overlayId, payloadId }, schema) {
  const basis = tableBasis(document, rowId, overlayId);
  return basis && schema && basis.event.payload?.payloadId === payloadId &&
    basis.event.table.templateRevision === schema.revision ? basis : null;
}
export function rangeTokens(row, timing) {
  const start = timing?.start, end = timing?.end;
  if (!["word", "audible_word_end"].includes(start?.kind) || !["word", "audible_word_end"].includes(end?.kind)) return [];
  const first = spokenBoundary(row, start.anchor);
  const last = spokenBoundary(row, end.anchor);
  if (first === null || last === null || first >= last) return [];
  return row.tokens.filter(t => t.spoken !== false).slice(first, last);
}
export function tableSummary(values) {
  const rows = Math.max(0, values.tableData.length - 1), columns = values.tableData[0]?.length ?? 0;
  const highlights = values.highlightRows;
  return [values.title && "“" + values.title + "”", rows + " rows × " + columns + " columns",
    !highlights.length ? "no rows highlighted" : (highlights.length === 1 ? "row " : "rows ") + highlights.join(", ") + " highlighted" +
      (values.highlightWord ? " from ◆ “" + values.highlightWord.quotedWord + "”" : "")].filter(Boolean).join(" · ");
}
const anchor = (row, tokenId, quotedWord, affinity) => ({ blockId: row.id, tokenId, quotedWord, affinity, anchorVersion: row.version });

// Resolve the exact intent at the queued writer turn. Never replace a stale row,
// and never turn the saved highlight anchor into a positional word index.
export function tableAction(document, intent, schema, newId) {
  if (!schema || !intent) return fail("Table template metadata is unavailable.");
  if (intent.type === "place") {
    const words = document.activeDraft.id === intent.draftId && resolveSelection(document, intent.snapshot);
    if (!words) return fail("These selected words changed. Select them again.");
    const row = document.activeDraft.blocks.find(block => block.id === intent.snapshot.rowId);
    if (row.state !== "active" || row.plainDirection) return fail("Choose active narration.");
    const check = tableCheck(intent.values, schema);
    if (!check.ok) return check;
    const edited = structuredClone(row);
    const event = {
      id: newId(), version: 1,
      payload: { kind: "visual", payloadId: newId(), pictureKind: "graphic",
        source: { kind: "graphic_revision", graphicId: newId(), revisionId: newId() },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
      timing: { kind: "timed",
        start: { kind: "word", anchor: anchor(row, words.startTokenId, words.first, "before") },
        end: { kind: "audible_word_end", anchor: anchor(row, words.endTokenId, words.last, "after") } },
      table: { templateRevision: schema.revision, values: structuredClone(intent.values) },
      ...(intent.backgroundEffect && { backgroundEffect: structuredClone(intent.backgroundEffect) }),
    };
    edited.overlayEvents.push(event);
    return { ok: true, command: { kind: "edit_row", rowId: row.id, row: edited }, overlayId: event.id };
  }
  const basis = intent.basis;
  const found = basis && tableOccurrence(document, basis.rowId, basis.overlayId);
  if (!found || document.projectId !== basis.projectId || document.id !== basis.documentId || document.activeDraft.id !== basis.draftId ||
      found.row.state !== "active" || found.row.plainDirection ||
      !same(found.event, basis.event) || found.event.table.templateRevision !== schema.revision)
    return fail("The Table or its narration changed. Reopen its fields.");
  // Words typed in the row since don't touch the Table; a change to the Table itself does.
  const { row, event } = found;
  if (!Number.isSafeInteger(event.version + 1)) return fail("The Table revision cannot advance.");
  if (intent.type === "highlight") return { ok: true, command: { kind: "edit_table_highlights",
    rowId: row.id, overlayId: event.id, expectedRowVersion: row.version, expectedOverlayVersion: event.version,
    edit: structuredClone(intent.edit) } };
  if (intent.type === "delete") {
    const edited = structuredClone(row);
    edited.overlayEvents = edited.overlayEvents.filter(item => item.id !== event.id);
    return { ok: true, command: { kind: "edit_row", rowId: row.id, row: edited } };
  }
  if (intent.type !== "fields") return fail("Unknown Table edit.");
  const check = tableCheck(intent.values, schema);
  if (!check.ok) return check;
  if (same(intent.values, event.table.values)) return fail("Nothing was changed.");
  const edited = structuredClone(row);
  const target = edited.overlayEvents.find(item => item.id === event.id);
  target.version += 1;
  target.table.values = structuredClone(intent.values);
  return { ok: true, command: { kind: "edit_row", rowId: row.id, row: edited } };
}
