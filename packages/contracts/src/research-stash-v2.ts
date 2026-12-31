/** Compact Research occurrences are saved independently of row/footage ownership. */
import type { ScriptDocumentV2, NarrationBlockV2, QuoteBoxV2, OriginalVisualCueV2, GraphicBackgroundEffectV2 } from "./generated/contracts-v2.js";
import type { AuthoringDiagnosticV2 } from "./authoring-v2.js";
import { applyRowEditV2, serializeAuthoringDocumentV2, type RowEditResultV2 } from "./authoring-v2-rows.js";
import { placeResearchQuoteV2, type ResearchQuotePlacementV2, type AuthorizedResearchQuoteV2 } from "./research-quote-placement.js";
import { insertResearchStillBrowserV2, type ResearchStillBrowserInsertV2 } from "./research-still-browser-insert.js";
import { readKeptOriginalAsset, readKeptStillProvenance } from "./research-still-records.js";
import { liftVisualV2 } from "./authoring-v2-visual-lifecycle.js";
import { isCoverageRefusalV2 } from "./authoring-v2-coverage.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { isWordAnchorCurrentV2 } from "./authoring-v2-validation.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";

export type StashResearchItemV2 = NonNullable<ScriptDocumentV2["stashResearchItems"]>[number];

export type ResearchStashLocationV2 = Pick<StashResearchItemV2, "sectionId" | "noteRowId">;

export type ResearchStashCommandV2 =
  | { kind: "move_stash_research_item"; itemId: string; sectionId: string | null; noteRowId: string | null; afterItemId: string | null }
  | { kind: "delete_stash_research_item"; itemId: string };

const uuid = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);

export function isResearchStashCommandV2(value: unknown): value is ResearchStashCommandV2 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  const keys = Object.keys(command);
  if (!uuid(command.itemId)) return false;
  if (command.kind === "delete_stash_research_item") return keys.length === 2;
  return command.kind === "move_stash_research_item" && keys.length === 5 &&
    [command.sectionId, command.noteRowId, command.afterItemId].every((id) => id === null || uuid(id));
}

function noteEntry(document: ScriptDocumentV2, noteRowId: string) {
  const row = document.stash?.flatMap((bundle) => bundle.rows).find((row) => row.id === noteRowId);
  return row?.type === "narration"
    ? document.stashOutline?.find((entry) => entry.rowId === noteRowId && entry.kind === "note") : undefined;
}

function sectionExists(document: ScriptDocumentV2, sectionId: string | null): boolean {
  return sectionId === null || !!document.stashSections?.some((section) => section.id === sectionId);
}

function sameLocation(left: ResearchStashLocationV2, right: ResearchStashLocationV2): boolean {
  return left.sectionId === right.sectionId && left.noteRowId === right.noteRowId;
}

export function researchStashLocationProblemV2(document: ScriptDocumentV2, item: ResearchStashLocationV2): string | null {
  if (!sectionExists(document, item.sectionId)) return "Choose an existing Stash section.";
  if (item.noteRowId !== null) {
    const entry = noteEntry(document, item.noteRowId);
    if (!entry || entry.sectionId !== item.sectionId) return "An attached Research item needs a saved note in its own section.";
  }
  return null;
}

const safeText = (text: string, required = false): boolean =>
  text.length <= 20_000 && !/[\0\p{Surrogate}]/u.test(text) && (!required || !!text.trim());

