// TL#1929: the page's one read of the saved recording status, shared by the Recording
// tab's count and its list. It never works out an answer; the server does.
const isStatus = value => Array.isArray(value?.entries) && Array.isArray(value.sections) && Number.isSafeInteger(value.script?.revision);

const AFTER_SAVE_MS = 400;

// The saved project is plain data that can be copied; a read in progress is not. So a read is
// kept beside it, by the project's own object, which every redraw of the script passes on.
const reads = new WeakMap();
export const keepRecordingRead = (saved, read) => { reads.set(saved.project, read); };
export const recordingRead = saved => reads.get(saved?.project);

export function startRecordingRead(get, projectId) {
  const path = `/authoring/projects/${projectId}/presenter-recordings/status`;
  const listeners = new Set();
  let checkedDocument = null;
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
      if (!status || next.script.revision >= status.script.revision) {
        if (!status || status.script.digest !== next.script.digest || status.script.revision !== next.script.revision) checkedDocument = null;
        status = next;
      }
      failures = 0;
    } catch { failures += 1; }
  }
  const handle = {
    get status() { return status; },
    // Unknown is not unrecorded. Remember the model actually named by the
    // status receipt; untouched rows can use it while another row is saving.
    canSkip(rowId, state) {
      if (!status || failures || status.projectId !== projectId ||
          !Array.isArray(status.sentences) || status.script.documentId !== state.document?.id) return false;
      if (state.settled && status.script.revision === state.revision && status.script.digest === state.digest)
        checkedDocument = state.document;
      if (!checkedDocument) return false;
      if (status.nothingRecorded === true) return true;
      const row = state.document.activeDraft.blocks.find(row => row.id === rowId);
      const checked = checkedDocument.activeDraft.blocks.find(row => row.id === rowId);
      return !!row && row === checked && !status.unreadableRowIds?.includes(rowId) &&
        status.sentences.filter(sentence => sentence.rowId === rowId).every(sentence => sentence.state === "never_recorded");
    },
    // Decorations are only drawn for a receipt bound to the current model,
    // or a row that is still the exact same object in that checked model.
    sentencesFor(state) {
      if (!status || failures || status.projectId !== projectId ||
          status.script.documentId !== state.document?.id || !Array.isArray(status.sentences)) return [];
      if (state.settled && status.script.revision === state.revision && status.script.digest === state.digest)
        checkedDocument = state.document;
      if (!checkedDocument) return [];
      const prior = new Set(checkedDocument.activeDraft.blocks);
      const unchanged = new Set(state.document.activeDraft.blocks.filter(row => prior.has(row)).map(row => row.id));
      return status.sentences.filter(sentence => unchanged.has(sentence.rowId));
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
