// Keep exact committed narration identities while a Library control has focus.
// The queued writer still independently resolves the current row and sequence.
import { captureWordDrop, resolveWordDrop } from "./z53-card-drag-model.js";
import { proseRange, readSelection } from "./z51-selection-toolbar.js";
import { storedTrimChoice, trimKey } from "./z55-library-trim-model.js";

const kept = new WeakMap();
const clearedNative = new WeakMap();
const trimOwners = new WeakMap();
const refusals = new WeakMap();
const trimIdentity = (source, model) => JSON.stringify([model.projectId, model.id, source.projectId, source.clipId, source.clipVersion]);
const wordsIdentity = held => held && JSON.stringify([held.target.row.rowId, held.target.row.sequenceId, held.tokens]);

export function setLibraryTrimOwner(document, actorId, model) {
  const key = JSON.stringify([actorId, model?.projectId, model?.id]);
  const previous = trimOwners.get(document);
  if (previous?.key !== key) {
    if (previous) kept.delete(document);
    clearedNative.delete(document);
    refusals.delete(document);
    trimOwners.set(document, { key, actorId, clips: new Map() });
  }
}

function trimEntry(document, model, source, create = false) {
  const owner = trimOwners.get(document);
  if (!owner || !model || !source) return null;
  const key = trimIdentity(source, model);
  if (create && !owner.clips.has(key)) owner.clips.set(key, {});
  return owner.clips.get(key) ?? null;
}

function placementTrimEntry(document, model, source) {
  const entry = trimEntry(document, model, source);
  if (entry || !source || !model) return entry;
  const owner = trimOwners.get(document);
  try {
    const stored = storedTrimChoice(trimKey(owner?.actorId, model.projectId, source), document.defaultView?.localStorage);
    return stored ? { description: stored, normal: stored.normal } : null;
  } catch { return null; }
}

export function libraryTrimMemory(document, model, source, description, normal, held) {
  const entry = trimEntry(document, model, source, true);
  if (!entry) return null;
  if (entry.description?.mediaReferenceId !== description.mediaReferenceId || entry.description?.totalFrames !== description.totalFrames) {
    delete entry.selected; delete entry.pending;
  }
  entry.description = description;
  entry.normal = { ...normal };
  const words = wordsIdentity(held);
  if (words && entry.selected?.words !== words) entry.selected = { words, edge: "start", frame: normal.start };
  return entry;
}

export async function libraryTrimForIntent(document, model, intent) {
  const source = intent?.kind === "library-picker" && intent.media === "clip" ? intent.source :
    ["library-selected", "library-unattached", "library-gap"].includes(intent?.kind) ? intent.source : null;
  const entry = placementTrimEntry(document, model, source);
  if (!entry) return { ok: true };
  if (entry.pending && !await entry.pending) return { ok: false };
  const destination = intent.kind === "library-picker" ? intent.destination?.target : intent.target;
  const selected = intent.kind === "library-selected" || intent.kind === "library-picker" && intent.destination?.mode === "selected";
  const held = libraryWords(document, model);
  const sameWords = selected && held && destination?.range &&
    destination.range.rowId === held.target.range.rowId && destination.range.startTokenId === held.target.range.startTokenId &&
    destination.range.endTokenId === held.target.range.endTokenId;
  const point = sameWords && entry.selected?.words === wordsIdentity(held) ? entry.selected : { edge: "start", frame: entry.normal.start };
  const out = selected && point.edge === "end";
  const range = selected ? out ? { start: 0, end: point.frame } : { start: point.frame, end: entry.description.totalFrames } : entry.normal;
  if (!range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
      range.start < 0 || range.start >= range.end || range.end > entry.description.totalFrames) return { ok: false };
  return { ok: true, trim: { mediaReferenceId: entry.description.mediaReferenceId, startFrame: range.start, endFrame: range.end,
    ...(out ? { anchor: "out" } : {}) } };
}