/** Called after strict schema validation: frozen metadata only, no live catalog access. */
export function researchStashSnapshotProblemV2(item: StashResearchItemV2): string | null {
  if (item.kind === "quote") {
    const q = item.quote;
    const cue = item.originalQuoteCue;
    if (cue && (cue.cameraCutaways !== undefined ||
        cue.tokenIds[0] !== cue.startTokenId || cue.tokenIds.at(-1) !== cue.endTokenId ||
        new Set(cue.tokenIds.map(id => id.toLowerCase())).size !== cue.tokenIds.length)) {
      return "A saved quote needs its exact historical spoken-word interval.";
    }
    if (!safeText(q.spokenText, true) || !safeText(q.displayText, true) || !safeText(q.speakerName) ||
      !safeText(q.speakerTitle) || !safeText(q.citationText) || !safeText(q.templateRevision, true)) {
      return "The saved quote must retain complete, bounded text and template metadata.";
    }
    if (q.italicSpan && (q.italicSpan.start >= q.italicSpan.end ||
        q.italicSpan.end > [...q.citationText.trim()].length)) return "The quote's italic range must be within its citation.";
    if (item.background) {
      const { picture, displayName } = item.background;
      if (picture.researchProjectId.toLowerCase() !== q.researchProjectId.toLowerCase() ||
          picture.ownerKind === "quote" && picture.ownerId.toLowerCase() !== q.researchQuoteId.toLowerCase() ||
          picture.ownerKind === "source" && picture.ownerId.toLowerCase() !== q.researchSourceId.toLowerCase() ||
          displayName !== undefined && !safeText(displayName)) return "The kept picture must belong to this quote or source.";
      try { readKeptOriginalAsset(picture.original); } catch { return "The quote picture pin is invalid."; }
    }
  } else if (item.kind === "still") {
    const s = item.still;
    if (!safeText(s.title, true) || [s.credit, s.licence, s.usageNote, s.provenance.altText].some(
      (text) => text !== undefined && !safeText(text))) return "The still must retain bounded saved metadata.";
    try {
      readKeptOriginalAsset(s.original);
      readKeptStillProvenance(s.provenance);
    } catch { return "The kept still pin or provenance is invalid."; }
  } else {
    const { researchSelection, researchClipAudio } = item.source;
    if (researchSelection && !researchClipAudio) {
      if (!safeText(researchSelection.title, true) || researchSelection.startMs >= researchSelection.endMs) {
        return "The saved audio selection must retain a valid name and source range.";
      }
    } else if (researchClipAudio && !researchSelection && item.role === "dialogue") {
      const { snapshot, firstSample, endSample } = researchClipAudio;
      const selection = snapshot.loggedSelection;
      const duration = (selection.exportEndMs - selection.exportStartMs) * 48;
      if (!safeText(snapshot.video.title, true) || selection.exportStartMs > selection.transcriptStartMs ||
          selection.transcriptStartMs >= selection.transcriptEndMs || selection.transcriptEndMs > selection.exportEndMs ||
          !Number.isSafeInteger(duration) || duration <= 0 || endSample - firstSample !== duration) {
        return "Logged clip audio requires a verified Dialogue source window.";
      }
    } else return "The saved audio must pin exactly one supported Research source and role.";
  }
  return null;
}

const problem = (message: string): AuthoringDiagnosticV2 => ({
  code: "RESEARCH_STASH_INVALID", message, jsonPath: "/stashResearchItems",
});

function insertAtLocation(items: StashResearchItemV2[], item: StashResearchItemV2, afterItemId: string | null): boolean {
  const index = afterItemId === null
    ? items.findIndex((candidate) => sameLocation(candidate, item))
    : items.findIndex((candidate) => candidate.id === afterItemId && sameLocation(candidate, item));
  if (afterItemId !== null && index < 0) return false;
  items.splice(index < 0 ? items.length : index + (afterItemId === null ? 0 : 1), 0, item);
  return true;
}

/** An ordinary row operation may move the owner, but cannot discard or detach it implicitly. */
export function reconcileResearchStashLocationsV2(document: ScriptDocumentV2): string | null {
  for (const item of document.stashResearchItems ?? []) {
    if (item.noteRowId !== null) {
      const owner = noteEntry(document, item.noteRowId);
      if (!owner) return "Detach saved Research items before removing their Stash note.";
      item.sectionId = owner.sectionId;
    } else if (!sectionExists(document, item.sectionId)) item.sectionId = null;
  }
  return null;
}

/** Internal mutation of a row-edit working copy; the caller owns revision and validation. */
export function editResearchStashItemsV2(document: ScriptDocumentV2, command: ResearchStashCommandV2): string | null {
  const items = document.stashResearchItems ?? [];
  const index = items.findIndex((item) => item.id === command.itemId);
  if (index < 0) return "Choose an existing saved Research occurrence.";
  const [item] = items.splice(index, 1);
  if (command.kind === "move_stash_research_item") {
    const moved = { ...item!, sectionId: command.sectionId, noteRowId: command.noteRowId };
    const error = researchStashLocationProblemV2(document, moved);
    if (error) return error;
    if (!insertAtLocation(items, moved, command.afterItemId)) return "Choose a current Research item in the same Stash location.";
  }
  if (items.length === 0) delete document.stashResearchItems;
  return null;
}

