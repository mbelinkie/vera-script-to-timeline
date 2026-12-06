// Read-only projection of saved occurrences, not of timing or design samples.
const wanted = new Map([["image", "still"], ["capture", "web-capture"]]);
const picture = new Map([
  ["image", "still"], ["capture", "web-capture"],
  ["intentional_placeholder", "placeholder"], ["unresolved_visual", "need-to-find"],
]);
const text = value => typeof value === "string" && value.trim() ? value : null;
const validId = id => typeof id === "string" && id.length > 0;

export function z32Kind(payload) {
  if (payload?.kind === "undefined") return "undefined";
  if (payload?.kind !== "visual" || payload.researchQuotePicture) return null;
  if (payload.pictureKind === "unresolved_visual" && payload.source?.kind === "unresolved_visual" &&
      payload.source.wantedPictureKind !== undefined) {
    return wanted.get(payload.source.wantedPictureKind) ?? null;
  }
  return picture.get(payload.pictureKind) ?? null;
}

export function z32CardData(payload) {
  const kind = z32Kind(payload);
  if (kind === null) return null;
  const source = payload.source;
  const pending = payload.pictureKind === "unresolved_visual" &&
    source?.kind === "unresolved_visual" && wanted.get(source.wantedPictureKind) === kind;
  let detail = null;
  if (kind === "undefined") detail = text(payload.description);
  else if (kind === "placeholder") detail = source?.kind === "intentional_placeholder" ? text(source.text) : null;
  else if (kind === "need-to-find" || pending) detail = source?.kind === "unresolved_visual" ? text(source.description) : null;
  else if (kind === "still") detail = text(payload.displayName) ?? text(payload.researchStill?.title);
  else if (kind === "web-capture") detail = text(payload.displayName);

  const mediaKind = kind === "still" || kind === "web-capture";
  const selected = mediaKind && !pending && (
    (source?.kind === "url" && text(source.url) !== null) ||
    (kind === "still" && source?.kind === "media_reference" && validId(source.mediaReferenceId)) ||
    (kind === "web-capture" && source?.kind === "capture_revision" &&
      validId(source.captureId) && validId(source.revisionId))
  );
  return {
    kind, pending, selected, detail, payloadId: payload.payloadId,
    credit: kind === "still" && !pending ? text(payload.researchStill?.credit) : null,
    url: selected && source.kind === "url" ? source.url : null,
  };
}

function savedHold(timing) {
  if (!timing || timing.matchAudioDuration || timing.selectedSourceRange) return null;
  const { numerator, denominator } = timing.placementDuration ?? {};
  if (Number.isSafeInteger(numerator) && numerator > 0 &&
      Number.isSafeInteger(denominator) && denominator > 0) return String(numerator / denominator);
  if (Number.isSafeInteger(timing.durationOverrideMs) && timing.durationOverrideMs > 0) {
    return String(timing.durationOverrideMs / 1000);
  }
  // The project default is read elsewhere in the old app. Do not invent it here.
  return null;
}

export function z32Rows(document) {
  const seenRows = new Set();
  const rows = [];
  for (const block of document.activeDraft.blocks) {
    if (!["narration", "visual_only"].includes(block?.type)) continue;
    if (!validId(block.id) || seenRows.has(block.id)) throw Error("Invalid or duplicate Z32 row identity");
    seenRows.add(block.id);
    const cards = [], seen = new Set();
    function reserve(id) {
      if (!validId(id) || seen.has(id)) throw Error("Invalid or duplicate Z32 occurrence identity");
      seen.add(id);
    }
    function add(id, payload, ordinal, placement, displayOrdinal, timing) {
      reserve(id);
      const model = z32CardData(payload);
      if (!model) return;
      if (!validId(model.payloadId)) throw Error("Missing Z32 payload identity");
      cards.push({
        ...model, rowId: block.id, occurrenceId: id, ordinal, placement, displayOrdinal,
        holdSeconds: placement === "standalone" ? savedHold(timing) : null,
      });
    }
    if (block.type === "narration") {
      const slots = block.primaryVisualSequence?.slots ?? [];
      let numbered = 0;
      slots.forEach((slot, i) => {
        if (slot.kind === "content") {
          // Structural order only; exact timed overlay ordinals belong to the
          // canonical appearance projection, not this draft card model.
          const displayOrdinal = slot.payload?.kind === "on_camera" ? null : ++numbered;
          add(slot.id, slot.payload, i, "content", displayOrdinal);
        } else if (slot.kind === "return") reserve(slot.id);
      });
      (block.unattachedVisuals ?? []).forEach((item, i) =>
        add(item.slotId, item.payload, slots.length + i, "waiting", null));
    } else {
      [block, ...(block.additionalVisuals ?? [])].forEach((item, i) =>
        add(item.payload?.payloadId, item.payload, i, "standalone", null, item.visualOnlyTiming));
    }
    rows.push({ id: block.id, type: block.type, cards });
  }
  return rows;
}

// Only a saved URL source, never provenance, a design URL or an asset ID.
export function sameOriginImageURL(raw, base) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const origin = new URL(base);
    const url = new URL(raw, origin);
    return ["http:", "https:"].includes(url.protocol) &&
      url.origin === origin.origin && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
