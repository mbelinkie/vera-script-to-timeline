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
    lowerThird: event.lowerThird, start: startIndex(row, event.timing?.start),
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
    "Graphic, " + graphic.title + (note ? ". " + note : "") + " — activate for details.";
}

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
      const { id, payload, lowerThird, kind, timing, cutaway = false } = occurrence;
      if (!isGraphic(payload)) continue;
      if (!validId(id) || identities.has(id) || !validId(payload.payloadId)) {
        throw Error("Invalid or duplicate saved graphic occurrence identity");
      }
      identities.add(id);
      const source = payload.source;
      const title = typeof payload.displayName === "string" && payload.displayName.trim()
        ? payload.displayName : lowerThird ? "Lower third" : "Graphic";
      result.push({
        id, rowId: row.id, rowType: row.type, rowText: typeof row.text === "string" ? row.text : "",
        rowWords: row.type === "narration" && /\S/u.test(row.text ?? ""),
        payloadId: payload.payloadId, kind, cutaway, number: ordinals ? ordinals.get(id) ?? null : index + 1, title, source, timing, lowerThird,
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
