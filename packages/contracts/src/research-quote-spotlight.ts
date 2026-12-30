import type { NarratedVisualPayloadV2, QuoteBoxV2 } from "./generated/contracts-v2.js";

export function isQuoteBackground(payload: NarratedVisualPayloadV2): boolean {
  return payload.pictureKind === "image" && payload.source.kind === "media_reference" ||
    payload.pictureKind === "unresolved_visual" && payload.source.kind === "unresolved_visual" &&
    payload.source.description === "Find a picture for this Research quote." && !payload.source.wantedPictureKind;
}

export function quotePassageEvidence(box: QuoteBoxV2) {
  const passage = box.passage;
  if (!passage || !box.researchQuoteUseId || !box.researchProjectId) return null;
  const { picture, rectangles } = passage;
  const { width, height, mimeType } = picture.original;
  if (picture.ownerKind !== "quote" || picture.ownerId !== box.researchQuoteId ||
      picture.researchProjectId !== box.researchProjectId || !["image/png", "image/jpeg"].includes(mimeType) ||
      !rectangles.length || rectangles.some(rect => rect.x + rect.width > width || rect.y + rect.height > height)) return null;
  return { picture, rectangles, groupId: box.researchQuoteUseId };
}
