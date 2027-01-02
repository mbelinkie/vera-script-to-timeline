import { soundOwner } from "./z31-footage-model.js";
import { gapRow, pendingGapRow, pendingWordsClip, preparedFrom, preparedWordsVisuals, wordsClip } from "./gap-clip-preparation.js";
import { normalizeResearchStillPage } from "../research-still-panel.js";
// DF-50 (#1157): typing and Undo on /next/. The same local-mode write path the
// classic editor uses (browser/app.js applyBrowserCommand, saveDocument, undo):
// each edit is an `edit_narration_text` command applied by POST /authoring/command,
// then one save queue PUTs the whole document with its expected revision. Undo
// is a stack of exact earlier documents, saved again the same way. Consecutive
// typing in one row joins one Undo step, as the classic editor groups it.
// Slice 2: Tab splits, Backspace at a row's start joins, a pasted blank line
// starts a new row (split_row, join_rows, create_row), and Redo and Undo through
// an older action follow r36's undoThrough and redo.

import { createRecordingHold, sameBasis, sameRecordingTarget, recordingFingerprint, retainPreviewRemovals } from "./recording-edit-hold-model.js";
import { captureStillCredit, stillCreditFor } from "./z32-still-credit.js";
import { researchCaptureIntent, matchesResearchCapture, matchesResearchStashPlacement } from "./z44-research-capture.js";
import { footageCatalogCards } from "./z41-library-data.js";
import { graphicBackgroundCommand } from "./z33-graphic-background-action.js";
import { tableAction } from "./z73-table-model.js";
import { lowerThirdCommand } from "./z72-lower-third-action.js";
import { quoteBoxRequest } from "./z33-quote-box-action.js";
import { planCardMove, resolveMoveCard, resolveLibraryCard, resolveWordDrop, resolveLibraryPlacement, preparedLibraryUse, resolvePickerTarget, resolveStillCard, resolveMoveRow, captureNarratedCard, captureReplacement } from "./z53-card-drag-model.js";
import { documentStashSnapshot, captureSavedPlacement, captureStashGroupPlacement, savedNotice, savedPlacementCommand, stashGroupPlacementCommand } from "../stash-actions.js";
import { guardedRowAction, matchesRowAction, staleRangeMessage } from "./z57-row-range.js";
import { articleEdit, articleProjectionMatches } from "./article-presentation-model.js";
import { presentationReadBody, matchesPresentationProjection, remeasured, toggleBody, setAuthoredBody, narrationAuthored, withAuthoredPresentation, acquisitionBody, captureFailureMessage } from "./youtube-presentation-model.js";

import { rangeChoiceBody, rangeFailure, rangeRefusal, savedRangeUse } from "./z36-range-model.js";
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";
function owners(doc) {
  const list = [];
  function visit(node, parent) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const value of node) visit(value, parent); return; }
    if (typeof node.payloadId === "string" && typeof node.pictureKind === "string")
      list.push({ payload: node, source: node.researchClip ?? parent?.researchClip ?? null });
    for (const value of Object.values(node)) visit(value, node);
  }
  visit(doc.activeDraft.blocks); visit(doc.stash ?? []);
  return list;
}
function preservePresentation(snapshot, current) {
  const saved = owners(current).filter(o => o.payload.youtubePresentation);
  if (!saved.length) return snapshot;
  const next = structuredClone(snapshot);
  let changed = false;
  for (const target of owners(next)) {
    const source = saved.find(o => o.payload.payloadId === target.payload.payloadId && same(o.source, target.source));
    if (source && !same(source.payload.youtubePresentation, target.payload.youtubePresentation)) {
      target.payload.youtubePresentation = structuredClone(source.payload.youtubePresentation);
      changed = true;
    }
  }
  return changed ? next : snapshot;
}
function presentationOwner(doc, card) {
  const row = doc.activeDraft.blocks.find(b => b.id === card.rowId);
  const payload = card.kind === "visual_only" && row?.type === "visual_only" && row.id === card.placementId
    ? row.payload : card.kind === "primary" && row?.type === "narration"
      ? row.primaryVisualSequence?.slots.find(s => s.kind === "content" && s.id === card.placementId)?.payload : null;
  if (payload?.payloadId !== card.payloadId) return null;
  const sequence = row.type === "narration" ? row.primaryVisualSequence : null;
  const slot = sequence?.slots.find(s => s.kind === "content" && s.id === card.placementId);
  return { payload, row, sequence, slot };
}
function presentationOf(doc, card) {
  return presentationOwner(doc, card)?.payload.youtubePresentation;
}
import { captureQuoteTarget, resolveQuoteTarget, quoteIdentity, matchesQuoteDestination } from "./z54-quote-placement-model.js";
import { cameraFramingFor, cameraTypeFor } from "./z30-on-camera-data.js";
import { stashInsertFor } from "./z57-placement-model.js";
import { resolveExtraCueRestore, matchesExtraCueRestore, resolveQuoteCueRestore, matchesQuoteRestore, sameExtraSource } from "./z68-extras-model.js";
import { renameFor, stashFor, removeGraphicOverlayFor, quoteStashFor } from "./z51-card-action-model.js";
import { selectedDropPlacement } from "../visual-selection.js";
import { captureSelection, selectionAction, rowAddAction, resolveRowTransform, resolveStashSelection } from "./z51-selection-model.js";
import { audioIntent, matchesAudioPlacement, audioLevelIntent, matchesAudioLevelEdit, audioSettingsIntent, matchesAudioSettingsEdit, audioRemoveIntent, matchesAudioRemoval } from "./z71-audio-placement.js";
import { captureReselectHead, planReselect } from "./z51-reselect-model.js";
import { resolveGap, gapTransitionCommand } from "./z20-gap-model.js";
import { effectForMenuId, transitionChoice, transitionReceipt } from "./z74-transition-model.js";

const typingWindowMs = 1000;
const saveRetryMs = 1000;
// Tokens must not collide even if a different writer is attached in this page.
let historyEpoch = 0;
const failedSave = "Couldn’t save the script. Your unsaved changes are still here.";
// The host answered that this script cannot be saved: sending the same one again cannot help.
const refusedSave = "VERA can’t save this script as it is. Your unsaved changes are only on this page. Copy anything you want to keep before you reload or close it.";
const refusedStatuses = new Set([400, 413, 422]);
const definiteShotRefusal = status => status >= 400 && status < 500 && status !== 408 && status !== 429;
const staleShot = "The script changed. Choose the card’s type again.";
const refusedShot = "The shot replacement was refused. Choose its type again.";
const lockedShot = "The script is locked, so that change was not made.";
const conflictSave = "A newer script was saved elsewhere. Your unsaved changes are still here. Reload to see it.";
const uncertainPlacement = "The Stash save outcome is unknown. Reload the saved script before editing again.";
const uncertainRange = "The range change could not be confirmed. Reload the saved script before editing again.";
const uncertainWallCopy = "Couldn’t read the saved Wall of Text. Reload the saved script before editing again.";
// #1979: a live command prepared on a script someone else has since changed is
// prepared again on the newer script. The browser never merges its result.
const scriptMoved = new Error("The script changed while this edit was being prepared.");
const liveAttempts = 8;
const movedMessage = "The script changed while that edit was being prepared. Try again on the current script.";
// How often a change against one saved revision is prepared again when someone else's save got in first.
const savedAttempts = 6;
const savedDigest = /^sha256:[0-9a-f]{64}$/u;

// The gesture names the sole clip, not the Research pin shared by many uses.
function soundIdentity(row) {
  return row && { rowId: row.id, payloadId: row.payload.payloadId, source: row.payload.source,
    pin: row.researchClip, binding: row.frameBinding, timing: row.visualOnlyTiming };
}
function soundCandidate(document, row, policy) {
  const next = structuredClone(document);
  const target = soundOwner(next, row.id, row.payload.payloadId);
  target.payload.audioPolicy = policy;
  target.version++;
  if (target.stashOrigin) target.stashOrigin.returnEligible = false;
  next.rowEditRevision = (document.rowEditRevision ?? 0) + 1;
  return next;
}


/** Replay the changed records on a newer script, keeping other editors' records. */
async function mergePresenterHistory(current, expected, desired, replayPictures) {
  if (current.id !== expected.id || current.activeDraft.id !== expected.activeDraft.id) return null;
  const next = structuredClone(current);
  const fields = ["presenterReadings", "presenterShortlist", "presenterCuts", "presenterPickups"];
  const wantedRows = new Map(desired.activeDraft.blocks.map(row => [row.id, row]));
  const nextRows = new Map(next.activeDraft.blocks.map(row => [row.id, row]));
  for (const before of expected.activeDraft.blocks) {
    if (before.type !== "narration") continue;
    const wanted = wantedRows.get(before.id), row = nextRows.get(before.id);
    if (!same(before.primaryVisualSequence, wanted?.primaryVisualSequence) ||
        !same(before.unattachedVisuals, wanted?.unattachedVisuals)) {
      if (row?.type !== "narration" || wanted?.type !== "narration" || !same(row.tokens, before.tokens)) return null;
      let pictures = wanted;
      if (!same(row.primaryVisualSequence?.slots, before.primaryVisualSequence?.slots) ||
          row.primaryVisualSequence?.id !== before.primaryVisualSequence?.id || !same(row.unattachedVisuals, before.unattachedVisuals)) {
        pictures = await replayPictures?.(before, wanted);
        if (!pictures) return null;
      }
      if (pictures.primaryVisualSequence) row.primaryVisualSequence = { ...pictures.primaryVisualSequence,
        version: (row.primaryVisualSequence?.version ?? 0) + 1 };
      else delete row.primaryVisualSequence;
      if (pictures.unattachedVisuals) row.unattachedVisuals = pictures.unattachedVisuals;
      else delete row.unattachedVisuals;
    }
    for (const field of fields) {
      const old = before[field] ?? [], replacement = wanted[field] ?? [];
      if (same(old, replacement)) continue;
      if (row?.type !== "narration" || (field !== "presenterShortlist" && !same(row.tokens, before.tokens))) return null;
      const items = row[field] ?? [];
      const byId = list => new Map(list.map(item => [item.id, item]));
      const oldById = byId(old), wantedById = byId(replacement), currentById = byId(items);
      const changedIds = new Set([...oldById.keys(), ...wantedById.keys()].filter(id => !same(oldById.get(id), wantedById.get(id))));
      if ([...changedIds].some(id => !same(currentById.get(id), oldById.get(id)))) return null;

      // A replacement on any of the same words can have a brand-new ID.
      const peerChanges = [...old, ...items].filter(item => !same(oldById.get(item.id), currentById.get(item.id)));
      const affected = [...old, ...replacement].filter(item => changedIds.has(item.id));
      if ((field === "presenterReadings" || field === "presenterPickups") && peerChanges.length) {
        const positions = new Map(row.tokens.map((token, index) => [token.id, index]));
        const span = item => [positions.get(item.words.startTokenId), positions.get(item.words.endTokenId)];
        const touched = affected.map(span);
        if (peerChanges.map(span).some(([first, last]) => touched.some(([start, end]) =>
          [first, last, start, end].includes(undefined) || first <= end && start <= last))) return null;
      }
      if (field === "presenterCuts" && peerChanges.some(peer => affected.some(item => item.at.tokenId === peer.at.tokenId))) return null;

      const kept = items.filter(item => !changedIds.has(item.id));
      kept.push(...replacement.filter(item => changedIds.has(item.id)));
      if (kept.length) row[field] = kept;
      else delete row[field];
    }
  }
  next.rowEditRevision = (current.rowEditRevision ?? 0) + 1;
  return next;
}

// Diff two texts, widened to whole UTF-16 scalars (classic narration-editor changedRange).
export function textEdit(before, after) {
  if (before === after) return null;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let oldEnd = before.length, newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd -= 1; newEnd -= 1; }
  const split = (text, offset) => offset > 0 && offset < text.length &&
    /[\uD800-\uDBFF]/u.test(text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(text[offset]);
  if (split(before, start) || split(after, start)) start -= 1;
  if (split(before, oldEnd)) oldEnd += 1;
  if (split(after, newEnd)) newEnd += 1;
  return { startOffset: start, endOffset: oldEnd, insertedText: after.slice(start, newEnd) };
}

/** The same edit, ending where the caret is: "a  b" does not say which space was typed. */
export function textEditAt(before, after, caret) {
  const edit = textEdit(before, after);
  if (!edit || !Number.isInteger(caret)) return edit;
  const startOffset = caret - edit.insertedText.length;
  if (startOffset < 0 || startOffset === edit.startOffset) return edit;
  const endOffset = startOffset + edit.endOffset - edit.startOffset, insertedText = after.slice(startOffset, caret);
  return before.slice(0, startOffset) + insertedText + before.slice(endOffset) === after
    ? { startOffset, endOffset, insertedText } : edit;
}

// r36's Undo title (undoTitle in S03 Integrated Authoring r36).
export function undoTitle(state) {
  const top = state.undo.at(-1);
  return top ? "Undo " + top.label + " (Cmd/Ctrl+Z)" : "Nothing to undo in this session";
}

/** r36 r12Paste: plain text, blank lines start rows, one line break is a paragraph break. */
export function pasteBlocks(text) {
  const blocks = text.replace(/\r\n?|[\u2028\u2029]/gu, "\n").replace(/[ \t]+$/gmu, "").trim().split(/\n[ \t]*\n+/u)
    .map(block => block.split("\n").map(line => line.replace(/\s+/gu, " ").trim()).filter(Boolean).join("\n"))
    .filter(Boolean);
  if (blocks.length === 1) {
    if (/^[ \t]/u.test(text)) blocks[0] = " " + blocks[0];
    if (/[ \t]$/u.test(text)) blocks[0] += " ";
  }
  return blocks;
}