export function selectedPointRange(point, total, wordCount, wpm, rate) {
  const length = Number.isFinite(wpm) && wpm > 0 ? Math.max(1, Math.ceil(wordCount * 60 / wpm * rate.numerator / rate.denominator)) : null;
  if (point.edge === "end") {
    const end = Math.max(1, Math.min(total, Math.round(point.frame)));
    return { start: length === null ? 0 : Math.max(0, end - length), end,
      shortfall: length === null ? 0 : Math.max(0, length - end) };
  }
  const inFrame = Math.max(0, Math.min(total - 1, Math.round(point.frame)));
  return { start: inFrame, end: length === null ? total : Math.min(total, inFrame + length),
    shortfall: length === null ? 0 : Math.max(0, inFrame + length - total) };
}
export function selectedInRange(start, total, wordCount, wpm, rate) {
  return selectedPointRange({ edge: "start", frame: start }, total, wordCount, wpm, rate);
}
const tokensIn = (row, range) => row.tokens.filter(t => t.spoken !== false &&
  t.endOffset > range.startOffset && t.startOffset < range.endOffset).map(t => [t.id, t.value, t.startOffset, t.endOffset]);

export function captureLibraryWords(model, raw) {
  const row = model?.activeDraft?.blocks.find(block => block.id === raw?.rowId);
  if (!row || !Array.isArray(row.tokens) || !raw?.selection || raw.selection.start === raw.selection.end) return null;
  const target = captureWordDrop(model, { ...raw, selected: true, rowVersion: row.version,
    sequenceVersion: row.primaryVisualSequence?.version });
  return target ? { target, tokens: tokensIn(row, target.range) } : null;
}

// Rebase only unchanged text, identical sequence, and every original spoken
// token. A picture insertion/undo can change versions without changing words.
export function refreshLibraryWords(model, held) {
  if (!held || model?.projectId !== held.target.row.projectId || model?.id !== held.target.row.documentId) return null;
  const { rowId, text, selection } = held.target.range;
  const current = captureLibraryWords(model, { rowId, text, selection });
  return current && current.target.row.sequenceId === held.target.row.sequenceId &&
    JSON.stringify(current.tokens) === JSON.stringify(held.tokens) && resolveWordDrop(model, current.target) ? current : null;
}

export function libraryWords(document, model) {
  const held = kept.get(document);
  if (!held || model?.projectId !== held.target.row.projectId || model?.id !== held.target.row.documentId) return null;
  return refreshLibraryWords(model, held);
}

export function libraryWordsStale(document, model) {
  const held = kept.get(document);
  return !!held && model?.projectId === held.target.row.projectId && model?.id === held.target.row.documentId && !libraryWords(document, model);
}

// Pointer/key handlers clear before the browser applies its default selection
// change. Mouseup/focus observers may still see the old range in that interval.
// Do not recapture that exact live range; a changed range or collapsed caret
// ends suppression. Ordinary redraws and Library focus still retain words.
function nativeRangeBasis(selection) {
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  return [range, range.startContainer, range.startOffset, range.endContainer, range.endOffset];
}

export function trackLibraryWords(document, root, model, { clear = false, readNative = true } = {}) {
  if (clear) {
    const basis = nativeRangeBasis(document.getSelection());
    if (basis) clearedNative.set(document, basis);
    else clearedNative.delete(document);
    kept.delete(document);
    refusals.delete(document);
    for (const entry of trimOwners.get(document)?.clips.values() ?? []) delete entry.selected;
  }
  else if (readNative && root && model && root.contains(document.activeElement)) {
    const selection = document.getSelection();
    const before = clearedNative.get(document), now = nativeRangeBasis(selection);
    const unchanged = before && now && before.every((value, index) => value === now[index]);
    if (!unchanged) clearedNative.delete(document);
    const hit = unchanged ? null : readSelection(root, selection, { caret: true });
    if (hit) {
      const held = hit.target && captureLibraryWords(model, hit.target);
      if (held) {
        if (wordsIdentity(held) !== wordsIdentity(kept.get(document))) {
          refusals.delete(document);
          for (const entry of trimOwners.get(document)?.clips.values() ?? []) delete entry.selected;
        }
        kept.set(document, held);
      } else if (hit.bad || hit.target?.rowId !== kept.get(document)?.target.row.rowId) kept.delete(document);
    }
  }
  const held = libraryWords(document, model);
  const highlights = document.defaultView?.CSS?.highlights;
  if (highlights) {
    const prose = held && root?.querySelector('[data-prose=' + JSON.stringify(held.target.row.rowId) + ']');
    const range = prose && proseRange(prose, held.target.range);
    if (range) highlights.set("vera-library-words", new document.defaultView.Highlight(range));
    else highlights.delete("vera-library-words");
  }
  return held;
}