/** Host-only acquisition: caller resolves and authorizes the frozen snapshot. No generic row command accepts it. */
export function captureResearchStashItemV2(
  document: ScriptDocumentV2,
  expectedRevision: number,
  item: StashResearchItemV2,
  afterItemId?: string | null,
): RowEditResultV2 {
  const refuse = (message: string): RowEditResultV2 => ({ ok: false, document, diagnostics: [problem(message)] });
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== (document.rowEditRevision ?? 0) ||
      expectedRevision === Number.MAX_SAFE_INTEGER) return {
    ok: false, document, diagnostics: [{ code: "ROW_REVISION_STALE", message: "The script changed before Stash capture.", jsonPath: "/stashResearchItems" }],
  };
  try {
    // Reuse the canonical saved JSON boundary for legacy as well as new records.
    const working = JSON.parse(serializeAuthoringDocumentV2(document)) as ScriptDocumentV2;
    if (!uuid(item.id)) return refuse("Use a new Research occurrence ID.");
    const occupied = (value: unknown): boolean => typeof value === "string" ? value.toLowerCase() === item.id.toLowerCase() :
      !!value && typeof value === "object" && Object.values(value).some(occupied);
    if (occupied(document) || occupied(Object.fromEntries(Object.entries(item).filter(([key]) => key !== "id")))) {
      return refuse("Use a new Research occurrence ID.");
    }
    const items = working.stashResearchItems ??= [];
    const error = researchStashLocationProblemV2(working, item);
    if (error) return refuse(error);
    if (afterItemId === undefined) items.push(structuredClone(item));
    else if (!insertAtLocation(items, structuredClone(item), afterItemId)) return refuse("Choose a current Research item in the same Stash location.");
    working.rowEditRevision = expectedRevision + 1;
    const saved = JSON.parse(serializeAuthoringDocumentV2(working)) as ScriptDocumentV2;
    return { ok: true, document: saved, diagnostics: [] };
  } catch {
    return refuse("The Research occurrence must be losslessly representable as valid saved JSON.");
  }
}

export type ResearchStashDraftTargetV2 =
  | { kind: "quote"; request: ResearchQuotePlacementV2 }
  | { kind: "still"; placement: ResearchStillBrowserInsertV2["placement"]; expectedDocumentRevision: number };

function refuseResearchStash(document: ScriptDocumentV2, message: string): RowEditResultV2 {
  return { ok: false, document, diagnostics: [problem(message)] };
}

/** The host has checked the saved source. Keep the occurrence reserved until placement succeeds. */
export function consumeResearchStashItemV2(
  document: ScriptDocumentV2, itemId: string, target: ResearchStashDraftTargetV2, backgroundEffect?: GraphicBackgroundEffectV2,
): RowEditResultV2 {
  const items = document.stashResearchItems?.filter((item) => item.id === itemId) ?? [];
  if (items.length !== 1) return refuseResearchStash(document, "Choose one current saved Research occurrence.");
  const item = items[0]!;
  if (item.kind === "quote" && item.originalQuoteCue) {
    return refuseResearchStash(document, "Review the saved quote before attaching it to spoken words.");
  }
  const result = item.kind === "quote" && target.kind === "quote"
    ? placeResearchQuoteV2(document, item.quote, item.background, target.request, undefined, backgroundEffect ? { backgroundEffect } : {})
    : item.kind === "still" && target.kind === "still"
      ? insertResearchStillBrowserV2(document, item.still, {
        expectedDocumentRevision: target.expectedDocumentRevision, researchProjectId: item.still.researchProjectId,
        itemId: item.still.itemId, itemVersion: item.still.itemVersion, placement: target.placement,
      })
      : refuseResearchStash(document, "Choose a destination for this saved Research item kind.");
  return finishResearchStashPlacementV2(document, itemId, result);
}

export type ResearchQuoteReviewChoiceV2 =
  | { kind: "current"; version: number }
  | { kind: "changed"; version: number; choice: "use_current" | "keep_saved" }
  | { kind: "removed" };

export type ResearchQuoteReviewSourceV2 =
  | { kind: "found"; quote: AuthorizedResearchQuoteV2 }
  | { kind: "removed" };

