import { sameSavedContent, sameSavedScript, withoutLiveFields } from "./z62-history-visual-data.js";

// A private edit is not a writer queue item. Only an exact, current preview
// can be consumed, once, and late answers cannot authorize a newer draft.
export function sameBasis(a, b) {
  return !!a && !!b && a.projectId === b.projectId && sameSavedScript(a.document, b.document) &&
    a.accessEpoch === b.accessEpoch && a.revision === b.revision && a.digest === b.digest && a.liveSequence === b.liveSequence;
}

export function sameRecordingTarget(a, b, draft) {
  if (!a || !b || a.projectId !== b.projectId || a.document.id !== b.document.id || a.accessEpoch !== b.accessEpoch) return false;
  const rowIds = draft.command?.kind === "delete_rows" ? draft.command.rowIds : [draft.rowId];
  return rowIds.every(id => {
    const prior = a.document.activeDraft.blocks.find(row => row.id === id);
    const current = b.document.activeDraft.blocks.find(row => row.id === id);
    return !!prior && sameSavedContent(prior, current);
  });
}

export function heldWords(before, after) {
  const words = text => text.trim().match(/\S+/gu) ?? [];
  const a = words(before), b = words(after);
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const old = a.slice(start, a.length - end).join(" "), next = b.slice(start, b.length - end).join(" ");
  return !old && !next ? null : { kind: !old ? "adding" : !next ? "removing" : "replacing", old, next };
}

export function commonShotDate(touched) {
  const first = touched[0]?.sentence.shotOn;
  return first && touched.every(x => x.sentence.shotOn === first) ? first : null;
}

// An existing paragraph separator is not a request for a new row. Track
// only the separators created by a structural paste or Tab, through later keys.
export function carrySplitOffsets(markers, splice, after, added = []) {
  const { startOffset, endOffset, insertedText } = splice ?? { startOffset: 0, endOffset: 0, insertedText: "" };
  const delta = insertedText.length - (endOffset - startOffset);
  const mapped = markers.flatMap(at => endOffset <= at ? [at + delta] : startOffset >= at + 2 ? [at] : []);
  return [...new Set([...mapped, ...added])].filter(at => Number.isSafeInteger(at) && at >= 0 && after.slice(at, at + 2) === "\n\n")
    .sort((a, b) => a - b);
}

export function createRecordingHold({ basis, prepare, commit, changed, warningsEnabled = () => true, schedule = fn => setTimeout(fn, 60), cancelSchedule = clearTimeout }) {
  let serial = 0, current = null, abort, timer, composing = false;
  const publish = () => changed();
  const stop = () => { abort?.abort(); abort = undefined; if (timer !== undefined) cancelSchedule(timer); timer = undefined; };
  function invalidate(message = "The script or your access changed. Copy your draft or cancel and try again.") {
    if (!current || current.phase === "invalid") return false;
    stop();
    current = { ...current, phase: "invalid", preview: null, message };
    return true;
  }
  function check() {
    if (!current || current.phase === "invalid") return false;
    const latest = basis();
    if (!sameRecordingTarget(current.base, latest, current.draft)) return invalidate();
    if (!sameSavedScript(current.base.document, latest.document) ||
        current.phase === "held" && !sameBasis(current.preview.base, latest)) {
      // Keep only the draft. Recheck it on the new saved head before offering Continue.
      current = { ...current, base: latest, version: current.version + 1, phase: "checking", preview: null };
      ask(true);
      return true;
    }
    return false;
  }
  function accept(id, version, automatic = false) {
    if (check()) publish();
    const item = current;
    if (!item || item.id !== id || item.version !== version || item.phase !== "held" || composing) return { ok: false };
    // Consume before dispatch, with no await or rebase in between.
    stop();
    current = null;
    try {
      const result = commit(item.preview, item, automatic);
      if (!result.ok) {
        current = { ...item, phase: "invalid", preview: null, message: result.message || "The edit was not applied." };
      }
      publish();
      return result;
    } catch (error) {
      current = { ...item, phase: "invalid", preview: null, message: error.message || "The edit was not applied." };
      publish();
      return { ok: false, message: current.message };
    }
  }
  function ask(debounce = false) {
    stop();
    if (composing) return;
    if (debounce) {
      timer = schedule(() => { timer = undefined; ask(); });
      return;
    }
    const request = abort = new AbortController(), item = current;
    void Promise.resolve().then(() => prepare(item, request.signal)).then(preview => {
      if (request.signal.aborted || current !== item) return;
      if (check()) { publish(); return; }
      if (!sameBasis(preview.base, basis())) {
        invalidate(); publish(); return;
      }
      current = { ...item, preview, lastTouched: preview.touched, phase: "held" };
      if (preview.touched.length === 0 || !warningsEnabled()) accept(item.id, item.version, true);
      else publish();
    }).catch(error => {
      if (request.signal.aborted || current !== item) return;
      if (check()) { publish(); return; }
      invalidate(error.message || "Recording status could not be checked. Your draft has not been saved.");
      publish();
    });
  }
  return {
    read: () => current,
    check,
    edit(draft, originalFocus) {
      const updating = !!current;
      if (current) {
        if (current.phase === "invalid" || current.draft.command || draft.command || current.draft.rowId !== draft.rowId ||
            current.draft.after !== draft.before) return { ok: false, message: "Finish the held recording edit first." };
        current = { ...current, version: current.version + 1, draft: { ...draft, before: current.draft.before,
          splitOffsets: carrySplitOffsets(current.draft.splitOffsets ?? [], draft.splice, draft.after, draft.splitOffsets) }, phase: "checking", preview: null };
      } else {
        const base = basis();
        if (!base) return { ok: false, message: "The script is not writable." };
        current = { id: ++serial, version: 0, base, draft: { ...draft, splitOffsets: carrySplitOffsets([], draft.splice, draft.after, draft.splitOffsets) }, originalFocus, phase: "checking", preview: null };
      }
      ask(updating); publish();
      return { ok: true, held: true, row: { id: draft.rowId, type: "narration", text: draft.after }, caret: draft.caret };
    },
    accept,
    composition(active) {
      if (composing === active) return;
      composing = active;
      if (!current || current.phase === "invalid") return;
      if (active) {
        stop();
        current = { ...current, version: current.version + 1, phase: "checking", preview: null };
        publish();
      } else ask(true);
    },
    cancel() {
      if (!current) return null;
      const item = current;
      stop(); current = null; publish();
      return item;
    },
    dispose() { stop(); current = null; composing = false; },
  };
}

// The preview fingerprints the exact model proposal and its retained evidence.
// Match the service's canonical JSON ordering, not the stored-head byte digest.
export async function recordingFingerprint(value) {
  const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(withoutLiveFields(value))));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "sha256:" + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

export function retainPreviewRemovals(proposed, retained) {
  if (!retained.length) return proposed;
  const next = structuredClone(proposed);
  for (const { rowId, entry } of retained) {
    const row = next.activeDraft.blocks.find(row => row.id === rowId && row.type === "narration");
    if (!row || !entry?.id) throw new Error("The recorded sentence destination changed.");
    const list = row.presenterRemoved ?? [];
    row.presenterRemoved = list.some(item => item.id === entry.id)
      ? list.map(item => item.id === entry.id ? entry : item) : [...list, entry];
  }
  return next;
}