// The smallest valid empty row (classic rows-editor createBlankNarrationRow), and
// the gap after or before a row inside its section (rows-editor rowGaps).
export function blankRow(id, newId) {
  return { type: "narration", id, orderKey: `row-${id}`, text: "", tokens: [],
    primaryVisualSequence: { id: newId(), version: 1, slots: [{ id: newId(), kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1 }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 };
}
export function gapBeside(blocks, rowId, after) {
  let sectionId = null, rows = [];
  for (const block of [...blocks, { type: "section" }]) {
    if (block.type !== "section") { rows.push(block); continue; }
    const at = rows.findIndex(item => item.id === rowId);
    if (at >= 0) {
      const index = after ? at + 1 : at;
      return { sectionId, afterRowId: rows[index - 1]?.id ?? null, beforeRowId: rows[index]?.id ?? null };
    }
    sectionId = block.id ?? null;
    rows = [];
  }
  return null;
}

// The shared divider uses the exact ordered row pair as its focus identity.
const gapFocus = (capture, action) => {
  const pair = `[data-z20-gap-from=${JSON.stringify(capture.fromRowId)}][data-z20-gap-to=${JSON.stringify(capture.toRowId)}]`;
  return { selector: pair + ` [data-z20-gap-action="${action}"]`,
    fallbackSelector: pair + ' [data-z20-gap-action="add-row"]' };
};

function matchesGapReceipt(prior, next, command) {
  if (next?.id !== prior.id || next.projectId !== prior.projectId ||
      next.schemaVersion !== prior.schemaVersion ||
      next.rowEditRevision !== (prior.rowEditRevision ?? 0) + 1 ||
      !Array.isArray(next.activeDraft?.blocks) || same(prior, next)) return false;
  if (command.kind === "create_row") {
    const blocks = prior.activeDraft.blocks.slice();
    const index = blocks.findIndex(row => row.id === command.destination.beforeRowId);
    if (index < 0) return false;
    blocks.splice(index, 0, command.row);
    // The host may reconcile relationship metadata (e.g. needs_review)
    // when an insertion separates a previously active transition.
    const priorIntents = prior.rowTransitions ?? [], nextIntents = next.rowTransitions ?? [];
    return same(next.activeDraft.blocks, blocks) &&
      same(next.activeDraft.supportingItems, prior.activeDraft.supportingItems) &&
      Array.isArray(nextIntents) && nextIntents.length === priorIntents.length &&
      priorIntents.every((intent, i) => same(intent, nextIntents[i]) ||
        intent.state === "active" && same({ ...intent, state: "needs_review" }, nextIntents[i]));
  }
  const expected = structuredClone(prior);
  expected.rowEditRevision = next.rowEditRevision;
  if (command.kind === "add_row_transition") {
    if (command.choice) return transitionReceipt(prior, next, command, same);
    const intent = next.rowTransitions?.find(item => item.id === command.transitionId);
    const duration = intent?.settings?.durationFrames;
    if (!intent || !Number.isSafeInteger(duration) || duration <= 0 || duration > 12 || duration % 2 !== 0 ||
        !same(intent, { id: command.transitionId, fromRowId: command.fromRowId, toRowId: command.toRowId,
          effect: "Cross Dissolve", state: "active", settings: { durationFrames: duration, alignment: "center" } })) return false;
    (expected.rowTransitions ??= []).push(intent);
  } else if (command.kind === "edit_row_transition") {
    return transitionReceipt(prior, next, command, same);
  } else {
    expected.rowTransitions = expected.rowTransitions.filter(item => item.id !== command.transitionId);
    if (!expected.rowTransitions.length) delete expected.rowTransitions;
  }
  return same(expected, next);
}

function hasTransitionDivider(blocks, { fromRowId, toRowId }) {
  if (fromRowId === undefined) {
    return blocks.find(row => row.type === "visual_only" ||
      row.type === "narration" && row.state === "active")?.id === toRowId;
  }
  const rows = blocks.filter(row => row.type !== "section");
  const from = rows.findIndex(row => row.id === fromRowId);
  return from >= 0 && rows[from + 1]?.id === toRowId;
}

// How long the host may take to answer. A redraw can hold the page past that
// time with the answer already delivered but unread, and AbortSignal.timeout
// would then discard a completed save (#1876). So at the deadline, first run
// what is already queued: reading an answer takes a few turns of the event loop,
// not time. A host that has not answered is still aborted at the deadline.
// Messages, not timers: a background tab delays each chained timer by a second.
const unreadTurns = 8;
function answerDeadline(timeout) {
  const controller = new AbortController();
  const expire = () => {
    const { port1, port2 } = new MessageChannel();
    let turns = 0;
    port1.onmessage = () => {
      if (++turns < unreadTurns) { port2.postMessage(null); return; }
      port1.close();
      controller.abort(new DOMException("The host did not answer in time.", "TimeoutError"));
    };
    port2.postMessage(null);
  };
  // As with AbortSignal.timeout, a pending deadline never keeps a test process alive.
  setTimeout(expire, timeout).unref?.();
  return controller.signal;
}

export function createScriptWriter({ projectId, head, headers, request = fetch, onChange = () => {},
  now = () => Date.now(), newId = () => crypto.randomUUID(), libraryCatalog = () => null, refreshLibraryCatalog = async () => {},
  scheduleRetry = fn => setTimeout(fn, saveRetryMs), cancelRetry = id => clearTimeout(id),
  // #1979: a signed-in session's shared script (live-script.js). Commands, typing
  // groups and labels stay here; it owns the document, the saves and the history.
  live = null, recording = null, recordingWarnings = null, onRecordingResult = () => {} }) {
  let document = head.document, revision = head.revision, digest = head.digest;
  let queue = Promise.resolve(), pending, queued = 0, restoreLock = null, restoreVerified = false, nonTypingGeneration = 0;
  let sortingOwner = null;
  const queuedEdits = new Map();
  // Exact immutable document transitions made by this writer's own typing.
  // A remote document, Undo, or another command cannot extend this chain.
  let typingTransitions = new WeakMap();
  const rememberTyping = (before, after, rowId) => {
    if (before !== after) typingTransitions.set(after, { before, rowId, generation: nonTypingGeneration });
  };
  const unacknowledgedWallCopies = new WeakMap();
  let pendingWallCopy = null, pendingShotSave = null;
  let saving = null, dirty = false, failure = null, saveRefused = false, refusal = "", trustedPending = false, pendingTrim = null;
  let audioPending = false;
  let group = null, placementPending = false, quotePending = false, gapPending = false, undoEpoch = ++historyEpoch;
  const historyChanged = () => { undoEpoch = ++historyEpoch; };
  let retryTimer = null, retryUsed = false, disposed = false;
  const undo = [], redo = [];
  const gapBindings = new Map();
  const recordedReattachments = new Set();
  let labelRefresh = 0;
  // A confirmed inverse restores the metadata at an earlier version. Only
  // versions linked by our own exact inverse may be used in older history.
  const labelVersions = new Map();
  const labelVersionKey = (edit, version) => JSON.stringify([edit.researchProjectId, edit.clipId, version]);
  function currentLabelVersion(edit) {
    let version = edit.expectedVersion;
    while (labelVersions.has(labelVersionKey(edit, version))) {
      version = labelVersions.get(labelVersionKey(edit, version));
    }
    return version;
  }
  // A reviewed choice belongs to this exact writer and opening.
  let reselectOpening = null;
  const reselectReviews = new WeakMap();
  const transitionReviews = new WeakMap();
  const staleReselect = "The narration or visual range changed; start Reselect again.";

  const send = (path, method, body, signal, timeout = 12_000) => request(path, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, answerDeadline(timeout)]) : answerDeadline(timeout),
  });
  // A read about one saved sound counts only while that exact script is still the saved one.
  const audioCommand = async (cue, kind, signal, current, timeout, take) => {
    await settleAudioHead();
    const basis = latest(), revision = basis?.rowEditRevision ?? 0;
    const matches = (basis?.rowAudioSpans ?? []).filter(item => item.id === cue.id);
    if (signal?.aborted || !current() || !read().writable || !read().settled || matches.length !== 1 || !same(matches[0], cue)) return null;
    try {
      const response = await send("/authoring/command", "POST", { document: basis, expectedRowEditRevision: revision,
        command: { kind, cueId: cue.id, expectedRevision: revision } }, signal, timeout);
      const value = response.ok ? await take(response) : null;
      return !signal?.aborted && current() && read().settled && same(basis, latest()) ? value : null;
    } catch { return null; }
  };
  const blocked = () => disposed || failure === "conflict" || failure === "uncertain";
  const blockedMessage = () => failure === "uncertain" ? uncertainPlacement
    : failure === "conflict" ? refusal || conflictSave : "The script editor has closed.";
  // The page stands still under a pending Restore, as it does in a local session:
  // the shared script moves on to the restored one before its receipt is checked.
  let restoring = null;
  const readLive = () => {
    if (restoreLock) return { ...restoring, writable: false, commentUndo: false, commentRedo: false, draftReadRetry: false, restoreLocked: true, restoreVerified };
    const state = live.state();
    return { document: live.document() ?? document, settled: state.settled && !queued, revision: state.revision, digest: state.digest, undoEpoch,
      undo: live.labels("undo"), redo: live.labels("redo"),
      commentUndo: !disposed && !sortingOwner && state.commentUndo === true,
      commentRedo: !disposed && !sortingOwner && state.commentRedo === true,
      save: queued && state.save === "saved" ? "saving" : state.save,
      unstorable: state.unstorable,
      recoveryHead: queued ? undefined : state.recoveryHead,
      restoreDraftReadState: state.restoreDraftReadState, draftReadWarning: state.draftReadWarning,
      draftReadRetry: !disposed && !sortingOwner && state.draftReadRetry === true,
      message: (state.save === "failed" && state.message) || refusal || state.message, writable: !disposed && !sortingOwner && state.writable, lock: state.lock, refused: !!state.refused, kept: state.kept, sorting: !!sortingOwner, restoreLocked: false, restoreVerified: false };
  };
  const unsaved = () => !!(queued || saving || dirty || pending || trustedPending || placementPending);
  // `settled`: the document is exactly the saved revision named beside it.
  const readBase = () => live ? readLive() : ({
    document, settled: !failure && !unsaved(), revision, digest, undoEpoch, undo: undo.map(({ label }) => ({ label })), redo: redo.map(({ label }) => ({ label })),
    save: failure ?? (unsaved() ? "saving" : "saved"),
    message: blocked() ? blockedMessage() : failure === "failed" ? (saveRefused ? refusedSave : failedSave) : refusal,
    writable: !blocked() && !restoreLock && !sortingOwner,
    restoreLocked: !!restoreLock, restoreVerified,
  });
  const read = () => {
    const state = readBase();
    const gapPreparation = [...gapBindings.values()].filter(item =>
      stillPending(state.document, item)).map(item => ({
        rowId: item.row.id, payloadId: item.payload.payloadId, status: item.status,
      }));
    return { ...state, gapPreparation, recordingHold: recordingHold.read() };
  };
  const changed = () => {
    recordingHold.check();
    const state = read();
    for (const item of gapBindings.values()) {
      if (item.status !== "pending") {
        if (!stillPending(state.document, item)) gapBindings.delete(item.key);
        continue;
      }
      if (!state.writable || !stillPending(state.document, item) && !confirmed(state.document, item)) item.controller.abort();
    }
    onChange(state);
  };
  const applyDocument = async (path, body, timeout, evidence) => {
    if (disposed) throw new Error("The script editor has closed.");
    const response = await send(path, "POST", body, undefined, timeout);
    const result = await response.json();
    if (!response.ok || !result?.ok || result.document?.projectId !== projectId) throw new Error(result?.diagnostics?.[0]?.message || result?.error);
    evidence?.(result.evidence);
    return result.document;
  };
  const apply = (current, command, extra = {}, timeout) =>
    applyDocument("/authoring/command", { document: current, command, ...extra }, timeout);
  const commit = (entry, next, typing) => {
    if (live) {
      if (!live.commit(document, next, entry, typing)) throw scriptMoved;
      historyChanged();
      document = live.document();
      changed();
      return;
    }
    undo.push(entry);
    historyChanged();
    redo.length = 0;
    document = next;
    dirty = true;
    void save();
  };
  // Undo and Redo both swap the current document for a saved one and push it the other way.
  const swap = (from, to, index) => {
    const entry = from[index];
    // A multi-action Undo returns to the picked snapshot; Redo returns to the
    // most recent snapshot, with its directional focus if one was supplied.
    const reverseFocus = from.at(-1).reverseFocus ?? entry.focus;
    from.splice(index);
    historyChanged();
    to.push({ document, label: entry.label, focus: reverseFocus, reverseFocus: entry.focus });
    document = preservePresentation(entry.document, document);
    group = null;
    // As in a signed-in session: what was said about the last action no longer applies.
    refusal = "";
    dirty = true;
    void save();
    return { ok: true, document, focus: entry.focus };
  };
  const latest = () => live?.document() ?? document;
  const blockOf = (id) => document.activeDraft.blocks.find(block => block.id === id);

  function clearRetry() {
    if (retryTimer !== null) cancelRetry(retryTimer);
    retryTimer = null;
  }
  function retryLater() {
    if (disposed || retryUsed || !pending || failure !== "failed") return;
    retryUsed = true;
    const mutation = pending;
    retryTimer = scheduleRetry(() => {
      retryTimer = null;
      if (!disposed && pending === mutation && failure === "failed") void save();
    });
  }
  function discardRefusedWallCopy() {
    if (!pendingWallCopy || !saveRefused || saving) return;
    pending = undefined;
    pendingWallCopy = null;
    failure = null;
    saveRefused = false;
    refusal = "";
    changed();
  }
  function save(explicitRetry = false) {
    if (live) return Promise.resolve();
    if (blocked() || pendingWallCopy?.cancelling) return saving ?? Promise.resolve();
    if (saving) {
      // Try again can join an already-running background replay.
      if (explicitRetry && failure === "failed") {
        failure = null;
        changed();
      }
      return saving;
    }
    if (!dirty && !pending) return Promise.resolve();
    clearRetry();
    // A refused script was not saved, so a later edit may go in its place and be accepted.
    if (saveRefused && dirty) pending = undefined;
    if (!pending) {
      pending = { expectedRevision: revision, clientMutationId: newId(), document };
      dirty = false;
      retryUsed = false;
    }
    // Automatic replays keep the failure visible until acknowledged. Only an
    // explicit retry clears it before the original pending PUT completes.
    if (explicitRetry && failure === "failed") failure = null;
    saving = (async () => {
      let retryable = false;
      let acknowledgedMutation = null;
      try {
        const response = await send(`/authoring/projects/${projectId}/document`, "PUT", pending);
        if (pendingShotSave && definiteShotRefusal(response.status)) {
          refusal = response.status === 409 ? "A newer script was saved elsewhere. Reload before choosing the card’s type again."
            : await shotRefusal(response);
          pending = undefined;
          pendingShotSave = null;
          failure = response.status === 409 ? "conflict" : null;
          saveRefused = false;
          return;
        }
        if (response.status === 409) { pendingTrim = null; saveRefused = false; failure = "conflict"; return; }
        const receipt = response.ok ? await response.json() : null;
        if (pendingWallCopy?.cancelling) return;
        if (!Number.isSafeInteger(receipt?.revision) || typeof receipt.digest !== "string") {
          failure = "failed";
          saveRefused = refusedStatuses.has(response.status);
          // A lost/malformed success receipt or transient server response can be ambiguous.
          retryable = response.ok || response.status === 408 || response.status === 429 || response.status >= 500;
          return;
        }
        acknowledgedMutation = pending;
        if (pendingWallCopy || pendingShotSave) {
          if (pendingWallCopy) {
            undo.push(pendingWallCopy.entry);
            redo.length = 0;
          } else pendingShotSave.accept();
          historyChanged();
          document = pending.document;
          pendingWallCopy = null;
          pendingShotSave = null;
        }
        revision = receipt.revision;
        digest = receipt.digest;
        pending = undefined;
        failure = null;
        saveRefused = false;
      } catch {
        failure = "failed";
        saveRefused = false;
        retryable = true;
      } finally {
        saving = null;
        // Wall copy has explicit Save and Cancel. Leave replay up to the person editing it.
        if (retryable && !pendingWallCopy && !pendingShotSave) retryLater();
        changed();
      }
      // Only the exact retried trim may receive a delayed action receipt.
      // A newer action, queued work, replacement, or disposal invalidates it.
      if (pendingTrim && (acknowledgedMutation === pendingTrim.mutation || failure === "conflict")) {
        const tracked = pendingTrim;
        pendingTrim = null;
        if (acknowledgedMutation === tracked.mutation && !disposed && !failure && !dirty && !pending &&
            !queued && document === tracked.document && undoEpoch === tracked.undoToken) {
          try { tracked.notify({ ok: true, undoToken: tracked.undoToken, head: headNow() }); } catch { /* observer only */ }
        }
      }
      if (dirty && !failure) await save();
    })();
    changed();
    return saving;
  }

  async function onLatestScript(task) {
    for (let attempt = 0; attempt < liveAttempts; attempt++) {
      document = latest();
      try { return await task(); }
      catch (error) { if (error !== scriptMoved) throw error; }
    }
    return refuse(movedMessage);
  }
  const enqueue = (task, isEdit, besideScript = false) => {
    if (recordingHold.read()) return Promise.resolve({ ok: false, message: "Finish the held recording edit first." });
    if (disposed || live && !besideScript && !live.state().writable) return Promise.resolve({ ok: false, message: read().message });
    if (restoreLock) return Promise.resolve({ ok: false, message: "History restore is pending." });
    if (sortingOwner) return Promise.resolve({ ok: false, message: "Return to the script before editing." });
    if (!isEdit) {
      nonTypingGeneration++;
      typingTransitions = new WeakMap();
    }
    // A command can still be applying after the preceding PUT finishes.
    // Do not announce a saved revision until the entire command queue drains.
    queued += 1;
    const result = queue.then(live ? () => onLatestScript(task) : task).finally(() => {
      queued -= 1;
      if (live) document = latest();
      changed();
    });
    queue = result.catch(() => undefined);
    changed();
    return result;
  };
  const run = (task, isEdit = false, wallCopy = null, besideScript = false) => enqueue(live ? task : async () => {
    if (pendingWallCopy) {
      if (saving) await saving;
      if (pendingWallCopy?.cancelling) return { ok: false, message: "Reading the saved Wall of Text." };
      if (pendingWallCopy && same(wallCopy, pendingWallCopy.command) && !blocked()) {
        const mutation = pending;
        await save(true);
        return pending || document !== mutation.document ? { ok: false, message: read().message }
          : { ok: true, undoToken: undoEpoch };
      }
      discardRefusedWallCopy();
      if (pendingWallCopy) return refuse(blocked() ? blockedMessage() : "Confirm the Wall of Text save before editing the script.");
    }
    if (pendingShotSave && saving) await saving;
    if (pendingShotSave) return refuse("Finish saving the shot replacement before editing the script.");
    return task();
  }, isEdit, besideScript);

  function cancelWallCopy(rowId) {
    if (pendingWallCopy?.command.rowId !== rowId || pendingWallCopy.cancelling) return;
    const copy = pendingWallCopy, mutation = pending;
    copy.cancelling = true;
    return enqueue(async () => {
      if (saving) await saving;
      // From this point even a failed read leaves no mutation that Retry can send.
      pending = undefined;
      pendingWallCopy = null;
      const path = `/authoring/projects/${projectId}`;
      const readSaved = async (suffix) => {
        const response = await request(path + suffix, { method: "GET", credentials: "same-origin",
          cache: "no-store", redirect: "error", headers, signal: answerDeadline(12_000) });
        const saved = response.ok && await response.json();
        if (saved?.projectId !== projectId || saved.document?.projectId !== projectId ||
            saved.document.id !== document.id || !Array.isArray(saved.document.activeDraft?.blocks) ||
            !Number.isSafeInteger(saved.revision) || !savedDigest.test(saved.digest)) throw new Error(uncertainWallCopy);
        return saved;
      };
      try {
        let saved = await readSaved("/document");
        if (saved.revision < revision || saved.revision === revision && saved.digest !== digest)
          return refuse(uncertainWallCopy, true);
        const attemptedRevision = mutation.expectedRevision + 1;
        let fenceId;
        if (saved.revision === mutation.expectedRevision) {
          // The original PUT can still be on its way to the host. Compete for
          // the same revision with the exact saved document and a fresh ID.
          // Once either PUT wins, the original can never commit another write.
          fenceId = newId();
          try {
            await send(path + "/document", "PUT", { expectedRevision: saved.revision,
              document: saved.document, clientMutationId: fenceId });
          } catch { /* A lost reply here also requires reading the saved head. */ }
          saved = await readSaved("/document");
        }
        if (saved.revision < attemptedRevision) return refuse(uncertainWallCopy, true);
        let first;
        try {
          const candidate = await readSaved("/history/" + attemptedRevision);
          if (candidate.revision === attemptedRevision && typeof candidate.attribution?.clientMutationId === "string" &&
              (candidate.revision < saved.revision || candidate.digest === saved.digest)) first = candidate;
        } catch { /* The head has advanced, even if attribution is unavailable. */ }
        const landed = first?.attribution.clientMutationId === mutation.clientMutationId;
        const onlyFence = !!fenceId && first?.attribution.clientMutationId === fenceId && saved.revision === attemptedRevision;
        if (!onlyFence) {
          // Snapshot undo from before someone else's save would overwrite their work.
          redo.length = 0;
          if (landed && saved.revision === attemptedRevision) undo.push(copy.entry);
          else undo.length = 0;
          historyChanged();
        }
        document = saved.document;
        revision = saved.revision;
        digest = saved.digest;
        group = null;
        failure = null;
        saveRefused = false;
        refusal = landed ? "Your Wall of Text copy was already saved. The card shows the latest saved text."
          : first ? "" : "The card shows the saved text. The original Wall of Text save could not be confirmed.";
      } catch { return refuse(uncertainWallCopy, true); }
    });
  }

  function captureQueuedTarget(target, capture) {
    if (!target || recordingHold.read() || sortingOwner || restoreLock || blocked()) return Promise.resolve(null);
    // Live typing is already in the shared script when its input event returns.
    if (live) return Promise.resolve(capture(latest(), { ...target, selection: { ...target.selection } }));
    const copy = { rowId: target.rowId, text: target.text, selection: { ...target.selection } };
    const edit = queuedEdits.get(copy.rowId);
    if (!edit) return Promise.resolve(capture(document, copy));
    if (edit.generation !== nonTypingGeneration || edit.after !== copy.text) return Promise.resolve(null);
    const documentId = document.id;
    return edit.result.then(result => result.ok && result.row === blockOf(copy.rowId) &&
      document.id === documentId && !blocked() && !restoreLock && !sortingOwner &&
      edit.generation === nonTypingGeneration && !queuedEdits.has(copy.rowId)
      ? capture(document, copy) : null, () => null);
  }

  function cardTypeBasis(mounted, basis, slotId, payloadId) {
    const state = read(), current = state.document;
    if (!state.writable || !state.settled || state.save !== "saved" ||
        !resolveMoveRow(mounted, basis) || mounted.activeDraft.id !== current.activeDraft.id) return null;
    // Only advance through exact documents produced by successful local typing.
    // The final saved receipt is required above; equality of IDs alone does
    // not prove that a collaborator's intervening change was ours.
    const oldCard = captureNarratedCard(mounted, basis.rowId, slotId, payloadId);
    const newCard = captureNarratedCard(current, basis.rowId, slotId, payloadId);
    if (!oldCard || !newCard || oldCard.projectId !== newCard.projectId ||
        oldCard.documentId !== newCard.documentId || oldCard.sequenceId !== newCard.sequenceId ||
        oldCard.occurrence !== newCard.occurrence) return null;
    const slot = (doc, card) => {
      const row = doc.activeDraft.blocks.find(block => block.id === card.rowId);
      return card.occurrence === "content" ? row.primaryVisualSequence.slots.find(item => item.id === slotId)
        : row.unattachedVisuals.find(item => item.slotId === slotId);
    };
    const original = slot(mounted, oldCard);
    const pinned = !!original.payload.researchClip;
    if (original.payload.researchStill || pinned && oldCard.occurrence !== "content") return null;
    const captured = Object.freeze({ ...newCard, draftId: current.activeDraft.id ?? null,
      ...(pinned && { revision: state.revision, digest: state.digest }) });
    if ((!pinned || mounted === current) && resolveMoveCard(current, oldCard)) return captured;
    let cursor = current;
    while (cursor !== mounted) {
      const step = typingTransitions.get(cursor);
      const card = captureNarratedCard(cursor, basis.rowId, slotId, payloadId);
      if (!step || step.generation !== nonTypingGeneration ||
          !card || card.sequenceId !== oldCard.sequenceId || card.occurrence !== oldCard.occurrence ||
          (step.rowId !== basis.rowId && (!pinned || !resolveMoveCard(step.before, card))) ||
          cursor.activeDraft.id !== mounted.activeDraft.id ||
          !same(slot(cursor, card).payload, original.payload) ||
          !same(slot(cursor, card).relation ?? null, original.relation ?? null)) return null;
      cursor = step.before;
    }
    return captured;
  }

  async function stillCreditBasis(mounted, basis, show) {
    if (!mounted || !stillCreditFor(mounted, basis, show)) return null;
    await settled();
    if (live && !read().settled) await live.shownHead();
    const state = read(), current = state.document;
    if (!state.writable || !state.settled || state.save !== "saved" ||
        mounted.activeDraft.id !== current.activeDraft.id) return null;
    if (stillCreditFor(current, basis, show)) return basis;
    // The mounted checkbox may predate typing in its row. Advance only along
    // this writer's exact local typing transitions, never a remote replacement.
    const capture = doc => captureStillCredit(doc, basis.rowId, basis.slotId, basis.payloadId);
    const slot = (doc, card) => {
      const row = doc.activeDraft.blocks.find(item => item.id === card.rowId);
      return card.placement === "content" ? row.primaryVisualSequence.slots.find(item => item.id === card.slotId)
        : row.unattachedVisuals.find(item => item.slotId === card.slotId);
    };
    const original = slot(mounted, basis), fresh = capture(current);
    let cursor = current;
    while (cursor !== mounted) {
      const step = typingTransitions.get(cursor), card = capture(cursor);
      if (!step || step.generation !== nonTypingGeneration || step.rowId !== basis.rowId ||
          !card || ["projectId", "documentId", "sequenceId", "placement", "credit", "show"].some(key => card[key] !== basis[key]) ||
          cursor.activeDraft.id !== mounted.activeDraft.id ||
          !same(slot(cursor, card).payload, original.payload) ||
          !same(slot(cursor, card).relation ?? null, original.relation ?? null)) return null;
      cursor = step.before;
    }
    return stillCreditFor(current, fresh, show) ? fresh : null;
  }

  // A read-only barrier must not enqueue work or change the typing generation.
  async function settled() {
    for (;;) {
      const tail = queue;
      await tail;
      if (saving) await saving;
      if (tail === queue && !saving) return;
    }
  }
  // A drained writer queue can still have a live revision awaiting a saved head.
  async function settleAudioHead() {
    await settled();
    if (live && !read().settled) await live.shownHead();
  }
  const headNow = () => ({ document, revision, digest });
  const recordingBasis = () => {
    const state = live ? readLive() : read();
    if (!state.writable || state.unstorable || blocked() || restoreLock || sortingOwner) return null;
    const head = live?.recordingHead?.() ?? (live ? state : headNow());
    return { projectId, document: latest(), revision: head.revision, digest: head.digest, liveSequence: head.liveSequence,
      accessEpoch: live?.accessEpoch?.() ?? 0 };
  };
  const recordingRequired = rowId => !!recording && (recordingHold.read() !== null ||
    !recording()?.canSkip?.(rowId, read()));
  async function prepareRecording(item, signal) {
    // Previous commands belong to the writer, not this private edit. They
    // must finish before we may name a saved basis. No command is queued here.
    if (!live) await settled();
    signal.throwIfAborted();
    const saved = live ? await live.settledHead() : await acknowledged() ? headNow() : null;
    const base = recordingBasis(), draft = item.draft;
    if (!saved || !base || !sameRecordingTarget(item.base, base, draft) ||
        !sameBasis(base, { ...base, ...saved }) || !savedDigest.test(saved.digest ?? ""))
      throw new Error("The script changed before the recording edit could be checked.");
    const exact = { ...base, revision: saved.revision, digest: saved.digest };
    const prior = saved.document;
    let next = prior, commands = [], focus = { rowId: draft.rowId, offset: draft.caret }, label = "Edit narration", draftEdit;
    const step = async command => {
      signal.throwIfAborted();
      commands.push(command);
      if (live) {
        const result = live.applyRow(next, command);
        if (!result.ok) throw new Error(result.diagnostics?.[0]?.message || "Edit could not be applied.");
        next = result.document;
      } else next = await apply(next, command);
    };
    if (draft.command) {
      await step(draft.command);
      label = draft.label;
      focus = draft.focus;
    } else {
      const edit = textEditAt(draft.before, draft.after, draft.caret);
      if (edit) {
        await step({ kind: "edit_narration_text", rowId: draft.rowId, ...edit, editId: newId() });
        if (next.activeDraft.blocks.find(row => row.id === draft.rowId)?.text === draft.after) draftEdit = { rowId: draft.rowId, ...edit };
      }
      if (draft.splitOffsets?.length && edit) {
        let current = draft.rowId, removedTotal = 0, rows = 1;
        let caret = draft.caret ?? draft.after.length;
        for (const offset of draft.splitOffsets) {
          const cut = offset - removedTotal;
          const source = next.activeDraft.blocks.find(row => row.id === current);
          const token = source?.tokens?.find(t => t.startOffset >= cut + 2);
          if (!token || !source.tokens.some(t => t.endOffset <= cut)) continue;
          const newRowId = newId();
          await step({ kind: "split_row", rowId: current, newRowId, at: { beforeTokenId: token.id } });
          const created = next.activeDraft.blocks.find(row => row.id === newRowId);
          const removed = source.text.length - created.text.length;
          if (caret >= removed && focus.rowId === current) {
            caret -= removed; focus = { rowId: newRowId, offset: caret };
          }
          removedTotal += removed;
          current = newRowId;
          rows++;
        }
        if (rows > 1) { label = "Paste as " + rows + " rows"; draftEdit = undefined; }
      }
    }
    if (!commands.length) return { base: exact, next, touched: [], focus, label };
    signal.throwIfAborted();
    const script = { documentId: prior.id, revision: saved.revision, digest: saved.digest };
    const response = await send(`/authoring/projects/${projectId}/presenter-recordings/edit-preview`, "POST", { script, commands }, signal);
    const answer = await response.json();
    if (!response.ok || answer.projectId !== projectId || !same(answer.script, script) ||
        !Array.isArray(answer.touched) || !Array.isArray(answer.retainedRemovals) ||
        answer.proposalDigest !== await recordingFingerprint(next))
      throw new Error("The exact recording edit could not be checked. Your draft has not been saved.");
    next = retainPreviewRemovals(next, answer.retainedRemovals);
    if (answer.retainedDigest !== await recordingFingerprint(next)) throw new Error("The recorded removal evidence changed.");
    return { base: exact, next, touched: answer.touched, focus, label, draftEdit };
  }
  const recordingHold = createRecordingHold({ basis: recordingBasis, prepare: prepareRecording, changed, warningsEnabled: () => recordingWarnings?.enabled !== false,
    commit(preview, item, automatic) {
      if (!sameBasis(preview.base, recordingBasis())) return { ok: false, message: "The script or your access changed." };
      const prior = latest(), focus = preview.focus;
      if (prior !== preview.next) {
        group = null;
        document = prior;
        commit({ document: prior, label: preview.label, focus: item.originalFocus, reverseFocus: focus }, preview.next,
          live && !item.draft.command && !item.draft.splitOffsets?.length ? { rowId: item.draft.rowId, caret: focus.offset,
            shown: true, draftEdit: preview.draftEdit } : undefined);
        group = null;
      }
      const result = { ok: true, focus, document: latest(), redraw: !!item.draft.command || !!item.draft.splitOffsets?.length ||
        preview.next.activeDraft.blocks.find(row => row.id === item.draft.rowId)?.text !== item.draft.after };
      if (automatic) queueMicrotask(() => { if (!disposed) onRecordingResult(result); });
      return result;
    }
  });
  const refuse = (message, conflict = false) => {
    refusal = message;
    // A shared script always shows what was really saved, so nothing has to stop here.
    if (conflict && !live) failure = "conflict";
    changed();
    return { ok: false, message };
  };
  async function acknowledged() {
    if (live) return live.acknowledged();
    if (saving) await saving;
    if (!failure && (dirty || pending)) await save();
    return !failure && !saving && !dirty && !pending;
  }
  const rowAudioChanged = "The script changed. Choose audio again.";
  const rowAudioUnconfirmed = "The audio save could not be confirmed. Check the saved script.";
  const presenterChanged = "The script changed elsewhere. Choose the reading again.";
  const cueAt = (script, id) => script.rowAudioSpans?.find(cue => cue.id === id);
  async function saveGuardedDocument(at, next, { stale, refused, unconfirmed, recover = false, confirmStale = false }) {
    const path = `/authoring/projects/${projectId}/document`;
    const clientMutationId = newId();
    const body = { expectedRevision: at.revision, clientMutationId, document: next,
      ...(live && { liveHead: { digest: at.digest, liveSequence: at.liveSequence } }) };
    const matches = receipt => receipt?.projectId === projectId && receipt.clientMutationId === clientMutationId &&
      receipt.revision === at.revision + 1 && savedDigest.test(receipt.digest);
    const staleResult = () => ({ ...refuse(stale), stale: true });
    async function recoverReceipt() {
      const response = await send(`/authoring/projects/${projectId}/history/${at.revision + 1}`, "GET").catch(() => null);
      const saved = response?.ok && await response.json().catch(() => null);
      if (saved?.projectId !== projectId || saved.revision !== at.revision + 1 || !savedDigest.test(saved.digest) ||
          typeof saved.attribution?.clientMutationId !== "string") return null;
      return { ...saved, clientMutationId: saved.attribution.clientMutationId };
    }
    // Keep one immutable write in the queue while its outcome is unknown. The
    // saved head may already be newer, so check the attempted revision by ID.
    for (let delivery = 0; !disposed && (delivery < 2 || recover); delivery++) {
      if (delivery > 2) await new Promise(resolve => scheduleRetry(resolve));
      if (disposed) break;
      let receipt = delivery >= 2 ? await recoverReceipt() : null;
      if (receipt && !matches(receipt)) return staleResult();
      if (!receipt) {
        const response = await send(path, "PUT", body).catch(() => null);
        const reply = response && await response.json().catch(() => null);
        if (response?.ok && matches(reply)) receipt = reply;
        else if (response && !response.ok && response.status < 500 && response.status !== 408) {
          // After a lost answer, an intervening lock or a competing write can
          // refuse a resend. Check for a saved receipt before reporting it.
          receipt = (recover || confirmStale && response.status === 409) && delivery > 0 ? await recoverReceipt() : null;
          if (recover && delivery > 0 && response.status === 409 && !receipt) continue;
          // A gap rebase creates a new mutation. After a lost answer, only
          // the attempted revision can prove that the previous write did not land.
          if (confirmStale && delivery > 0 && response.status === 409 && !receipt)
            return refuse(unconfirmed, true);
          if (!matches(receipt)) return response.status === 409 ? staleResult() : refuse(limited(response, reply) ?? refused);
        } else continue;
      }
      if (live) {
        const arrived = await live.arrived(receipt.revision);
        document = latest();
        return { ok: true, saved: true, arrived };
      } else {
        document = next;
        ({ revision, digest } = receipt);
      }
      return { ok: true, saved: true };
    }
    return refuse(unconfirmed, true);
  }
  const soundChanged = "The saved clip changed. Open its menu again.";
  async function writeStandaloneSound(intent, replay = false) {
    for (let attempt = 0; attempt < (live ? savedAttempts : 1); attempt++) {
      if (blocked() || !read().writable || !await (live ? takeSettledHead() : acknowledged()))
        return refuse("Finish saving the script before changing clip sound.");
      const at = live ? await live.settledHead() : headNow();
      if (!at) return refuse(soundChanged);
      const row = soundOwner(at.document, intent.rowId, intent.payloadId);
      if (!row || row.payload.audioPolicy !== intent.expectedPolicy ||
          (!replay && row.version !== intent.expectedRowVersion) ||
          (intent.identity && !same(soundIdentity(row), intent.identity))) {
        return { ...refuse(soundChanged), incompatible: true };
      }
      if (intent.policy === row.payload.audioPolicy) return { ok: true, noop: true };
      const command = { kind: "set_visual_only_clip_audio_policy", rowId: row.id, payloadId: row.payload.payloadId,
        expectedRowVersion: row.version, expectedPolicy: row.payload.audioPolicy, policy: intent.policy,
        ...(intent.policy === "quiet" ? { historyRevision: intent.historyRevision } : {}) };
      let response, result;
      try {
        response = await send("/authoring/command", "POST", { document: at.document, command,
          expectedRowEditRevision: at.document.rowEditRevision ?? 0 }, undefined, 135_000);
        result = await response.json();
      } catch { return refuse("Verified clip sound is unavailable."); }
      if (live && (result?.diagnostics?.[0]?.code === "CLIP_SOUND_STALE" || response.status === 409)) {
        if (!await refreshPresenterHead()) break;
        continue;
      }
      if (!response.ok || !result?.ok) return refuse(result?.diagnostics?.[0]?.message || "The clip sound change was refused.");
      if (!read().writable || blocked()) return refuse("The script is no longer writable.");
      if (!same(result.document, soundCandidate(at.document, row, intent.policy)))
        return refuse("The prepared clip sound change could not be verified.");
      const saved = await saveGuardedDocument(at, result.document, { stale: soundChanged,
        refused: "The script refused the clip sound change.",
        unconfirmed: "The clip sound save could not be confirmed. Reload the saved script." });
      if (live && saved.stale) {
        if (!await refreshPresenterHead()) break;
        continue;
      }
      if (!saved.ok) return saved;
      return { ok: true, history: { rowId: row.id, payloadId: row.payload.payloadId,
        identity: soundIdentity(row), before: row.payload.audioPolicy, after: intent.policy, historyRevision: at.revision } };
    }
    return refuse(soundChanged);
  }
  async function replayStandaloneSound(entry, direction) {
    const history = entry.sound;
    const undoing = direction === "undo";
    return writeStandaloneSound({ ...history, expectedPolicy: undoing ? history.after : history.before,
      policy: undoing ? history.before : history.after }, true);
  }
  function changeStandaloneSound(rowId, command, label, focus) {
    const intent = structuredClone(command);
    const captured = soundOwner(live ? latest() : document, rowId, intent.payloadId);
    if (captured) intent.identity = soundIdentity(captured);
    return run(async () => {
      group = null;
      refusal = "";
      if (!captured || intent.rowId !== rowId || !["full", "mute"].includes(intent.policy) || Object.hasOwn(intent, "historyRevision"))
        return refuse("Choose Full sound or No sound on one standalone clip.");
      const result = await writeStandaloneSound(intent);
      if (!result.ok || result.noop) return result;
      const entry = { sound: result.history, label, focus, reverseFocus: focus };
      if (live) live.recordSaved(label, { ...entry, replay: direction => replayStandaloneSound(entry, direction) });
      else { undo.push(entry); redo.length = 0; }
      historyChanged();
      changed();
      return { ok: true, focus, undoToken: undoEpoch };
    });
  }
  const saveRowAudio = (at, next) => saveGuardedDocument(at, next, {
    stale: rowAudioChanged, refused: "The script refused the audio save.", unconfirmed: rowAudioUnconfirmed,
  });
  const savePresenterDocument = (at, next) => saveGuardedDocument(at, next, {
    recover: true, stale: presenterChanged, refused: "The reading change could not be saved.",
    unconfirmed: "The reading save could not be confirmed. Reopen the saved script before choosing again.",
  });
  const stillGapChanged = "The script changed before the still image could be saved. Reload and choose the gap again.";
  const saveStillGap = (at, next) => saveGuardedDocument(at, next, {
    stale: stillGapChanged, refused: "The script refused the still image save.",
    unconfirmed: "The still image save could not be confirmed. Reload the saved script.",
  });
  async function replayGapAt(at, direction, row, target, transitions, researchHistory = null) {
    const name = researchHistory ? "footage" : "still image";
    if (!at || !read().writable) return refuse("The script must be saved and editable to change the " + name + ".");
    const { activeDraft } = at.document;
    const blocks = activeDraft.blocks.slice();
    const index = blocks.findIndex(block => block.id === row.id);
    const currentRow = blocks[index];
    if (direction === "undo") {
      // Changing and then undoing clip sound restores the payload but advances
      // its revision. Require every saved field other than that counter to
      // still match, including the sound policy, placement and source range.
      const restoredSound = researchHistory && row.frameBinding && currentRow?.version > row.version &&
        same({ ...currentRow, version: row.version }, row);
      // Undo stops a preparation still under way, but the host may have saved it already, or
      // save it while this Undo is on its way. That row is still this person's own placement.
      const prepared = researchHistory && preparedFrom(row, currentRow, same);
      if (!same(currentRow, row) && !restoredSound && !prepared)
        return { ...refuse("The " + name + " row changed or was removed."), incompatible: true };
      blocks.splice(index, 1);
    } else {
      const gap = (researchHistory ? resolveLibraryPlacement(at.document, { kind: "library-gap", target }) : resolvePickerTarget(at.document, target))?.destination;
      if (!gap || index >= 0)
        return { ...refuse("The original gap is no longer available for the " + name + "."), incompatible: true };
      const insertAt = gap.beforeRowId !== null
        ? blocks.findIndex(block => block.id === gap.beforeRowId)
        : blocks.findIndex(block => block.id === (gap.afterRowId ?? gap.sectionId)) + 1;
      blocks.splice(insertAt, 0, row);
    }
    const next = { ...at.document, ...(researchHistory && { rowEditRevision: (at.document.rowEditRevision ?? 0) + 1 }),
      activeDraft: { ...activeDraft, blocks } };
    if (transitions.length && next.rowTransitions) {
      const undoing = direction === "undo";
      next.rowTransitions = next.rowTransitions.map(intent => {
        const original = transitions.find(item => item.id === intent.id);
        if (!original) return intent;
        const reviewed = { ...original, state: "needs_review" };
        if (undoing) return same(intent, reviewed) && hasTransitionDivider(blocks, original) ? original : intent;
        return same(intent, original) ? reviewed : intent;
      });
    }
    if (!researchHistory) return saveStillGap(at, next);
    const result = await saveGuardedDocument(at, next, {
      confirmStale: true, stale: "The script changed before the footage could be restored.",
      refused: "The footage change was refused.", unconfirmed: "The footage change could not be confirmed.",
    });
    if (result.ok && direction === "undo") researchHistory.row = currentRow;
    return result;
  }
  async function replayResearchGap(direction, history, target, transitions) {
    let result;
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      const at = await live.settledHead();
      result = await replayGapAt(at, direction, history.row, target, transitions, history);
      if (!result.stale) return result;
      const fresh = await refreshPresenterHead().catch(() => null);
      if (!fresh || fresh.revision <= at.revision) break;
    }
    return result;
  }
  // Undo and Redo of a clip placed on words, saved through the host: the binding
  // replaces the row's visuals in the shared script, so the page's own step
  // would no longer reach them. Only that row's visuals change here.
  const visualsContent = visuals => JSON.parse(JSON.stringify(visuals ?? null,
    (key, value) => key === "version" ? undefined : value));
  const rowVisuals = row => ({ primaryVisualSequence: row.primaryVisualSequence, unattachedVisuals: row.unattachedVisuals });
  async function replayResearchWords(direction, history) {
    let result;
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      const at = await live.settledHead();
      if (!at || !read().writable) return refuse("The script must be saved and editable to change the footage.");
      const row = at.document.activeDraft.blocks.find(block => block.id === history.rowId);
      const [expected, desired] = direction === "undo" ? [history.after, history.before] : [history.before, history.after];
      // Placing over a clip parks the old one in the row's waiting visuals, so both are restored together.
      const current = row && visualsContent(rowVisuals(row));
      // Undo stops a preparation still under way, but the host may have saved it already.
      const prepared = direction === "undo" &&
        preparedWordsVisuals(expected.primaryVisualSequence, row?.primaryVisualSequence, history.payloadId);
      if (!row || !same(current, visualsContent(expected)) &&
          !(prepared && same(current, visualsContent({ ...expected, primaryVisualSequence: prepared }))))
        return { ...refuse("The footage row changed or was removed."), incompatible: true };
      const changed = { ...row, version: row.version + 1, ...desired };
      for (const key of Object.keys(desired)) if (desired[key] === undefined) delete changed[key];
      result = await saveGuardedDocument(at, { ...at.document, rowEditRevision: (at.document.rowEditRevision ?? 0) + 1,
        activeDraft: { ...at.document.activeDraft,
          blocks: at.document.activeDraft.blocks.map(block => block === row ? changed : block) } }, {
        confirmStale: true, stale: "The script changed before the footage could be restored.",
        refused: "The footage change was refused.", unconfirmed: "The footage change could not be confirmed.",
      });
      if (result.ok && direction === "undo") history.after = rowVisuals(row);
      if (!result.stale) return result;
      const fresh = await refreshPresenterHead().catch(() => null);
      if (!fresh || fresh.revision <= at.revision) break;
    }
    return result;
  }
  async function readPresenterHead() {
    const response = await send(`/authoring/projects/${projectId}/document`, "GET");
    const saved = response.ok && await response.json();
    if (saved?.document?.id !== document.id || saved.document.projectId !== projectId ||
        !Number.isSafeInteger(saved.revision) || saved.revision < revision || !savedDigest.test(saved.digest)) return null;
    return saved;
  }
  async function refreshPresenterHead() {
    const saved = await readPresenterHead();
    if (!saved) return null;
    if (live) return await live.arrived(saved.revision) ? live.shownHead() : null;
    if (saved.revision !== revision) {
      // Local snapshot history cannot overwrite a newly received document.
      undo.length = redo.length = 0;
      historyChanged();
    }
    ({ document, revision, digest } = saved);
    changed();
    return headNow();
  }
  async function replayPresenter(direction, before, after, changesPictures) {
    const [expected, desired] = direction === "undo" ? [after, before] : [before, after];
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      const at = await live.settledHead();
      if (!at) break;
      const next = same(savedContent(at.document), savedContent(expected)) ? desired
        : await mergePresenterHistory(at.document, expected, desired, changesPictures && (async (before, after) => {
          const pictures = ({ primaryVisualSequence, unattachedVisuals }) => ({ primaryVisualSequence, unattachedVisuals });
          try {
            const rebased = await applyDocument("/authoring/visual-preview", {
              kind: "replay_presenter_cover", document: at.document, rowId: before.id,
              expected: pictures(before), desired: pictures(after),
            });
            return rebased.activeDraft.blocks.find(row => row.id === before.id);
          } catch { return null; }
        }));
      if (!next) return { ...refuse(presenterChanged), incompatible: true };
      const result = await savePresenterDocument(at, next);
      if (!result.stale) return result;
      if (!await refreshPresenterHead()) break;
      refusal = "";
    }
    return refuse("The reading history could not be saved. Try again on the current script.");
  }
  async function replayRowAudio(direction, row, cue) {
    const at = await live.settledHead();
    if (!at) return refuse("Finish saving the script before changing audio history.");
    const removing = direction === "undo", existing = cueAt(at.document, cue.id);
    if (removing ? !same(existing, cue) : existing || !same(
      at.document.activeDraft.blocks.find(block => block.id === row.id), row))
      return { ...refuse(rowAudioChanged), incompatible: true };
    const spans = (at.document.rowAudioSpans ?? []).filter(item => item.id !== cue.id);
    if (!removing) spans.push(cue);
    const next = { ...at.document, rowEditRevision: (at.document.rowEditRevision ?? 0) + 1, rowAudioSpans: spans };
    if (!spans.length) delete next.rowAudioSpans;
    return saveRowAudio(at, next);
  }
  const currentReselect = opening => !!opening && opening === reselectOpening &&
    opening.document === read().document && opening.draft === read().document.activeDraft && read().writable;
  function captureReselect(rowId, slotId) {
    reselectOpening = null;
    const basis = captureReselectHead(read(), rowId, slotId);
    if (basis) {
      const current = read().document;
      reselectOpening = { basis, document: current, draft: current.activeDraft, review: 0 };
    }
    return basis;
  }
  function cancelReselect(basis) {
    if (reselectOpening?.basis === basis) reselectOpening = null;
  }
  async function previewReselect(basis, snapshot, signal) {
    const opening = reselectOpening;
    if (!currentReselect(opening) || opening.basis !== basis || read().save !== "saved")
      return { ok: false, reason: staleReselect };
    const generation = ++opening.review;
    const selection = snapshot && Object.freeze({ ...snapshot, selection: Object.freeze({ ...snapshot.selection }) });
    const plan = planReselect(read(), basis, selection);
    if (!plan.ok) return plan;
    const live = () => currentReselect(opening) && opening.review === generation &&
      read().save === "saved" && !signal?.aborted;
    async function preview(command) {
      if (!command || !live()) return null;
      try {
        const response = await send("/authoring/visual-preview", "POST", {
          document: opening.document, command, expectedSequenceVersion: basis.sequenceVersion,
        }, signal);
        const result = await response.json();
        if (!live()) return null;
        if (!response.ok || !result?.ok || result.document?.projectId !== projectId ||
            result.document?.id !== basis.documentId || !Array.isArray(result.projection?.rows)) {
          return { ok: false, reason: result?.diagnostics?.[0]?.message || "The visual range could not be previewed." };
        }
        const intent = Object.freeze({ kind: "reselect_words_visual" });
        reselectReviews.set(intent, { opening, generation, selection, signal, command: Object.freeze(command) });
        return { ok: true, intent, projection: result.projection };
      } catch {
        return { ok: false, reason: "The visual range could not be previewed." };
      }
    }
    const set = await preview(plan.setCommand);
    const swap = await preview(plan.swapCommand);
    if (!live() || !planReselect(read(), basis, selection).ok) return { ok: false, reason: staleReselect };
    if (!set?.ok && !swap?.ok) return { ok: false, reason: swap?.reason || set?.reason || staleReselect };
    return { ok: true, wordCount: plan.wordCount, set, swap };
  }
  async function projectPresentation(card, signal, head = headNow(), onRefused = () => {}) {
    const body = presentationReadBody(projectId, head, card);
    if (!body) return null;
    const response = await send("/authoring/research-media", "POST", body, signal, 125_000);
    if (!response.ok) { onRefused(response.status); return null; }
    const projection = await response.json();
    return !signal?.aborted && !failure && !dirty && !pending && !saving && !trustedPending &&
      matchesPresentationProjection(live ? head : headNow(), card, projection) ? projection : null;
  }
  // #1979: the shared script's exact saved revision becomes the basis of a change
  // the host makes against one revision. Only a queued edit may take it.
  async function takeSettledHead() {
    const at = await live.settledHead();
    if (at) ({ document, revision, digest } = at);
    return !!at;
  }
  async function shotRefusal(response) {
    if (response.status === 409) return staleShot;
    const result = await response.json().catch(() => null);
    return result?.error === "script_locked" ? lockedShot : result?.diagnostics?.[0]?.message ?? refusedShot;
  }
  async function saveLocalVisual(next, { wallCopy, accept, shotReplacement }) {
    if (wallCopy) pendingWallCopy = wallCopy;
    else pendingShotSave = { accept };
    pending = { expectedRevision: revision, clientMutationId: newId(), document: next,
      ...(shotReplacement && { shotReplacement }) };
    retryUsed = false;
    await save();
    return document === next;
  }
  async function saveLiveShot(at, next, shotReplacement) {
    const clientMutationId = newId();
    const body = { expectedRevision: at.revision, clientMutationId, document: next,
      liveHead: { digest: at.digest, liveSequence: at.liveSequence }, ...(shotReplacement && { shotReplacement }) };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await send(`/authoring/projects/${projectId}/document`, "PUT", body);
        if (definiteShotRefusal(response.status)) return refuse(await shotRefusal(response));
        if (!response.ok) continue;
        const receipt = await response.json();
        if (receipt?.projectId !== projectId || receipt.clientMutationId !== clientMutationId ||
            receipt.revision !== at.revision + 1 || !savedDigest.test(receipt.digest)) continue;
        await live.arrived(receipt.revision);
        document = latest();
        return { ok: true };
      } catch { /* An uncertain answer is retried with the same save ID and basis. */ }
    }
    return refuse("The shot replacement could not be confirmed. Check the saved script before trying again.");
  }
  async function replaceLiveShot(basis, command, next, entry) {
    const at = await live.settledHead();
    if (!at || at.revision !== basis.revision || at.digest !== basis.digest) return refuse(staleShot);
    const result = await saveLiveShot(at, next, command);
    if (!result.ok) return result;
    const row = script => script.activeDraft.blocks.find(block => block.id === command.blockId);
    const before = row(entry.document), after = row(next);
    live.recordSaved(entry.label, { focus: entry.focus, async replay(direction) {
      const head = await live.settledHead();
      if (!head) return refuse("Finish saving the script before changing shot history.");
      const undoing = direction === "undo", current = row(head.document);
      const [from, to] = undoing ? [after, before] : [before, after];
      const sequence = current?.primaryVisualSequence;
      // Cover the same words in this row while keeping any newer narration.
      if (current?.state !== "active" || !sequence || sequence.id !== from.primaryVisualSequence.id ||
          !same(sequence.slots, from.primaryVisualSequence.slots) ||
          sequence.version >= Number.MAX_SAFE_INTEGER || current.version >= Number.MAX_SAFE_INTEGER)
        return { ...refuse(staleShot), incompatible: true };
      const edited = { ...current, version: current.version + 1,
        primaryVisualSequence: { ...sequence, version: sequence.version + 1, slots: to.primaryVisualSequence.slots } };
      return saveLiveShot(head, { ...head.document, activeDraft: { ...head.document.activeDraft,
        blocks: head.document.activeDraft.blocks.map(block => block === current ? edited : block) } }, undoing ? null : command);
    } });
    historyChanged();
    return { ok: true, focus: entry.focus, undoToken: undoEpoch };
  }
  const savedContent = script => {
    const { liveHeadSequence: _sequence, liveStateVector: _vector, liveContentHash: _hash, ...content } = script;
    return content;
  };
  async function savePresentation(card, projection, edit, history) {
    if (!live) return savePresentationOnce(card, projection, edit, history);
    // Someone else's words do not change this footage. Read it again on the newest
    // saved script, and stop only if the presentation or its footage did change.
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      if (!await takeSettledHead()) break;
      let newest = null;
      try { newest = await projectPresentation(card); } catch { /* nothing was changed */ }
      if (!newest) continue;
      if (!same(newest.saved ?? null, projection.saved ?? null) || !same(presentationPin(newest), presentationPin(projection)))
        return refuse("The saved presentation changed. Reopen this footage.");
      const result = await savePresentationOnce(card, newest, edit, history);
      if (!result.moved) return result;
    }
    return refuse("Presentation was not confirmed. Reopen this footage.");
  }
  async function savePresentationOnce(card, projection, edit, history, captured) {
    group = null;
    refusal = "";
    if (!live && !await acknowledged()) return refuse("Finish saving before changing presentation.");
    const authored = edit.kind === "set_authored" || edit.kind === "set_narration_authored";
    if (captured && (!captured.current() || !matchesPresentationProjection(headNow(), card, projection)))
      return { ok: false, message: "The saved footage changed. Check the box again." };
    const body = captured ? captured.body : authored
      ? setAuthoredBody(projectId, headNow(), card, projection, edit.frames, edit.groups, newId(), edit.kind, history)
      : toggleBody(projectId, headNow(), card, projection, edit.enabled, newId());
    if (!body) return refuse("The saved footage changed or presentation is unavailable. Reopen this footage.");
    const prior = presentationOf(document, card);
    if (!same(prior ?? null, projection.saved ?? null)) return refuse("The saved presentation changed. Reopen this footage.");
    // Build the exact document the authored or acquired operation is allowed to change.
    // The contract increments only the owner versions and row edit revision,
    // and marks a returned stash origin no longer eligible for return.
    const expected = authored || captured ? structuredClone(document) : null;
    if (expected) {
      const owner = presentationOwner(expected, card);
      if (authored) owner.payload.youtubePresentation = withAuthoredPresentation(prior, edit);
      expected.rowEditRevision = body.expectedRowEditRevision + 1;
      if (owner.sequence && owner.slot) { owner.sequence.version++; owner.slot.version++; }
      else owner.row.version++;
      if (owner.row.stashOrigin) owner.row.stashOrigin.returnEligible = false;
    }
    trustedPending = true;
    changed();
    try {
      if (captured && !captured.current()) return { ok: false, message: "Capture cancelled. Footage is unchanged." };
      // Once dispatched, the save must consume its receipt even if the panel closes.
      const response = await send("/authoring/youtube-presentation", "POST", body, undefined, 125_000);
      if (captured && [400, 401, 403, 404, 409, 422].includes(response.status))
        return { ok: false, message: response.status === 409 ? "The saved footage changed. Check the box again."
          : captureFailureMessage((await response.json().catch(() => null))?.error) };
      if (live && response.status === 409) return { ok: false, moved: true };
      if (response.status === 429) {
        const words = limited(response, await response.json().catch(() => null));
        if (words) return refuse(words);
      }
      if (!response.ok) return refuse("Presentation was not confirmed. Reopen this footage.",
        ![400, 401, 403, 404, 422].includes(response.status));
      const receipt = await response.json();
      const next = receipt?.document;
      const target = next?.activeDraft?.blocks && presentationOwner(next, card);
      const state = target?.payload.youtubePresentation;
      const command = body.command;
      const versioned = target && (next.rowEditRevision ?? 0) === body.expectedRowEditRevision + 1 &&
        target.row.version === command.expectedRowVersion + (target.sequence ? 0 : 1) &&
        (target.sequence?.version ?? null) === (command.expectedSequenceVersion === null ? null : command.expectedSequenceVersion + 1) &&
        (target.slot?.version ?? null) === (command.expectedSlotVersion === null ? null : command.expectedSlotVersion + 1);
      if (captured && state) presentationOwner(expected, card).payload.youtubePresentation = state;
      if (receipt?.projectId !== projectId || receipt.clientMutationId !== body.clientMutationId ||
          receipt.revision !== revision + 1 || !/^sha256:[a-f0-9]{64}$/.test(receipt.digest) ||
          next?.projectId !== projectId || next.id !== document.id || !versioned ||
          !state?.capture || !state.template || !Array.isArray(state.frames) || !Array.isArray(state.groups) ||
          (expected && !same(live ? savedContent(expected) : expected, live ? savedContent(next) : next)) ||
          (!authored && (state.enabled !== edit.enabled ||
            (prior ? !same({ ...prior, enabled: edit.enabled }, edit.enabled ? remeasured(prior, state) : state) : state.frames.length !== 0 || state.groups.length !== 0)))) {
        return refuse("Presentation save could not be confirmed. Reload the saved script.", true);
      }
      // Already committed by the dedicated endpoint. Never PUT the receipt.
      const originalHistory = authored ? history ?? { originalMutationId: body.clientMutationId, originalCommand: structuredClone(body.command) } : undefined;
      if (live) {
        await live.arrived(receipt.revision);
        document = latest();
        return { ok: true, document, savedPresentation: state, history: originalHistory };
      }
      historyChanged();
      document = next;
      revision = receipt.revision;
      digest = receipt.digest;
      const rebase = entry => {
        if (entry.document) entry.document = preservePresentation(entry.document, document);
        entry.batch?.forEach(rebase);
      };
      [...undo, ...redo].forEach(rebase);
      return { ok: true, document, savedPresentation: state, history: originalHistory };
    } catch {
      return refuse("Presentation save could not be confirmed. Reload the saved script.", true);
    } finally {
      trustedPending = false;
      changed();
    }
  }
  // Acquisition observes an exact saved head without occupying the writer queue.
  // Only its final ordinary save enters the queue; never rebase a capture gesture.
  async function acquirePresentation(card, projection, focus, options = {}) {
    const { signal, current = () => true, onProgress = () => {}, review = async () => false } = options;
    const target = structuredClone(card);
    const active = () => !signal?.aborted && !disposed && current() && read().writable;
    const exact = () => active() && read().settled && matchesPresentationProjection(read(), target, projection);
    const stale = () => ({ ok: false, message: "The saved footage changed or capture was cancelled. Check the box again." });
    const failed = reason => ({ ok: false, message: captureFailureMessage(reason) });
    if (!exact()) return stale();
    const body = acquisitionBody(projectId, read(), target, projection, newId());
    if (!body) return stale();
    // Freeze identity and saved state: live projection refreshes may mutate identity.
    projection = structuredClone({ identity: projection.identity, saved: projection.saved,
      canAcquireCapture: projection.canAcquireCapture, canEnable: projection.canEnable });
    const { acquisition: _begin, ...saveBody } = body;
    const deadline = Date.now() + 5 * 60_000;
    let observation, jobId, step = body.acquisition;
    const wait = () => new Promise(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", finish); resolve(); };
      const timer = setTimeout(finish, 1000);
      signal?.addEventListener("abort", finish, { once: true });
      if (signal?.aborted) finish();
    });
    try {
      onProgress("pending");
      for (;;) {
        if (!exact()) return stale();
        if (Date.now() >= deadline) return failed("timeout");
        const response = await send("/authoring/youtube-presentation", "POST", { ...saveBody, acquisition: step }, signal, 125_000);
        observation = await response.json().catch(() => null);
        if (!exact()) return stale();
        if (!response.ok) return response.status === 409 ? stale() : failed(observation?.error);
        if (step.kind === "begin" && observation?.status === "reusable") break;
        if (typeof observation?.jobId !== "string" || !observation.jobId || jobId && observation.jobId !== jobId)
          return failed("invalid_response");
        jobId = observation.jobId;
        if (observation.status === "failed") return failed(observation.reason);
        if (observation.status === "ready" || observation.status === "review_required") break;
        if (observation.status !== "pending") return failed("invalid_response");
        step = { kind: "status", jobId };
        await wait();
      }
      const acknowledgeWarnings = observation.status === "review_required";
      if (acknowledgeWarnings && !await review(observation)) return stale();
      if (!exact()) return stale();
      const finalBody = observation.status === "reusable" ? saveBody : { ...saveBody,
        acquisition: { kind: "finalize", jobId, acknowledgeWarnings } };
      onProgress("saving");
      return run(async () => {
        if (!active() || live && !await takeSettledHead() || !active() ||
            !matchesPresentationProjection(headNow(), target, projection)) return stale();
        const prior = presentationOf(document, target);
        const result = await savePresentationOnce(target, projection, { kind: "set_enabled", enabled: true }, undefined,
          { body: finalBody, current: active });
        if (result.ok) rememberPresentation(target, projection, "set_enabled", prior, "Enable YouTube presentation", focus);
        return result;
      });
    } catch { return exact() ? failed("capture_failed") : stale(); }
  }

  const presentationPin = projection => {
    const { researchProjectId, clipId, clipVersion } = projection.identity;
    return { researchProjectId, clipId, clipVersion };
  };
  function rememberPresentation(card, projection, kind, prior, label, focus, history) {
    const current = presentationOf(document, card);
    const presentation = {
      card: structuredClone(card), pin: presentationPin(projection), kind, history,
      expected: structuredClone(current),
      // An initialized presentation remains stored after Undo of its enable.
      desired: structuredClone(prior ?? { ...current, enabled: false }),
    };
    if (live) {
      const entry = { focus, presentation, replay: () => replayPresentation(entry) };
      live.recordSaved(label, entry);
      historyChanged();
      changed();
      return;
    }
    undo.push({ label, focus, presentation });
    redo.length = 0;
    changed();
  }
  // #84: a changed Research range. Only the host may move a saved clip to another
  // Research version, so a choice and its Undo are its own writes, never a PUT.
  // The front door's own words for a save over the usage limits (Research #890, live-script.js).
  const limited = (response, value) => response.status === 429 && typeof value?.error === "string" ? value.error : undefined;
  const rangePath = `/authoring/projects/${projectId}/research-choices/`;
  async function rangeWrite(path, body, timeout = 40_000) {
    // One replay with the same mutation ID settles a lost answer.
    for (let attempt = 0; attempt < 2; attempt++) {
      let response, value;
      try {
        response = await send(rangePath + path, "POST", body, undefined, timeout);
        value = await response.json();
      } catch { continue; }
      if (response.ok) return { ok: true, value };
      const message = limited(response, value);
      return { ok: false, failure: rangeFailure(response.status, value), ...(message && { message }),
        ...(value?.operationCode === "EXTRAS_HISTORY_INCOMPATIBLE" && { edited: true }) };
    }
    return { ok: false, failure: "uncertain" };
  }
  // The committed document is read back, and adopted only if it is that exact write.
  async function adoptRange(write) {
    const expected = revision + 1;
    try {
      const response = await request(`/authoring/projects/${projectId}/document`, { method: "GET", credentials: "same-origin",
        cache: "no-store", redirect: "error", headers, signal: AbortSignal.timeout(12_000) });
      const next = response.ok && await response.json();
      if (write.revision !== expected || !savedDigest.test(write.digest) || next.revision !== expected ||
          next.digest !== write.digest || next.document?.id !== document.id || next.document.projectId !== projectId) return false;
      document = next.document; revision = next.revision; digest = next.digest;
      historyChanged();
      return true;
    } catch { return false; }
  }
  /**
   * #2465: Research only timed this clip's words, so its use moves to that version by itself.
   * It is nobody's edit, so it is no Undo step, and it waits for a local script with nothing to undo:
   * an earlier step would put back the version it replaced.
   */
  async function takeUpTimed({ id, savedVersion, latestVersion, confirmation }) {
    if (live ? !await takeSettledHead() : undo.length || redo.length || blocked() || !await acknowledged()) return { ok: false };
    if (savedRangeUse(document, id)?.pin.clipVersion !== savedVersion) return { ok: false };
    if (!live) { trustedPending = true; changed(); }
    try {
      const result = await rangeWrite(id + "/timed", { savedVersion, latestVersion, expectedRevision: revision,
        expectedDigest: digest, clientMutationId: newId(), ...(confirmation && {
          authorizationConfirmed: true, researchProjectId: confirmation.researchProjectId, clipId: confirmation.clipId,
        }) }, confirmation ? 150_000 : undefined);
      if (live) {
        if (result.ok) { await live.arrived(result.value.revision); document = latest(); }
      } else if (result.failure === "uncertain" || result.ok && !await adoptRange(result.value)) {
        refuse(uncertainRange, true);
        return { ok: false };
      }
      return result;
    } finally { if (!live) { trustedPending = false; changed(); } }
  }
  // `follow` (#2229) saves an updated Stash item's next move in the same revision, so it is one
  // Undo: `views` are its other changed clips, `build(script)` the moves on the script as it is now.
  const followUp = follow => {
    try { return { value: follow && { views: follow.views, operations: follow.build(document) } }; }
    catch (error) { return { refused: { ok: false, failure: "stale", message: error.message } }; }
  };
  const rangeOf = (view, originalRevision, value, next) => ({ view: structuredClone(view), originalRevision, digest: value.digest,
    undoProof: value.undoProof, ...(next ? { follow: { views: structuredClone(next.views), build: () => next.operations } } : {}) });
  async function rangeChoice(choice, view, follow) {
    group = null;
    refusal = "";
    if (blocked() || !await acknowledged()) return { ok: false, failure: "unconfirmed" };
    if (savedRangeUse(document, view.occurrenceId)?.pin.clipVersion !== view.saved.clipVersion) return { ok: false, failure: "stale" };
    const next = followUp(follow);
    if (next.refused) return next.refused;
    trustedPending = true; changed();
    try {
      const originalRevision = revision;
      const result = await rangeWrite(view.occurrenceId, rangeChoiceBody(choice, view, revision, newId, next.value));
      if (result.failure === "uncertain" && choice === "update") refuse(uncertainRange, true);
      if (!result.ok || choice !== "update") return result;
      if (!await adoptRange(result.value)) { refuse(uncertainRange, true); return { ok: false, failure: "uncertain" }; }
      return { ok: true, range: rangeOf(view, originalRevision, result.value, next.value) };
    } finally { trustedPending = false; changed(); }
  }
  /** Whether the host still offers the two reviewed versions, so only the script had moved on. */
  async function sameRange(view) {
    try {
      const response = await request(rangePath + view.occurrenceId, { method: "GET", credentials: "same-origin",
        cache: "no-store", redirect: "error", headers, signal: answerDeadline(40_000) });
      const now = response.ok && await response.json();
      if (now?.kind !== "update_available" || now.saved.clipVersion !== view.saved.clipVersion ||
          now.changed.clipVersion !== view.changed.clipVersion) return false;
      await live.arrived(now.revision);
      return true;
    } catch { return false; }
  }
  // #1979: the same choice in a signed-in session. Someone else's words do not change
  // the two reviewed versions, so it is asked again on the newest saved script.
  async function liveRangeChoice(choice, view, follow) {
    group = null;
    refusal = "";
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      if (!await takeSettledHead()) return { ok: false, failure: "unconfirmed" };
      if (savedRangeUse(document, view.occurrenceId)?.pin.clipVersion !== view.saved.clipVersion) return { ok: false, failure: "stale" };
      const next = followUp(follow);
      if (next.refused) return next.refused;
      const originalRevision = revision;
      const result = await rangeWrite(view.occurrenceId, rangeChoiceBody(choice, view, revision, newId, next.value));
      if (result.failure === "stale" && await sameRange(view)) continue;
      if (result.failure === "uncertain" && choice === "update") refuse(uncertainRange);
      if (!result.ok || choice !== "update") return result;
      const { revision: saved, digest: savedAs } = result.value;
      if (saved !== originalRevision + 1 || !savedDigest.test(savedAs)) { refuse(uncertainRange); return { ok: false, failure: "uncertain" }; }
      // Already committed by the host, which brings it here through the shared script.
      await live.arrived(saved);
      document = latest();
      return { ok: true, range: rangeOf(view, originalRevision, result.value, next.value) };
    }
    return { ok: false, failure: "stale" };
  }
  // Undo of a choice saved with its Restore (`follow`) names that save, so the host can reverse only
  // it and keep later edits. Any other puts back the exact script from before, so nothing may have been saved since.
  const undoRange = range => rangeWrite("undo", { expectedRevision: revision, expectedDigest: digest, clientMutationId: newId(),
    originalRevision: range.originalRevision, undoProof: range.undoProof, ...(range.follow && { savedDigest: range.digest }) });
  async function replayRange(entry) {
    const { range } = entry;
    if (!range.undoProof) {
      const result = await liveRangeChoice("update", range.view, range.follow);
      if (result.ok) entry.range = result.range;
      return result.ok ? result : { ...refuse(result.message ?? rangeRefusal(result.failure)), incompatible: result.failure === "stale" };
    }
    let result, moved = false;
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      if (!await takeSettledHead()) return refuse("Finish saving before undoing this range.");
      if (!range.follow && digest !== range.digest) return { ok: false, incompatible: true };
      result = await undoRange(range);
      // Someone else's save got in first: try again on it, unless the host says this very change was edited.
      moved = !!range.follow && result.failure === "stale" && !result.edited;
      if (!moved) break;
    }
    if (moved) return refuse("Someone else is still changing the script. Try Undo again.");
    if (result.failure === "uncertain") return refuse(uncertainRange);
    if (!result.ok) return { ...refuse(result.message ?? "Couldn’t undo the range change. The script stays as it is."), incompatible: result.failure === "stale" };
    await live.arrived(result.value.revision);
    entry.range = { view: range.view, follow: range.follow };
    return { ok: true };
  }
  /** One Undo step for a range update the host has saved, with anything saved along with it. */
  function recordRange(label, range, focus, reverseFocus = focus) {
    if (live) {
      const entry = { focus, reverseFocus, range, replay: () => replayRange(entry) };
      live.recordSaved(label, entry);
    } else {
      undo.push({ label, focus, reverseFocus, range });
      redo.length = 0;
    }
    historyChanged();
  }
  async function rangeHistory(from, to, entry) {
    const { range } = entry;
    if (!range.undoProof) {
      // Redo is a new choice: access and the exact reviewed range are checked again.
      const result = await rangeChoice("update", range.view, range.follow);
      if (!result.ok) return result.failure === "uncertain" ? result : refuse(result.message ?? rangeRefusal(result.failure));
      from.pop();
      to.push({ ...entry, range: result.range });
      changed();
      return { ok: true, document, focus: entry.focus };
    }
    group = null;
    refusal = "";
    if (!await acknowledged()) return refuse("Finish saving before undoing this range.");
    trustedPending = true; changed();
    try {
      const result = await undoRange(range);
      if (result.failure === "uncertain") return refuse(uncertainRange, true);
      if (!result.ok) return refuse(result.message ?? "Couldn’t undo the range change. The script stays as it is.");
      if (!await adoptRange(result.value)) return refuse(uncertainRange, true);
      from.pop();
      to.push({ ...entry, range: { view: range.view, follow: range.follow } });
      return { ok: true, document, focus: entry.focus };
    } finally { trustedPending = false; changed(); }
  }
  async function writeLabel(edit, current = () => true) {
    if (blocked() || !current() || !read().writable || !await acknowledged() || !current() || !read().writable)
      return refuse("Finish saving before editing Research labels.");
    refusal = "";
    let result;
    const { researchProjectId, clipId, expectedVersion, action, label } = edit;
    try {
      const response = await send("/authoring/research-clip-label", "POST", {
        timelineProjectId: projectId, researchProjectId, clipId, expectedVersion, action, label,
      }, undefined, 40_000);
      const receipt = await response.json();
      const key = value => value.normalize("NFKC").toLocaleLowerCase("en-US");
      if (response.ok && receipt.researchProjectId === researchProjectId && receipt.clipId === clipId &&
          receipt.version === expectedVersion + 1 && typeof receipt.label === "string" &&
          (action === "remove" ? receipt.label === label : key(receipt.label) === key(label))) {
        result = { ok: true, document: latest(), inverse: { researchProjectId, clipId,
          expectedVersion: receipt.version, action: action === "add" ? "remove" : "add", label: receipt.label } };
      } else {
        // Clip versions only go up, so a refused version stays refused: its history step cannot return.
        result = { ...refuse(response.status === 409 ? "The Research clip changed. Choose the label again." :
          response.status === 403 ? "Research label editing is not permitted." :
          response.status === 422 ? "This clip’s labels can only be changed in Research." :
          "Research could not confirm the label edit. Check the refreshed Library."),
          incompatible: response.status === 409 || response.status === 422 };
      }
    } catch {
      result = refuse("Research could not confirm the label edit. Check the refreshed Library.");
    }
    // Invalidate stale cards even after a lost answer or a conflict. Never
    // replay a request with a newer version or infer a successful edit.
    labelRefresh++;
    try { await refreshLibraryCatalog(latest()); } catch { /* page invalidates before reading */ }
    return { ...result, refreshCatalog: true };
  }
  async function replayLabel(entry) {
    const edit = { ...entry.labelEdit, expectedVersion: currentLabelVersion(entry.labelEdit) };
    const result = await writeLabel(edit);
    if (result.ok) {
      if (result.inverse.label !== edit.label)
        return { ...refuse("Research did not confirm the exact inverse label."), incompatible: true, refreshCatalog: true };
      labelVersions.set(labelVersionKey(edit, entry.returnVersion), result.inverse.expectedVersion);
      entry.returnVersion = edit.expectedVersion;
      entry.labelEdit = result.inverse;
    }
    return result;
  }

  // This write and its Undo are saved by the host. Retry an unconfirmed answer
  // with the original head and mutation ID, even if the live page already moved on.
  async function replacementWrite(intent, history) {
    const undoing = !!history;
    if (!await takeSettledHead()) return refuse("Finish saving before changing this footage.");
    if (undoing && digest !== history.digest) return { ok: false, incompatible: true };
    const identity = undoing ? null : resolveLibraryCard(document, libraryCatalog(), intent.source);
    if (identity?.form) return { ...refuse("Only a clip with a saved transcript can replace placed footage."), incompatible: true };
    const { rowId, placementId, payloadId } = intent.target;
    if (!undoing && (!identity || !same(captureReplacement(document, rowId, placementId, payloadId), intent.target))) {
      return { ...refuse("The footage or drop target changed. Choose it again."), incompatible: true };
    }
    const originalRevision = revision, documentId = document.id;
    const clientMutationId = newId();
    const body = { timelineProjectId: projectId, expectedRevision: revision, expectedDigest: digest, clientMutationId,
      ...(undoing ? { originalRevision: history.originalRevision, undoProof: history.undoProof }
        : { expectedRowEditRevision: document.rowEditRevision ?? 0, ...identity, target: intent.target }) };
    for (let attempt = 0; attempt < 2; attempt++) {
      let response, receipt;
      try {
        response = await send("/authoring/research-replace" + (undoing ? "/undo" : ""), "POST", body, undefined, 250_000);
        receipt = await response.json();
      } catch { continue; }
      if (!response.ok) {
        if (response.status >= 500) continue;
        const message = receipt?.diagnostics?.[0]?.message ??
          (response.status === 403 ? "You can’t change this Library footage." : "The Footage change was refused.");
        return { ...refuse(message), incompatible: response.status === 409 };
      }
      if (receipt?.clientMutationId !== clientMutationId || receipt.revision !== originalRevision + 1 ||
          !savedDigest.test(receipt.digest) || receipt.document?.id !== documentId ||
          receipt.document.projectId !== projectId || (!undoing && !/^[0-9a-f]{64}$/u.test(receipt.undoProof))) continue;
      await live.arrived(receipt.revision);
      document = latest();
      return { ok: true, originalRevision, digest: receipt.digest, undoProof: receipt.undoProof };
    }
    return refuse("The Footage save could not be confirmed. Check the saved script before trying again.");
  }
  async function replaceFootage(intent, focus) {
    let saved = await replacementWrite(intent);
    if (!saved.ok) return saved;
    live.recordSaved("Replace footage", { focus, async replay(direction) {
      const result = await replacementWrite(intent, direction === "undo" ? saved : null);
      if (result.ok && direction === "redo") saved = result;
      return result;
    } });
    historyChanged();
    changed();
    return { ok: true, focus };
  }
  // Page changes are host transactions, never ordinary document PUTs.
  const pagePath = "/authoring/projects/" + projectId + "/document/page-authoring/";
  const pageHead = () => live ? takeSettledHead() : acknowledged();
  const pageMoved = (occurrenceId, expectedPayload) => expectedPayload &&
    !same(owners(document).find(item => item.payload.payloadId === occurrenceId)?.payload, expectedPayload);
  const pageRefusal = { 400: "VERA can’t capture that link. Use the address of a public web page.",
    403: "You can’t capture pages for this script.", 404: "That capture is no longer available.",
    409: "This placement changed. Open it again.", 503: "Page capture isn’t set up here, or isn’t running.",
    ARTICLE_PRESENTATION_OUTSIDE_CAPTURE: "A highlight or camera move falls outside the new capture. Move or delete it in Cues and framing, then try again." };
  async function pageAnswer(route, body) {
    const response = await send(pagePath + route, "POST", body, undefined, 40_000);
    const value = await response.json();
    return response.ok ? { ok: true, value } : { ok: false, status: response.status, code: value.operationCode,
      message: limited(response, value) ?? pageRefusal[value.operationCode] ?? pageRefusal[response.status] ?? "The page capture request was refused." };
  }
  // A capture changes nothing in the script. Only its basis waits in the command queue, so
  // typing and saving go on while the host answers.
  async function captureRequest(route, occurrenceId, command, expectedPayload) {
    const basis = await run(async () => {
      if (blocked() || !await pageHead()) return { ok: false, message: "Finish saving before changing this page." };
      if (pageMoved(occurrenceId, expectedPayload)) return { ok: false, message: pageRefusal[409] };
      return { ok: true, body: { occurrenceId, expectedRevision: revision, expectedDigest: digest, command } };
    });
    if (!basis.ok) return basis;
    try { return await pageAnswer(route, basis.body); }
    catch { return { ok: false, message: "The page capture could not be confirmed." }; }
  }
  async function pageRequest(route, occurrenceId, command, mutationId, expectedPayload, expectedHead) {
    if (blocked() || !await pageHead()) return refuse("Finish saving before changing this page.");
    if (pageMoved(occurrenceId, expectedPayload) ||
        expectedHead && (revision !== expectedHead.revision || digest !== expectedHead.digest)) return refuse(pageRefusal[409]);
    const body = { occurrenceId, expectedRevision: revision, expectedDigest: digest, command,
      ...(mutationId ? { clientMutationId: mutationId } : {}) };
    for (let attempt = 0; attempt < (mutationId ? 2 : 1); attempt++) {
      try { return await pageAnswer(route, body); }
      catch { /* An operation replays only with the same mutation ID and basis. */ }
    }
    return mutationId ? refuse("Page save could not be confirmed. Reload the saved script.", true) :
      { ok: false, message: "The page capture could not be confirmed." };
  }
  async function pageWrite(occurrenceId, command, expectedPayload, expectedHead) {
    group = null;
    trustedPending = true; changed();
    try {
      const mutationId = newId();
      const result = await pageRequest("operations", occurrenceId, command, mutationId, expectedPayload, expectedHead);
      if (!result.ok) return result;
      const originalRevision = revision;
      const receipt = result.value;
      if (receipt.revision !== originalRevision + 1 || !savedDigest.test(receipt.digest))
        return refuse("Page save could not be confirmed. Reload the saved script.", true);
      if (live) {
        const arrived = await live.arrived(receipt.revision);
        if (command.kind === "article_presentation" || command.originalCommand?.kind === "article_presentation") {
          const exact = arrived && await live.settledHead();
          if (!exact || exact.revision !== receipt.revision || exact.digest !== receipt.digest)
            return refuse("Page presentation save could not be confirmed. Reload the saved script.", true);
          ({ document, revision, digest } = exact);
        } else document = latest();
      } else if (!await adoptRange(receipt)) {
        return refuse("Page save could not be confirmed. Reload the saved script.", true);
      }
      return { ok: true, originalRevision, mutationId, digest: receipt.digest };
    } finally { trustedPending = false; changed(); }
  }
  async function replayPage(entry, direction) {
    if (!await pageHead()) return refuse("Finish saving before changing page history.");
    if (digest !== entry.page.digest) return { ...refuse("The script changed after this page choice."), incompatible: true };
    const page = entry.page;
    let command;
    if (direction === "undo") {
      command = { kind: "undo", originalRevision: page.originalRevision, originalMutationId: page.mutationId,
        originalCommand: page.command };
    } else if (page.command.kind === "article_presentation") {
      command = page.command;
    } else {
      const preview = await pageRequest("preview", page.occurrenceId, { kind: "preview", jobId: page.command.jobId });
      if (!preview.ok || preview.value.identity?.revisionId !== page.command.revisionId ||
          preview.value.identity?.rasterDigest !== page.command.rasterDigest)
        return refuse("The exact capture is no longer available.");
      command = { ...page.command, expectedPreviousSelectionId: preview.value.expectedPreviousSelectionId };
    }
    const result = await pageWrite(page.occurrenceId, command, undefined, headNow());
    if (result.ok) entry.page = { ...page, ...result, command: direction === "undo" ? page.command : command };
    return result;
  }
  async function historyStep(from, to) {
    const entry = from.at(-1);
    if (entry.sound) {
      const result = await replayStandaloneSound(entry, from === undo ? "undo" : "redo");
      if (result.ok) { from.pop(); to.push(entry); historyChanged(); changed(); }
      return { ...result, focus: entry.focus };
    }
    if (entry.shotReplacement) {
      if (!await acknowledged()) return refuse("Finish saving the script before changing shot history.");
      const { shotReplacement, label, focus } = entry;
      const next = preservePresentation(entry.document, document);
      const ok = await saveLocalVisual(next, { shotReplacement: from === redo ? shotReplacement : null, accept: () => {
        from.pop();
        to.push({ document, label, focus, shotReplacement });
      } });
      return { ok, focus, message: read().message };
    }
    if (entry.page) {
      const result = await replayPage(entry, from === undo ? "undo" : "redo");
      if (result.ok) { from.pop(); to.push(entry); historyChanged(); changed(); }
      return { ...result, focus: entry.focus };
    }
    if (entry.range) return rangeHistory(from, to, entry);
    if (entry.labelEdit) {
      const result = await replayLabel(entry);
      // Kept, a step that can never apply would block every earlier step behind it.
      if (result.ok || result.incompatible) {
        from.pop();
        if (result.ok) to.push(entry);
        historyChanged(); changed();
      }
      return { ...result, focus: entry.focus };
    }
    if (!entry.presentation) return swap(from, to, from.length - 1);
    if (!await acknowledged()) return refuse("Finish saving before changing presentation history.");
    const result = await replayPresentation(entry);
    if (result.ok) {
      from.pop();
      to.push(entry);
      changed();
    }
    return { ...result, focus: entry.focus };
  }
  /** Reverse one presentation step. The same entry then repeats it. */
  async function replayPresentation(entry) {
    if (live && !await takeSettledHead()) return refuse("Finish saving before changing presentation history.");
    let projection, gone = !presentationOwner(document, entry.presentation.card);
    try {
      projection = await projectPresentation(entry.presentation.card, undefined, undefined,
        refused => { gone ||= [403, 404].includes(refused); });
    } catch { /* no mutation */ }
    // Footage that has left the script, or this person's reach, can never answer again.
    if (!projection) return { ...refuse("Presentation history is unavailable. Reopen this footage."), incompatible: gone };
    const { card, expected, desired, pin, kind, history } = entry.presentation;
    if (!same(projection.saved, expected) || !same(presentationPin(projection), pin))
      return { ...refuse("The saved presentation changed. Reopen this footage."), incompatible: true };
    const edit = kind === "set_narration_authored" ? { kind, frames: desired.narration?.frames ?? [], groups: desired.narration?.groups ?? [] }
      : kind === "set_authored" ? { kind, frames: desired.frames, groups: desired.groups }
      : { kind: "set_enabled", enabled: desired.enabled };
    const result = await savePresentation(card, projection, edit, history);
    // Turning the page back on can bring in measurements during replay.
    if (result.ok) entry.presentation = { ...entry.presentation,
      expected: structuredClone(result.savedPresentation), desired: expected };
    return result;
  }

  // Typing is applied during its own input event, so the next key always starts
  // from this one. A collaborator's change this row has not painted yet moves the
  // edit to the same words; if those words are gone, nothing is guessed.
  function liveEdit(rowId, before, after, typing, at, paint, endsAt) {
    refusal = "";
    const refused = message => {
      group = null;
      refusal = message;
      changed();
      return { ok: false, message };
    };
    if (!read().writable) return { ok: false, message: read().message || "This text changed before the edit was saved." };
    const typed = textEditAt(before, after, endsAt), relocated = typed && live.relocate(rowId, before, typed);
    const home = rowId;
    if (relocated) rowId = relocated.rowId;
    const basis = live.document(), block = basis.activeDraft.blocks.find(item => item.id === rowId);
    const typable = block?.type === "narration" && block.state === "active" && block.plainDirection !== true;
    const cleared = block?.type === "visual_only" && !!block.clearedNarration;
    const text = cleared ? "" : block?.text;
    const edit = relocated ? relocated.edit : typed && (typable || cleared) ? text === before ? typed : live.rebase(rowId, before, typed) : null;
    // The row itself is still on every page: keep just the words that could not go in.
    // A row that is gone from the script takes the rest of its words along.
    if (!edit) return { ...refused("This text changed before the edit was saved."),
      unsaved: block || (basis.stash ?? []).some(bundle => bundle.rows.some(item => item.id === rowId)) ? typed?.insertedText ?? "" : after };
    const result = live.applyRow(basis, { kind: "edit_narration_text", rowId, ...edit, editId: newId() });
    if (!result.ok) return refused(result.diagnostics?.[0]?.message || "Edit could not be applied.");
    const row = result.document.activeDraft.blocks.find(item => item.id === rowId);
    const { kind, merge, label } = typingStep({ rowId, text, edit, typing, cleared, narration: row?.type === "narration", at });
    const exact = row?.type === "narration" &&
      row.text === text.slice(0, edit.startOffset) + edit.insertedText + text.slice(edit.endOffset);
    if (!live.commit(basis, result.document, { label, focus: { rowId, offset: edit.startOffset } }, {
      rowId, caret: edit.startOffset + edit.insertedText.length,
      ...(exact && !cleared ? { draftEdit: { rowId, ...edit } } : {}), continueUndo: merge, groupTyping: !!kind,
      shown: !paint && !relocated && text === before && row?.text === after })) return refused("This text changed before the edit was saved.");
    if (typing && exact && !cleared && !relocated) {
      const committed = live.document();
      let matches = same(committed, result.document);
      // The live binding can omit explicit spoken:true on the edited row's tokens.
      if (!matches && row.tokens.some(token => token.spoken === true)) {
        const tokens = row.tokens.map(({ spoken, ...token }) => spoken === true ? token : { ...token, ...(spoken !== undefined && { spoken }) });
        const activeDraft = result.document.activeDraft;
        const blocks = activeDraft.blocks.map(block => block === row ? { ...row, tokens } : block);
        matches = same(committed, { ...result.document, activeDraft: { ...activeDraft, blocks } });
      }
      if (matches) rememberTyping(basis, committed, rowId);
    }
    historyChanged();
    if (!queued) document = live.document();
    group = kind && !cleared && row.type === "narration"
      ? { kind, rowId, start: edit.startOffset, end: edit.startOffset + edit.insertedText.length, at } : null;
    changed();
    const caret = Math.min(edit.startOffset + edit.insertedText.length, row?.text?.length ?? 0);
    // Moved under the typist: the caller must not redraw over what is on screen.
    return { ok: true, row: text === before && !relocated ? row : { ...row, id: home, text: after }, caret };
  }
  // Classic grouping: short inserts at the caret, or deletes at the same
  // point, within a second of the last one in the same row.
  function typingStep({ rowId, text, edit, typing, cleared, narration, at }) {
    const kind = typing && edit.startOffset === edit.endOffset && edit.insertedText.length <= 2 && !edit.insertedText.includes("\n") ? "insert"
      : typing && !edit.insertedText && edit.endOffset - edit.startOffset <= 2 ? "delete" : null;
    const adjacent = kind === "insert" ? group?.end === edit.startOffset
      : group?.start === edit.startOffset || group?.start === edit.endOffset;
    const merge = !!(!cleared && narration && kind && group && group.kind === kind && group.rowId === rowId && adjacent && at - group.at <= typingWindowMs);
    // r36's labels: a paragraph break on its own is named as one.
    const removed = text.slice(edit.startOffset, edit.endOffset);
    const label = edit.insertedText === "\n" && !removed ? "Paragraph break"
      : removed === "\n" && !edit.insertedText ? "Remove paragraph break" : "Edit narration";
    return { kind, merge, label };
  }
  async function liveHistory(direction, steps) {
    group = null;
    refusal = "";
    const priorRefresh = labelRefresh;
    const result = await live.step(direction, steps);
    if (result.ok || result.partial) historyChanged();
    if (result.message || result.notice) refusal = result.message || result.notice;
    document = latest();
    changed();
    return { ...result, ...(labelRefresh !== priorRefresh ? { refreshCatalog: true } : {}) };
  }

  function savedStashTrim(script, operation) {
    const row = script.stash?.find(bundle => bundle.id === operation.bundleId)?.rows.find(row => row.id === operation.rowId);
    const range = row?.visualOnlyTiming?.selectedSourceRange;
    const binding = row?.frameBinding;
    return row?.version === operation.rowVersion + 1 && row.researchClip?.clipVersion === operation.clipVersion &&
      row.researchClip.clipId === operation.clipId && row.researchClip.researchProjectId === operation.researchProjectId &&
      row.payload.pictureKind === "clip" && binding?.clipId === operation.clipId && binding.clipVersion === operation.clipVersion &&
      (!operation.binding || same(binding, operation.binding) && row.payload.source?.mediaReferenceId === binding.mediaReferenceId) &&
      range?.startFrame === operation.startFrame && range.durationFrames === operation.endFrame - operation.startFrame;
  }

  // The exact same snapshot guard protects direct group Restore and ordinary
  // saved placement. The group command is atomic, not a series of row moves.
  function placementCommand(script, intent, refreshDraft = false, head) {
    if (intent?.kind === "trim_stash_clip") {
      const { expectedRevision, ...operation } = intent;
      if (expectedRevision !== head.revision || operation.expectedDigest !== head.digest)
        throw Error("The saved script changed. Reopen the clip player.");
      return operation;
    }
    if (intent?.kind === "duplicate_within_stash") {
      if (script.projectId !== intent.projectId || script.id !== intent.documentId ||
          documentStashSnapshot(script) !== intent.stashSnapshot ||
          !Array.isArray(intent.rowIds) || !intent.rowIds.length)
        throw Error("The saved item changed. Choose it again.");
      return { kind: intent.kind, rowIds: [...intent.rowIds] };
    }
    if (intent?.kind === "place_stash_group") {
      const groupIntent = { ...intent };
      delete groupIntent.kind;
      if (refreshDraft) groupIntent.draftSnapshot =
        captureStashGroupPlacement(script, groupIntent.groupId, groupIntent.destination)?.draftSnapshot;
      return stashGroupPlacementCommand(script, groupIntent);
    }
    return savedPlacementCommand(script, refreshDraft ? { ...intent, draftSnapshot: captureSavedPlacement(script,
      intent?.kind, intent?.rowIds, intent?.destination, intent?.includeDescendants)?.draftSnapshot } : intent);
  }

  // #1979: the same Stash endpoint in a signed-in session. The result comes back
  // through the shared script, and the host itself reverses exactly this placement.
  async function livePlacement(intent, label, undoFocus, redoFocus) {
    let saved;
    // The Stash and the chosen place must still be as they were. What someone else
    // types in the script meanwhile does not make this a different choice.
    const command = (script, head) => placementCommand(script, intent, true, head);
    const verify = intent.kind === "trim_stash_clip" ? script => savedStashTrim(script, intent) : undefined;
    try { saved = await live.saveExtras(command, { recordHistory: true }, verify); }
    catch (error) { return refuse(error.message || "Choose the Stash material again."); }
    if (!saved.ok) return refuse(saved.message);
    const { clientMutationId: originalMutationId, operation: originalOperation } = saved;
    live.recordSaved(label, { focus: undoFocus, reverseFocus: redoFocus,
      replay: direction => live.saveExtras(() => ({ kind: "extras_history", direction, originalMutationId, originalOperation })) });
    historyChanged();
    document = latest();
    refusal = savedNotice(saved);
    return { ok: true, document, focus: redoFocus };
  }

  // The one footage occurrence a panel was opened on, wherever its row is now.
  const footageOf = (script, { payloadId, clipRowId }) => payloadId !== undefined
    ? owners(script).find(item => item.payload.payloadId === payloadId)
    : [...script.activeDraft.blocks, ...(script.stash ?? []).flatMap(bundle => bundle.rows)]
      .flatMap(row => [row, row.attachedFootage?.clip]).find(item => item?.id === clipRowId);
  /** Ask the host about exactly this occurrence on the newest saved script, for as long as it is still the same one. */
  async function onSavedFootage(basis, owner, path, body, refused, use) {
    refusal = "";
    const chosen = footageOf(basis.document, owner);
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      if (!await takeSettledHead()) return refuse("Finish saving the script, then try again.");
      if (!chosen || !same(chosen, footageOf(document, owner))) return refuse("This footage changed. Reopen it.");
      let response, result;
      try {
        response = await send(path, "POST", { timelineProjectId: projectId, expectedRevision: revision, expectedDigest: digest,
          expectedRowEditRevision: document.rowEditRevision ?? 0, ...body }, undefined, 125_000);
        result = await response.json();
      } catch { return refuse(refused); }
      if (response.status === 409 && ["research_media_stale", "research_trim_stale", "version_conflict"].includes(result?.error)) continue;
      return response.ok ? use(result) : refuse(limited(response, result) ?? refused);
    }
    return refuse(refused);
  }
  // As in the old editor, binding verified footage is not an Undo step in a shared script.
  const liveBinding = (basis, owner) => {
    const refused = "Binding was not confirmed.";
    return onSavedFootage(basis, owner, "/authoring/research-media", { ...owner, action: "bind" }, refused, async receipt => {
      if (receipt.bound && receipt.revision === revision && receipt.digest === digest) return { ok: true };
      if (receipt.projectId !== projectId || receipt.revision !== revision + 1) return refuse(refused);
      await live.arrived(receipt.revision);
      document = latest();
      return { ok: true };
    });
  };
  function confirmedGap(script, chosen) {
    const row = gapRow(script, chosen.id);
    return !!row && row.payload?.payloadId === chosen.payload.payloadId &&
      same(row.researchClip, chosen.researchClip) && !row.researchGapAudioDefaultPending &&
      !!row.frameBinding && row.frameBinding.clipId === chosen.researchClip.clipId &&
      row.frameBinding?.clipVersion === chosen.researchClip.clipVersion &&
      row.payload.pictureKind === "clip" && row.payload.source?.kind === "media_reference" &&
      row.payload.source.mediaReferenceId === row.frameBinding.mediaReferenceId &&
      !!row.visualOnlyTiming?.selectedSourceRange;
  }
  // A preparation is for one clip in a row of its own (`words` false) or on
  // narration words. Typing around words does not change the clip itself.
  function stillPending(script, item) {
    return item.words ? same(pendingWordsClip(script, item.payload.payloadId)?.payload, item.payload)
      : same(pendingGapRow(script, item.row.id), item.row);
  }
  function confirmed(script, item) {
    if (!item.words) return confirmedGap(script, item.row);
    const payload = wordsClip(script, item.payload.payloadId)?.payload;
    return !!payload?.frameBinding && same(payload.researchClip, item.payload.researchClip) &&
      payload.frameBinding.clipId === item.payload.researchClip.clipId &&
      payload.frameBinding.clipVersion === item.payload.researchClip.clipVersion &&
      payload.source?.mediaReferenceId === payload.frameBinding.mediaReferenceId && !!payload.selectedSourceRange;
  }
  const savedRow = (script, item) => script.activeDraft.blocks.find(row => row.id === item.row.id);
  const ownerOf = item => item.words ? { payloadId: item.payload.payloadId } : { clipRowId: item.row.id };
  function currentGap(item, script) {
    return !item.controller.signal.aborted && !disposed && readBase().writable && stillPending(script, item);
  }
  async function localBinding(basis, owner, focus, automatic = null) {
    if (!await acknowledged() || basis.document !== document || basis.revision !== revision || basis.digest !== digest ||
        automatic && !currentGap(automatic, document))
      // A preparation nobody asked for stays quiet when it cannot finish.
      return automatic ? { ok: false } : refuse("The saved script changed. Reopen this footage.");
    trustedPending = true; changed();
    const unconfirmed = async () => {
      if (automatic && !disposed) {
        try {
          const head = await readPresenterHead();
          if (head?.revision === revision && head.digest === digest && same(head.document, document))
            return { ok: false };
        } catch { /* unknown saved state still needs protection */ }
      }
      return refuse("Binding could not be confirmed. Reload the saved script.", true);
    };
    try {
      const response = await send("/authoring/research-media", "POST", {
        timelineProjectId: projectId, expectedRevision: revision, expectedDigest: digest,
        expectedRowEditRevision: document.rowEditRevision ?? 0, ...owner, action: "bind",
      }, automatic?.controller.signal, 125_000);
      if (disposed) return { ok: false };
      if (!response.ok) {
        if (automatic) return response.status >= 500 || response.status === 408 ? await unconfirmed() : { ok: false };
        return refuse("Binding was not confirmed.", ![400, 401, 403, 404, 422].includes(response.status));
      }
      const receipt = await response.json();
      if (receipt.bound && receipt.revision === revision && receipt.digest === digest) return { ok: !automatic };
      const saved = await request(`/authoring/projects/${projectId}/document`, {
        method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
        headers, signal: AbortSignal.timeout(12000),
      });
      const head = saved.ok && await saved.json();
      if (disposed) return { ok: false };
      if (receipt.projectId !== projectId || receipt.revision !== revision + 1 ||
          !/^sha256:[a-f0-9]{64}$/.test(receipt.digest) || head.revision !== receipt.revision ||
          head.digest !== receipt.digest || head.document?.id !== document.id ||
          head.document.projectId !== projectId || automatic && !confirmed(head.document, automatic)) return refuse("Binding could not be confirmed. Reload the saved script.", true);
      if (automatic) {
        // Binding is preparation of the insertion, not another Undo action.
        // An earlier unrelated edit may have saved the exact unresolved row
        // in its snapshot. Carry only this verified occurrence into it.
        const bound = savedRow(head.document, automatic);
        for (const entry of [...undo, ...redo]) {
          if (same(savedRow(entry.document, automatic), automatic.row)) {
            entry.document = { ...entry.document, activeDraft: { ...entry.document.activeDraft,
              blocks: entry.document.activeDraft.blocks.map(row => row.id === bound.id ? bound : row) } };
          }
        }
      } else {
        undo.push({ document, label: "Bind verified footage", focus }); redo.length = 0; historyChanged();
      }
      document = head.document; revision = head.revision; digest = head.digest;
      return { ok: true };
    } catch { return disposed ? { ok: false } : await unconfirmed(); }
    finally { trustedPending = false; changed(); }
  }
  // Shared writers can continue typing while a protected worker prepares the cut.
  // Each attempt takes a fresh saved basis and proves the original active owner;
  // the host's re-read and CAS refuse changes made during materialization.
  async function liveGapBinding(item) {
    const signal = item.controller.signal;
    for (let attempt = 0; attempt < savedAttempts; attempt++) {
      const at = await live.settledHead();
      if (!at || !currentGap(item, at.document) || !currentGap(item, latest())) return { ok: false };
      try {
        const response = await send("/authoring/research-media", "POST", {
          timelineProjectId: projectId, expectedRevision: at.revision, expectedDigest: at.digest,
          expectedRowEditRevision: at.document.rowEditRevision ?? 0, ...ownerOf(item), action: "bind",
        }, signal, 125_000);
        const receipt = await response.json();
        if (response.status === 409 && ["research_media_stale", "version_conflict"].includes(receipt?.error)) continue;
        if (!response.ok || receipt.projectId !== projectId || receipt.revision !== at.revision + 1 ||
            !savedDigest.test(receipt.digest)) return { ok: false };
        if (!await live.arrived(receipt.revision)) return { ok: false };
        const saved = await live.settledHead();
        const ok = !!saved && saved.revision >= receipt.revision &&
          (saved.revision !== receipt.revision || saved.digest === receipt.digest) &&
          confirmed(saved.document, item) && confirmed(latest(), item);
        if (ok && item.history) {
          // When another revision has already arrived, only the exact bind
          // revision can prove which row belongs to our history entry.
          const response = saved.revision === receipt.revision ? null :
            await send(`/authoring/projects/${projectId}/history/${receipt.revision}`, "GET");
          const boundHead = response ? response.ok && await response.json() : saved;
          if (boundHead?.revision === receipt.revision && boundHead.digest === receipt.digest &&
              confirmed(boundHead.document, item)) {
            const row = structuredClone(savedRow(boundHead.document, item));
            if (item.words) item.history.after = rowVisuals(row);
            else item.history.row = row;
          }
        }
        return { ok };
      } catch { return { ok: false }; }
    }
    return { ok: false };
  }
  function prepareGap(next, use, history = null) {
    const row = use && pendingGapRow(next, use.rowId);
    if (!row || use.placementId !== row.id) return;
    return prepare({ key: row.id, row: structuredClone(row), payload: structuredClone(row.payload), history });
  }
  /** Save the frame range of a clip on narration words, so it can be trimmed. */
  function prepareWords(next, id, history = null) {
    const found = pendingWordsClip(next, id);
    if (!found) return;
    return prepare({ key: found.payload.payloadId, words: true, history, row: structuredClone(found.row),
      payload: structuredClone(found.payload) });
  }
  function prepare(entry) {
    if (gapBindings.has(entry.key)) return;
    const item = { ...entry, status: "pending", controller: new AbortController() };
    gapBindings.set(item.key, item);
    // Do not await a queued edit from inside the placement command. The local
    // writer serializes its single saved-head mutation; the shared writer uses CAS.
    const task = live ? Promise.resolve().then(() => liveGapBinding(item)) : run(async () => {
      if (!await acknowledged() || !currentGap(item, document)) return { ok: false };
      return localBinding(headNow(), ownerOf(item), null, item);
    });
    item.promise = task.catch(() => ({ ok: false })).then(result => {
      item.status = result.ok ? "ready" : "failed";
      if (result.ok || !stillPending(latest(), item)) gapBindings.delete(item.key);
      changed();
      return result;
    });
    changed();
    return item.promise;
  }
  const liveTrim = (basis, command, focus) => {
    const { payloadId, clipRowId } = command, refused = "Trim was not applied.";
    return onSavedFootage(basis, { payloadId, clipRowId }, "/authoring/research-trim", { command }, refused, async result => {
      const next = result.document;
      if (!result.ok || next?.projectId !== projectId || next.id !== document.id ||
          same(savedContent(document), savedContent(next))) return refuse(refused);
      commit({ document, label: "Trim footage", focus }, savedContent(next));
      const undoToken = undoEpoch;
      // The panel compares its new range with the old one on the saved revision it names.
      return { ok: true, undoToken, head: await live.shownHead() ?? headNow() };
    });
  };

  const presentationHistoryEntry = (card, direction) => {
    const entry = (live ? live.top(direction) : (direction === "undo" ? undo : direction === "redo" ? redo : []).at(-1))?.presentation;
    return ["set_authored", "set_narration_authored"].includes(entry?.kind) && ["rowId", "payloadId", "placementId", "kind"].every(key => entry.card[key] === card[key]);
  };

  // The chooser's availability and the removal confirmation belong to one
  // acknowledged saved head and one exact painted divider, not a later row.
  const currentTransitionReview = basis => {
    const state = read();
    return basis && !blocked() && state.writable && same(state.document, basis.document) &&
      state.revision === basis.revision && state.digest === basis.digest;
  };

  return {
    read,
    recordingRequired,
    recordingComposition(active) { recordingHold.composition(active); },
    continueRecording(id, version) { return recordingHold.accept(id, version); },
    cancelRecording() { group = null; return recordingHold.cancel(); },
    live: !!live,
    openPresence: live?.openPresence,
    request: live?.send,
    settledHead: live?.settledHead,
    refreshPresenterHead: () => settled().then(refreshPresenterHead).catch(() => null),
    presenterChoice(basis, command, label) {
      return run(async () => {
        group = null;
        refusal = "";
        if (!read().writable || !await acknowledged()) return refuse("Finish saving before choosing a reading.");
        const at = live ? await live.settledHead() : headNow();
        if (!at || at.revision !== basis.revision || at.digest !== basis.digest || at.document.id !== basis.documentId)
          return { ...refuse(presenterChanged), stale: true };
        let prior, next;
        try {
          // Yjs can return the same object keys in a different order. Keep the
          // stored document itself so Undo can restore its exact saved bytes.
          const saved = live ? await readPresenterHead() : at;
          if (!saved) return refuse("The saved script could not be read.");
          if (saved.revision !== at.revision || saved.digest !== at.digest)
            return { ...refuse(presenterChanged), stale: true };
          prior = saved.document;
          next = await apply(prior, command, { expectedRowEditRevision: prior.rowEditRevision ?? 0 });
        }
        catch (error) { return refuse(error.message || "The reading change was refused."); }
        if (!read().writable || !same(at.document, latest())) return { ...refuse(presenterChanged), stale: true };
        const result = await savePresenterDocument(at, next);
        if (!result.ok) return result;
        if (live) live.recordSaved(label, { replay: direction => replayPresenter(direction, prior, next,
          command.changes.some(change => change.kind === "cover_cut" || change.kind === "frame_reading")) });
        else {
          undo.push({ document: prior, label });
          redo.length = 0;
        }
        historyChanged();
        return { ...result, undoToken: undoEpoch };
      });
    },
    busy: () => queued > 0,
    /** #2046: only a signed-in session has anyone to lock out. */
    ...(live?.setScriptLock && { setScriptLock: on => live.setScriptLock(on) }),
    redrawSoon: beside => live?.redrawSoon(beside),
    presentationHistoryAvailable(card, direction) {
      return read().save === "saved" && read().writable && presentationHistoryEntry(card, direction);
    },
    presentationHistory(card, projection, direction, epoch) {
      return run(async () => {
        if (epoch !== undoEpoch || !presentationHistoryEntry(card, direction) ||
            !await acknowledged() || !live && !matchesPresentationProjection(headNow(), card, projection))
          return refuse("Presentation history changed. Reopen this footage.");
        if (live) return liveHistory(direction, 1);
        return direction === "undo" ? historyStep(undo, redo) : historyStep(redo, undo);
      });
    },
    // Synchronous admission closes the gap between checking the saved head and
    // enqueueing an edit. The opaque token is retained through uncertain delivery.
    beginRestore(basis, token) {
      const at = live ? read() : { revision, digest };
      const head = at.recoveryHead ?? at;
      if (recordingHold.read() || !token || basis?.projectId !== projectId || basis.documentId !== document.id ||
          basis.revision !== head.revision || basis.digest !== head.digest || live && !at.writable && !restoreLock ||
          queued || saving || dirty || pending || failure || sortingOwner || placementPending) return false;
      if (restoreLock) return restoreLock === token;
      if (live) restoring = at;
      restoreLock = token;
      group = null;
      changed();
      return true;
    },
    releaseRestore(token) {
      if (!restoreLock || restoreLock !== token) return false;
      restoreLock = null;
      restoreVerified = false;
      changed();
      return true;
    },
    completeRestore(token) {
      if (!restoreLock || restoreLock !== token) return false;
      restoreVerified = true;
      return true;
    },
    // The trial owns the saved writer for the entire Sorting page, including
    // its read-only acceptance preview. Acquire only an idle, durable basis.
    acquireSorting(basis) {
      if (recordingHold.read() || sortingOwner || restoreLock || queued || saving || dirty || pending || failure ||
          !live && (basis.revision !== revision || basis.digest !== digest) ||
          basis.document?.id !== document.id || basis.document?.projectId !== projectId) return null;
      const token = {};
      sortingOwner = token;
      group = null;
      const current = () => sortingOwner === token;
      changed();
      return {
        current,
        // #1979: a shared script goes on changing under the trial (sorting-trial.js).
        head: () => live.settledHead(),
        acknowledged: () => live.acknowledged(),
        commit(prior, next) {
          if (!current() || !live.commit(prior, next, { label: "Sort rows", focus: null })) return false;
          historyChanged();
          document = latest();
          return true;
        },
        /**
         * #2229: Accept with ranges chosen in Sorting. The host updates them and makes the moves
         * in one revision. `moved`: the script is no longer the trial's basis, so follow it first.
         */
        async acceptRanges(at, views, operations) {
          let moved = false;
          const [first, ...others] = views;
          const result = await (live ? liveRangeChoice : rangeChoice)("update", first, { views: others, build() {
            moved = digest !== at.digest;
            if (moved) throw new Error("The script changed. Try again.");
            return operations;
          } });
          if (!result.ok) return { ok: false, moved, message: result.message ?? rangeRefusal(result.failure) };
          recordRange("Sort rows", result.range, null);
          changed();
          return { ok: true, head: { projectId, ...headNow() } };
        },
        adopt(saved) {
          if (!current() || revision !== basis.revision || digest !== basis.digest) return false;
          undo.push({ document, label: "Sort rows", focus: null });
          historyChanged();
          redo.length = 0;
          document = saved.document;
          revision = saved.revision;
          digest = saved.digest;
          refusal = "";
          changed();
          return true;
        },
        release() {
          if (!current()) return;
          sortingOwner = null;
          changed();
        },
      };
    },
    async presentation(card, signal) {
      // Observe the existing queue without joining it: presentation refreshes
      // must not interrupt typing or announce their own saving state.
      await settled();
      if (signal?.aborted || !read().writable || read().save !== "saved") return null;
      const at = live ? await live.shownHead() : headNow();
      const projection = at && await projectPresentation(card, signal, at);
      return !signal?.aborted && read().writable && read().save === "saved" &&
        matchesPresentationProjection(live ? at : headNow(), card, projection) ? projection : null;
    },
    togglePresentation(card, projection, enabled, focus, options) {
      if (enabled && projection?.canAcquireCapture && !projection.canEnable)
        return acquirePresentation(card, projection, focus, options);
      return run(async () => {
        const prior = presentationOf(document, card);
        const result = await savePresentation(card, projection, { kind: "set_enabled", enabled });
        if (result.ok) rememberPresentation(card, projection, "set_enabled", prior,
          enabled ? "Enable YouTube presentation" : "Disable YouTube presentation", focus);
        return result;
      });
    },
    setAuthoredPresentation(card, projection, frames, groups, label, focus) {
      // The UI may change selection or discard a draft while waiting for the
      // queue. Freeze only the authored basis, not the large capture raster.
      const target = structuredClone(card);
      const basis = projection && structuredClone({ identity: projection.identity, saved: projection.saved,
        resolution: { status: projection.resolution?.status }, narrationClock: projection.narrationClock });
      const edit = structuredClone(projection?.narrationClock ? narrationAuthored(projection, frames, groups) : { kind: "set_authored", frames, groups });
      if (!edit) return Promise.resolve(refuse("The narration words changed. Reopen this footage."));
      return run(async () => {
        const prior = presentationOf(document, target);
        const result = await savePresentation(target, basis, edit);
        if (result.ok) {
          rememberPresentation(target, basis, edit.kind, prior, label || "Edit YouTube presentation", focus, result.history);
          return { ...result, undoToken: undoEpoch };
        }
        return result;
      });
    },
    /** A separately authorized comment write belongs in the same chronological history.
     * This does not grant script editing authority (comments can be changed beside a locked script). */
    reattachDiscussion(submit, replay) {
      if (!live || disposed) return Promise.resolve({changed:false});
      return run(async () => {
        if (disposed) return {changed:false};
        const result = await submit();
        const receipt = result.changed && result.receipt;
        if (receipt?.projectId === projectId && !recordedReattachments.has(receipt.clientMutationId)) {
          recordedReattachments.add(receipt.clientMutationId);
          live.recordSaved("Reattach discussion", { commentHistory: true, replay: direction => replay(receipt.clientMutationId, direction) });
          historyChanged();
        }
        return result;
      }, false, null, true);
    },
    async articlePresentation(card, signal) {
      await settled();
      if (signal?.aborted || !read().writable || read().save !== "saved") return null;
      const head = live ? await live.shownHead() : headNow();
      if (!head) return null;
      try {
        const result = await pageAnswer("article-presentation", { occurrenceId: card.payloadId,
          expectedRevision: head.revision, expectedDigest: head.digest, command: { kind: "article_presentation" } });
        const now = live ? await live.shownHead() : headNow();
        return result.ok && !signal?.aborted && read().writable && read().save === "saved" &&
          articleProjectionMatches(now, projectId, card, result.value) ? result.value : null;
      } catch { return null; }
    },
    setArticlePresentation(card, projection, frames, groups, label, focus) {
      const target = structuredClone(card);
      const identity = structuredClone(projection?.identity);
      const pin = structuredClone(projection?.saved?.capture);
      const presentation = articleEdit(projection, frames, groups);
      return run(async () => {
        if (!presentation || !await pageHead() || !articleProjectionMatches(headNow(), projectId, target,
          { kind: "article", identity, saved: { capture: pin }, capture: { pin } }))
          return refuse("The saved article changed. Reopen Page presentation.");
        const command = { kind: "article_presentation", presentation };
        const result = await pageWrite(target.payloadId, command, undefined, identity);
        if (!result.ok) return result;
        const entry = { focus, label: label || "Edit Page presentation", page: { occurrenceId: target.payloadId, command, ...result } };
        if (live) live.recordSaved(entry.label, { ...entry, replay: direction => replayPage(entry, direction) });
        else { undo.push(entry); redo.length = 0; }
        historyChanged(); changed();
        return { ...result, undoToken: undoEpoch };
      });
    },
    articleHistoryAvailable(card, direction) {
      const entry = (live ? live.top(direction) : (direction === "undo" ? undo : direction === "redo" ? redo : []).at(-1))?.page;
      return read().save === "saved" && read().writable && entry?.occurrenceId === card.payloadId &&
        entry.command.kind === "article_presentation";
    },
    articleHistory(card, projection, direction, epoch) {
      return run(async () => {
        const entry = (live ? live.top(direction) : (direction === "undo" ? undo : direction === "redo" ? redo : []).at(-1))?.page;
        if (epoch !== undoEpoch || entry?.occurrenceId !== card.payloadId ||
            entry.command.kind !== "article_presentation" || !await pageHead() ||
            !articleProjectionMatches(headNow(), projectId, card, projection))
          return refuse("Page presentation history changed. Reopen the editor.");
        if (live) return liveHistory(direction, 1);
        return direction === "undo" ? historyStep(undo, redo) : historyStep(redo, undo);
      });
    },
    pageCapture(occurrenceId, command, expectedPayload) {
      const route = ["job", "preview", "current"].includes(command.kind) ? command.kind : "acquire";
      return captureRequest(route, occurrenceId, command, expectedPayload);
    },
    pagePlace(occurrenceId, command, focus, expectedPayload) {
      return run(async () => {
        let result;
        // Someone else's words, saved while the host checks the picture, do not change this
        // placement. Choose it again on the newest script, and stop if the placement did change.
        for (let attempt = 1; ; attempt++) {
          result = await pageWrite(occurrenceId, command, expectedPayload);
          if (result.ok) break;
          const basis = digest;
          if (result.status !== 409 || attempt === savedAttempts || !await pageHead() || digest === basis ||
              pageMoved(occurrenceId, expectedPayload)) return result;
          const preview = await pageRequest("preview", occurrenceId, { kind: "preview", jobId: command.jobId }, undefined, expectedPayload);
          if (!preview.ok || preview.value.identity?.revisionId !== command.revisionId ||
              preview.value.identity?.rasterDigest !== command.rasterDigest) return result;
          command = { ...command, expectedPreviousSelectionId: preview.value.expectedPreviousSelectionId };
        }
        const entry = { focus, label: "Use page capture", page: { occurrenceId, command, ...result } };
        if (live) live.recordSaved(entry.label, { ...entry, replay: direction => replayPage(entry, direction) });
        else { undo.push(entry); redo.length = 0; }
        historyChanged(); changed();
        return result;
      });
    },
    /** A local script's Undo steps belong to the versions they were made on. */
    get canTakeUpTimed() { return !!live || !undo.length && !redo.length; },
    takeUpTimed(use) { return run(() => takeUpTimed(use)); },
    /** Keep writes nothing. Use is one revision and one Undo step for this use only. */
    rangeChoice(choice, view, focus) {
      return run(async () => {
        const result = live ? await liveRangeChoice(choice, view) : await rangeChoice(choice, view);
        if (!result.ok || choice !== "update") return result;
        recordRange("Use changed range", result.range, focus);
        return { ok: true, undoToken: undoEpoch };
      });
    },
    /** One protected prepare, one ordinary durable edit; never recapture a nearby cue. */
    restoreQuoteCue(intent, source, label, { undoFocus = null, redoFocus = null } = {}) {
      const captured = structuredClone(intent), reviewed = structuredClone(source);
      return run(async () => {
        group = null;
        if (!read().writable || !await (live ? takeSettledHead() : acknowledged()) || !read().writable)
          return refuse("Finish saving the script before restoring the quote.");
        const prior = document;
        if (!reviewed?.quoteReview || reviewed.id !== captured.source.id || !sameExtraSource(prior, reviewed))
          return refuse("The saved quote changed. Review it again.");
        const target = resolveQuoteCueRestore(prior, captured);
        if (!target.ok) return target;
        try {
          // The collaborative binding omits server-owned live bookkeeping. Use
          // the exact durable head, not a reconstructed browser document, for
          // the protected review/restore boundary. A moved head is a refusal.
          let basis = prior;
          if (live) {
            const headResponse = await send(`/authoring/projects/${projectId}/document`, "GET");
            const saved = headResponse.ok && await headResponse.json();
            const content = value => {
              const { rowEditRevision: _revision, ...rest } = savedContent(value);
              return rest;
            };
            if (!saved?.document || saved.revision !== revision || saved.digest !== digest ||
                latest() !== prior || !same(content(saved.document), content(prior))) throw scriptMoved;
            basis = saved.document;
          }
          const response = await send("/authoring/research-stash", "POST", {
            action: "place", timelineProjectId: projectId, document: basis, expectedDocumentRevision: basis.rowEditRevision ?? 0,
            itemId: reviewed.id, placement: target.placement, review: reviewed.quoteReview, seed: newId(),
          });
          const result = await response.json();
          if (live && latest() !== prior) throw scriptMoved;
          if (!read().writable || blocked()) return refuse("The script is no longer editable.");
          if (!response.ok || !result.ok || result.document?.rowEditRevision !== (basis.rowEditRevision ?? 0) + 1 ||
              !matchesQuoteRestore(basis, result.document, reviewed, target.placement))
            return refuse(result?.diagnostics?.[0]?.message || result?.error || "Quote restoration was refused. Review the saved quote again.");
          commit({ document: prior, label, focus: undoFocus, reverseFocus: redoFocus },
            live ? savedContent(result.document) : result.document);
          if (!await acknowledged()) return { ok: false, committed: true, focus: redoFocus, message: read().message };
          return { ok: true, document, focus: redoFocus, undoToken: undoEpoch };
        } catch (error) {
          if (error === scriptMoved) throw error;
          return refuse(error.message || "The quote restore could not be applied.");
        }
      });
    },
    /** #2239: exact original words, one queued batch and one history entry. */
    restoreCue(intent, views, label, { undoFocus = null, redoFocus = null } = {}) {
      return run(async () => {
        group = null;
        if (!read().writable) return refuse("The script is not editable.");
        let invalid;
        const build = script => {
          if (!read().writable) throw Error("The script is no longer editable.");
          const result = resolveExtraCueRestore(script, intent, newId);
          if (!result.ok) { invalid = result; throw Error(result.message); }
          if (views.length) {
            const view = views[0], use = savedRangeUse(script, view.occurrenceId);
            if (views.length !== 1 || view.occurrenceId?.toLowerCase() !== intent.source.id.toLowerCase() ||
                !use || use.pin.researchProjectId !== view.researchProjectId || use.pin.clipId !== view.clipId ||
                use.pin.clipVersion !== view.saved?.clipVersion)
              throw Error("The reviewed Research range does not belong to this saved visual.");
          }
          return result.batch;
        };
        if (views.length) {
          const [first, ...others] = views;
          const result = await (live ? liveRangeChoice : rangeChoice)("update", first, {
            views: others, build: script => build(script).operations,
          });
          if (!result.ok) {
            const message = result.message ?? rangeRefusal(result.failure);
            // Nothing was saved, and Sorting asks for the words instead.
            if (invalid?.chooseDestination || result.failure === "destination") return { ok: false, chooseDestination: true, message };
            return refuse(message);
          }
          recordRange(label, result.range, undoFocus, redoFocus);
          changed();
          return { ok: true, document, focus: redoFocus };
        }
        if (!await (live ? takeSettledHead() : acknowledged()) || !read().writable)
          return refuse("Finish saving the script before restoring the visual.");
        const prior = document;
        let batch;
        try { batch = build(prior); }
        catch (error) { return invalid ?? refuse(error.message); }
        try {
          // This is a stateless, authorized replay. No save happens if either
          // the insertion or the subsequent attachment is refused.
          const response = await send(`/authoring/projects/${projectId}/sorting-trial`, "POST", {
            expectedRevision: revision, expectedDigest: digest, operations: [batch], action: "accept", outcome: "all",
          });
          if (live && latest() !== prior) throw scriptMoved;
          if (response.status === 409 && live) throw scriptMoved;
          const result = await response.json();
          if (live && latest() !== prior) throw scriptMoved;
          if (!read().writable || blocked()) return refuse("The script is no longer editable.");
          if (result?.diagnostics?.[0]?.code === "RESTORE_CUTAWAY_CHANGED")
            return { ok: false, chooseDestination: true, message: result.diagnostics[0].message };
          if (!response.ok || !matchesExtraCueRestore(prior, batch, result))
            return refuse(result?.diagnostics?.[0]?.message || "The visual restore was refused or could not be verified.");
          commit({ document: prior, label, focus: undoFocus, reverseFocus: redoFocus },
            live ? savedContent(result.document) : result.document);
          changed();
          if (!await acknowledged()) return { ok: false, committed: true, focus: redoFocus, message: read().message };
          return { ok: true, document, focus: redoFocus, undoToken: undoEpoch };
        } catch (error) {
          if (error === scriptMoved) throw error;
          return refuse(error.message || "The visual restore could not be applied.");
        }
      });
    },
    /** #2229: Restore with Use current. The reviewed ranges and the placement are one saved revision and one Undo. */
    rangePlacement(views, intent, label, { undoFocus = null, redoFocus = null } = {}) {
      return run(async () => {
        if (!read().writable) return refuse("The script is not editable.");
        const [first, ...others] = views;
        const result = await (live ? liveRangeChoice : rangeChoice)("update", first, { views: others,
          build: script => [{ kind: "command", command: placementCommand(script, intent, !!live) }] });
        if (!result.ok) return refuse(result.message ?? rangeRefusal(result.failure));
        recordRange(label, result.range, undoFocus, redoFocus);
        changed();
        return { ok: true, document, focus: redoFocus };
      });
    },
    /** A clip on words that was never prepared is prepared when it is opened. */
    prepareFootage({ payloadId }) {
      // Opening the clip again is another try.
      if (gapBindings.get(payloadId)?.status === "failed") gapBindings.delete(payloadId);
      return read().writable ? prepareWords(latest(), payloadId) : undefined;
    },
    bindFootage(basis, owner, focus) {
      const automatic = gapBindings.get(owner.clipRowId ?? owner.payloadId);
      const pressed = () => run(async () => {
        group = null;
        if (live) return liveBinding(basis, owner);
        return localBinding(basis, owner, focus);
      });
      // A press joins a preparation under way. If that one fails, the press tries itself and says why.
      return automatic?.status === "pending" && currentGap(automatic, latest())
        ? automatic.promise.then(result => result.ok ? result : pressed()) : pressed();
    },
    trim(basis, command, focus, onRetryAcknowledged) {
      return run(async () => {
        group = null;
        if (live) return liveTrim(basis, command, focus);
        if (!await acknowledged() || basis.document !== document || basis.revision !== revision || basis.digest !== digest)
          return refuse("The saved script changed. Reopen this footage.");
        try {
          const response = await send("/authoring/research-trim", "POST", {
            timelineProjectId: projectId, expectedRevision: revision, expectedDigest: digest,
            expectedRowEditRevision: document.rowEditRevision ?? 0, command,
          });
          const result = await response.json();
          if (!response.ok || !result.ok || result.document?.projectId !== projectId ||
              result.document.id !== document.id || same(document, result.document)) return refuse("Trim was not applied.");
          commit({ document, label: "Trim footage", focus }, result.document);
          const undoToken = undoEpoch;
          if (await acknowledged()) return { ok: true, undoToken, head: headNow() };
          if (!disposed && typeof onRetryAcknowledged === "function" && failure === "failed" && pending?.document === result.document &&
              document === result.document && undoEpoch === undoToken) {
            pendingTrim = { mutation: pending, document, undoToken, notify: onRetryAcknowledged };
          }
          return { ok: false };
        } catch { return refuse("Trim was not applied."); }
      });
    },
    /** Typed text replaces `before` with `after` in one narration row. */
    edit(rowId, before, after, { typing = false, paint = false, caret, originalFocus, splitOffsets = [] } = {}) {
      // An unstorable live head has no saved basis for a preview. Refuse the
      // edit so the ordinary typing recovery keeps the whole draft to copy.
      const liveState = live?.state();
      if (liveState?.unstorable) return Promise.resolve({ ok: false, message: liveState.message });
      if (recordingRequired(rowId)) {
        const row = latest().activeDraft.blocks.find(row => row.id === rowId);
        if (!recordingHold.read() && !(row?.type === "narration" && row.state === "active" && !row.plainDirection && row.text === before ||
          row?.type === "visual_only" && row.clearedNarration && before === ""))
          return Promise.resolve({ ok: false, message: "This text changed before the edit was saved." });
        const edit = textEditAt(before, after, caret);
        if (!recordingHold.read() && !splitOffsets.length && edit && live?.sameSpoken) {
          const trial = live.applyRow(latest(), { kind: "edit_narration_text", rowId, ...edit, editId: newId() });
          const proposed = trial.ok && trial.document.activeDraft.blocks.find(row => row.id === rowId);
          if (row?.type === "narration" && proposed?.type === "narration" && live.sameSpoken(row, proposed))
            return Promise.resolve(liveEdit(rowId, before, after, typing, now(), paint, caret));
        }
        return Promise.resolve(recordingHold.edit({ rowId, before, after, caret: caret ?? after.length, splitOffsets, splice: edit },
          originalFocus ?? { rowId, offset: edit?.startOffset ?? 0 }));
      }
      const at = now();
      if (live) return Promise.resolve(liveEdit(rowId, before, after, typing, at, paint, caret));
      const result = run(async () => {
        refusal = "";
        const block = blockOf(rowId);
        const edit = textEdit(before, after);
        // The model can also restore a cleared narration identity, but never a
        // genuine visual-only row. The host still owns timing/audio eligibility.
        const typable = block?.type === "narration" && block.state === "active" && block.plainDirection !== true;
        const cleared = block?.type === "visual_only" && !!block.clearedNarration;
        if (blocked() || !(typable || cleared) || (cleared ? "" : block.text) !== before || !edit) {
          return { ok: false, message: blocked() ? blockedMessage() : "This text changed before the edit was saved." };
        }
        const command = { kind: "edit_narration_text", rowId, ...edit, editId: newId() };
        let next;
        try {
          next = await apply(document, command);
        } catch (error) {
          group = null;
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        const { kind, merge, label } = typingStep({ rowId, text: before, edit, typing, cleared,
          narration: next.activeDraft.blocks.find(item => item.id === rowId)?.type === "narration", at });
        if (typing && !cleared && next.activeDraft.blocks.find(item => item.id === rowId)?.type === "narration")
          rememberTyping(document, next, rowId);
        if (merge) { historyChanged(); document = next; dirty = true; void save(); }
        else commit({ document, label, focus: { rowId, offset: edit.startOffset } }, next);
        const row = blockOf(rowId);
        group = kind && !cleared && row.type === "narration" ? { kind, rowId, start: edit.startOffset, end: edit.startOffset + edit.insertedText.length, at } : null;
        return { ok: true, row, caret: Math.min(edit.startOffset + edit.insertedText.length, row.text?.length ?? 0) };
      }, true);
      const record = { after, result, generation: nonTypingGeneration };
      queuedEdits.set(rowId, record);
      const clear = () => { if (queuedEdits.get(rowId) === record) queuedEdits.delete(rowId); };
      void result.then(clear, clear);
      return result;
    },
    /**
     * Freeze authoritative selection identity now. For optimistic text, wait
     * only for the already queued matching narration edit, not arbitrary future
     * changes. Never form an actionable menu from uncommitted token identities.
     */
    captureSelection(target) { return captureQueuedTarget(target, captureSelection); },
    cardTypeBasis,
    stillCreditBasis,
    resetCardTypeTyping() { typingTransitions = new WeakMap(); },
    captureReselect, previewReselect, cancelReselect,
    captureQuoteTarget(target) {
      if (target?.kind === "gap") {
        return Promise.resolve(!blocked() && !restoreLock && !sortingOwner ? captureQuoteTarget(document, target) : null);
      }
      return captureQueuedTarget(target, captureQuoteTarget);
    },
    /**
     * Tab (`split` at a caret offset), Backspace at a row's start (`join`), or a
     * paste of several blocks (`paste`). Resolves where the caret goes next.
     */
    structural(rowId, chosen) {
      if (chosen.kind === "paste" && recordingRequired(rowId)) {
        const row = latest().activeDraft.blocks.find(row => row.id === rowId);
        const held = recordingHold.read();
        const before = held?.draft.rowId === rowId ? held.draft.after : row?.text;
        if (typeof before !== "string") return Promise.resolve({ ok: false });
        const inserted = chosen.blocks.join("\n\n");
        const after = before.slice(0, chosen.startOffset) + inserted + before.slice(chosen.endOffset);
        return Promise.resolve(recordingHold.edit({ rowId, before, after, caret: chosen.startOffset + inserted.length,
          splice: { startOffset: chosen.startOffset, endOffset: chosen.endOffset, insertedText: inserted },
          splitOffsets: [...inserted.matchAll(/\n\n/gu)].map(match => chosen.startOffset + match.index) },
          { rowId, offset: chosen.startOffset }));
      }
      // The caret was chosen in the row as it reads now; follow those words.
      const words = live?.follow(rowId);
      return run(async () => {
        group = null;
        refusal = "";
        const intent = words ? words(chosen) : chosen;
        if (!intent) return refuse("This row changed before the edit was saved.");
        const before = document, row = blockOf(rowId), top = live ? live.top("undo") : undo.at(-1);
        if (blocked()) return { ok: false, message: blockedMessage() };
        if (row?.type !== "narration" || row.state !== "active" || row.plainDirection === true) return { ok: false, message: "This row changed before the edit was saved." };
        // r36 decision 124: Backspace straight after a Tab split puts the row back exactly.
        if (live && intent.kind === "join" && top?.split?.rowId === rowId && live.unchangedSinceLast()) {
          const undone = await liveHistory("undo", 1);
          return undone.ok ? { ok: true, focus: top.focus } : undone;
        }
        if (intent.kind === "join" && top?.split?.rowId === rowId && top.split.after === document) {
          undo.pop();
          historyChanged();
          document = top.document;
          dirty = true;
          void save();
          changed();
          return { ok: true, focus: top.focus };
        }
        let next, label, focus, split;
        try {
          if (intent.kind === "split") {
            const index = row.tokens.findIndex(token => token.endOffset > intent.offset);
            const newRowId = newId();
            if (index > 0) {
              next = await apply(document, { kind: "split_row", rowId, newRowId, at: { beforeTokenId: row.tokens[index].id } });
              label = "Split into new row";
              split = { rowId: newRowId };
              focus = { rowId: newRowId, offset: 0 };
            } else {
              // No words on one side: that is Add row, as in r36 and the classic editor.
              const after = index < 0;
              next = await apply(document, { kind: "create_row", row: blankRow(newRowId, newId),
                destination: gapBeside(document.activeDraft.blocks, rowId, after) });
              label = "Add row";
              focus = after ? { rowId: newRowId, offset: 0 } : { rowId, offset: 0 };
            }
          } else if (intent.kind === "join") {
            const blocks = document.activeDraft.blocks, above = blocks[blocks.findIndex(block => block.id === rowId) - 1];
            next = await apply(document, { kind: "join_rows", rowId, direction: "previous", words: null });
            const joined = next.activeDraft.blocks.find(block => block.id === above?.id);
            label = "Join to previous row";
            focus = { rowId: joined?.id, offset: Math.max(0, (joined?.text.length ?? 0) - row.text.length) };
          } else {
            // Classic applyPlainPaste: one edit, then split at each blank line with the model's own tokens.
            const { startOffset, endOffset, blocks } = intent, inserted = blocks.join("\n\n");
            next = await apply(document, { kind: "edit_narration_text", rowId, startOffset, endOffset, insertedText: inserted, editId: newId() });
            let current = rowId, cut = startOffset, caret = startOffset + inserted.length, rows = 1;
            for (const block of blocks.slice(0, -1)) {
              cut += block.length;
              const source = next.activeDraft.blocks.find(item => item.id === current);
              const token = source?.tokens.find(item => item.startOffset >= cut + 2);
              if (!token || !source.tokens.some(item => item.endOffset <= cut)) { cut += 2; continue; }
              const newRowId = newId();
              next = await apply(next, { kind: "split_row", rowId: current, newRowId, at: { beforeTokenId: token.id } });
              const created = next.activeDraft.blocks.find(item => item.id === newRowId);
              const removed = source.text.length - created.text.length;
              cut -= removed - 2;
              caret -= removed;
              current = newRowId;
              rows += 1;
            }
            label = rows > 1 ? "Paste as " + rows + " rows" : "Edit narration";
            focus = { rowId: current, offset: caret };
          }
        } catch (error) {
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        commit({ document: before, label, focus: intent.kind === "join" ? { rowId, offset: 0 } : { rowId, offset: intent.offset ?? intent.startOffset },
          ...(split ? { split: { ...split, after: next } } : {}) }, next);
        changed();
        return { ok: true, focus };
      }).finally(() => words?.close());
    },
    /** Selection-driven split/join/Stash is one canonical row command and Undo step. */
    selectedRowTransform(intent) {
      const captured = structuredClone(intent);
      return run(async () => {
        group = null;
        refusal = "";
        if (blocked() || !await acknowledged() || !read().writable)
          return refuse("Finish saving the script before moving selected words.");
        if (live && latest() !== document) throw scriptMoved;
        const before = document;
        const plan = captured?.kind === "stash" ? resolveStashSelection(before, captured, newId) : resolveRowTransform(before, captured, newId);
        if (!plan) return refuse("These selected words or their destination changed. Choose them again.");
        const { command, label, undoFocus, focus } = plan;
        let next;
        try {
          // Same host command path as Tab / Backspace; model owns visual,
          // comment and recorded-word preservation and all timing refusals.
          next = await apply(before, command);
        } catch (error) { return refuse(error.message || "The selected words could not be moved."); }
        if (blocked() || !read().writable || next.id !== before.id || same(next, before))
          return refuse("The script changed or the row edit made no change.");
        commit({ document: before, label, focus: undoFocus, reverseFocus: focus }, next);
        changed();
        if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
        return { ok: true, focus, label, undoToken: undoEpoch };
      });
    },
    // Private staged transforms are never saved until the captured Stash
    // command is admitted through the same serialized edit/history queue.
    async stageStash(current, command, splitProof, expectedSequenceVersion) {
      if (!read().writable || current.projectId !== projectId) return { ok: false };
      const response = await send("/authoring/command", "POST", { document: current, command,
        ...(splitProof ? { splitProof } : {}),
        ...(expectedSequenceVersion === undefined ? {} : { expectedSequenceVersion }),
        ...(["move_wordless_visual", "add_visual_to_wordless_row", "set_wall_of_text_copy", "reorder_visual_only",
          "set_visual_only_hold", "add_row_transition", "edit_row_transition", "remove_row_transition",
          "move_music_cue_endpoint", "create_row_audio_span", "edit_saved_row_audio", "set_visual_only_audio_match",
          "edit_presenter_choices", "get_music_cue_settings", "set_music_cue_source_trim", "set_music_cue_fade_out"].includes(command.kind)
          ? { expectedRowEditRevision: current.rowEditRevision ?? 0 } : {}) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw Error(result.diagnostics?.[0]?.message || "Saved row edit was refused.");
      return result;
    },
    async stashProjection(current) {
      if (!read().writable || current.projectId !== projectId) throw Error("The script is not editable.");
      const response = await send("/authoring/projection", "POST", { document: current });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.projection?.rows)) throw Error("Saved row projection unavailable.");
      return result.projection;
    },
    stashCommand(resolve, label, focus, basis, research = false, after = focus) {
      const snapshot = documentStashSnapshot(basis);
      let commitAttempted = false;
      return run(async () => {
        group = null;
        if (!read().writable || !basis || document.id !== basis.id ||
            document.projectId !== basis.projectId || documentStashSnapshot(document) !== snapshot)
          return { ...refuse("The saved Stash changed. Choose the item again."), committed: false };
        try {
          const prior = document;
          const command = resolve(prior);
          const next = research ? await applyDocument("/authoring/research-insert", {
            timelineProjectId: projectId, document: prior, expectedDocumentRevision: prior.rowEditRevision ?? 0,
            ...command,
          }) : await apply(prior, command);
          if (!read().writable) return { ...refuse("The script is no longer editable."), committed: false };
          if (live && latest() !== prior) throw scriptMoved;
          if (document !== prior || next.id !== prior.id || same(next, prior))
            return { ...refuse("The Stash edit did not change the current saved item."), committed: false };
          commitAttempted = true;
          commit({ document: prior, label, focus, reverseFocus: after }, next);
          changed();
          if (!await acknowledged()) return { ok: false, committed: true, focus: after, message: read().message };
          return { ok: true, focus: after, undoToken: undoEpoch };
        } catch (error) {
          if (error === scriptMoved) throw error;
          // The staged transform is pure until commit. An exception at or
          // after commit must not be reported as a proven uncommitted refusal.
          const result = refuse(error.message || "The Stash edit could not be applied.");
          return commitAttempted ? result : { ...result, committed: false };
        }
      }).then(result => !commitAttempted && result?.ok === false && result.committed === undefined
        ? { ...result, committed: false } : result);
    },
    async stashCatalog(researchProjectId, clipId) {
      const valid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
      if (!(read().writable || sortingOwner && !blocked() && !restoreLock && (!live || live.state().writable)) || !valid(projectId) || researchProjectId !== undefined && !valid(researchProjectId) ||
          clipId !== undefined && (!researchProjectId || !valid(clipId))) throw Error("Choose a current Research project.");
      const path = "/authoring/research/" + projectId + "/projects" +
        (researchProjectId ? "/" + researchProjectId + "/clips" + (clipId ? "/" + clipId : "") : "");
      const response = await request(path, { method: "GET", credentials: "same-origin", cache: "no-store",
        redirect: "error", headers, signal: answerDeadline(12_000) });
      if (!response.ok) throw Error("Research footage is unavailable or no longer authorized.");
      const result = await response.json();
      if (!researchProjectId) {
        if (!Array.isArray(result.projects) || !result.projects.every(project => valid(project?.id)) ||
            new Set(result.projects.map(project => project.id)).size !== result.projects.length)
          throw Error("Research projects are unavailable.");
        return result.projects.map(project => ({ id: project.id, title: project.title || project.name || "Research project" }));
      }
      if (clipId) return result.clip;
      const cards = footageCatalogCards(researchProjectId, result.clips);
      if (!cards) throw Error("Research clips are unavailable.");
      return cards;
    },
    async stashStillCatalog(researchProjectId, offset = 0) {
      if (!read().writable || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(researchProjectId) ||
          !Number.isSafeInteger(offset) || offset < 0) throw Error("Choose a current Research project.");
      const response = await request("/authoring/research/" + projectId + "/projects/" + researchProjectId + "/stills?offset=" + offset,
        { method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error", headers, signal: answerDeadline(12_000) });
      if (!response.ok) throw Error("Research stills are unavailable.");
      return normalizeResearchStillPage(await response.json());
    },
    async stashClip(pin) {
      if (!Number.isSafeInteger(pin?.clipVersion) || pin.clipVersion < 1) return null;
      const clip = await this.stashCatalog(pin.researchProjectId, pin.clipId);
      return clip?.id === pin.clipId && clip.projectId === pin.researchProjectId && clip.version === pin.clipVersion ? clip : null;
    },
    async standaloneSoundEvidence(row, signal) {
      // "Saved" can precede the shared head being shown. Never use evidence
      // from an earlier revision, even when only another row's words changed.
      let previousRevision = -1;
      for (let attempt = 0; attempt < (live ? 2 : 1); attempt++) {
        if (signal?.aborted) return null;
        await settleAudioHead();
        const at = read();
        const sameOwner = now => !signal?.aborted && now.writable &&
          same(soundOwner(now.document, row.id, row.payload.payloadId), row);
        const current = () => {
          const now = read();
          return sameOwner(now) && now.settled && now.revision === at.revision && now.digest === at.digest;
        };
        if (!current() || !savedDigest.test(at.digest) || at.revision <= previousRevision) return null;
        const response = await send("/authoring/research-media", "POST", {
          timelineProjectId: projectId, expectedRevision: at.revision, expectedDigest: at.digest,
          expectedRowEditRevision: at.document.rowEditRevision ?? 0, clipRowId: row.id, action: "sound",
        }, signal, 125_000);
        const receipt = await response.json().catch(() => null);
        if (response.ok) {
          if (receipt?.revision !== at.revision || receipt.digest !== at.digest ||
              !["audible", "silent"].includes(receipt.audio)) return null;
          if (current()) return { audio: receipt.audio, revision: at.revision, digest: at.digest };
        } else if (response.status !== 409 || receipt?.error !== "research_media_stale") return null;
        // A peer edit can invalidate a protected read while its worker runs.
        // Permit one new read only after observing a newer saved head and the
        // identical clip owner. Refusals, changed owners and cancellations stay closed.
        if (!live || attempt > 0 || !sameOwner(read()) || !await refreshPresenterHead()) return null;
        previousRevision = at.revision;
      }
      return null;
    },
    async stashSourcePreview(state, rowId, signal) {
      const current = () => {
        const head = read();
        return head.settled && head.revision === state.revision && head.digest === state.digest && !!head.digest;
      };
      const stale = () => Object.assign(new Error("The saved script changed."), { body: { error: "research_media_stale" } });
      if (!current()) throw stale();
      const response = await send("/authoring/research-media", "POST", {
        timelineProjectId: projectId, expectedRevision: state.revision, expectedDigest: state.digest,
        expectedRowEditRevision: state.document.rowEditRevision ?? 0, stashClipRowId: rowId, action: "saved",
      }, signal, 125_000);
      if (!response.ok) throw Object.assign(new Error("Source preview unavailable."), {
        status: response.status, body: await response.json().catch(() => null),
      });
      const blob = await response.blob();
      if (!current()) throw stale();
      return blob;
    },
    async stashTrimBinding(state, row) {
      const response = await send("/authoring/research-media", "POST", {
        timelineProjectId: projectId, expectedRevision: state.revision, expectedDigest: state.digest,
        expectedRowEditRevision: state.document.rowEditRevision ?? 0, stashClipRowId: row.id, action: "describe",
      }, undefined, 125_000);
      if (!response.ok) return null;
      const receipt = await response.json(), binding = receipt.binding;
      return receipt.revision === state.revision && receipt.digest === state.digest &&
        binding?.clipId === row.researchClip.clipId && binding.clipVersion === row.researchClip.clipVersion &&
        Number.isSafeInteger(binding.loggedStartFrame) && binding.loggedStartFrame >= 0 &&
        Number.isSafeInteger(binding.loggedEndFrame) && binding.loggedEndFrame > binding.loggedStartFrame ? binding : null;
    },
    /**
     * One whole-row action from a menu (DF-57's Stash): the model's own command,
     * saved as one Undo step named `label`. Undo returns focus to `focus`.
     */
    action(command, label, focus, reverseFocus, rowIntent) {
      // Capture the caller's command before any earlier queued operation yields.
      // Delete, group Stash and Add audio carry the exact captured Draft intent.
      const guarded = guardedRowAction(command) || rowIntent !== undefined;
      const rowAudio = command.kind === "create_row_audio_span";
      if (guarded) {
        command = structuredClone(command);
        rowIntent = structuredClone(rowIntent);
      }
      if (recording && command.kind === "delete_rows" && command.rowIds.some(recordingRequired)) {
        if (!matchesRowAction(latest(), rowIntent, command)) return Promise.resolve(refuse(staleRangeMessage));
        const rowId = command.rowIds[0];
        const before = latest().activeDraft.blocks.filter(row => command.rowIds.includes(row.id)).map(row => row.text ?? "").join("\n");
        return Promise.resolve(recordingHold.edit({ rowId, before, after: "", command, label, focus: reverseFocus }, focus));
      }
      return run(async () => {
        group = null;
        refusal = "";
        if (blocked()) return { ok: false, message: blockedMessage() };
        const at = rowAudio && (live ? await live.settledHead() : await acknowledged() && headNow());
        if (rowAudio && (!at || !read().writable))
          return refuse("Finish saving the script before placing audio.");
        if (at) document = at.document;
        if (guarded && (!matchesRowAction(document, rowIntent, command) || rowAudio && !same(latest(), document))) {
          refusal = rowAudio ? rowAudioChanged : staleRangeMessage;
          changed();
          return { ok: false, message: refusal };
        }
        const prior = document;
        let next;
        try {
          next = rowAudio
            ? await apply(prior, command, { expectedRowEditRevision: prior.rowEditRevision ?? 0 }, 135_000)
            : await apply(prior, command);
        } catch (error) {
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        if (rowAudio) {
          if (!read().writable || !same(latest(), prior))
            return refuse(rowAudioChanged);
          const source = { kind: "file", role: "music", ...command.selection };
          const cue = cueAt(next, command.cueId);
          if (cue?.timing || !matchesAudioPlacement(prior, next, source, command.cueId, { rowId: command.rowId }))
            return refuse("The prepared audio did not match the requested row.");
          const result = await saveRowAudio(at, next);
          if (!result.ok) return result;
          const row = prior.activeDraft.blocks.find(item => item.id === command.rowId);
          if (live) live.recordSaved(label, { focus, reverseFocus, replay: direction => replayRowAudio(direction, row, cue) });
          else {
            undo.push({ document: prior, label, focus, reverseFocus });
            redo.length = 0;
          }
          historyChanged();
          changed();
          return { ...result, undoToken: undoEpoch };
        }
        commit({ document, label, focus, reverseFocus }, next);
        changed();
        return { ok: true, undoToken: undoEpoch };
      });
    },
    /** #1853: one captured divider gesture, resolved inside the writer queue.
     * The transition command uses the row revision, never the storage revision. */
    async transitionContext(capture, current = () => true) {
      // In a shared script the host saves typing after a pause; wait for that head, as audio does.
      await settleAudioHead();
      const state = read();
      if (!current() || !state.writable || !state.settled) return null;
      const bound = capture && resolveGap(state.document, capture);
      if (capture && !bound) return null;
      const divider = bound && { transitionId: bound.saved?.id ?? newId(), fromRowId: bound.from.id, toRowId: bound.to.id };
      const basis = { document: structuredClone(state.document), revision: state.revision, digest: state.digest,
        capture: capture && structuredClone(capture), divider };
      try {
        const response = await send("/authoring/projection", "POST", { document: basis.document,
          includeTransitionMenu: true, ...(divider ? { transitionDivider: divider } : {}) });
        const projection = await response.json();
        if (!response.ok || !current() || !currentTransitionReview(basis) || !Array.isArray(projection.transitionMenu?.inMenu) ||
            !Array.isArray(projection.transitionMenu?.outsideMenu)) return null;
        const review = { projection: structuredClone(projection), document: structuredClone(basis.document) };
        transitionReviews.set(review, { ...basis, projection });
        return review;
      } catch { return null; }
    },
    gapAction(capture, kind, { current = () => true, review, menuId, settings } = {}) {
      const snapshot = capture && structuredClone(capture);
      const basis = review && transitionReviews.get(review);
      const requestedSettings = settings && structuredClone(settings);
      if (gapPending || !read().writable || !current() || !snapshot ||
          !["create_row", "add_row_transition", "edit_row_transition", "remove_row_transition"].includes(kind) ||
          (review || kind === "edit_row_transition") && (!basis || !same(basis.capture, snapshot)))
        return Promise.resolve(refuse("Choose a current writable script divider."));
      gapPending = true;
      const result = run(async () => {
        group = null;
        refusal = "";
        if (blocked() || !current()) return refuse("The script divider is no longer current.");
        if (!await acknowledged() || !live && (!Number.isSafeInteger(revision) || revision < 0 ||
            typeof digest !== "string" || !savedDigest.test(digest)))
          return refuse("Finish saving the script before editing this divider.");
        const bound = resolveGap(document, snapshot);
        if (blocked() || !current() || !bound || document.projectId !== projectId)
          return refuse("The script divider changed. Choose it again.");
        if (basis && !currentTransitionReview(basis)) return refuse("The saved transition changed. Open the divider again.");
        const prior = document, basisRevision = revision, insert = kind === "create_row", adding = kind === "add_row_transition";
        const editing = kind === "edit_row_transition";
        const choice = adding && basis ? transitionChoice(basis.projection,
          basis.projection.transitionMenu.inMenu.find(entry => entry.id === menuId)) : null;
        if (adding && basis && !choice) return refuse("The chosen transition is not available at this divider.");
        if (editing && ![...basis.projection.transitionMenu.inMenu, ...basis.projection.transitionMenu.outsideMenu]
          .find(entry => effectForMenuId(entry.id) === bound.saved?.effect)?.recoveries?.some(candidate => same(candidate, requestedSettings)))
          return refuse("The requested settings are not available at this divider.");
        const command = insert ? { kind, row: blankRow(newId(), newId), destination: bound.gap }
          : gapTransitionCommand(prior, snapshot, kind, newId, adding && basis ? {
            transitionId: basis.divider.transitionId, ...(choice.legacy ? {} : { choice }),
          } : editing ? { settings: requestedSettings } : undefined);
        if (!command) return refuse("The transition is no longer available at this divider.");
        let next;
        try {
          next = await apply(prior, command, insert ? {} : { expectedRowEditRevision: prior.rowEditRevision ?? 0 });
          if (blocked() || !current() || document !== prior || !matchesGapReceipt(prior, next, command))
            return refuse("The prepared edit did not match the current script divider.");
        } catch (error) {
          return refuse(error.message || "The divider edit was refused.");
        }
        const label = insert ? "Add row" : adding ? "Add transition" : editing ? "Edit transition" : "Remove transition";
        const undoFocus = gapFocus(snapshot, insert ? "add-row" : adding ? "add-transition" : editing ? "edit-transition" : "remove-transition");
        const focus = insert ? { rowId: command.row.id, offset: 0 }
          : gapFocus(snapshot, editing ? "edit-transition" : adding ? "remove-transition" : "add-transition");
        refusal = "";
        commit({ document: prior, label, focus: undoFocus, reverseFocus: focus }, next);
        // The PUT now belongs to this writer, even if its view is replaced.
        if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
        if (!live && (revision !== basisRevision + 1 || typeof digest !== "string" || !savedDigest.test(digest)))
          return { ...refuse("The divider save could not be confirmed. Reload the saved script.", true), committed: true, focus };
        return { ok: true, document, focus, undoToken: undoEpoch };
      });
      return result.finally(() => { gapPending = false; changed(); });
    },
    /**
     * DF-57: return or copy saved material through the durable Extras endpoint.
     * Resolve the chooser's intent only inside this same queue; never PUT a
     * preview or retry an uncertain POST with a different ID.
     */
    placement(intent, label, { undoFocus = null, redoFocus = null } = {}) {
      if (placementPending || !read().writable) return Promise.resolve({ ok: false, message: blocked() ?
        blockedMessage() : placementPending ? "A Stash action is already saving." : "The script is not editable." });
      placementPending = true;
      const result = run(async () => {
        group = null;
        refusal = "";
        const refuse = message => {
          refusal = message;
          return { ok: false, message };
        };
        if (!read().writable) return refuse("The script is not editable.");
        if (live) return livePlacement(intent, label, undoFocus, redoFocus);
        // Do not await settled(): it waits on this very queued task.
        while (saving) await saving;
        if (blocked()) return { ok: false, message: blockedMessage() };
        if (failure || dirty || pending || !Number.isSafeInteger(revision) || revision < 0 || typeof digest !== "string" || !savedDigest.test(digest)) {
          return refuse("Finish saving the script before using Stash.");
        }
        const prior = document, basisRevision = revision, basisDigest = digest;
        let operation;
        try {
          operation = placementCommand(prior, intent, false, { revision: basisRevision, digest: basisDigest });
        } catch (error) {
          return refuse(error.message || "Choose the Stash material again.");
        }
        const body = { expectedRevision: basisRevision, clientMutationId: newId(), operation };
        const path = `/authoring/projects/${projectId}/document`;
        const uncertain = () => {
          failure = "uncertain";
          return { ok: false, message: uncertainPlacement };
        };
        try {
          const trimming = operation.kind === "trim_stash_clip";
          const matchesReceipt = receipt => receipt?.projectId === projectId && receipt.clientMutationId === body.clientMutationId &&
            receipt.revision === basisRevision + 1 && typeof receipt.digest === "string" && savedDigest.test(receipt.digest);
          let response, receipt;
          for (let delivery = 0; delivery < (trimming ? 2 : 1); delivery++) {
            response = await send(path + "/extras-operations", "POST", body, undefined, operation.binding ? 125_000 : 12_000)
              .catch(() => null);
            if (!response || response.status >= 500 || response.status === 408) continue;
            if (!response.ok) break;
            receipt = await response.json().catch(() => null);
            if (matchesReceipt(receipt)) break;
          }
          if (!response) return uncertain();
          if (response.status === 409) {
            failure = "conflict";
            return refuse(trimming ? "The saved clip or script changed. Reload the saved script before trimming again." : conflictSave);
          }
          if ([400, 401, 403, 404, 422].includes(response.status) && !response.ok) {
            const error = await response.json().catch(() => null);
            return refuse(error?.diagnostics?.[0]?.message || error?.message || (error?.operationCode ? "The saved Stash action was refused (" + error.operationCode + "). Choose again." : "The saved Stash action was refused. Choose again."));
          }
          if (!response.ok) return uncertain();
          if (!matchesReceipt(receipt)) return uncertain();
          const readback = await send(path, "GET");
          if (!readback.ok) return uncertain();
          const saved = await readback.json();
          if (document !== prior || revision !== basisRevision || digest !== basisDigest ||
              saving || dirty || pending || saved?.projectId !== projectId || saved.document?.projectId !== projectId ||
              saved.document.id !== prior.id || saved.document.schemaVersion !== "script-document/v2" ||
              !Array.isArray(saved.document.activeDraft?.blocks) || !Array.isArray(saved.document.activeDraft?.supportingItems) ||
              saved.revision !== receipt.revision || saved.digest !== receipt.digest ||
              trimming && !savedStashTrim(saved.document, operation)) {
            return uncertain();
          }
          undo.push({ document: prior, label, focus: undoFocus, reverseFocus: redoFocus });
          redo.length = 0;
          document = saved.document;
          revision = saved.revision;
          digest = saved.digest;
          // Saved, but the person should read what the copy left out. The next action clears it.
          refusal = savedNotice(receipt);
          return { ok: true, document, focus: redoFocus };
        } catch {
          return uncertain();
        }
      });
      changed();
      return result.finally(() => {
        placementPending = false;
        changed();
      });
    },
    /** Occurrence-owned audio edit, one ordinary revisioned save and Undo. */
    setAudioLevel(cue, level, current = () => true) {
      const snapshot = structuredClone(cue);
      return run(async () => {
        group = null;
        refusal = "";
        if (!current() || !read().writable || !await acknowledged())
          return refuse("Finish saving the script before editing audio.");
        const prior = document;
        const command = audioLevelIntent(prior, snapshot, level);
        if (!current() || !command) return refuse("The audio cue changed or already has that level.");
        let next;
        try {
          next = await apply(prior, command, { expectedRowEditRevision: command.expectedRevision });
        } catch (error) { return refuse(error.message || "The audio edit was refused."); }
        if (!current() || document !== prior || !matchesAudioLevelEdit(prior, next, command))
          return refuse("The audio edit could not be confirmed.");
        commit({ document: prior, label: "Change audio level", focus: null, reverseFocus: null }, next);
        if (!await acknowledged()) return { ok: false, committed: true, message: read().message };
        return { ok: true, undoToken: undoEpoch };
      });
    },
    /** Remove one saved sound; one save, one Undo. */
    removeAudio(cue, current = () => true) {
      const snapshot = structuredClone(cue);
      return run(async () => {
        group = null;
        refusal = "";
        if (!current() || !read().writable || !await acknowledged()) return refuse("Finish saving the script before removing audio.");
        const prior = document, command = audioRemoveIntent(prior, snapshot);
        if (!current() || !command) return refuse("The audio cue changed. Open it again.");
        let next;
        try {
          // The Music command names no revision; the whole result is checked below either way.
          next = await apply(prior, command, command.expectedRevision === undefined ? {} : { expectedRowEditRevision: command.expectedRevision });
        } catch (error) { return refuse(error.message || "The audio cue could not be removed."); }
        if (!current() || document !== prior || !matchesAudioRemoval(prior, next, snapshot.id))
          return refuse("Removing the audio cue could not be confirmed.");
        commit({ document: prior, label: "Remove audio cue", focus: null, reverseFocus: null }, next);
        if (!await acknowledged()) return { ok: false, committed: true, message: read().message };
        return { ok: true, undoToken: undoEpoch };
      });
    },
    /** Each 1/480 s of the verified source as its lowest and highest level, for the waveform. */
    async readAudioWaveform(cue, signal, current = () => true) {
      return audioCommand(cue, "get_row_audio_waveform", signal, current, 250_000, async response => {
        if (response.headers.get("Content-Type") !== "application/octet-stream") return null;
        const peaks = new Int8Array(await response.arrayBuffer());
        return peaks.length && peaks.length % 2 === 0 ? peaks : null;
      });
    },
    /** Read only the host-verified source and delivered cue geometry for this saved occurrence. */
    async readAudioGeometry(cue, current = () => true) {
      return audioCommand(cue, "get_row_audio_settings", undefined, current, 135_000, async response => {
        const result = await response.json();
        return result?.ok ? result.settings ?? null : null;
      });
    },
    async previewAudioRange(cue, signal, current = () => true, scope = "range") {
      if (!["range", "source"].includes(scope)) return null;
      return audioCommand(cue, scope === "source" ? "preview_row_audio_source" : "preview_row_audio_range", signal, current, 250_000, async response => {
        if (response.headers.get("Content-Type") !== "audio/wav") return null;
        const blob = await response.blob();
        return blob.size > 44 ? blob : null;
      });
    },
    /** The slow geometry verification is outside the authoring queue. Admit its
     * result only against the exact still-current saved basis, once. */
    async setAudioSettings(cue, edit, current = () => true) {
      const snapshot = structuredClone(cue);
      await settleAudioHead();
      const basis = latest();
      if (!current() || !read().writable || !read().settled) return refuse("Finish saving the script before editing audio.");
      const command = audioSettingsIntent(basis, snapshot, edit);
      if (!command) return refuse("Choose current words and exactly three audio timing points, or valid fades.");
      let next;
      try {
        const response = await send("/authoring/command", "POST", { document: basis, command,
          expectedRowEditRevision: command.expectedRevision }, undefined, 135_000);
        const result = await response.json();
        if (!response.ok || !result?.ok) return refuse(result?.diagnostics?.[0]?.message || result?.error || "The audio edit was refused.");
        next = result.document;
      } catch (error) { return refuse(error.message || "The audio edit was refused."); }
      return run(async () => {
        group = null;
        refusal = "";
        if (!current() || !read().writable || !await acknowledged() || !current() || !same(basis, latest()) || !same(basis, document) ||
            !matchesAudioSettingsEdit(basis, next, command)) return refuse("The audio edit could not be confirmed against the current saved cue.");
        commit({ document: basis, label: command.edit.kind === "fades" ? "Change audio fades" : "Change audio timing", focus: null, reverseFocus: null }, next);
        if (!await acknowledged()) return { ok: false, committed: true, message: read().message };
        return { ok: true, undoToken: undoEpoch };
      });
    },
    /** #2518: capture a pinned Research item as one ordinary saved Undo step.
     * Slow audio acquisition happens outside the edit queue. */
    async captureResearch(source, { confirmed = false, current = () => true } = {}) {
      if (!read().writable || !current()) return refuse("Choose a current Research item.");
      const chosen = structuredClone(source), start = latest();
      const intent = researchCaptureIntent(start, chosen, confirmed);
      if (!intent) return refuse("Choose a current Research item.");
      const snapshot = documentStashSnapshot(start);
      const audio = chosen.kind === "file" || chosen.kind === "clip";
      const active = () => current() && read().writable && !blocked();
      const valid = doc => active() && doc?.id === start.id && doc.projectId === start.projectId &&
        documentStashSnapshot(doc) === snapshot && same(intent, researchCaptureIntent(doc, chosen, confirmed));
      const post = async (path, doc, extra = {}, timeout) => {
        const response = await send("/authoring/" + path, "POST", {
          timelineProjectId: projectId, document: doc, expectedDocumentRevision: doc.rowEditRevision ?? 0,
          ...intent, ...extra,
        }, undefined, timeout);
        const result = await response.json();
        if (!response.ok || !result?.ok) throw Error(result?.diagnostics?.[0]?.message || result?.error || "Research capture refused.");
        return result;
      };
      if (audio && audioPending) return refuse("Another audio preparation is in progress.");
      if (audio) audioPending = true;
      try {
        let preparedReceipt;
        if (audio) {
          await settled();
          const basis = latest();
          if (!valid(basis)) return refuse("The saved Stash changed. Choose the item again.");
          ({ preparedReceipt } = await post("research-stash-audio-prepare", basis, {}, chosen.kind === "clip" ? 2_300_000 : 250_000));
          if (typeof preparedReceipt !== "string" || !preparedReceipt) return refuse("Research audio preparation could not be confirmed.");
        }
        return await run(async () => {
          group = null;
          if (!active() || !await acknowledged() || !valid(document)) return refuse("The saved Stash changed. Choose the item again.");
          const prior = document;
          const { document: next } = await post("research-stash", prior, audio ? { preparedReceipt } : {}, 12_000);
          if (!active() || latest() !== prior || document !== prior || !matchesResearchCapture(prior, next, intent, chosen))
            return refuse("The returned Research item did not match the requested capture.");
          const focus = { selector: "#next-z11-row2 [data-undo]" };
          commit({ document: prior, label: "Add Research item to Stash", focus: null, reverseFocus: focus }, next);
          changed();
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, focus, undoToken: undoEpoch };
        });
      } catch (error) { return refuse(error.message || "Research capture refused."); }
      finally { if (audio) { audioPending = false; changed(); } }
    },
    /** Consume the exact frozen quote or still only after placement succeeds. */
    placeStashedResearch(item, target, { current = () => true } = {}) {
      const chosen = structuredClone(item), snapshot = structuredClone(target);
      return run(async () => {
        group = null;
        const active = () => current() && read().writable && !blocked();
        if (!active() || !await acknowledged()) return refuse("Finish saving before placing the Stash item.");
        const prior = document, placement = selectedDropPlacement(prior, snapshot);
        if (!placement || !["quote", "still"].includes(chosen?.kind) ||
            !same(prior.stashResearchItems?.find(entry => entry.id === chosen.id), chosen))
          return refuse("The saved item or selected words changed. Choose again.");
        try {
          const next = await applyDocument("/authoring/research-stash", { action: "place", timelineProjectId: projectId,
            document: prior, expectedDocumentRevision: prior.rowEditRevision ?? 0, itemId: chosen.id, placement });
          if (!active() || latest() !== prior || document !== prior || !matchesResearchStashPlacement(prior, next, chosen, placement))
            return refuse("The returned placement did not match the saved Research item.");
          const focus = { rowId: snapshot.rowId, offset: snapshot.startOffset };
          commit({ document: prior, label: "Place Research item from Stash", focus: { selector: "#next-z11-row2 [data-undo]" }, reverseFocus: focus }, next);
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, focus, undoToken: undoEpoch };
        } catch (error) { return refuse(error.message || "Research placement refused."); }
      });
    },
    /** #961, #2444: slow audio preparation never occupies the authoring queue. */
    async placeAudio(source, target, { confirmed = false, current = () => true } = {}) {
      if (audioPending || !read().writable || !target) return { ok: false, message: "Choose audio and current spoken words." };
      const selection = structuredClone(target), chosen = structuredClone(source), cueId = newId();
      const loggedClip = chosen?.kind === "clip";
      const clipRefusal = (reason, detail) => {
        const message = {
          denied: "Permission to acquire logged clip audio was denied.",
          "stale-selection": "The selected words changed. Choose the words again.",
          "unavailable-audio": detail || "Logged clip audio is unavailable.",
        }[reason];
        return { ...refuse(message), clipAudioRefusal: true };
      };
      const stale = () => loggedClip ? clipRefusal("stale-selection") : refuse("The audio selection changed. Choose again.");
      const acquisitionRefusal = error => {
        if (!loggedClip) return refuse(error?.message || "Audio preparation failed.");
        if ([401, 403].includes(error?.status)) return clipRefusal("denied");
        if (error?.code === "stale-selection") return stale();
        return clipRefusal("unavailable-audio", error?.detail);
      };
      const active = () => current() && read().writable && !blocked();
      const make = doc => active() && audioIntent(chosen, doc, selection, cueId, confirmed);
      const post = async (path, doc, body, timeout) => {
        const response = await send("/authoring/" + path, "POST", {
          timelineProjectId: projectId, document: doc, expectedDocumentRevision: doc.rowEditRevision ?? 0, ...body,
        }, undefined, timeout);
        let result;
        try { result = await response.json(); }
        catch (error) {
          if (loggedClip && [401, 403].includes(response.status))
            throw Object.assign(new Error("Audio placement refused."), { status: response.status });
          throw error;
        }
        if (!response.ok || !result?.ok) {
          const detail = result?.diagnostics?.[0]?.message || result?.error;
          throw Object.assign(new Error(detail || "Audio placement refused."), { status: response.status, code: result?.code, detail });
        }
        return result;
      };
      audioPending = true;
      try {
        await settled();
        const basis = latest(), intent = make(basis);
        if (!intent) return stale();
        let prepared;
        try { prepared = await post(intent.prepare, basis, intent.body, chosen.kind === "file" ? 250_000 : 1_200_000); }
        catch (error) { return acquisitionRefusal(error); }
        const { preparedReceipt } = prepared;
        if (typeof preparedReceipt !== "string" || !preparedReceipt) return loggedClip
          ? clipRefusal("unavailable-audio") : refuse("Audio preparation could not be confirmed.");
        return await run(async () => {
          group = null;
          if (!active() || !await acknowledged()) return refuse("Finish saving before placing audio.");
          const prior = document, nextIntent = make(prior);
          if (!nextIntent || !same(intent, nextIntent)) return stale();
          let result;
          try {
            result = await post(intent.path, prior, { ...intent.body, preparedReceipt }, 12_000);
          } catch (error) { return acquisitionRefusal(error); }
          if (!active() || !matchesAudioPlacement(prior, result.document, chosen, cueId, intent.body.placement))
            return refuse("The prepared audio did not match the requested placement.");
          const focus = { rowId: selection.rowId, offset: selection.startOffset };
          commit({ document: prior, label: "Place audio", focus, reverseFocus: focus }, result.document);
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, document, focus, cueId, undoToken: undoEpoch };
        });
      } catch (error) { return refuse(error?.message || "Audio preparation failed."); }
      finally { audioPending = false; changed(); }
    },
    /** DF-54: protected quote preparation, then the ordinary revisioned PUT.
     * One queue, one Undo, and no repeated POST on an ambiguous save. */
    placeQuote(card, target, { current = () => true, undoFocus = null, after = null } = {}) {
      const identity = quoteIdentity(card);
      const snapshot = target && structuredClone(target);
      if (quotePending || blocked() || !identity || !snapshot) {
        return Promise.resolve({ ok: false, message: "Choose a current quote and script destination." });
      }
      quotePending = true;
      const result = run(async () => {
        group = null;
        refusal = "";
        if (blocked() || !current()) return { ok: false, message: "Quote placement is no longer current." };
        if (!await acknowledged()) return refuse("Finish saving the script before placing a quote.");
        const placement = resolveQuoteTarget(document, snapshot);
        if (blocked() || !current() || !placement || document.projectId !== projectId)
          return refuse("Choose a current quote and script destination.");
        const prior = document;
        const expectedDocumentRevision = prior.rowEditRevision ?? 0;
        let next, added;
        try {
          const response = await send("/authoring/research-quote-insert", "POST", {
            timelineProjectId: projectId, document: prior, researchProjectId: identity.projectId,
            quoteId: identity.itemId, quoteVersion: identity.itemVersion, expectedDocumentRevision, placement,
          });
          const prepared = await response.json();
          next = prepared?.document;
          if (!response.ok || prepared?.ok !== true) return refuse(prepared?.error === "quote_template_unavailable" ? "The saved quote template is unavailable. New quotes cannot use it." : prepared?.diagnostics?.[0]?.message || "Quote placement was refused.");
          if (blocked() || !current() || document !== prior || next?.projectId !== projectId ||
              next.id !== prior.id || next.schemaVersion !== "script-document/v2" ||
              !Array.isArray(next.activeDraft?.blocks) || !Array.isArray(next.activeDraft?.supportingItems) ||
              next.rowEditRevision !== expectedDocumentRevision + 1 || same(prior, next))
            return refuse("Quote placement is no longer current.");
          // Verify this is a new occurrence of the exact requested quote.
          const priorUses = new Set(prior.activeDraft.blocks.flatMap(row =>
            (row.overlayEvents ?? []).map(event => event.quoteBox?.researchQuoteUseId)));
          const additions = next.activeDraft.blocks.flatMap(row => (row.overlayEvents ?? [])
            .filter(event => event.quoteBox && !priorUses.has(event.quoteBox.researchQuoteUseId))
            .map(event => ({ row, event })));
          added = additions[0];
          const box = added?.event.quoteBox;
          if (additions.length !== 1 || box.researchProjectId !== identity.projectId ||
              box.researchQuoteId !== identity.itemId || box.researchSourceId !== identity.sourceId ||
              box.researchQuoteVersion !== identity.itemVersion || !box.researchQuoteUseId ||
              !matchesQuoteDestination(prior, placement, added.row, added.event, next))
            return refuse("The prepared quote did not match the requested destination.");
        } catch {
          return refuse("Quote placement could not be prepared.");
        }
        const focus = after ?? { rowId: added.row.id, offset: 0 };
        commit({ document: prior, label: placement.kind === "selected_words" ? "Attach quote" : "Insert quote",
          focus: undoFocus, reverseFocus: focus }, next);
        // Once PUT starts its outcome belongs to the writer, even if the
        // dialog closes. The existing retry retains the immutable mutation.
        if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
        return { ok: true, document, focus, undoToken: undoEpoch };
      });
      return result.finally(() => { quotePending = false; changed(); });
    },
    /**
     * One visual command as one Undo step named `label`: DF-52's bracket drag
     * (set_visual_range) and DF-51's menus (change type, delete, add). The host
     * checks a visual command against its row's sequence version and a row command
     * (no blockId) against the script's row-edit revision (classic applyBrowserCommand).
     */
    visual(rowId, command, label, focus, expectedCopy) {
      if (command?.kind === "set_visual_only_clip_audio_policy") return changeStandaloneSound(rowId, command, label, focus);
      // The menu submits an immutable selection intent, not pre-resolved token
      // IDs. Copy its inputs before entering the queue, including the range.
      const renameIntent = command?.kind === "rename_card_intent" ? structuredClone(command) : null;
      const cardIntent = ["stash_card_intent", "stash_quote_intent", "stash_insert_intent", "camera_framing_intent", "camera_type_intent", "graphic_delete_intent", "still_credit_intent"].includes(command?.kind)
        ? structuredClone(command) : null;
      const tableIntent = command?.kind === "table_intent" ? structuredClone(command.intent) : null;
      const lowerThirdAction = command?.kind === "lower_third_action";
      const lowerThird = lowerThirdAction ? structuredClone(command.intent) : null;
      const backgroundIntent = command?.kind === "graphic_background_intent" ? structuredClone(command.intent) : null;
      const quoteBoxAction = command?.kind === "quote_box_action";
      const passageHighlight = command?.kind === "set_quote_passage_highlight";
      const quoteBox = quoteBoxAction ? structuredClone(command.intent) : null;
      const reselect = command?.kind === "reselect_words_visual";
      const reviewed = reselect ? reselectReviews.get(command) : null;
      let typeChange = null, confirmReplacement;
      if (command?.kind === "card_type_intent") {
        const { confirmReplacement: confirm, ...intent } = command;
        confirmReplacement = confirm;
        typeChange = structuredClone(intent);
      }
      const rowAdd = command?.kind === "row_add_visual" ? structuredClone(command) : null;
      const selected = command?.kind === "selected_words_visual";
      const type = selected ? command.type : null;
      const snapshot = selected && command.snapshot ? { ...command.snapshot, selection: { ...command.snapshot.selection } } : null;
      const wallCopy = command.kind === "set_wall_of_text_copy";
      return run(async () => {
        group = null;
        refusal = "";
        if (blocked()) return { ok: false, message: blockedMessage() };
        if (command.kind === "replace_research_clip") return refuse("Open Change type to review this shot replacement.");
        if (command.kind === "set_research_still_credit") return refuse("Choose the current Research still credit control.");
        if (cardIntent) {
          if (!await (live && cardIntent.kind === "stash_quote_intent" ? takeSettledHead() : acknowledged()) || !read().writable || blocked())
            return refuse("Finish saving the script before editing this card.");
          if (live && latest() !== document) throw scriptMoved;
          const before = document;
          if (cardIntent.kind === "stash_quote_intent") {
            const basis = cardIntent.basis;
            const capture = basis?.rowId === rowId && quoteStashFor(before, basis);
            if (!capture) return refuse("This quote changed. Choose it again.");
            try {
              const next = await applyDocument("/authoring/research-stash", {
                timelineProjectId: projectId, document: before, expectedDocumentRevision: before.rowEditRevision ?? 0, ...capture,
              });
              if (live && latest() !== before) throw scriptMoved;
              const row = next.activeDraft?.blocks.find(row => row.id === rowId);
              const existing = before.stashResearchItems ?? [];
              const added = (next.stashResearchItems ?? []).filter(item => !existing.some(old => old.id === item.id));
              const box = before.activeDraft.blocks.find(row => row.id === rowId)?.overlayEvents.find(event => event.id === basis.occurrenceId)?.quoteBox;
              if (!read().writable || blocked() || next.id !== before.id || next.rowEditRevision !== (before.rowEditRevision ?? 0) + 1 ||
                  added.length !== 1 || added[0].kind !== "quote" || added[0].originalQuoteCue?.rowId !== rowId ||
                  !same(added[0].originalQuoteCue.tokenIds, basis.tokenIds) ||
                  !same((next.stashResearchItems ?? []).filter(item => item.id !== added[0].id), existing) ||
                  !box || !["researchProjectId", "researchSourceId", "researchQuoteId", "researchQuoteVersion", "displayText", "speakerName", "speakerTitle", "citationText", "italicSpan", "templateRevision", "templateProjectRevisionId", "citationOverridden", "sourceRemoved"].every(key => same(added[0].quote[key], box[key])) ||
                  !row || row.overlayEvents?.some(event => event.id === basis.occurrenceId) ||
                  !same(row.tokens, before.activeDraft.blocks.find(row => row.id === rowId).tokens))
                return refuse("The prepared Stash quote could not be verified.");
              commit({ document: before, label, focus }, next);
              if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
              return { ok: true, focus, undoToken: undoEpoch };
            } catch (error) {
              if (error === scriptMoved) throw error;
              return refuse(error.message || "This quote could not be stashed.");
            }
          }
          let edit;
          if (cardIntent.kind === "stash_card_intent" && cardIntent.basis?.rowId === rowId)
            edit = stashFor(before, cardIntent.basis, newId);
          else if (cardIntent.kind === "graphic_delete_intent" && cardIntent.basis?.rowId === rowId)
            edit = removeGraphicOverlayFor(before, cardIntent.basis);
          else if (cardIntent.kind === "stash_insert_intent" && cardIntent.destination?.rowId === rowId)
            edit = stashInsertFor(before, cardIntent, newId);
          else if (cardIntent.kind === "camera_framing_intent" && cardIntent.basis?.rowId === rowId)
            edit = cameraFramingFor(before, cardIntent.basis, cardIntent.framing);
          else if (cardIntent.kind === "camera_type_intent" && cardIntent.basis?.rowId === rowId)
            edit = cameraTypeFor(before, cardIntent.basis, cardIntent.visualType, newId);
          else if (cardIntent.kind === "still_credit_intent" && cardIntent.basis?.rowId === rowId)
            edit = stillCreditFor(before, cardIntent.basis, cardIntent.show);
          if (!edit) return refuse("This card or destination changed. Choose it again.");
          let next;
          try {
            next = await apply(before, edit, edit.kind === "edit_row" ? {} : edit.blockId === undefined
              ? { expectedRowEditRevision: before.rowEditRevision ?? 0 }
              : { expectedSequenceVersion: cardIntent.basis.sequenceVersion });
          } catch (error) { return refuse(error.message || "This card edit was refused."); }
          if (blocked() || !read().writable) return refuse("The script is no longer writable.");
          if (cardIntent.kind === "graphic_delete_intent" && (next.id !== before.id || same(next, before)))
            return refuse("This graphic was not deleted.");
          if (cardIntent.kind === "still_credit_intent" && (next.id !== before.id || same(next, before)))
            return refuse("The still credit choice did not change.");
          commit({ document: before, label, focus }, next);
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, focus, undoToken: undoEpoch };
        }
        if (renameIntent) {
          // Use one queue and the canonical row edit. A failed earlier save,
          // a read-only role or a changed occurrence cannot be retargeted.
          if (!await acknowledged() || !read().writable || blocked())
            return refuse("Finish saving the script before renaming this placement.");
          if (live && latest() !== document) throw scriptMoved;
          const edit = renameIntent.basis?.rowId === rowId
            ? renameFor(document, renameIntent.basis, renameIntent.name) : null;
          if (!edit) return refuse("This placement changed or already has that name. Reopen Rename.");
          const before = document;
          let next;
          try {
            next = await apply(before, edit, { expectedRowEditRevision: before.rowEditRevision ?? 0 });
          } catch (error) {
            return refuse(error.message || "This placement could not be renamed.");
          }
          if (blocked() || !read().writable) return refuse("The script is no longer writable.");
          commit({ document: before, label, focus }, next);
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, focus, undoToken: undoEpoch };
        }
        if (command?.kind === "rename_visual_placement") return refuse("Reopen Rename on the current placement.");
        if (backgroundIntent) {
          if (!await acknowledged() || !read().writable || blocked())
            return refuse("Finish saving the script before editing the graphic background.");
          if (live && latest() !== document) throw scriptMoved;
          const before = document;
          const edit = backgroundIntent.basis?.rowId === rowId ? graphicBackgroundCommand(before, backgroundIntent) : null;
          if (!edit) return refuse("This graphic background changed. Open it again.");
          let next;
          try { next = await apply(before, edit, {}); }
          catch (error) { return refuse(error.message || "The graphic background could not be saved."); }
          if (blocked() || !read().writable) return refuse("The script is no longer writable.");
          if (next.id !== before.id || same(next, before)) return refuse("The graphic background could not be saved.");
          commit({ document: before, label, focus }, next);
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, focus, undoToken: undoEpoch };
        }
        if (quoteBoxAction) {
          if (!await acknowledged() || !read().writable || blocked())
            return refuse("Finish saving the script before editing this quote box.");
          if (live && latest() !== document) throw scriptMoved;
          const before = document, stale = "This quote box changed. Open it again.", failed = "This quote box could not be saved.";
          const edit = quoteBox?.basis?.rowId === rowId ? quoteBoxRequest(before, quoteBox) : null;
          if (!edit) return refuse(stale);
          let next;
          try {
            next = await applyDocument("/authoring/research-quote-box-edit", { document: before,
              expectedDocumentRevision: before.rowEditRevision ?? 0, ...edit });
          } catch (error) {
            // The route answers with a code, not a sentence, unless the script's own rules refused the edit.
            return refuse(error.message === "quote_box_changed" ? stale : /\s/u.test(error.message) ? error.message : failed);
          }
          if (blocked() || !read().writable) return refuse("The script is no longer writable.");
          if (next.id !== before.id || same(next, before)) return refuse(failed);
          commit({ document: before, label, focus }, next);
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, focus, undoToken: undoEpoch };
        }
        if (tableIntent) {
          while (saving) await saving;
          if (failure || dirty || pending || trustedPending || placementPending || !read().writable)
            return refuse("Finish saving the script before editing the Table.");
          if ((tableIntent.snapshot?.rowId ?? tableIntent.basis?.rowId) !== rowId)
            return refuse("The Table belongs to a different row.");
          const plan = tableAction(document, tableIntent, command.schema, newId);
          if (!plan.ok) return refuse(plan.message);
          let next;
          try {
            // The host takes edit_row with no revision; tableAction has checked the row and Table.
            next = await apply(document, plan.command, plan.command.kind === "edit_row" ? {}
              : { expectedRowEditRevision: document.rowEditRevision ?? 0 });
          } catch (error) {
            return refuse(error.message || "The Table could not be saved.");
          }
          commit({ document, label, focus }, next);
          if (!await acknowledged()) return { ok: false, committed: true, focus, overlayId: plan.overlayId, message: read().message };
          return { ok: true, focus, overlayId: plan.overlayId, undoToken: undoEpoch };
        }
        if (reselect) {
          // Never implicitly retry a failed preceding PUT or retarget after
          // an intervening queued document edit.
          while (saving) await saving;
          if (!reviewed || reviewed.signal?.aborted || failure || dirty || pending || trustedPending || placementPending ||
              !currentReselect(reviewed.opening) || reviewed.opening.review !== reviewed.generation ||
              rowId !== reviewed.opening.basis.rowId) return refuse(staleReselect);
          const { basis } = reviewed.opening;
          const plan = planReselect(read(), basis, reviewed.selection);
          const choice = reviewed.command.kind === "swap_ranges" ? plan.swapCommand : plan.setCommand;
          if (!plan.ok || !choice || !same(choice, reviewed.command)) return refuse(staleReselect);
          // Consume before dispatch. After dispatch the save queue owns the
          // outcome, even if the interaction has closed.
          reselectOpening = null;
          let next;
          try {
            next = await apply(document, choice, { expectedSequenceVersion: basis.sequenceVersion });
          } catch (error) {
            return refuse(error.message || "The visual range could not be saved.");
          }
          const action = choice.kind === "swap_ranges" ? "Swap ranges" : "Reselect visual range";
          commit({ document, label: action, focus }, next);
          if (!await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
          return { ok: true, focus, undoToken: undoEpoch };
        }
        if (lowerThirdAction) {
          command = lowerThird?.basis?.rowId === rowId ? lowerThirdCommand(document, lowerThird, newId) : null;
          if (!command) return refuse("The lower third or selected words changed. Reopen its fields.");
        }
        if (rowAdd || selected || typeChange) {
          if (!await acknowledged() || !read().writable || blocked())
            return refuse("Finish saving the script before adding a visual.");
          if (live && latest() !== document) throw scriptMoved;
        }
        const replacement = typeChange?.replacement;
        if (typeChange) {
          const basis = typeChange.basis;
          const row = basis?.rowId === rowId && basis.slotId === typeChange.slotId &&
            basis.payloadId === typeChange.payloadId && basis.draftId === (document.activeDraft.id ?? null)
            ? resolveMoveCard(document, basis) : null;
          const payload = row?.primaryVisualSequence?.slots.find(slot => slot.kind === "content" && slot.id === typeChange.slotId)?.payload
            ?? row?.unattachedVisuals?.find(slot => slot.slotId === typeChange.slotId)?.payload;
          if (!payload || payload.payloadId !== typeChange.payloadId || payload.researchStill ||
              (replacement ? !payload.researchClip || replacement.kind !== "replace_research_clip" ||
                replacement.blockId !== rowId || replacement.slotId !== basis.slotId || replacement.payloadId !== basis.payloadId ||
                basis.revision !== read().revision || basis.digest !== read().digest || typeof confirmReplacement !== "function"
                : payload.researchClip))
            return refuse("The card changed. Choose its type again.");
          command = replacement ?? { kind: "change_visual_type", blockId: rowId, slotId: typeChange.slotId, to: typeChange.to };
        }
        if (rowAdd) {
          const picked = rowAdd.basis?.rowId === rowId ? rowAddAction(rowAdd.type, document, rowAdd.basis, newId) : null;
          if (!picked) return refuse("This row changed. Open Add visual again.");
          ({ command, label } = picked);
        }
        if (selected || command?.kind === "add_visual_on_selection") {
          const picked = selected && snapshot?.rowId === rowId ? selectionAction(type, document, snapshot, newId) : null;
          if (!picked) {
            refusal = "These selected words changed before the edit was saved.";
            changed();
            return { ok: false, message: refusal };
          }
          ({ command, label } = picked);
        }
        const row = blockOf(rowId), rowCommand = command.blockId === undefined;
        if (!row || (!rowCommand && (row.type !== "narration" || !Number.isSafeInteger(row.primaryVisualSequence?.version)))) {
          return { ok: false, message: "This row changed before the edit was saved." };
        }
        if (wallCopy) {
          if (!live && !await acknowledged()) return refuse("Finish saving the script before editing Wall of Text copy.");
          const source = row.type === "visual_only" && row.payload.payloadId === command.payloadId && row.payload.source;
          const retry = unacknowledgedWallCopies.get(row);
          // The first Save already applied this edit. Retry its write without
          // sending a second edit or creating another Undo entry.
          if (source?.kind === "wall_of_text" && source.text === command.text &&
              retry && retry.base === expectedCopy) {
            if (live && read().save === "failed") live.retry();
            if (!await acknowledged()) return { ok: false, committed: true, message: read().message };
            unacknowledgedWallCopies.delete(row);
            return { ok: true, focus, undoToken: undoEpoch };
          }
          if (source?.kind === "wall_of_text" && source.text === command.text && !live) {
            return { ok: true, focus };
          }
          if (source?.kind !== "wall_of_text" || source.text !== expectedCopy) {
            return { ok: false, message: "The Wall of Text changed. Open the current copy before editing again." };
          }
        }
        let next, dropped;
        try {
          // As the classic editor sends it: the version the edit was made on.
          // The host takes edit_row with no revision; lowerThirdCommand has checked the row and graphic.
          const versions = lowerThirdAction ? {} : rowCommand ? { expectedRowEditRevision: document.rowEditRevision ?? 0 }
            : { expectedSequenceVersion: row.primaryVisualSequence.version };
          next = replacement
            ? await applyDocument("/authoring/command", { document, command, ...versions }, undefined, evidence => { dropped = evidence?.dropped; })
            : await apply(document, command, versions);
        } catch (error) {
          refusal = error.message || "Edit could not be applied.";
          changed();
          return { ok: false, message: refusal };
        }
        if ((selected || rowAdd || typeChange) && (blocked() || !read().writable || next.id !== document.id || JSON.stringify(next) === JSON.stringify(document)))
          return refuse("The script changed or the visual edit made no change.");
        if (replacement) {
          if (latest() !== document) return refuse(staleShot);
          if (!dropped?.length) return refuse("The shot replacement could not be reviewed.");
          if (!confirmReplacement(dropped)) return { ok: false, message: "Change type canceled." };
          if (live) return replaceLiveShot(typeChange.basis, replacement, next, { document, label, focus });
        }
        if ((wallCopy || replacement) && !live) {
          // A document PUT can be refused. Only install the candidate and its
          // Undo entry once its immutable mutation has a receipt.
          const entry = { document, label, focus, shotReplacement: replacement };
          const ok = await saveLocalVisual(next, wallCopy ? { wallCopy: { command, entry } } : {
            shotReplacement: replacement, accept: () => {
              undo.push(entry);
              redo.length = 0;
            },
          });
          return ok ? { ok: true, focus, undoToken: undoEpoch }
            : { ok: false, message: read().message };
        }
        commit({ document, label, focus }, next);
        changed();
        const editedWall = wallCopy && blockOf(rowId);
        if (editedWall && !await acknowledged()) {
          unacknowledgedWallCopies.set(editedWall, { base: expectedCopy });
          return { ok: false, committed: true, message: read().message };
        }
        // The picture route reads the saved head. Confirm this edit before redrawing its card.
        if ((lowerThirdAction || selected || rowAdd || typeChange || passageHighlight) && !await acknowledged())
          return { ok: false, committed: true, focus, message: read().message };
        return { ok: true, focus, undoToken: undoEpoch };
      }, false, wallCopy ? command : null);
    },
    /**
     * DF-53: a released card gesture, not a renderer command. Resolve the frozen
     * source and destination against the latest queued model. Library sources
     * are copies; the host independently authorizes and pins the exact clip.
     */
    drag(intent, focus = null, { current = () => true } = {}) {
      // The pending picker owns a single immutable choice. A host response
      // never changes the original range or the selected source identity.
      const picker = intent?.kind === "library-picker" ? structuredClone(intent) : null;
      const stillGap = picker?.media === "still" && picker.destination?.mode === "gap";
      // A picked clip is a Library placement like any other: same checks, same prepared use.
      const pickedClip = picker?.media === "clip" &&
        { selected: "library-selected", unattached: "library-unattached", gap: "library-gap" }[picker.destination?.mode];
      if (pickedClip) intent = { kind: pickedClip, source: picker.source, target: picker.destination.target, ...(picker.trim ? { trim: picker.trim } : {}) };
      return run(async () => {
        group = null;
        refusal = "";
        // A previous PUT can discover a storage conflict while this drop waits.
        // Do not send another command until that outcome is known.
        while (saving) await saving;
        if (!read().writable || !current()) return refuse("The card placement is no longer current.");
        if (failure === "conflict") return refuse(conflictSave);
        const library = ["library-selected", "library-unattached", "library-gap"].includes(intent?.kind);
        if ((library || picker) && !await acknowledged())
          return refuse(picker ? "Finish saving the script before choosing a visual." : "Finish saving before placing footage.");
        if (!read().writable || !current()) return refuse("The card placement is no longer current.");
        if (picker && blocked()) return refuse("Finish saving the script before choosing a visual.");
        if (picker && !stillGap && live && latest() !== document) throw scriptMoved;
        if (live && intent?.kind === "library-replace") return replaceFootage(intent, focus);
        const sharedLibrary = !!live && ["library-gap", "library-selected"].includes(intent?.kind);
        const at = stillGap || sharedLibrary ? (live ? await live.settledHead() : headNow()) : null;
        if ((stillGap || sharedLibrary) && (!at || !Number.isSafeInteger(at.revision) || at.revision < 0 || !savedDigest.test(at.digest)))
          return refuse("Finish saving the script before choosing a gap.");
        if ((stillGap || sharedLibrary) && (!read().writable || !current())) return refuse("The card placement is no longer current.");
        const before = at?.document ?? document;
        let next, label, use;
        try {
          if (picker && !library) {
            const placement = resolvePickerTarget(before, picker.destination);
            const identity = picker.media === "still" ? resolveStillCard(before, picker.catalog, picker.source) : null;
            if (!identity || !placement) return refuse("The source or selected words changed. Choose again.");
            next = await applyDocument("/authoring/research-still-insert", {
              timelineProjectId: projectId, document: before, expectedDocumentRevision: before.rowEditRevision ?? 0,
              ...identity, placement,
            });
            if (!read().writable || !current() || blocked())
              return refuse("The source or script access changed before saving.");
            label = "Add still image";
          } else if (intent?.kind === "move") {
            const command = planCardMove(before, intent.source, intent.target,
              { beforePayloadId: intent.beforePayloadId ?? null, newId });
            if (!command) return refuse("The card drop is no longer valid or would not change the script.");
            const extra = command.blockId === undefined
              ? { expectedRowEditRevision: before.rowEditRevision ?? 0 }
              : { expectedSequenceVersion: intent.source.sequenceVersion };
            next = await apply(before, command, extra);
            label = command.kind === "reorder_visual_only" ? "Reorder cards" : "Move card";
          } else if (intent?.kind === "attach") {
            const row = resolveMoveCard(before, intent.source);
            const placement = resolveWordDrop(before, intent.target);
            if (!row || intent.source.occurrence !== "waiting" || placement?.rowId !== row.id) {
              return refuse("The visual or selected words changed. Choose them again.");
            }
            next = await apply(before, { kind: "attach_visual_to_words", blockId: row.id,
              slotId: intent.source.slotId, startTokenId: placement.startTokenId, endTokenId: placement.endTokenId },
              { expectedSequenceVersion: intent.source.sequenceVersion });
            label = "Attach visual to words";
          } else if (library) {
            const identity = resolveLibraryCard(before, libraryCatalog(), intent.source);
            const placement = resolveLibraryPlacement(before, intent);
            if (!identity || !placement) return refuse("The footage or drop target changed. Choose it again.");
            next = await applyDocument("/authoring/research-insert", {
              timelineProjectId: projectId, document: before, expectedDocumentRevision: before.rowEditRevision ?? 0,
              ...identity, placement, ...(intent.trim ? { trim: intent.trim } : {}),
            });
            if (!read().writable || !current() || picker && blocked() || (!sharedLibrary && document !== before) ||
                !resolveLibraryCard(before, libraryCatalog(), intent.source)) {
              return refuse("The footage changed before it was inserted. Choose it again.");
            }
            if (sharedLibrary && !same(latest(), before)) throw scriptMoved;
            use = preparedLibraryUse(before, next, identity, placement);
            if (!use) return refuse("The prepared footage did not match the requested destination.");
            label = "Add footage";
          } else {
            return refuse("Card drop cancelled.");
          }
          if (next.id !== before.id || JSON.stringify(next) === JSON.stringify(before)) {
            return refuse("The drop did not change the open script.");
          }
        } catch (error) {
          if (error === scriptMoved) throw error;
          return refuse(error.message || "Card drop could not be applied.");
        }
        if (stillGap) {
          if (!same(latest(), before)) return refuse(stillGapChanged);
          const placedRow = next.activeDraft.blocks.find(row => row.type === "visual_only" &&
            !before.activeDraft.blocks.some(block => block.id === row.id));
          if (!placedRow) return refuse("The prepared still image did not create a row.");
          const result = await saveStillGap(at, next);
          if (!result.ok) return result.stale && !live ? refuse(stillGapChanged, true) : result;
          if (live) {
            const transitions = (before.rowTransitions ?? []).filter(intent => intent.state === "active" &&
              next.rowTransitions?.some(item => same(item, { ...intent, state: "needs_review" })));
            live.recordSaved(label, { focus,
              replay: async direction => replayGapAt(await live.settledHead(), direction, placedRow, picker.destination, transitions) });
          }
          else {
            undo.push({ document: before, label, focus });
            redo.length = 0;
          }
          historyChanged();
          return { ok: true, focus, undoToken: undoEpoch };
        }
        const pendingRow = sharedLibrary && intent.kind === "library-gap" && use && pendingGapRow(next, use.rowId);
        const pendingWords = sharedLibrary && intent.kind === "library-selected" && use &&
          pendingWordsClip(next, use.placementId);
        if (pendingRow || pendingWords) {
          // The worker's verified binding is a saved-head write, not another
          // user's edit. Record the original placement through guarded history
          // rather than a Yjs insertion whose row a later binding changes.
          if (!same(latest(), before)) throw scriptMoved;
          const saved = await saveGuardedDocument(at, next, {
            confirmStale: true, stale: "The script changed before the footage could be saved.",
            refused: "The footage could not be saved.", unconfirmed: "The footage save could not be confirmed.",
          });
          if (saved.stale && await refreshPresenterHead().catch(() => null)) throw scriptMoved;
          if (!saved.ok) return saved;
          const history = pendingRow ? { row: structuredClone(pendingRow), task: null } : { task: null,
            rowId: use.rowId, payloadId: pendingWords.payload.payloadId, after: structuredClone(rowVisuals(pendingWords.row)),
            before: structuredClone(rowVisuals(before.activeDraft.blocks.find(row => row.id === use.rowId))) };
          const prepared = () => pendingRow ? prepareGap(latest(), use, history)
            : prepareWords(latest(), use.placementId, history);
          const transitions = (before.rowTransitions ?? []).filter(item => item.state === "active" &&
            next.rowTransitions?.some(updated => same(updated, { ...item, state: "needs_review" })));
          live.recordSaved(label, { focus, replay: async direction => {
            if (direction === "undo" && history.task) {
              const item = gapBindings.get(pendingRow ? history.row.id : pendingWords.payload.payloadId);
              if (item?.status === "pending") item.controller.abort();
              await history.task;
            }
            const result = pendingRow ? await replayResearchGap(direction, history, intent.target, transitions)
              : await replayResearchWords(direction, history);
            if (result.ok && direction === "redo") history.task = prepared();
            return result;
          } });
          historyChanged();
          history.task = prepared();
          changed();
          return { ok: true, focus, use, undoToken: undoEpoch,
            ...(history.task ? { preparation: history.task } : {}) };
        }
        commit({ document: before, label, focus }, next);
        changed();
        if ((library || picker) && !await acknowledged()) return { ok: false, committed: true, focus, message: read().message };
        const preparation = intent?.kind === "library-gap" ? prepareGap(next, use)
          : intent?.kind === "library-selected" && use ? prepareWords(next, use.placementId) : undefined;
        return { ok: true, focus, ...(library ? { use } : {}), ...(library || picker ? { undoToken: undoEpoch } : {}),
          ...(preparation ? { preparation } : {}) };
      });
    },
    /** A label is shared Research state, not a change to the ScriptDocument. */
    editLibraryLabel(card, action, label, focus = null, current = () => true) {
      return run(async () => {
        group = null;
        const catalog = libraryCatalog();
        const matches = catalog?.status === "available" && catalog.labelWrites === true &&
          catalog.cards.filter(item => item.projectId === card.projectId && item.clipId === card.clipId &&
            item.clipVersion === card.clipVersion);
        if (!current() || !matches || matches.length !== 1 || !await acknowledged() || !current() || !read().writable)
          return refuse("The Library clip changed. Choose the label again.");
        const result = await writeLabel({ researchProjectId: card.projectId, clipId: card.clipId,
          expectedVersion: card.clipVersion, action, label }, current);
        if (!result.ok) return result;
        const name = action === "add" ? "Add label" : "Remove label";
        const entry = { label: name, labelEdit: result.inverse, returnVersion: card.clipVersion, focus };
        if (live) live.recordSaved(name, { ...entry, replay: () => replayLabel(entry) });
        else { undo.push(entry); redo.length = 0; }
        historyChanged(); changed();
        return { ...result, focus, undoToken: undoEpoch };
      });
    },
    /** Undo the newest action, or (from the recent-actions menu) every action through the `steps`-th newest. */
    undo(steps = 1) {
      return run(async () => {
        if (live) return liveHistory("undo", steps);
        const index = undo.length - steps;
        if (index < 0 || steps < 1 || blocked()) return { ok: false };
        // r36 undoThrough: one Redo step returns to now, named for the action picked.
        if (!undo.slice(index).some(entry => entry.presentation || entry.range || entry.labelEdit || entry.page || entry.shotReplacement || entry.sound))
          return swap(undo, redo, index);
        let result;
        const redoStart = redo.length, priorRefresh = labelRefresh;
        for (let i = 0; i < steps; i++) {
          if (!await acknowledged()) return { ok: false, partial: i > 0 };
          result = await historyStep(undo, redo);
          if (!result.ok) return { ...result, partial: i > 0, refreshCatalog: labelRefresh !== priorRefresh };
        }
        if (redo.length - redoStart > 1) {
          const entries = redo.splice(redoStart);
          redo.push({ label: entries.at(-1).label, batch: entries });
          changed();
        }
        return { ...result, refreshCatalog: labelRefresh !== priorRefresh };
      }, false, null, steps === 1 && read().commentUndo === true);
    },
    // A receipt targets only the action that was newest when it was issued.
    undoAction(token) {
      return run(async () => {
        if (live) return token === undoEpoch ? liveHistory("undo", 1) : { ok: false };
        if (!Number.isSafeInteger(token) || token !== undoEpoch || !undo.length || blocked()) return { ok: false };
        return historyStep(undo, redo);
      });
    },
    redo() {
      return run(async () => {
        if (live) return liveHistory("redo", 1);
        if (!redo.length || blocked()) return { ok: false };
        const batch = redo.at(-1).batch;
        if (!batch) return historyStep(redo, undo);
        const label = redo.pop().label;
        const start = redo.length, priorRefresh = labelRefresh;
        redo.push(...batch);
        let result;
        for (let i = 0; i < batch.length; i++) {
          if (!await acknowledged()) { result = { ok: false }; break; }
          result = await historyStep(redo, undo);
          if (!result.ok) break;
        }
        const remaining = redo.length - start;
        // An unconfirmed shot save still owns the top entry until its receipt.
        if (remaining > 1 && !pendingShotSave) redo.push({ label, batch: redo.splice(start) });
        changed();
        return { ...result, partial: !result.ok && remaining < batch.length, refreshCatalog: labelRefresh !== priorRefresh };
      }, false, null, read().commentRedo === true);
    },
    /** A typing boundary (focus left the row, or the caret moved by hand). */
    boundary() { group = null; },
    retryRestoreDraftLoad() {
      if (live && readLive().draftReadRetry) live.retryRestoreDraftLoad();
    },
    retry() {
      if (live) { live.retry(); return Promise.resolve(); }
      if (disposed || restoreLock || sortingOwner || failure !== "failed") return Promise.resolve();
      const shot = pendingShotSave ? pending?.document : null;
      const retry = save(true);
      return shot ? retry.then(() => ({ redraw: document === shot })) : retry;
    },
    cancelWallCopy,
    dispose() {
      recordingHold.dispose();
      disposed = true;
      for (const item of gapBindings.values()) item.controller.abort();
      gapBindings.clear();
      pendingTrim = null;
      clearRetry();
      live?.close();
    },
    /** The shared script or its save state changed without a command here. */
    refresh() { if (!queued) document = latest(); changed(); },
    /** Resolves once every queued edit has run and no save is in flight. */
    settled,
  };
}