/** Pure mapping of a host-verified exact record. The saved pin is never replaced. */
export function resolveReviewedResearchQuoteV2(saved: AuthorizedResearchQuoteV2,
  live: ResearchQuoteReviewSourceV2, review: ResearchQuoteReviewChoiceV2): AuthorizedResearchQuoteV2 | null {
  if (live.kind === "removed") return review.kind === "removed" ? { ...structuredClone(saved), sourceRemoved: true } : null;
  const q = live.quote;
  if (q.researchProjectId !== saved.researchProjectId || q.researchSourceId !== saved.researchSourceId ||
      q.researchQuoteId !== saved.researchQuoteId || !Number.isSafeInteger(q.researchQuoteVersion) ||
      q.researchQuoteVersion < saved.researchQuoteVersion || review.kind === "removed" ||
      review.version !== q.researchQuoteVersion) return null;
  const next = structuredClone(saved);
  delete next.sourceRemoved;
  if (q.researchQuoteVersion === saved.researchQuoteVersion) return review.kind === "current" ? next : null;
  if (review.kind !== "changed") return null;
  if (review.choice === "keep_saved") return next;
  if (review.choice !== "use_current") return null;
  Object.assign(next, { researchQuoteVersion: q.researchQuoteVersion, spokenText: q.spokenText,
    displayText: q.displayText, speakerName: q.speakerName, speakerTitle: q.speakerTitle,
    citationText: q.citationText, italicSpan: structuredClone(q.italicSpan) });
  delete next.citationOverridden;
  if (q.citationOverridden) next.citationOverridden = true;
  return next;
}

/**
 * Host-only restore after source review. A historical quote is attach-only.
 * The host resolves the approved current/kept/removed wording; this boundary
 * keeps the original source identity, template and background immutable.
 */
export function consumeRestoredResearchQuoteV2(
  document: ScriptDocumentV2, itemId: string, request: ResearchQuotePlacementV2,
  resolved: AuthorizedResearchQuoteV2, makeId?: () => string,
): RowEditResultV2 {
  const items = document.stashResearchItems?.filter(item => item.id === itemId) ?? [];
  const item = items[0];
  if (items.length !== 1 || item?.kind !== "quote" || !item.originalQuoteCue ||
      request.destination.kind !== "selected_words") {
    return refuseResearchStash(document, "Choose one saved quote from the script and current spoken words.");
  }
  const saved = item.quote;
  if (resolved.researchProjectId !== saved.researchProjectId ||
      resolved.researchSourceId !== saved.researchSourceId ||
      resolved.researchQuoteId !== saved.researchQuoteId ||
      resolved.researchQuoteVersion < saved.researchQuoteVersion ||
      resolved.templateRevision !== saved.templateRevision ||
      resolved.templateProjectRevisionId !== saved.templateProjectRevisionId) {
    return refuseResearchStash(document, "The reviewed quote must preserve its saved source and template.");
  }
  return finishResearchStashPlacementV2(document, itemId,
    placeResearchQuoteV2(document, resolved, item.background, request, makeId, { reuseCoveredBackground: true, backgroundEffect: item.backgroundEffect ?? null }));
}

/** The host has reauthorized and placed the exact saved pin using the Library's
 * role-aware adapter. Do not consume a saved item for a different or old cue. */
export function consumePlacedResearchStashAudioV2(
  document: ScriptDocumentV2, itemId: string, cueId: string, result: RowEditResultV2,
): RowEditResultV2 {
  if (!result.ok) return { ...result, document };
  const item = document.stashResearchItems?.find((candidate) => candidate.id === itemId);
  const span = result.document.rowAudioSpans?.find((candidate) => candidate.id === cueId);
  if (item?.kind !== "audio" || !span || document.rowAudioSpans?.some((candidate) => candidate.id === cueId) ||
      (span.role ?? "music") !== item.role || !sameAuthoringJsonV2(span.source, item.source)) {
    return refuseResearchStash(document, "The audio placement did not preserve the exact saved source and role.");
  }
  return finishResearchStashPlacementV2(document, itemId, result);
}

function finishResearchStashPlacementV2(
  document: ScriptDocumentV2, itemId: string, result: RowEditResultV2,
): RowEditResultV2 {
  if (!result.ok) return { ...result, document };
  if (result.document.rowEditRevision !== (document.rowEditRevision ?? 0) + 1 ||
      JSON.stringify(result.document.stashResearchItems) !== JSON.stringify(document.stashResearchItems)) {
    return refuseResearchStash(document, "The Research placement did not preserve the saved occurrences.");
  }
  const working = structuredClone(result.document);
  working.stashResearchItems = working.stashResearchItems!.filter((candidate) => candidate.id !== itemId);
  if (!working.stashResearchItems.length) delete working.stashResearchItems;
  try {
    return { ...result, document: JSON.parse(serializeAuthoringDocumentV2(working)) as ScriptDocumentV2 };
  } catch {
    return refuseResearchStash(document, "The Research placement could not be saved atomically.");
  }
}

