/** A shared background has no single passage, even if one quote used to have it on. */
export function quotePassageFor(row, payload) {
  if (row?.state !== "active" || !payload?.payloadId ||
      !(payload.pictureKind === "image" && payload.source?.kind === "media_reference" ||
        payload.source?.kind === "unresolved_visual" && !payload.source.wantedPictureKind &&
        payload.source.description === "Find a picture for this Research quote.")) return null;
  const owners = (row.overlayEvents ?? []).filter(({ quoteBox }) => quoteBox?.backgroundPayloadId === payload.payloadId);
  if (owners.length !== 1) return null;
  const { id: overlayId, quoteBox: box } = owners[0];
  const { picture, rectangles } = box.passage ?? {};
  if (!rectangles?.length || !picture?.original || picture.ownerKind !== "quote" ||
      picture.ownerId !== box.researchQuoteId || picture.researchProjectId !== box.researchProjectId ||
      picture.original.mimeType !== "image/png" || rectangles.some(rect =>
        rect.x + rect.width > picture.original.width || rect.y + rect.height > picture.original.height)) return null;
  return { overlayId, enabled: box.highlightPassage === true, picture };
}

export function quoteBackgroundPicture(row, payload) {
  const passage = quotePassageFor(row, payload);
  return passage?.enabled ? passage.picture : payload?.researchQuotePicture;
}
