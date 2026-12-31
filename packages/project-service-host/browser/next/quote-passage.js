/** Offer recovery for an existing highlight, including older shared backgrounds. */
export function quotePassageFor(row, payload) {
  if (row?.state !== "active" || !payload?.payloadId) return null;
  const owners = (row.overlayEvents ?? []).filter(({ quoteBox }) => quoteBox?.backgroundPayloadId === payload.payloadId);
  const active = owners.find(({ quoteBox }) => quoteBox.highlightPassage === true);
  if (owners.length !== 1) return active ? { overlayId: active.id, enabled: true } : null;
  const { id: overlayId, quoteBox: box } = owners[0];
  const enabled = box.highlightPassage === true;
  if (!enabled && (!box.researchQuoteUseId ||
      !(payload.pictureKind === "image" && payload.source?.kind === "media_reference" ||
        payload.source?.kind === "unresolved_visual" && !payload.source.wantedPictureKind &&
        payload.source.description === "Find a picture for this Research quote."))) return null;
  const { picture, rectangles } = box.passage ?? {};
  if (!rectangles?.length || !picture?.original || picture.ownerKind !== "quote" ||
      picture.ownerId !== box.researchQuoteId || picture.researchProjectId !== box.researchProjectId ||
      !["image/png", "image/jpeg"].includes(picture.original.mimeType) || rectangles.some(rect =>
        rect.x + rect.width > picture.original.width || rect.y + rect.height > picture.original.height)) return { overlayId, enabled };
  return { overlayId, enabled, picture };
}

export function quoteBackgroundPicture(row, payload) {
  const passage = quotePassageFor(row, payload);
  return passage?.enabled && passage.picture || payload?.researchQuotePicture;
}