export interface ResearchQuoteBoxCaptureV2 {
  expectedDocumentRevision: number;
  rowId: string;
  expectedRowVersion: number;
  overlayId: string;
  expectedOverlayVersion: number;
}

/** Read the actual authored box, not an independently edited Library display. */
export function researchQuoteBoxForStashV2(document: ScriptDocumentV2, request: ResearchQuoteBoxCaptureV2) {
  const row = document.activeDraft.blocks.find(({ id }) => id === request.rowId);
  if (row?.type !== "narration" || row.state !== "active" || row.version !== request.expectedRowVersion) return null;
  const event = row.overlayEvents.find(({ id }) => id === request.overlayId);
  const box = event?.quoteBox;
  if (!event || !box?.researchProjectId || !box.researchSourceId || !box.researchQuoteVersion ||
      event.version !== request.expectedOverlayVersion) return null;
  const payloads = [
    ...(row.primaryVisualSequence?.slots ?? []).flatMap((slot) => slot.kind === "content" ? [slot.payload] : []),
    ...(row.unattachedVisuals ?? []).map(({ payload }) => payload),
  ];
  const payload = payloads.find((candidate) => "payloadId" in candidate && candidate.payloadId === box.backgroundPayloadId);
  const background = payload?.kind === "visual" && payload.researchQuotePicture
    ? { kind: "still_image" as const, picture: payload.researchQuotePicture,
      ...(payload.displayName ? { displayName: payload.displayName } : {}) } : null;
  // Only the exact contiguous words attributed to this use can recover an
  // inserted quote independently of a newer Library version or display edit.
  const attributed = row.tokens.filter((token) => box.researchQuoteUseId &&
    token.researchQuoteProvenance?.useId === box.researchQuoteUseId);
  const first = attributed[0];
  const last = attributed.at(-1);
  let spokenText: string | null = null;
  const firstIndex = first ? row.tokens.indexOf(first) : -1;
  if (first && last && attributed.every((token, index) => row.tokens[firstIndex + index] === token)) {
    const text = row.text.slice(first.startOffset, last.endOffset);
    if ((text.startsWith("“") && text.endsWith("”")) || (text.startsWith('"') && text.endsWith('"'))) {
      spokenText = text.slice(1, -1);
    }
  }
  return { row, event, box, background, spokenText };
}

/** Capture the exact overlay cue, never the background or attributed narration. */
export function originalQuoteCueV2(document: ScriptDocumentV2, request: ResearchQuoteBoxCaptureV2): OriginalVisualCueV2 | null {
  const source = researchQuoteBoxForStashV2(document, request);
  if (!source) return null;
  const { row, event } = source;
  const timing = event.timing;
  if (timing.kind !== "timed" || timing.start?.kind !== "word" ||
      timing.end?.kind !== "audible_word_end" || row.plainDirection === true) return null;
  const start = timing.start.anchor, end = timing.end.anchor;
  if (start.affinity !== "before" || end.affinity !== "after" ||
      !isWordAnchorCurrentV2(start, row) || !isWordAnchorCurrentV2(end, row)) return null;
  const words = spokenTokensV2(row);
  const first = words.findIndex(w => w.id === start.tokenId);
  const last = words.findIndex(w => w.id === end.tokenId);
  if (first < 0 || last < first) return null;
  const tokenIds = words.slice(first, last + 1).map(w => w.id);
  if (new Set(tokenIds.map(id => id.toLowerCase())).size !== tokenIds.length) return null;
  let sectionId: string | null = null;
  for (const block of document.activeDraft.blocks) {
    if (block.id === row.id) return { rowId: row.id, sectionId,
      startTokenId: start.tokenId, endTokenId: end.tokenId, tokenIds: [tokenIds[0]!, ...tokenIds.slice(1)] };
    if (block.type === "section") sectionId = block.id;
  }
  return null;
}

