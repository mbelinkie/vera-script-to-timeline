// Browser-local read projection of the saved v2 document; never walk Stash,
// supporting items, unplaced visuals, sources' identifiers, or draft notes.

/** @param {import("@vera/contracts/v2").NarrationBlockV2} row */
function spokenCopy(row) {
  if (row.plainDirection === true) return "";
  const tokens = row.tokens;
  let copy = "";
  let cursor = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].spoken !== false) continue;
    const start = tokens[i].startOffset - 1;
    let end = tokens[i].endOffset;
    while (i + 1 < tokens.length && tokens[i + 1].spoken === false &&
      !/[[\]]/u.test(row.text.slice(end, tokens[i + 1].startOffset))) {
      end = tokens[++i].endOffset;
    }
    // Saved v2 represents a nonspoken run by an explicitly marked pair.
    // Fail closed for malformed runs rather than show private directions.
    if (start < cursor || row.text[start] !== "[" || row.text[end] !== "]") return "";
    copy += row.text.slice(cursor, start) + " ";
    cursor = end + 1;
  }
  return copy + row.text.slice(cursor);
}

/** @param {import("@vera/contracts/v2").NarratedVisualPayloadV2 | import("@vera/contracts/v2").StandaloneVisualPayloadV2} payload */
function graphicCopy(payload) {
  if (payload.kind !== "visual") return "";
  if (payload.pictureKind === "wall_of_text" && payload.source.kind === "wall_of_text") return payload.source.text;
  if (payload.pictureKind !== "graphic") return "";
  // A pinned graphic revision has only IDs, not on-screen copy. The
  // explicitly authored visible placement name (or legacy editor title)
  // is the only safe label to use. Do not invent one from source metadata.
  return payload.displayName || (typeof payload.title === "string" ? payload.title : "");
}

/** @param {import("@vera/contracts/v2").OverlayEventV2} event */
function overlayCopy(event) {
  if (event.quoteBox) return { kind: "quote", text: event.quoteBox.displayText };
  if (event.table) {
    const { title, tableData } = event.table.values;
    return { kind: "gfx", text: [title, ...tableData.flat()].join(" ") };
  }
  if (event.lowerThird) {
    const { topLineOverride, bottomLineOverride, year } = event.lowerThird.values;
    return { kind: "gfx", text: [topLineOverride, bottomLineOverride, year].filter(v => v != null).join(" ") };
  }
  return { kind: "gfx", text: graphicCopy(event.payload) };
}

/** @param {import("@vera/contracts/v2").NarrationBlockV2} row */
function orderedVisuals(row) {
  const tokenOrder = new Map(row.tokens.map((token, i) => [token.id, i]));
  const position = (anchor) => anchor?.blockId === row.id
    ? tokenOrder.get(anchor.tokenId) ?? Infinity : Infinity;
  let preceding = -1;
  const visuals = [];
  for (const slot of row.primaryVisualSequence?.slots ?? []) {
    if (slot.kind !== "content") continue;
    const boundary = slot.boundaryBefore;
    if (boundary.kind === "row_start") preceding = -1;
    else if (boundary.kind === "spoken_word" || boundary.kind === "audible_word_end") preceding = position(boundary.anchor);
    // The saved sequence owns ordering of media-end slots.
    if (slot.payload.kind === "visual") visuals.push({ start: preceding, segment: { kind: "gfx", text: graphicCopy(slot.payload) } });
  }
  for (const event of row.overlayEvents) {
    const start = event.timing.start;
    visuals.push({ start: start?.kind === "word" || start?.kind === "audible_word_end" ? position(start.anchor) : Infinity,
      segment: overlayCopy(event) });
  }
  // Stable sort: primary sequence before an overlay at the same word,
  // otherwise the earlier authored word comes first.
  return visuals.sort((a, b) => a.start - b.start).map(({ segment }) => segment);
}

/** @param {import("@vera/contracts/v2").ScriptDocumentV2} document
 * @returns {import("./clip-breaker-model.js").ScriptSegment[]} */
export function scriptSegments(document) {
  const segments = [];
  const append = (kind, text) => {
    if (typeof text !== "string") return;
    const normalized = text.trim().replace(/\s+/gu, " ");
    if (normalized) segments.push({ kind, text: normalized });
  };
  for (const block of document.activeDraft.blocks) {
    if (block.type === "narration" && block.state === "active") {
      append("vo", spokenCopy(block));
      for (const segment of orderedVisuals(block)) append(segment.kind, segment.text);
    } else if (block.type === "visual_only") {
      for (const visual of [block, ...(block.additionalVisuals ?? [])]) append("gfx", graphicCopy(visual.payload));
    }
  }
  return segments;
}