// Scope the message to this exact selection and card, across a Library redraw.
function warningKey(button) {
  const card = button?.closest("[data-z41-card], [data-z42-card]");
  if (!card) return null;
  return JSON.stringify(["data-z41-project", "data-z41-card", "data-z42-project", "data-z42-card"].map(attr => card.getAttribute(attr)));
}
function showWarning(button, refusal) {
  if (!button.dataset.libraryPlaceAria) button.dataset.libraryPlaceAria = button.getAttribute("aria-label") || "Place in script";
  button.dataset.libraryPlacementWarning = "true";
  button.textContent = refusal.label;
  button.setAttribute("aria-label", refusal.message);
  button.title = refusal.message;
}
export function warnLibraryPlacement(button, message, label = "⚠ Add · try again") {
  const key = warningKey(button);
  if (!key) return;
  const document = button.ownerDocument;
  if (!refusals.has(document)) refusals.set(document, new Map());
  const refusal = { words: wordsIdentity(kept.get(document)), label, message };
  refusals.get(document).set(key, refusal);
  if (button.isConnected) showWarning(button, refusal);
}
export function clearLibraryPlacementWarning(button) {
  if (!button) return;
  refusals.get(button.ownerDocument)?.delete(warningKey(button));
}

function libraryShortfallSeconds(document, model, card, held, wpm) {
  const source = { projectId: card.getAttribute("data-z41-project"), clipId: card.getAttribute("data-z41-card"),
    clipVersion: Number(card.getAttribute("data-z41-version")) };
  const entry = placementTrimEntry(document, model, source);
  if (entry?.description) {
    const { totalFrames, frameRate } = entry.description;
    const point = entry.selected?.words === wordsIdentity(held) ? entry.selected : { edge: "start", frame: entry.normal.start };
    const { shortfall } = selectedPointRange(point, totalFrames, held.tokens.length, wpm, frameRate);
    return shortfall * frameRate.denominator / frameRate.numerator;
  }
  // Catalog timing can warn before a clip is opened. Only a verified player
  // description can contribute frame pins to placement.
  const start = card.getAttribute("data-z41-start-ms"), end = card.getAttribute("data-z41-end-ms");
  if (!start?.trim() || !end?.trim()) return 0;
  const loggedDuration = (Number(end) - Number(start)) / 1000;
  return Number.isFinite(loggedDuration) && loggedDuration > 0
    ? Math.max(0, held.tokens.length * 60 / wpm - loggedDuration) : 0;
}

export function refreshLibraryButtons(document, model, wpm) {
  const owner = trimOwners.get(document);
  if (owner && Number.isFinite(wpm) && wpm > 0) owner.wpm = wpm;
  else wpm = owner?.wpm;
  const held = libraryWords(document, model), stale = libraryWordsStale(document, model);
  for (const button of document.querySelectorAll('#next-side-panel [data-fplace], #next-side-panel [data-q30place]:not([aria-disabled="true"])')) {
    let text = held || stale ? "Add to selected words" : "Place in script…";
    const clip = button.closest("[data-z41-card]");
    if (held || stale) button.dataset.librarySelected = "true";
    else delete button.dataset.librarySelected;
    if (held && clip && Number.isFinite(wpm) && wpm > 0) {
      const shortfall = libraryShortfallSeconds(document, model, clip, held, wpm);
      if (shortfall) text = "⚠ Add · " + shortfall.toFixed(1) + "s too short";
    }
    const warnings = refusals.get(document), key = warningKey(button);
    const refusal = warnings?.get(key);
    if (refusal && refusal.words === wordsIdentity(kept.get(document))) {
      showWarning(button, refusal);
      continue;
    }
    if (refusal) warnings.delete(key);
    if (button.dataset.libraryPlacementWarning) {
      delete button.dataset.libraryPlacementWarning;
      button.removeAttribute("title");
    }
    if (button.textContent !== text) button.textContent = text;
    if (!button.dataset.libraryPlaceAria) button.dataset.libraryPlaceAria = button.getAttribute("aria-label") || "Place in script";
    button.setAttribute("aria-label", held || stale ? text : button.dataset.libraryPlaceAria);
  }
  document.dispatchEvent(new document.defaultView.CustomEvent("vera:library-words"));
}
