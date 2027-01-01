// #1853: one section-local insertion gap and its exact two-sided picture
// boundary. The host, not this structural mirror, qualifies timing/handles.
import { onCameraRow, rowGaps, rowSections, transitionClipRow } from "../row-model.js";

const sameGap = (a, b) => !!a && !!b && a.sectionId === b.sectionId &&
  a.afterRowId === b.afterRowId && a.beforeRowId === b.beforeRowId;
const samePair = (intent, from, to) =>
  intent.fromRowId === from.id && intent.toRowId === to.id;
const transitionRow = row => transitionClipRow(row) || onCameraRow(row);
const validVersion = value => Number.isSafeInteger(value) && value > 0;

// Only the incoming row owns the boundary, even across empty headings.
// Opening fades and terminal gaps are deliberately outside this issue.
export function gapBoundary(document, requested) {
  const blocks = document?.activeDraft?.blocks;
  if (!Array.isArray(blocks)) return null;
  const gap = rowGaps(blocks).find(candidate => sameGap(candidate, requested));
  if (!gap?.beforeRowId) return null;
  const rows = rowSections(blocks).flatMap(section => section.rows);
  const index = rows.findIndex(row => row.id === gap.beforeRowId);
  if (index < 1) return null;
  const from = rows[index - 1], to = rows[index];
  if (gap.afterRowId !== null && gap.afterRowId !== from.id) return null;
  const intents = document.rowTransitions ?? [];
  const saved = intents.find(intent => samePair(intent, from, to) && intent.state === "active");
  // Same exact pair always conflicts, including needs_review. Active
  // two-sided intents reserve both rows; an opening fade does not.
  const occupied = intents.some(intent => samePair(intent, from, to) ||
    (intent.fromRowId !== undefined && intent.state === "active" &&
      [intent.fromRowId, intent.toRowId].some(id => id === from.id || id === to.id)));
  // The Intro's row has no words, and still swishes out (#2558).
  const introRow = !!document.introOutro?.some(item => item.kind === "intro" && item.rowId === from.id);
  const full = row => row.type === "visual_only" && transitionClipRow(row, "full");
  const soundBlocked = !occupied && (full(from) || full(to)) &&
    (introRow || transitionRow(from) || full(from)) && (transitionRow(to) || full(to));
  return { gap, from, to, saved: saved ?? null,
    ...(soundBlocked ? { transitionUnavailableReason: "Switch this clip to No sound to add a transition." } : {}),
    // The Swish that came with the Intro (#2558). It is an ordinary transition, drawn as the Intro's own.
    introSwish: saved?.effect === "Swish" && introRow,
    canAdd: !occupied && (introRow || transitionRow(from)) && transitionRow(to) };
}

export function captureGap(document, destination) {
  if (!document?.projectId || !document.id) return null;
  const bound = gapBoundary(document, destination);
  if (!bound) return null;
  return Object.freeze({
    projectId: document.projectId, documentId: document.id,
    destination: Object.freeze({ ...bound.gap }),
    fromRowId: bound.from.id, toRowId: bound.to.id,
    transitionId: bound.saved?.id ?? null,
  });
}

// Resolve at the queue turn. Even when the section-local destination still
// exists, a different predecessor across a heading is not the chosen pair.
export function resolveGap(document, capture) {
  if (!capture || !document || document.id !== capture.documentId ||
      document.projectId !== capture.projectId) return null;
  const bound = gapBoundary(document, capture.destination);
  return bound && bound.from.id === capture.fromRowId &&
    bound.to.id === capture.toRowId ? bound : null;
}

// Resolve fresh versions for the original pair only; no choice, duration,
// alignment or source evidence is manufactured here. Removal remains
// available for the exact saved active intent even if shape has changed.
export function gapTransitionCommand(document, capture, kind, newId, selection) {
  const bound = resolveGap(document, capture);
  if (!bound || !validVersion(bound.from.version) || !validVersion(bound.to.version)) return null;
  let transitionId;
  if (kind === "add_row_transition") {
    if (capture.transitionId !== null || !bound.canAdd) return null;
    transitionId = selection?.transitionId ?? newId();
  } else if (kind === "edit_row_transition") {
    if (!selection?.settings || !capture.transitionId || bound.saved?.id !== capture.transitionId ||
        !["Cross Dissolve", "Swish"].includes(bound.saved.effect)) return null;
    transitionId = capture.transitionId;
  } else if (kind === "remove_row_transition") {
    if (!capture.transitionId || bound.saved?.id !== capture.transitionId) return null;
    transitionId = capture.transitionId;
  } else return null;
  return { kind, transitionId, fromRowId: bound.from.id,
    expectedFromVersion: bound.from.version, toRowId: bound.to.id,
    expectedToVersion: bound.to.version,
    ...(kind === "add_row_transition" && selection?.choice ? { choice: structuredClone(selection.choice) } : {}),
    ...(kind === "edit_row_transition" ? { settings: structuredClone(selection.settings) } : {}) };
}
