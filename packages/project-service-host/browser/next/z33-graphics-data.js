import { cardOwner, visualOrdinals } from "./z20-card-order.js";
import { z20Blocks } from "./z20-model.js";
// Read-only saved occurrence projection. Graphic source/revision IDs are not
// placement identities: several placements can refer to the same graphic.
const isGraphic = payload => cardOwner(payload) === "z33";
const validId = id => typeof id === "string" && id.length > 0;

function startIndex(row, boundary) {
  if (boundary?.kind === "row_start") return 0;
  const anchor = boundary?.anchor;
  if (anchor?.blockId !== row.id) return Infinity;
  const index = (row.tokens ?? []).findIndex(token => token.id === anchor.tokenId);
  return index < 0 ? Infinity : index;
}

function rowOccurrences(row) {
  if (row.type === "visual_only") {
    return [row, ...(row.additionalVisuals ?? [])].map((visual, index) => ({
      id: index === 0 ? row.id : visual.payload.payloadId,
      payload: visual.payload, kind: "visual_only", timing: visual.visualOnlyTiming,
    }));
  }
  if (row.type !== "narration") return [];
  const primary = (row.primaryVisualSequence?.slots ?? [])
    .filter(slot => slot.kind === "content").map(slot => ({
      id: slot.id, payload: slot.payload, kind: "primary", cutaway: slot.relation?.kind === "cutaway", timing: slot.boundaryBefore,
      start: startIndex(row, slot.boundaryBefore),
    }));
  const overlays = (row.overlayEvents ?? []).map(event => ({
    id: event.id, payload: event.payload, kind: "overlay", timing: event.timing,
    lowerThird: event.lowerThird, quoteBox: event.quoteBox, table: event.table, start: startIndex(row, event.timing?.start),
  }));
  // At equal starts, primary cards precede overlays. Unresolved anchors remain
  // visible after resolved cards, in stable stored order, without invented timing.
  const ordered = [...primary, ...overlays].sort((a, b) =>
    a.start === b.start ? Number(a.kind === "overlay") - Number(b.kind === "overlay") : a.start - b.start);
  return [...ordered, ...(row.unattachedVisuals ?? []).map(item => ({
    id: item.slotId, payload: item.payload, kind: "unattached",
  }))];
}

// r36's card label (cardAria and defaultNote in S03 Integrated Authoring r36). The row is named by
// its words (cmUniqueName, as DF-20 names it); a row without words has no row prefix.
const NOTES = {
  overlay: "Transparent Graphic layer. The base visual stays visible beneath this independently timed range; " +
    "it has no parent clip and creates no return.",
  primary: "Full-frame graphic. Narration is VO over this range.",
  visual_only: "Visual-only row timed by duration; there are no narration anchors.",
};
export function cardLabel(graphic) {
  const note = NOTES[graphic.kind];
  return (graphic.rowWords && graphic.number !== null ? "“" + graphic.rowName + "”, visual " + graphic.number + ", " : "") +
    "Graphic, " + graphic.title + (graphic.sourceRemoved ? ". Removed from Research" : "") + (note ? ". " + note : "") + " — activate for details.";
}

// A graphic's name is its own saved text. A graphic made elsewhere is saved only as ids, so it stays "Graphic".
const saved = value => typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
const titled = id => saved(id).split("-").map(word => word === "and" ? word : word.slice(0, 1).toUpperCase() + word.slice(1)).join(" ");
const shorten = text => text.length > 60 ? text.slice(0, 60).replace(/\s+\S*$/u, "") + "…" : text;
export function graphicTitle(payload, { lowerThird, quoteBox, table } = {}) {
  if (saved(payload?.displayName)) return payload.displayName;
  const named = (type, text) => text ? type + " · " + text : type;
  if (lowerThird) {
    const { topLineOverride, bottomLineOverride, country, year } = lowerThird.values ?? {};
    // Lines nobody typed are filled in by the template from the saved country and year.
    return named("Lower third", [topLineOverride, bottomLineOverride].map(saved).filter(Boolean).join(" · ") ||
      [titled(country), year].filter(Boolean).join(" "));
  }
  if (quoteBox) return named("Quote", saved(quoteBox.displayText) ? "“" + shorten(saved(quoteBox.displayText)) + "”" : saved(quoteBox.speakerName));
  if (table) return named("Table", saved(table.values?.title));
  return "Graphic";
}
// The small picture has room for the text only, not its type. A quote is already short.
const pictureText = title => title.startsWith("Quote · “") ? title.slice("Quote · ".length)
  : shorten(title.replace(/^(?:Lower third|Quote|Table) · /u, ""));

export function savedGraphics(document) {
  const rows = new Set(), identities = new Set(), result = [];
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration" && row.type !== "visual_only") continue;
    if (!validId(row.id) || rows.has(row.id)) throw Error("Invalid or duplicate saved graphic row identity");
    rows.add(row.id);
    // Narration rows share the r36 numbering with brackets and lanes; a
    // visual-only row keeps its stored position.
    const ordinals = row.type === "narration" ? visualOrdinals(row, document) : null;
    for (const [index, occurrence] of rowOccurrences(row).entries()) {
      const { id, payload, lowerThird, quoteBox, table, kind, timing, cutaway = false } = occurrence;
      if (!isGraphic(payload)) continue;
      if (!validId(id) || identities.has(id) || !validId(payload.payloadId)) {
        throw Error("Invalid or duplicate saved graphic occurrence identity");
      }
      identities.add(id);
      const source = payload.source;
      const title = graphicTitle(payload, occurrence);
      result.push({
        pictureText: saved(payload.displayName) ? title : pictureText(title),
        id, rowId: row.id, rowType: row.type, rowText: typeof row.text === "string" ? row.text : "",
        rowWords: row.type === "narration" && /\S/u.test(row.text ?? ""),
        payloadId: payload.payloadId, kind, cutaway, number: ordinals ? ordinals.get(id) ?? null : index + 1, title, source, timing, lowerThird, ...(quoteBox ? { quoteBox } : {}), ...(quoteBox?.sourceRemoved ? { sourceRemoved: true } : {}), ...(table ? { table } : {}),
      });
    }
  }
  // Identities are checked above, so the row frame's naming sees valid rows.
  if (result.length) {
    const names = new Map(z20Blocks(document).map(block => [block.id, block.name]));
    for (const graphic of result) graphic.rowName = names.get(graphic.rowId);
  }
  return result;
}
