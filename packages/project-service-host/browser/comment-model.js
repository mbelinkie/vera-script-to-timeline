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
