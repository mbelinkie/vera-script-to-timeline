// Shared comment identity and card marker projection, independent of either view.
export function sameCommentAnchor(a, b) {
  return !!a && !!b && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => a[key] === b[key]);
}

/** A single card marker counts distinct active, attached discussions, plus one available Research thread. */
export function cardCommentCount(view, blockId, cardId, hasResearchThread = false) {
  const ids = new Set((view?.threads ?? []).filter(({ attachment, resolved }) =>
    !resolved && attachment.status === "attached" && attachment.anchor.kind === "card" &&
    attachment.anchor.blockId === blockId && attachment.anchor.cardId === cardId).map(({ id }) => id));
  return ids.size + (hasResearchThread ? 1 : 0);
}

/** Exact row-scoped card owner. Non-card placements still count towards ambiguity. */
export function commentCardOwner(row, cardId) {
  if (typeof cardId !== "string" || !cardId.trim()) return undefined;
  const matches = row?.type === "narration" ? [
    ...(row.primaryVisualSequence?.slots ?? []).filter(slot => slot.id === cardId),
    ...(row.unattachedVisuals ?? []).filter(item => item.slotId === cardId),
    ...(row.overlayEvents ?? []).filter(event => event.id === cardId),
  ] : row?.type === "visual_only" ? [row, ...(row.additionalVisuals ?? [])]
    .filter(item => item.payload?.payloadId === cardId) : [];
  const owner = matches[0];
  if (matches.length !== 1 || !owner?.payload || owner.kind === "return") return undefined;
  if (row.type === "narration" && (row.overlayEvents ?? []).includes(owner) &&
      (owner.payload.kind !== "visual" || owner.payload.pictureKind !== "graphic")) return undefined;
  return owner;
}
