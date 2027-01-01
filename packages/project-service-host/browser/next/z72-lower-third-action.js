// Resolve the same authored edit_row operation as the classic lower-third form,
// against the writer's queued document, not a stale renderer copy.
import { resolveSelection } from "./z51-selection-model.js";

export function lowerThirdEditBasis(document, rowId, eventId) {
  const row = document?.activeDraft?.blocks.find(item => item.id === rowId && item.type === "narration" && item.state === "active");
  const event = row?.overlayEvents.find(item => item.id === eventId && item.lowerThird);
  return event ? { projectId: document.projectId, documentId: document.id, draftId: document.activeDraft.id, rowId, eventId,
    rowVersion: row.version, eventVersion: event.version } : null;
}

export function lowerThirdCommand(document, intent, newId) {
  const basis = intent?.basis;
  if (!basis || basis.projectId !== document.projectId || basis.documentId !== document.id) return null;
  const row = document.activeDraft.blocks.find(item => item.id === basis.rowId && item.type === "narration" && item.state === "active");
  if (!row) return null;
  let overlayEvents;
  if (intent.kind === "place") {
    if (row.version !== basis.rowVersion) return null;
    const words = resolveSelection(document, basis);
    if (!words || !intent.value) return null;
    const anchor = (tokenId, affinity) => ({ blockId: row.id, tokenId, affinity, anchorVersion: row.version,
      quotedWord: row.tokens.find(token => token.id === tokenId).value });
    overlayEvents = [...row.overlayEvents, { id: newId(), version: 1, lowerThird: intent.value,
      timing: { kind: "timed", start: { kind: "word", anchor: anchor(words.startTokenId, "before") },
        end: { kind: "audible_word_end", anchor: anchor(words.endTokenId, "after") } },
      payload: { kind: "visual", payloadId: newId(), pictureKind: "graphic", sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "graphic_revision", graphicId: "5580321e-660b-4e31-aabc-a922a940055d", revisionId: "7abb4e07-a3c6-472f-993e-6b752a862385" } } }];
  } else {
    // Words typed in the row since don't touch the graphic; a change to the graphic itself does.
    if (basis.draftId !== document.activeDraft.id) return null;
    const event = row.overlayEvents.find(item => item.id === basis.eventId);
    if (!event?.lowerThird || event.version !== basis.eventVersion || !["edit", "remove"].includes(intent.kind)) return null;
    if (intent.kind === "edit" && !intent.value) return null;
    overlayEvents = intent.kind === "remove" ? row.overlayEvents.filter(item => item !== event) :
      row.overlayEvents.map(item => item === event ? { ...item, version: item.version + 1, lowerThird: intent.value } : item);
  }
  return { kind: "edit_row", rowId: row.id, row: { ...row, overlayEvents } };
}
