// Adapt the shared editor's ephemeral word witnesses to exact narration anchors.
// The server independently validates the saved capture and the current word range.
export function articleProjectionMatches(head, projectId, card, projection) {
  const identity = projection?.identity;
  const row = head?.document?.activeDraft?.blocks?.find(row => row.id === card.rowId);
  const payload = row?.type === "narration" && row.primaryVisualSequence?.slots?.find(
    slot => slot.kind === "content" && slot.id === card.occurrenceId)?.payload;
  const source = payload?.source;
  const pin = source?.kind === "research_page_revision" ? {
    captureId: source.captureId, revisionId: source.revisionHash, rasterDigest: source.rasterDigest,
  } : source?.kind === "capture_revision" && source.identity ? {
    captureId: source.captureId, revisionId: source.revisionId, rasterDigest: source.identity.rasterDigest,
  } : null;
  return projection?.kind === "article" && !!pin && payload.payloadId === card.payloadId &&
    identity?.projectId === projectId && identity.documentId === head.document.id &&
    identity.revision === head.revision && identity.digest === head.digest &&
    identity.rowEditRevision === (head.document.rowEditRevision ?? 0) &&
    identity.rowId === row.id && identity.rowVersion === row.version &&
    identity.payloadId === payload.payloadId && identity.placementId === payload.payloadId &&
    [projection.saved?.capture, projection.capture?.pin].every(value => value &&
      Object.keys(pin).every(key => value[key] === pin[key]));
}

export function articleEdit(projection, frames, groups) {
  if (projection?.kind !== "article" || projection.resolution?.status !== "ready" ||
      projection.timing?.status !== "word" || !Array.isArray(projection.anchors) ||
      !Array.isArray(frames) || !Array.isArray(groups)) return null;
  const pin = projection.saved?.capture;
  const base = projection.timing.sourceBasis;
  if (!pin || !base?.holds || base.holds.length !== projection.anchors.length) return null;
  const anchor = word => {
    const index = word?.ordinal;
    const exact = projection.anchors[index], hold = base.holds[index];
    if (!Number.isSafeInteger(index) || !exact || !hold || word.text !== hold.text ||
        exact.quotedWord !== hold.text || exact.tokenId !== hold.ref.tokenId ||
        !["tokenId", "transcriptVersionId", "trackId", "trackVersion"].every(key => word.ref?.[key] === hold.ref[key]))
      throw new RangeError("Article word witness changed");
    return structuredClone(exact);
  };
  try {
    return { captureId: pin.captureId, captureVersion: pin.revisionId, rasterDigest: pin.rasterDigest,
      frames: frames.map(frame => ({ ...structuredClone(frame), first: anchor(frame.first), last: anchor(frame.last) })),
      groups: groups.map(({ off, ...group }) => ({ ...structuredClone(group), on: anchor(group.on), ...(off && { off: anchor(off) }) })) };
  } catch { return null; }
}