/** Retire a generated quote-only slate after its last overlay has gone.
 * Use the existing coverage operation; never remove a real/shared picture.
 * The caller owns a private row copy and validates the final row edit.
 */
export function retireUnusedQuoteBackgroundV2(row: NarrationBlockV2, backgroundPayloadId: QuoteBoxV2["backgroundPayloadId"]) {
  // A real or author-replaced background is an independent visual. Only the
  // automatically generated, no-longer-shared Need to Find is retired, since
  // its quote-specific build-slate exception disappears with the overlay.
  if (!row.overlayEvents.some(({ quoteBox }) => quoteBox?.backgroundPayloadId === backgroundPayloadId)) {
    const slot = row.primaryVisualSequence?.slots.find((candidate) =>
      candidate.kind === "content" && candidate.payload.kind === "visual" &&
      candidate.payload.payloadId === backgroundPayloadId);
    const waiting = row.unattachedVisuals?.find(({ payload }) => payload.kind === "visual" &&
      payload.payloadId === backgroundPayloadId);
    const payload = slot?.kind === "content" ? slot.payload : waiting?.payload;
    if (payload?.kind === "visual" && payload.pictureKind === "unresolved_visual" &&
        payload.source.kind === "unresolved_visual" && payload.source.description === "Find a picture for this Research quote." &&
        !payload.source.wantedPictureKind) {
      const removed = liftVisualV2(row, slot?.id ?? waiting!.slotId, "stashed");
      if (isCoverageRefusalV2(removed)) return removed;
    }
  }
  return null;
}

/** Capture the overlay and retire only its unshared generated missing-picture placeholder. */
export function captureResearchQuoteBoxV2(
  document: ScriptDocumentV2, request: ResearchQuoteBoxCaptureV2, location: ResearchStashLocationV2,
  itemId: string, spokenText: string | null, afterItemId: string | null,
): RowEditResultV2 {
  const source = researchQuoteBoxForStashV2(document, request);
  if (!source) return refuseResearchStash(document, "The quote box changed before Stash capture.");
  const { row, event, box, background } = source;
  const origin = originalQuoteCueV2(document, request);
  if (!origin) return refuseResearchStash(document, "The quote no longer has an exact spoken-word cue.");
  // Attached quotes need not have inserted narration. The exact authored
  // display is sufficient as a frozen snapshot for attach-only restoration.
  const frozenSpokenText = source.spokenText ?? spokenText ?? box.displayText;
  if (!frozenSpokenText) return refuseResearchStash(document, "The original quote wording is unavailable. Keep the quote box until its wording can be verified.");
  const editedRow = structuredClone(row);
  editedRow.overlayEvents = editedRow.overlayEvents.filter(({ id }) => id !== event.id);
  const backgroundProblem = retireUnusedQuoteBackgroundV2(editedRow, box.backgroundPayloadId);
  if (backgroundProblem) return refuseResearchStash(document, backgroundProblem.message);
  const fields = {
    researchQuoteId: box.researchQuoteId, displayText: box.displayText,
    speakerName: box.speakerName, speakerTitle: box.speakerTitle,
    citationText: box.citationText, italicSpan: box.italicSpan, templateRevision: box.templateRevision,
    ...(box.templateProjectRevisionId ? { templateProjectRevisionId: box.templateProjectRevisionId } : {}),
    ...(box.passage ? { passage: box.passage } : {}),
    ...(box.citationOverridden ? { citationOverridden: true as const } : {}),
    ...(box.sourceRemoved ? { sourceRemoved: true as const } : {}),
  };
  const captured = captureResearchStashItemV2(document, request.expectedDocumentRevision, {
    ...location, id: itemId, kind: "quote", background, originalQuoteCue: origin,
    ...(event.backgroundEffect && { backgroundEffect: structuredClone(event.backgroundEffect) }),
    quote: { ...fields, researchProjectId: box.researchProjectId!, researchSourceId: box.researchSourceId!,
      researchQuoteVersion: box.researchQuoteVersion!, spokenText: frozenSpokenText },
  }, afterItemId);
  if (!captured.ok) return captured;
  // The private intermediate is never published. The ordinary row edit owns the sole revision advance.
  captured.document.rowEditRevision = request.expectedDocumentRevision;
  const edited = applyRowEditV2(captured.document, request.expectedDocumentRevision, {
    kind: "edit_row", rowId: row.id, row: editedRow,
  });
  return edited.ok ? edited : { ...edited, document };
}
