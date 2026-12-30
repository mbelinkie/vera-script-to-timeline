// DF-54: exact, committed quote destinations. The host owns canonical quote
// text, picture resolution, provenance and the actual document mutation.
import { captureSelection } from "./z51-selection-model.js";
import { selectedDropPlacement } from "../visual-selection.js";
import { rowGaps } from "../row-model.js";
import { validId } from "./z42-quote-model.js";

const version = value => Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
const sameGap = (a, b) => a.sectionId === b.sectionId &&
  a.afterRowId === b.afterRowId && a.beforeRowId === b.beforeRowId;

// A whitespace gap can describe the same sentence boundary from either side.
// Never cross a direction token, snap inside a word, or move to another gap.
function caretBoundary(row, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > row.text.length ||
      !Array.isArray(row.tokens)) return null;
  if (row.tokens.some(t => t.startOffset < offset && offset < t.endOffset)) return null;
  const before = row.tokens.find(t => t.startOffset >= offset);
  if (before && (before.spoken === false || !validId(before.id))) return null;
  const end = before?.startOffset ?? row.text.length;
  if (row.text.slice(offset, end).trim()) return null;
  const prefix = row.text.slice(0, offset).trimEnd();
  if (prefix && !/[.!?…—][”"’')\]}]*$/u.test(prefix)) return null;
  return { beforeTokenId: before?.id ?? null };
}

/** Raw prose target: {rowId,text,selection:{start,end}}; gap: {kind:"gap",destination}. */
export function captureQuoteTarget(model, target) {
  if (!model?.projectId || !model.id || !Array.isArray(model.activeDraft?.blocks) || !target) return null;
  const scope = { projectId: model.projectId, documentId: model.id };
  if (target.kind === "gap") {
    const gap = target.destination;
    if (!gap || ![gap.sectionId, gap.afterRowId, gap.beforeRowId].every(id => id === null || validId(id)) ||
        !rowGaps(model.activeDraft.blocks).some(candidate => sameGap(candidate, gap))) return null;
    return Object.freeze({ ...scope, kind: "gap", destination: Object.freeze({
      sectionId: gap.sectionId, afterRowId: gap.afterRowId, beforeRowId: gap.beforeRowId,
    }) });
  }
  const row = model.activeDraft.blocks.find(b => b.id === target.rowId);
  if (row?.type !== "narration" || row.state !== "active" || row.plainDirection === true ||
      typeof row.text !== "string" || row.text !== target.text || !version(row.version) ||
      !version(row.primaryVisualSequence?.version) || !row.primaryVisualSequence.id || !target.selection) return null;
  const { start, end } = target.selection;
  const sequenceId = row.primaryVisualSequence.id;
  if (start !== end) {
    const range = captureSelection(model, target);
    return range ? Object.freeze({ ...range, kind: "selected_words", sequenceId }) : null;
  }
  const boundary = caretBoundary(row, start);
  return boundary ? Object.freeze({ ...scope, kind: "insert", rowId: row.id, text: row.text,
    rowVersion: row.version, sequenceVersion: row.primaryVisualSequence.version, sequenceId,
    selection: Object.freeze({ start, end }), ...boundary }) : null;
}

/** Convert an already captured selection, never a new native caret or range. */
export function quoteTargetFromSelection(model, snapshot) {
  if (!selectedDropPlacement(model, snapshot)) return null;
  const target = captureQuoteTarget(model, snapshot);
  return target?.kind === "selected_words" ? target : null;
}

/** Resolve at queue turn, not by nearby word or row index. */
export function resolveQuoteTarget(model, snapshot) {
  if (!snapshot || model?.projectId !== snapshot.projectId || model?.id !== snapshot.documentId) return null;
  if (snapshot.kind === "gap") {
    const current = captureQuoteTarget(model, snapshot);
    return current && { kind: "gap", destination: current.destination };
  }
  const current = captureQuoteTarget(model, snapshot);
  if (!current || current.kind !== snapshot.kind || current.rowVersion !== snapshot.rowVersion ||
      current.sequenceVersion !== snapshot.sequenceVersion || current.sequenceId !== snapshot.sequenceId) return null;
  if (snapshot.kind === "selected_words") return selectedDropPlacement(model, snapshot);
  if (snapshot.kind !== "insert" || current.beforeTokenId !== snapshot.beforeTokenId) return null;
  return { kind: "insert", rowId: current.rowId, expectedRowVersion: current.rowVersion,
    expectedSequenceVersion: current.sequenceVersion, beforeTokenId: current.beforeTokenId };
}

/** Only IDs from an authorized Library card cross the wire, never display text. */
export function quoteIdentity(card) {
  if (![card?.projectId, card?.itemId, card?.sourceId].every(validId) ||
      !Number.isSafeInteger(card.itemVersion) || card.itemVersion < 1) return null;
  return Object.freeze({ projectId: card.projectId.toLowerCase(), itemId: card.itemId.toLowerCase(),
    sourceId: card.sourceId.toLowerCase(), itemVersion: card.itemVersion });
}

/** The new quote overlay must be anchored at the requested exact destination. */
export function matchesQuoteDestination(model, placement, row, event, prepared) {
  if (row?.type !== "narration" || row.state !== "active" || !Array.isArray(row.tokens)) return false;
  const first = event.timing?.start?.anchor?.tokenId, last = event.timing?.end?.anchor?.tokenId;
  const words = row.tokens.filter(token => token.spoken !== false);
  const start = words.findIndex(token => token.id === first), end = words.findIndex(token => token.id === last);
  if (start < 0 || end < start) return false;
  const prior = model.activeDraft.blocks.find(block => block.id === placement.rowId);
  const sameOriginalTokens = tokens => Array.isArray(prior?.tokens) && tokens.length === prior.tokens.length &&
    tokens.every((token, i) => token.id === prior.tokens[i].id && token.value === prior.tokens[i].value &&
      (token.spoken !== false) === (prior.tokens[i].spoken !== false));
  if (placement.kind === "selected_words") {
    return row.id === placement.rowId && row.text === prior?.text &&
      first === placement.startTokenId && last === placement.endTokenId && sameOriginalTokens(row.tokens);
  }
  const box = event.quoteBox;
  if (!words.slice(start, end + 1).every(token => {
    const provenance = token.researchQuoteProvenance;
    return provenance?.useId === box.researchQuoteUseId &&
      provenance.researchProjectId === box.researchProjectId &&
      provenance.researchQuoteId === box.researchQuoteId &&
      provenance.researchSourceId === box.researchSourceId;
  })) return false;
  if (placement.kind === "gap") {
    const { sectionId, afterRowId, beforeRowId } = placement.destination;
    const gaps = rowGaps(prepared?.activeDraft?.blocks);
    return !model.activeDraft.blocks.some(block => block.id === row.id) &&
      start === 0 && end === words.length - 1 &&
      gaps.some(gap => sameGap(gap, { sectionId, afterRowId, beforeRowId: row.id })) &&
      gaps.some(gap => sameGap(gap, { sectionId, afterRowId: row.id, beforeRowId }));
  }
  // The host inserts a distinct contiguous run. Existing narration (including
  // direction tokens) must remain in order, with no reused token identities.
  const firstIndex = row.tokens.indexOf(words[start]), lastIndex = row.tokens.indexOf(words[end]);
  const inserted = row.tokens.slice(firstIndex, lastIndex + 1);
  const originalIds = new Set(prior?.tokens?.map(token => token.id));
  return row.id === placement.rowId && (words[end + 1]?.id ?? null) === placement.beforeTokenId &&
    inserted.every(token => token.spoken !== false && !originalIds.has(token.id)) &&
    new Set(inserted.map(token => token.id)).size === inserted.length &&
    sameOriginalTokens([...row.tokens.slice(0, firstIndex), ...row.tokens.slice(lastIndex + 1)]);
}
