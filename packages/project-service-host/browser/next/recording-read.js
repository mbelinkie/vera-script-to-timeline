// TL#1929: the page's one read of the saved recording status, shared by the Recording
// tab's count and its list. It never works out an answer; the server does.
import { sameSavedContent } from "./z62-history-visual-data.js";

const isStatus = value => Array.isArray(value?.entries) && Array.isArray(value.sections) && Number.isSafeInteger(value.script?.revision);
const neverRecorded = (status, rowId) => !status.unreadableRowIds?.includes(rowId) &&
  !status.sentences.some(sentence => sentence.rowId === rowId && sentence.state !== "never_recorded");

const AFTER_SAVE_MS = 400;

// The saved project is plain data that can be copied; a read in progress is not. So a read is
// kept beside it, by the project's own object, which every redraw of the script passes on.
const reads = new WeakMap();
export const keepRecordingRead = (saved, read) => { reads.set(saved.project, read); };
export const recordingRead = saved => reads.get(saved?.project);

export function startRecordingRead(get, projectId) {
  const path = `/authoring/projects/${projectId}/presenter-recordings/status`;
  const listeners = new Set();
  let checked = null;
  let status = null, failures = 0, refused = false, reading = null, again = false;
  const publish = () => { for (const listener of [...listeners]) if (listeners.has(listener)) listener(); };
  async function read(request) {
    try {
      const response = await request(path);
      refused = response.status === 401 || response.status === 403;
      if (!response.ok) { await response.body?.cancel(); throw new Error("Recording status unavailable"); }
      const next = await response.json();
      if (!isStatus(next)) throw new Error("Invalid recording status");
      // A read that was slower than a later save must not bring the older list back.
      if (!status || next.script.revision >= status.script.revision) status = next;
      failures = 0;
    } catch { failures += 1; }
  }
  function checkedFor(state) {
    if (!status || failures || status.projectId !== projectId ||
        status.script.documentId !== state.document?.id || !Array.isArray(status.sentences)) return null;
    const { revision, digest } = status.script;
    const exact = state.settled && revision === state.revision && digest === state.digest;
    const sameReceipt = checked?.document.id === state.document.id &&
      checked.status.script.revision === revision && checked.status.script.digest === digest;
    if ((exact || sameReceipt) && checked?.status !== status) {
      const document = exact ? state.document : checked.document;
      const rows = new Map(document.activeDraft.blocks.map(row => [row.id, row]));
      const recordedTokens = new Set();
      for (const row of rows.values()) {
        if (!neverRecorded(status, row.id)) for (const token of row.tokens ?? []) recordedTokens.add(token.id);
      }
      checked = { document, status, rows, recordedTokens };
    }
    return checked?.document.id === state.document.id ? checked : null;
  }
  const handle = {
    get status() { return status; },
    // Unknown is not unrecorded. Remember the model actually named by the
    // status receipt; untouched rows can use it while another row is saving.
    canSkip(rowId, state) {
      const receipt = checkedFor(state);
      // With nothing recorded at all there is no row to tie to a revision. The read after a save can
      // still be on its way, and typing held meanwhile would not reach the script (#2604).
      if (!receipt) return !failures && status?.projectId === projectId &&
        status.script.documentId === state.document?.id && status.nothingRecorded === true;
      if (receipt.status.nothingRecorded === true && status.nothingRecorded === true) return true;
      if (!neverRecorded(receipt.status, rowId) || !neverRecorded(status, rowId)) return false;
      const row = state.document.activeDraft.blocks.find(row => row.id === rowId);
      const prior = receipt.rows.get(rowId);
      // Live bindings rebuild rows on each edit. Ordinary typing on a known
      // unrecorded row can continue while its new text is unsaved, provided no
      // recorded words or retained recording evidence entered that row.
      return row?.type === "narration" && prior?.type === "narration" &&
        sameSavedContent(row.presenterReadings, prior.presenterReadings) &&
        sameSavedContent(row.presenterRemoved, prior.presenterRemoved) &&
        row.tokens.every(token => !receipt.recordedTokens.has(token.id));
    },
    // Decorations are only drawn for a receipt bound to the current model,
    // or a row whose saved contents still match that model.
    sentencesFor(state) {
      const receipt = checkedFor(state);
      if (!receipt) return [];
      const unchanged = new Set(state.document.activeDraft.blocks.filter(row => sameSavedContent(row, receipt.rows.get(row.id))).map(row => row.id));
      return receipt.status.sentences.filter(sentence => unchanged.has(sentence.rowId));
    },
    get failed() { return failures > 0; },
    /** How long to wait before asking again by itself: longer after each failure, and never (null) once refused. */
    get wait() { return failures === 0 ? AFTER_SAVE_MS : refused ? null : Math.min(60_000, 2_000 * 2 ** (failures - 1)); },
    get count() { return status?.entries.length ?? null; },
    get revision() { return status?.script.revision ?? null; },
    /** One read at a time. A request made during one asks once more after it. */
    refresh(request = get) {
      if (reading) { again = true; return reading; }
      reading = (async () => {
        do { again = false; await read(request); } while (again);
      })().finally(() => { reading = null; publish(); });
      return reading;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  void handle.refresh();
  return handle;
}
