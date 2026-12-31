import { quoteBackgroundPicture } from "./next/quote-passage.js";
import { mountSpellcheckMenu } from "./spellcheck-menu.js";
import { createSpellcheckController } from "./spellcheck-controller.js";
import pinnedLowerThird from "./ev24-lower-third-schema.js";
import { lowerThirdForm } from "./lower-third.js";
import { openLiveAuthoring } from "./live-authoring.js";
import { mountCollaborationPanel } from "./collaboration-panel.js";
import { mountAccountPanel } from "./account-panel.js";
import { trackTypedDrafts } from "./typed-drafts.js";
import { mountScriptLock } from "./next/z59-script-lock.js";
import { mountBuildMessages } from "./next/build-messages.js";
import { readRuntimePace } from "./next/footer.js";
import { canAddWallOfText, isWallOfText, mountVisualCardMenus, renderRows } from "./view.js";
import { mountRowsEditor, createBlankNarrationRow, rowGaps, rowLabel } from "./rows-editor.js";
import { liveNarrationSelection, mountNarration, mountVisualConnectors, mountMusicBrackets,
  normalizedTextEdit, setNarrationSelection } from "./narration-editor.js";
import { parseHoldSeconds, planVisualOnlyReorder, visualOnlyIds } from "./visual-only-actions.js";
import { mountResearchPanel, renderFootageUseShortcuts, mountOccurrenceFootage } from "./research-panel.js";
import { mountResearchStillPanel } from "./research-still-panel.js";
import { applySelectedStashTransfer, captureWholeRowStash, createStashActions, documentStashSnapshot, savedNotice } from "./stash-actions.js";
import { mountStashPanel } from "./stash-panel.js";
import { cueExcerpt } from "./footage-trim-timing.js";
import { captureSelectedDrop, captureSelectedWordsPlacement, selectedDropPlacement, selectedSpokenWords } from "./visual-selection.js";
import { sortingConflict } from "./sorting-rebase.js";
import { discussionBlockElement, mountAuthoringComments } from "./comments-authoring.js";
import { mountHistoryPanel } from "./history-panel.js";
import { mountHistoryCompare } from "./history-compare.js";
import { mountHistoryRestore } from "./history-restore.js";
import { mountClipBreaker } from "./clip-breaker.js";

const element = (id) => document.getElementById(id);
const home = element("home-view");
const homeStatus = element("home-status");
const newForm = element("new-project-form");
const newTitle = element("new-project-title");
const openForm = element("open-project-form");
const openLink = element("open-script-link");
const authoring = element("authoring-view");
const projectTitle = element("project-title");
const saveStatus = element("save-status");
const retrySave = element("retry-save");
const openSaved = element("conflict-open-saved");
const prompterDialog = element("prompter-dialog");
const prompterStatus = element("prompter-status");

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const visualCommandKinds = new Set([
  "add_visual_on_selection", "change_visual_type", "delete_visual",
  "set_visual_range", "set_on_camera_framing", "set_on_camera_framing_range", "set_research_still_credit",
  "move_visual_to_row", "attach_visual_to_words",
]);
const revisionedRowCommandKinds = new Set(["move_wordless_visual", "add_visual_to_wordless_row", "set_wall_of_text_copy",
  "reorder_visual_only", "set_visual_only_hold", "add_row_transition", "edit_row_transition", "remove_row_transition", "move_music_cue_endpoint", "create_row_audio_span", "edit_saved_row_audio", "set_visual_only_audio_match", "edit_presenter_choices", "set_quote_passage_highlight", "rename_visual_placement",
  "get_music_cue_settings", "set_music_cue_source_trim", "set_music_cue_fade_out"]);
let project;
let projectVisualHoldMs;
let activeProjectId;
let scriptDocument;
let flashVisualIds = new Set();
let visualFeedback = "";
let cardFocus = null;
let documentRevision;
let documentDigest;
let pendingDocument;
let documentSaveFailure;
let documentSaving = false;
let documentSaveTask = null;
let pendingExtras;
let extrasRunning = false;
let extrasFailure;
let documentDirty = false;
let commandQueue = Promise.resolve();
let commandsPending = 0;
let visualProjection = null;
let activeReselect = null;
let activeAttach = null;
let projectionGeneration = 0;
let projectionTimer;
let editRefused = false;
let refusedMessage = "";
let pendingNavigation = null;
let sortingActionAwaitingFocus = null;
let renderRequested = false;
let forceRender = false;
let renderTimer;
const composingRows = new Set();
const undoStack = [];
// A snapshot belongs to the first keystroke of a continuous, adjacent run.
// Boundaries are captured at input time, not after the network response.
let typingGroup = null;
let narrationCleanup = [];
let rowsCleanup;
let structuralFocus = null;
let lastSplit = null;
let pendingName;
let nameSaveFailure;
let pendingCreate;
// A created script whose rebuilt editor page has not replaced this one yet.
let createdScript;
let saveTimer;
let saving = false;
let opening = false;
let openRequest;
let conflicted = false;
let lastQuoteTarget = null;
let libraryClipAudioPlacement = null;
let selectedDropDrag;
const browserRequired = "Open the private link printed by VERA Authoring to connect this browser.";
const sessionKey = "vera.authoring.sessionProof";
let sessionProof = "";
let prompterGeneration = 0;
let prompterPreparing = false;
let prompterCreation = null;
let preparedPrompter = null;
let researchPanel;
let occurrenceFootage;
let researchStillPanel;
let sortingTrial = null;
let stashPanel;
let comments;
let historyControls;
let historyRestore;
let historyContext;
let historyDenied = false;
let stashScriptDrag = null;
let researchStashDrag = null;
let stashPickerLocation = null;
let stashNarrationTarget = null;
const savedResearchDragType = "application/x-vera-saved-research";
const libraryResearchDragType = "application/x-vera-library-stash-research";

function queueResearchStash(body, expected, label) {
  if (!expected || sortingTrial || editorDocument() !== expected) {
    setSaveStatus("The script or Stash changed. Close the picker and choose again.");
    return Promise.resolve(false);
  }
  return queueCommand((latest) => {
    if (latest !== expected) throw new Error("The script or Stash changed. Choose again.");
    return typeof body === "function" ? body(latest) : body;
  }, label, { structural: true, researchStash: true, expectedProjectId: expected.projectId });
}

/** Audio Stash actions prepare outside the shared edit queue, like direct clip
 * audio, with the host/worker budget; only the sealed-receipt commit is queued. */
async function queueResearchStashAudio(build, expected, label, clip) {
  if (!expected || sortingTrial || editorDocument() !== expected) {
    setSaveStatus("The script or Stash changed. Close the picker and choose again.");
    return false;
  }
  const projectId = expected.projectId;
  const generation = accountGeneration;
  const lifetime = projectLifetime;
  const live = liveAuthoring;
  const current = () => activeProjectId === projectId && scriptDocument?.projectId === projectId &&
    generation === accountGeneration && lifetime === projectLifetime && !lifetime?.signal.aborted &&
    live === liveAuthoring && !sortingTrial && !conflicted && !editRefused;
  // Let queued typing commit its token IDs, without reserving a queue slot.
  await commandQueue;
  if (!canEditAccount() || !current()) {
    setSaveStatus("The script or Stash changed. Choose again.");
    return false;
  }
  const basis = scriptDocument;
  let intent;
  let prepared;
  try {
    intent = build(basis);
    prepared = await authoringVisualPost("research-stash-audio-prepare", {
      timelineProjectId: projectId, document: basis, expectedDocumentRevision: basis.rowEditRevision ?? 0, ...intent,
    }, clip ? 2_300_000 : 250_000);
  } catch (error) {
    if (current()) setSaveStatus(error.message || "Research audio is unavailable.");
    return false;
  }
  if (!current() || typeof prepared.preparedReceipt !== "string" || !prepared.preparedReceipt) {
    if (current()) setSaveStatus("Research audio is unavailable.");
    return false;
  }
  return queueCommand((latest) => {
    if (!current()) throw new Error("The script or Stash changed. Choose again.");
    // The host revalidates the item, source, destination and Stash location.
    return { ...(typeof build === "function" ? build(latest) : intent), preparedReceipt: prepared.preparedReceipt };
  }, label, { structural: true, researchStash: true, expectedProjectId: projectId, clipAudioCurrent: current });
}

export async function captureLibraryResearch(source, location, expected = editorDocument()) {
  if (source.kind === "audio") {
    return queueResearchStashAudio(() => ({ action: "capture_audio", researchProjectId: source.researchProjectId,
      itemId: source.itemId, itemVersion: source.itemVersion, sourceVersion: source.sourceVersion,
      role: libraryAudioRole(source.role), location }), expected, "Add Research item to Stash", false);
  }
  if (source.kind === "clip_audio") {
    if (!window.confirm("Confirm you have rights to acquire and use this logged cut as audio only.")) return false;
    return queueResearchStashAudio(() => ({ action: "capture_clip_audio", researchProjectId: source.researchProjectId,
      clipId: source.itemId, clipVersion: source.itemVersion, authorizationConfirmed: true, location }),
    expected, "Add Research item to Stash", true);
  }
  return queueResearchStash({ action: source.kind === "quote" ? "capture_quote" : "capture_still",
    researchProjectId: source.researchProjectId, itemId: source.itemId, itemVersion: source.itemVersion,
    location }, expected, "Add Research item to Stash");
}

function appendResearchLocation(model, location) {
  const last = model?.stashResearchItems?.filter((item) =>
    item.sectionId === location.sectionId && item.noteRowId === location.noteRowId).at(-1);
  return { ...location, afterItemId: last?.id ?? null };
}

function captureQuoteBox(request) {
  const expected = editorDocument();
  return queueResearchStash({ action: "capture_quote_box", ...request,
    location: appendResearchLocation(expected, { sectionId: null, noteRowId: null }) }, expected, "Stash quote box")
    .then((ok) => { if (ok && activeProjectId === expected.projectId) stashPanel.open(); return ok; });
}

export function placeSavedResearch(item, placement, expected) {
  if (item.kind === "audio") {
    const clip = Boolean(item.source.researchClipAudio);
    if (clip && !window.confirm("Use only the verified clip audio over the selected narration? Confirm you have rights to acquire and use this logged cut. No picture or narration will be replaced.")) return Promise.resolve(false);
    const cueId = crypto.randomUUID();
    stashNarrationTarget = null;
    clearAudioTarget();
    return queueResearchStashAudio((latest) => {
      const target = placement(latest);
      if (target.kind !== "selected_words") throw new Error("Select current spoken words for audio.");
      return { action: "place", itemId: item.id, placement: target, cueId,
        acknowledgeNarrationOverlap: false, ...(clip ? { authorizationConfirmed: true } : {}) };
    }, expected, "Place saved Research item", clip);
  }
  return queueResearchStash((latest) => {
    const target = placement(latest);
    if (item.kind === "still" && !["selected_words", "unattached"].includes(target.kind)) throw new Error("Choose current narration for the saved still.");
    return { action: "place", itemId: item.id, placement: target };
  }, expected, "Place saved Research item");
}

function startResearchStashDrag(event, source, panel = source.kind === "quote" ? "footage-panel" : "research-still-panel") {
  if (!event.dataTransfer || sortingTrial || !editorDocument()) return;
  researchStashDrag = { source, model: editorDocument(), panel };
  event.dataTransfer.setData(libraryResearchDragType, source.itemId);
}

function openResearchStashPicker(kind, location, from) {
  if (sortingTrial || !editorDocument()) return;
  if (kind === "still") {
    researchPanel.close();
    stashPickerLocation = { location, model: editorDocument() };
    closeHistory(false);
    comments?.close();
    void researchStillPanel.open({ from, placement: null });
  } else {
    researchStillPanel.close();
    stashPickerLocation = { location, model: editorDocument() };
    void researchPanel.open({ from, kind: kind === "audio" ? "audio" : "quotes" });
  }
}

function addPickerResearch(source) {
  const intent = stashPickerLocation;
  const expected = intent?.model ?? editorDocument();
  const location = intent?.location ?? { sectionId: null, noteRowId: null, afterItemId: null };
  return captureLibraryResearch(source, appendResearchLocation(expected, location), expected).then((ok) => {
    if (ok && activeProjectId === expected.projectId && intent === stashPickerLocation) {
      stashPickerLocation = intent ? { location, model: editorDocument() } : null;
      stashPanel.open();
    }
    return ok;
  });
}


let accountRole = null;
let accountWriteSession = "";
let accountHold = false;
let accountEnded = false;
let accountGeneration = 0;
let accountAccess;
let projectLifetime;
let liveAuthoring;
let drawnLocked = false;
// #2046: the host waits up to two seconds for this before it locks the script.
async function finishTyping() {
  const stopAt = performance.now() + 2_000;
  const settle = async () => {
    do await new Promise(resolve => setTimeout(resolve, 20));
    while (performance.now() < stopAt && (commandsPending || extrasRunning || composingRows.size));
    return performance.now() < stopAt;
  };
  if (await settle()) await typedDrafts.save(settle);
}
const typedDrafts = trackTypedDrafts([element("script-rows"), element("stash-panel")], () => liveAuthoring?.read().document);
let scriptLock;
let collaborationPanel;
let liveSavedHead;
let observedRestoreRevision;
let observedLibraryHead;
let applyingLiveChange = false;
let liveReadReady = false;

const clipBreaker = mountClipBreaker({
  dialog: element("clip-breaker"), status: element("clip-breaker-status"),
  heading: element("music-warning-heading"),
  readBuild: (projectId, signal) => api(`/${projectId}/builds/latest-display`, "GET", undefined, signal),
  // The footer's own settings read, through this page's signed-in request.
  readPace: (projectId, signal) => readRuntimePace(async () => {
    const settings = await api(`/${projectId}/settings`, "GET", undefined, signal);
    return { ok: true, json: async () => settings };
  }, projectId),
  openResult(build, result) {
    // The verified target is an identity, not a native Resolve locator.
    result.textContent = `${build.mode === "studio" ? "Verified timeline. View it in Resolve." : "Verified import package. Import it in Resolve."} Build ${build.jobId} · Target ${build.targetId}`;
    result.hidden = false;
    result.focus();
  },
});
function captureClipBreakerSaved(document, revision, digest) {
  clipBreaker.setSaved({ projectId: activeProjectId, document, revision, digest });
}

function closeLiveAuthoring() {
  clipBreaker.stop();
  collaborationPanel?.destroy();
  collaborationPanel = undefined;
  scriptLock?.();
  scriptLock = undefined;
  typedDrafts.forget();
  projectLifetime?.abort();
  projectLifetime = undefined;
  clearTimeout(projectionTimer);
  projectionGeneration += 1;
  cancelScheduledRender();
  liveAuthoring?.close();
  liveAuthoring = liveSavedHead = undefined;
  drawnLocked = false;
  observedRestoreRevision = undefined;
  observedLibraryHead = undefined;
  liveReadReady = false;
}

// Reuse the current binding and lifetime; presence never opens another socket.
function mountLivePanel(binding, signal) {
  const root = element("script-rows");
  const panel = mountCollaborationPanel({
    root: element("collaboration-status"), binding,
    // Account metadata currently supplies verified actor IDs, not display names.
    labelForRow(id) {
      const row = scriptDocument?.activeDraft.blocks.find(item => item.id === id);
      return row ? rowLabel(row) : undefined;
    },
    labelForCard(id) {
      return [...root.querySelectorAll(".visual-card[data-slot-id]")]
        .find(card => card.dataset.slotId === id)?.getAttribute("aria-label");
    },
  });
  // A Producer's checkbox. Everyone else reads the lock beside the save status above.
  scriptLock?.();
  scriptLock = mountScriptLock(authoring, {
    state: () => {
      const { scriptLock: on, state } = binding.readState();
      return { lock: accountRole === "producer" && state !== "offline" ? { role: "producer", on: !!on } : null };
    },
    subscribe: listener => binding.subscribe(listener),
    async setScriptLock(on) {
      const response = await accountFetch(`/authoring/projects/${binding.projectId}/script-lock`, { method: "PUT",
        headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof },
        body: JSON.stringify({ locked: on }), signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
      for (const stopAt = performance.now() + 5_000; response.ok && performance.now() < stopAt;) {
        if (!!binding.readState().scriptLock === on) return true;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return false;
    },
  }, strip => root.parentElement.before(strip));
  let previous = "";
  function announce(target) {
    if (signal.aborted || binding !== liveAuthoring || accountHold) return;
    const row = target?.closest?.("[data-row-id]");
    const state = {};
    if (!document.hidden && document.hasFocus() && !sortingTrial && row && root.contains(row)) {
      state.selectedRowId = row.dataset.rowId;
      const card = target.closest(".visual-card[data-slot-id]");
      if (card?.dataset.slotId) state.selectedCardId = card.dataset.slotId;
      const editor = target.closest("[data-narration-editor]");
      if (editor && canEditAccount() && editor === document.activeElement) {
        const modelRow = binding.read().document?.activeDraft.blocks.find(item => item.id === state.selectedRowId);
        const selection = liveNarrationSelection(editor, modelRow?.text ?? "");
        if (selection) state.cursor = selection.backward ? selection.start : selection.end;
      }
    }
    const serialized = JSON.stringify(state);
    if (serialized === previous) return;
    previous = serialized;
    binding.setPresence(state);
  }
  const onTarget = event => announce(event.target);
  const onSelection = () => {
    if (document.activeElement?.matches("[data-narration-editor]")) announce(document.activeElement);
  };
  const resamplePresence = () => announce(document.activeElement);
  document.addEventListener("focusin", onTarget, { signal });
  document.addEventListener("focusout", event => announce(event.relatedTarget), { signal });
  document.addEventListener("click", onTarget, { signal });
  document.addEventListener("selectionchange", onSelection, { signal });
  document.addEventListener("visibilitychange", resamplePresence, { signal });
  window.addEventListener("focus", resamplePresence, { signal });
  window.addEventListener("blur", () => announce(null), { signal });
  return { ...panel, resamplePresence };
}

function adoptCommandDocument(basis, next, label, { draftEdit, continueUndo, groupTyping } = {}) {
  if (accountPanel.accountMode()) {
    applyingLiveChange = true;
    try {
      if (basis !== scriptDocument || !liveAuthoring?.change(basis, next, { label, draftEdit, continueUndo, groupTyping })) {
        throw new Error("The script changed while that edit was being prepared. Try again on the current script.");
      }
      scriptDocument = liveAuthoring.read().document;
    } finally { applyingLiveChange = false; }
  } else {
    scriptDocument = next;
    documentDirty = true;
  }
}

export function currentLiveAuthoring() { return liveAuthoring; }

export function acknowledgedSavedHead() {
  const live = liveAuthoring?.read();
  return {
    head: liveHeadReady() && liveSavedHead ? { ...liveSavedHead } : null,
    materialization: live?.status?.materialization ?? "unavailable",
    pending: Boolean(live?.hasUnsyncedChanges || composingRows.size || commandsPending),
    refused: Boolean(editRefused || accountHold || live?.failure),
  };
}

/** The saved head once this page has acknowledged one, other than `stale` if given. */
async function settledSavedHead(projectId, stale) {
  for (const deadline = Date.now() + 5_000; Date.now() < deadline;) {
    if (activeProjectId !== projectId) return null;
    const { head, pending, refused } = acknowledgedSavedHead();
    if (head && !pending && !refused && head.liveSequence !== stale?.liveSequence) return head;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

/** Preview the script this page shows as saved. If a colleague's edit got in first,
 * ask once more with the script the page has caught up to. #70 adds the button. */
export async function submitPreview({ mode = "free", selectedSources = [] } = {}) {
  const projectId = activeProjectId;
  // A refused request leaves nothing behind, so both attempts can share one key.
  const idempotencyKey = crypto.randomUUID();
  const send = (head) => api(`/${projectId}/builds`, "POST", { buildClass: "preview", mode,
    expectedRevision: head.revision, expectedDigest: head.digest, expectedLiveSequence: head.liveSequence,
    idempotencyKey, selectedSources, render: false, delivery: false });
  const head = await settledSavedHead(projectId);
  if (!head) throw new Error("The script is not saved yet.");
  try {
    return await send(head);
  } catch (error) {
    if (error.status !== 409 || !["stale_snapshot", "saved_head_pending"].includes(error.body?.error)) throw error;
    const newer = await settledSavedHead(projectId, head);
    if (!newer) throw error;
    return await send(newer);
  }
}

function liveHeadReady() {
  if (!accountPanel.accountMode()) return true;
  const live = liveAuthoring?.read();
  return Boolean(live?.acknowledged &&
    live.status?.materialization === "current" && liveSavedHead?.liveSequence === live.status.liveSequence &&
    liveSavedHead.revision === live.status.documentRevision && liveSavedHead.digest === live.status.documentDigest);
}

function observeLiveAuthoring(binding) {
  if (binding !== liveAuthoring || applyingLiveChange || accountHold) return;
  const live = binding.read();
  // Before anything below redraws the rows. Once all is saved and unlocked there is nothing to hand back.
  if (live.lockedOut || live.state !== "synced") typedDrafts.hold();
  else typedDrafts.release();
  const wasReady = liveReadReady;
  liveReadReady = Boolean(live.documentReady && live.document);
  if (liveReadReady && (!wasReady || JSON.stringify(scriptDocument) !== JSON.stringify(live.document))) {
    scriptDocument = live.document;
    lastSplit = null;
    clearPreparedPrompter("Save your script before exporting.");
    void refreshProjection(scriptDocument, true, visualProjection);
    scheduleRender(true);
  } else if (wasReady && !liveReadReady) {
    renderEditor();
  }
  // A lock is drawn like a read-only role, and lifted again, without a reload (#2046).
  const locked = Boolean(live.scriptLock && live.lockedOut);
  if (locked !== drawnLocked) {
    drawnLocked = locked;
    if (locked) {
      const lost = typedDrafts.unsaved();
      typedDrafts.forget();
      if (lost.length) binding.keepWords(lost);
    }
    updateAccountAccess({ role: accountRole });
    renderEditor();
  }
  const status = live.status;
  // Status carries the saved revision and its digest from the same transaction.
  // Observing it must not read /document: that endpoint deliberately flushes.
  if (status?.materialization === "current" && typeof status.documentDigest === "string") {
    documentRevision = status.documentRevision;
    documentDigest = status.documentDigest;
    liveSavedHead = { projectId: binding.projectId, revision: status.documentRevision,
      digest: status.documentDigest, liveSequence: status.liveSequence,
      materialization: status.materialization, buildable: status.buildable };
  }
  // A status can advance before the live document is acknowledged. Track the
  // last acknowledged basis separately so that the later acknowledgement also
  // refreshes an open Library, without reading the flushing /document endpoint.
  const libraryHead = liveHeadReady() ? JSON.stringify([documentRevision, documentDigest]) : undefined;
  const libraryHeadChanged = libraryHead !== undefined && libraryHead !== observedLibraryHead;
  if (libraryHeadChanged) observedLibraryHead = libraryHead;
  const restored = live.acknowledged && status?.restoreRevision !== observedRestoreRevision;
  if (libraryHeadChanged || restored) researchPanel?.update();
  if (restored) {
    observedRestoreRevision = status?.restoreRevision;
    typingGroup = null;
    researchStillPanel?.update();
    void refreshMusicWarnings();
  }
  if (status?.materialization === "current" && typeof status.documentDigest === "string" && liveHeadReady() && !live.hasUnsyncedChanges && live.documentReady && live.document) {
    captureClipBreakerSaved(live.document, status.documentRevision, status.documentDigest);
  } else if (status && status.materialization !== "current") {
    clipBreaker.setSaved(null);
  } else if (status?.materialization === "current") {
    // Do not substitute optimistic text for a saved head whose identity moved.
    clipBreaker.invalidateUnless({ projectId: binding.projectId, revision: status.documentRevision, digest: status.documentDigest });
  }
  updateUndo();
  setSaveStatus();
  // A collaborator's saved change moves the head under an open Sorting trial.
  if (sortingTrial) {
    updateSortingControls();
    scheduleSortingRebase();
  }
  comments?.sync();
}
const mayEditAccount = () => !accountPanel.accountMode() ||
  !accountHold && !accountEnded && (accountRole === "producer" || accountRole === "editor");
const canEditAccount = () => mayEditAccount() && (!accountPanel.accountMode() || !liveAuthoring?.readState().lockedOut);
const spelling = createSpellcheckController({ document, request: (projectId, method, body) =>
  api(`/${projectId}/dictionary${method === "POST" ? "/words" : ""}`, method, body) });
function syncSpelling() {
  spelling.setAccess(activeProjectId && scriptDocument?.projectId === activeProjectId && {
    projectId: activeProjectId, accessId: JSON.stringify([accountGeneration, accountRole, accountAccess?.membershipVersion, accountAccess?.admissionGeneration]),
    writable: canEditAccount() && (!accountPanel.accountMode() || liveReadReady) && !sortingTrial?.preview,
  });
}
const unmountSpellingMenu = mountSpellcheckMenu(document, spelling);
addEventListener("pagehide", event => { if (!event.persisted) { unmountSpellingMenu(); spelling.dispose(); } });
const canRename = () => !accountPanel.accountMode() || accountRole === "producer" && !accountPanel.catalogManaged();
const accountPanel = mountAccountPanel({
  root: element("account-panel"), request: api,
  onAccess: updateAccountAccess,
  onSessionEnded: () => updateAccountAccess({ denied: true, role: null }),
  beforeSignOut: () => !hasPendingDraft() ||
    window.confirm("Sign out and leave unsaved changes? They will not be sent under another account."),
});
function updateAccountAccess(access) {
  const previous = accountRole;
  accountRole = access.role;
  if (access.membershipVersion !== undefined) accountAccess = access;
  if (access.denied && !accountEnded) {
    accountEnded = true; accountHold = true; accountGeneration += 1;
    clearTimeout(saveTimer); cancelScheduledRender();
    home.hidden = true; authoring.hidden = true;
    element("account-notice").hidden = true;
    element("account-access-ended").hidden = false;
    element("account-access-ended").querySelector("h1").focus();
  } else if (access.unavailable || access.changed || ["viewer", "researcher"].includes(accountRole) && previous && !["viewer", "researcher"].includes(previous)) {
    if (!accountHold) accountGeneration += 1;
    accountHold = true;
    clearTimeout(saveTimer); cancelScheduledRender();
    const notice = element("account-notice");
    element("account-notice-title").textContent = access.unavailable ? "Access could not be verified" :
      ["viewer", "researcher"].includes(accountRole) ? `You’re now a ${accountRole === "viewer" ? "Viewer" : "Researcher"}` : "Your editing access changed";
    if (notice.hidden) { notice.hidden = false; notice.focus(); }
  }
  syncSpelling();
  if (accountHold) {
    closeLiveAuthoring();
    selectedDropDrag?.reset();
    narrationCleanup.forEach((cleanup) => cleanup()); narrationCleanup = [];
    rowsCleanup?.(); rowsCleanup = undefined;
    for (const editable of element("script-rows").querySelectorAll('[contenteditable="true"]')) editable.contentEditable = "false";
    for (const control of element("script-rows").querySelectorAll("button, input, select, textarea")) control.disabled = true;
    researchPanel?.close(); researchStillPanel?.close(); stashPanel?.close(false, true);
  } else if (previous !== accountRole && scriptDocument?.projectId === activeProjectId) renderEditor();
  projectTitle.readOnly = !canRename() || accountHold;
  for (const id of ["undo", "open-sorting", "open-stash", "open-footage"]) element(id).hidden = !canEditAccount();
  element("undo-history").closest("details").hidden = !canEditAccount();
  if (!canEditAccount()) retrySave.hidden = true;
  comments?.sync();
  syncHistory();
}
element("account-discard").addEventListener("click", async () => {
  const button = element("account-discard");
  if (commandsPending || documentSaving || saving || extrasRunning || sortingTrial?.pending) return;
  button.disabled = true;
  try {
    // Explicitly discard every refused mutation and Undo basis before a fresh read.
    accountGeneration += 1;
    pendingDocument = pendingName = pendingExtras = undefined;
    documentSaveFailure = nameSaveFailure = extrasFailure = undefined;
    documentDirty = false; editRefused = false; refusedMessage = "";
    composingRows.clear(); undoStack.length = 0;
    element("discard-edit").hidden = true;
    // A socket refusal can precede the account panel's membership update.
    // Consume that update while the old edit is still held, then reopen
    // through the normal fresh-read and write-session path. A further
    // membership change during reopening must still reinstate the hold.
    const access = await accountPanel.refreshForDiscard();
    if (!access || accountEnded) throw new ApiError(403, { error: "access_changed" });
    accountHold = false;
    await showScript(activeProjectId);
    element("account-notice").hidden = true;
    flushNavigation();
  } catch { accountHold = true; element("account-notice-title").textContent = "Couldn’t load the saved script. Try again."; }
  finally { button.disabled = false; }
});
async function accountFetch(path, options = {}) {
  // Discussion actions have their own server-side role and lease checks.
  const commentOperation = /^\/authoring\/projects\/[a-f0-9-]{36}\/comments\/operations$/iu.test(path);
  // Naming a saved version changes no words, so it goes on while the script is locked (#2046).
  const namesVersion = options.method === "POST" && /^\/authoring\/projects\/[a-f0-9-]{36}\/checkpoints$/iu.test(path);
  if (accountPanel.accountMode() && options.method && options.method !== "GET" &&
      !path.endsWith("/projection") && !path.endsWith("/prompter-export") &&
      !path.endsWith("/visual-preview") && !path.endsWith("/write-session") && path !== "/authoring/projects" &&
      !commentOperation && !(namesVersion ? mayEditAccount() : canEditAccount())) {
    throw new ApiError(403, { error: "action_not_allowed" });
  }
  const generation = accountGeneration;
  const signal = projectLifetime && !path.endsWith("/access") ?
    AbortSignal.any([projectLifetime.signal, ...(options.signal ? [options.signal] : [])]) : options.signal;
  const response = await fetch(path, { ...options, signal, headers: { ...options.headers, ...accountPanel.headers(), "X-VERA-Write-Session": accountWriteSession } });
  if (accountPanel.accountMode() && generation !== accountGeneration) {
    throw new ApiError(409, { error: "access_changed" });
  }
  if (accountPanel.accountMode() && !path.endsWith("/access") && [401, 403].includes(response.status)) {
    const refusal = await response.clone().json().catch(() => null);
    if (generation !== accountGeneration) throw new ApiError(409, { error: "access_changed" });
    // Script locks and Research cut denials leave the account's access intact.
    if (refusal?.error === "script_locked" || refusal?.code === "denied" &&
        /^\/authoring\/research-clip-audio-(?:prepare|insert)$/u.test(path)) return response;
    if (!commentOperation && options.method && options.method !== "GET") {
      updateAccountAccess({ role: accountRole, unavailable: true });
    }
    void accountPanel.refresh();
  }
  return response;
}

const editorDocument = () => sortingTrial?.document ?? scriptDocument;
const editorProjection = () => sortingTrial ? sortingTrial.projection : visualProjection;

async function api(path, method = "GET", data, observationSignal) {
  await connecting;
  try { sessionProof = localStorage.getItem(sessionKey) ?? sessionProof; } catch { /* Keep the current proof. */ }
  const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof };
  if (data) headers["Content-Type"] = "application/json";
  const response = await accountFetch(`/authoring/projects${path}`, {
    method, headers, ...(path.endsWith("/dictionary") ? { cache: "no-store" } : {}), body: data && JSON.stringify(accountPanel.accountMode() &&
      (method === "PUT" && path.endsWith("/document") || method === "POST" && /\/(?:extras-operations|restore)$/u.test(path) ||
       method === "PATCH" && /^\/[a-f0-9-]{36}$/iu.test(path))
      ? { ...data, writeSessionId: accountWriteSession } : data),
    signal: observationSignal ? AbortSignal.any([observationSignal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
  return await response.json();
}

class ApiError extends Error {
  constructor(status, body) {
    super("Project request failed.");
    this.status = status;
    this.body = body;
  }
}

const quoteTemplateDialog = element("quote-template-dialog");
const quoteTemplateChoice = element("quote-template-choice");
const quoteTemplateSave = element("quote-template-save");
const quoteTemplateStatus = element("quote-template-status");
let quoteTemplateBasis;
let quoteTemplateGeneration = 0;
const canManageQuoteTemplate = () => !accountPanel.accountMode() || accountRole === "producer" && canEditAccount();

function quoteTemplateEditable() {
  return quoteTemplateBasis && quoteTemplateBasis.projectId === activeProjectId && canManageQuoteTemplate();
}

async function openQuoteTemplate() {
  const projectId = activeProjectId;
  if (!projectId || opening) return;
  const generation = ++quoteTemplateGeneration;
  quoteTemplateBasis = undefined;
  quoteTemplateChoice.disabled = quoteTemplateSave.disabled = true;
  quoteTemplateChoice.replaceChildren();
  quoteTemplateStatus.textContent = "Loading project templates…";
  if (!quoteTemplateDialog.open) quoteTemplateDialog.showModal();
  try {
    const result = await api(`/${projectId}/quote-template-options`);
    if (generation !== quoteTemplateGeneration || projectId !== activeProjectId || !quoteTemplateDialog.open) return;
    if (result.projectId !== projectId) throw new Error("Wrong project");
    const selected = result.settings?.settings.quoteTemplateProjectRevisionId ?? "";
    quoteTemplateChoice.append(new Option("EV24 Quote Box (default)", ""));
    for (const choice of result.choices) {
      quoteTemplateChoice.append(new Option(`${choice.displayName} · ${choice.revisionLabel} (${choice.attribution} attribution)`, choice.projectRevisionId));
    }
    const unavailable = selected && !result.choices.some((choice) => choice.projectRevisionId === selected);
    if (unavailable) {
      const option = new Option("Saved template unavailable — choose a replacement", selected);
      option.disabled = true;
      quoteTemplateChoice.append(option);
    }
    quoteTemplateChoice.value = selected;
    quoteTemplateBasis = { ...result, selected };
    quoteTemplateChoice.disabled = !quoteTemplateEditable();
    quoteTemplateStatus.textContent = unavailable ? "The saved template is unavailable. New quotes cannot use it." :
      canManageQuoteTemplate() ? "" : "Only a Producer can change this project default.";
  } catch {
    if (generation === quoteTemplateGeneration && quoteTemplateDialog.open) quoteTemplateStatus.textContent = "Could not load project quote templates.";
  }
}

element("open-quote-template").addEventListener("click", () => void openQuoteTemplate());
element("quote-template-close").addEventListener("click", () => quoteTemplateDialog.close());
quoteTemplateDialog.addEventListener("close", () => {
  ++quoteTemplateGeneration;
  quoteTemplateBasis = undefined;
});
quoteTemplateChoice.addEventListener("change", () => {
  quoteTemplateSave.disabled = !quoteTemplateEditable() || quoteTemplateChoice.value === quoteTemplateBasis.selected;
});
quoteTemplateSave.addEventListener("click", async () => {
  if (!quoteTemplateEditable()) return;
  const basis = quoteTemplateBasis;
  const generation = quoteTemplateGeneration;
  const selected = quoteTemplateChoice.value;
  if (selected === basis.selected || selected && !basis.choices.some((choice) => choice.projectRevisionId === selected)) return;
  quoteTemplateChoice.disabled = quoteTemplateSave.disabled = true;
  const settings = basis.settings ? { ...basis.settings.settings, version: basis.settings.settings.version + 1 } : {
    schemaVersion: "authoring-project-settings/v1", id: crypto.randomUUID(), projectId: basis.projectId,
    version: 1, settingsHash: "",
  };
  if (selected) settings.quoteTemplateProjectRevisionId = selected;
  else delete settings.quoteTemplateProjectRevisionId;
  delete settings.settingsHash;
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(settings)));
    settings.settingsHash = "sha256:" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (generation !== quoteTemplateGeneration || !quoteTemplateEditable()) return;
    await api(`/${basis.projectId}/settings`, "PUT", {
      expectedSettingsRevision: basis.settings?.settingsRevision ?? 0, clientMutationId: crypto.randomUUID(), settings,
    });
    if (generation !== quoteTemplateGeneration || basis.projectId !== activeProjectId || !quoteTemplateDialog.open) return;
    await openQuoteTemplate();
    if (quoteTemplateBasis?.selected === selected) quoteTemplateStatus.textContent = "Saved. Existing quotes are unchanged.";
  } catch (error) {
    if (generation !== quoteTemplateGeneration || !quoteTemplateDialog.open) return;
    quoteTemplateBasis = undefined;
    quoteTemplateStatus.textContent = error.status === 409 ? "Project settings changed. Close and reopen to reload before saving." :
      "Could not save this template. Close and reopen to check availability.";
  }
});

const savedDigestPattern = /^sha256:[0-9a-f]{64}$/u;

function prompterReady() {
  return Boolean(project && activeProjectId === project.projectId && scriptDocument &&
    Number.isSafeInteger(documentRevision) && savedDigestPattern.test(documentDigest ?? "") &&
    !opening && !saving && !pendingName && !pendingCreate && !conflicted && !editRefused &&
    !documentSaving && !documentDirty && !pendingDocument && !pendingExtras && !commandsPending &&
    liveHeadReady() && !composingRows.size && !sortingTrial && projectTitle.value.trim() === project.title);
}

function currentPrompterPair() {
  return preparedPrompter && prompterReady() &&
    preparedPrompter.projectId === activeProjectId &&
    preparedPrompter.revision === documentRevision &&
    preparedPrompter.digest === documentDigest ? preparedPrompter : null;
}

function updatePrompterControls() {
  const ready = prompterReady();
  if (sortingTrial) updateSortingControls();
  else element("open-sorting").disabled = !ready;
  element("open-prompter").disabled = !ready;
  element("open-prompter").title = ready ? "Export the saved script" : "Save your script before exporting";
  element("prepare-prompter").disabled = !ready || prompterPreparing;
  const pair = currentPrompterPair();
  element("download-prompter-text").disabled = !pair;
  element("download-prompter-sidecar").disabled = !pair;
  element("prompter-ready").hidden = !pair;
}

function clearPreparedPrompter(message = "") {
  ++prompterGeneration;
  preparedPrompter = null;
  prompterStatus.textContent = message;
  updatePrompterControls();
}

function prompterDiagnostics(error) {
  if (error?.status === 409) return "The saved script changed. Reload the script, finish saving and prepare again.";
  if (error?.status === 422) {
    const diagnostics = error.body?.diagnostics;
    if (Array.isArray(diagnostics) && diagnostics.length) {
      return `Prompter validation failed: ${diagnostics.map((item) =>
        typeof item?.message === "string" ? item.message : String(item?.code ?? "Invalid script")).join("; ")}`;
    }
    return "Prompter validation failed. The saved script couldn’t be read. Reload the script and try again.";
  }
  if (error?.status === 401 || error?.status === 403) return "Access to this saved script was refused. Reconnect your browser or check permissions.";
  if (error?.status === 404) return "The saved script is no longer available. Reload to check its status.";
  return "Couldn’t prepare the prompter files. Check the saved script and the local service, then try again.";
}

async function preparePrompter() {
  if (prompterPreparing) return;
  clearPreparedPrompter();
  // Queued edits and their saves must settle before we pin a saved head;
  // never fall back to the current, potentially unsaved, browser document.
  await commandQueue;
  if (!prompterReady() || !prompterDialog.open) {
    prompterStatus.textContent = "Save your script before preparing an export.";
    return;
  }
  const projectId = activeProjectId;
  const revision = documentRevision;
  const digest = documentDigest;
  const generation = prompterGeneration;
  prompterPreparing = true;
  prompterStatus.textContent = `Preparing saved revision ${revision}…`;
  updatePrompterControls();
  const current = () => generation === prompterGeneration && prompterDialog.open &&
    prompterReady() && activeProjectId === projectId &&
    documentRevision === revision && documentDigest === digest;
  try {
    const request = {
      expectedRevision: revision, expectedDigest: digest,
      settings: {
        includeSectionNavigation: element("prompter-sections").checked,
        includeBeatNumbers: element("prompter-beats").checked,
      },
    };
    if (!accountPanel.accountMode() || accountRole === "editor" || accountRole === "producer") {
      const key = JSON.stringify([projectId, request]);
      if (prompterCreation?.key !== key) prompterCreation = { key, id: crypto.randomUUID() };
      Object.assign(request, { make: true, creationId: prompterCreation.id });
    }
    const pair = await api(`/${projectId}/prompter-export`, "POST", request);
    if (!current()) return;
    if (pair.projectId !== projectId || pair.revision !== revision || pair.digest !== digest ||
        typeof pair.text !== "string" || typeof pair.sidecarJson !== "string" ||
        !savedDigestPattern.test(pair.textSha256) || !savedDigestPattern.test(pair.sidecarSha256)) {
      throw new Error("Invalid saved prompter export response");
    }
    prompterCreation = null;
    preparedPrompter = Object.freeze({ projectId, revision, digest,
      text: pair.text, sidecarJson: pair.sidecarJson,
      textSha256: pair.textSha256, sidecarSha256: pair.sidecarSha256 });
    element("prompter-snapshot").textContent = `Saved revision ${revision} · ${digest}`;
    element("prompter-text-hash").textContent = pair.textSha256;
    element("prompter-sidecar-hash").textContent = pair.sidecarSha256;
    prompterStatus.textContent = pair.text ? "Both files are ready to download separately." :
      "This saved script has no spoken narration. The empty text and matching sidecar are ready.";
  } catch (error) {
    if (current()) prompterStatus.textContent = prompterDiagnostics(error);
  } finally {
    prompterPreparing = false;
    updatePrompterControls();
  }
}

function downloadPrompter(kind) {
  const pair = currentPrompterPair();
  if (!pair) return;
  const content = kind === "text" ? pair.text : pair.sidecarJson;
  const file = kind === "text" ? "txt" : "beats.json";
  const objectUrl = URL.createObjectURL(new Blob([content], { type: kind === "text" ?
    "text/plain;charset=utf-8" : "application/json;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = `vera-prompter-r${pair.revision}.${file}`;
  link.click();
  // Chrome must have time to take the blob before its object URL is revoked.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

element("open-prompter").addEventListener("click", () => {
  if (!prompterReady()) return;
  clearPreparedPrompter();
  prompterDialog.showModal();
  element("prepare-prompter").focus();
});
element("close-prompter").addEventListener("click", () => prompterDialog.close());
prompterDialog.addEventListener("close", () => {
  clearPreparedPrompter();
  // Native close is queued. Preserve focus if the user has already moved it.
  const active = document.activeElement;
  if (!active || active === document.body || prompterDialog.contains(active)) element("open-prompter").focus();
});
for (const name of ["prompter-sections", "prompter-beats"]) {
  element(name).addEventListener("change", () => clearPreparedPrompter("Settings changed. Prepare again to download the new files."));
}
element("prepare-prompter").addEventListener("click", () => { void preparePrompter(); });
element("download-prompter-text").addEventListener("click", () => downloadPrompter("text"));
element("download-prompter-sidecar").addEventListener("click", () => downloadPrompter("sidecar"));

function viewPreference(id, property, defaultValue) {
  const input = element(id);
  const key = `vera.authoring.${id}`;
  try { input.value = localStorage.getItem(key) ?? String(defaultValue); } catch {
    input.value = String(defaultValue);
  }
  const update = () => {
    const percent = Number(input.value);
    document.documentElement.style.setProperty(property, String(percent / 100));
    if (id === "thumbnail-size") document.documentElement.dataset.thumbnailScale = String(percent);
    input.setAttribute("aria-valuetext", `${percent}%`);
    const output = authoring.querySelector(`output[for="${id}"]`);
    if (output) output.value = `${percent}%`;
  };
  input.addEventListener("input", () => {
    update();
    try { localStorage.setItem(key, input.value); } catch { /* Current tab still scales. */ }
  });
  update();
}

viewPreference("authoring-size", "--authoring-zoom", 100);
viewPreference("thumbnail-size", "--thumbnail-scale", 22);

const classicEntry = location.pathname === "/classic";
const editorEntry = classicEntry ? "/classic" : "/";
function projectLink(projectId) {
  return `${editorEntry}?project=${projectId}`;
}

const otherEditor = element("other-editor");
otherEditor.textContent = classicEntry ? "Use rebuilt Authoring" : "Use classic Authoring for Prompter, Clip Breaker, audio beds and managing members";
element("project-home").href = editorEntry;

function readProjectId(text) {
  let candidate = text.trim();
  if (!uuid.test(candidate)) {
    try {
      const url = new URL(candidate, location.origin);
      candidate = url.origin === location.origin && ["/", "/classic", "/next", "/next/"].includes(url.pathname) ?
        url.searchParams.get("project") ?? url.searchParams.get("open") ?? "" : "";
    } catch { return null; }
  }
  return uuid.test(candidate) ? candidate.toLowerCase() : null;
}

async function showScript(projectId) {
  spelling.setAccess(null);
  if (quoteTemplateDialog.open) quoteTemplateDialog.close();
  selectedDropDrag?.reset();
  await connecting;
  if (liveAuthoring && composingRows.size) {
    narrationCleanup.forEach((cleanup) => cleanup());
    narrationCleanup = [];
  }
  closeLiveAuthoring();
  const lifetime = projectLifetime = new AbortController();
  const generationForProject = ++accountGeneration;
  if (activeProjectId !== projectId) {
    if (accountPanel.accountMode()) authoring.hidden = true;
    accountEnded = false;
    accountHold = false;
    accountAccess = undefined;
    accountRole = null;
    element("account-notice").hidden = true;
    element("account-access-ended").hidden = true;
  }
  activeProjectId = projectId;
  historyDenied = false;
  syncHistory();
  comments?.sync();
  await accountPanel.setProject(projectId);
  lifetime.signal.throwIfAborted();
  if (accountEnded || accountHold) throw new ApiError(403, { error: "access_changed" });
  accountWriteSession = "";
  if (accountPanel.accountMode() && canEditAccount()) {
    const { writeSessionId } = await api(`/${projectId}/write-session`, "POST", {});
    lifetime.signal.throwIfAborted();
    accountWriteSession = writeSessionId;
  }
  sortingTrial = null;
  setSortingMode(false);
  clearPreparedPrompter();
  if (prompterDialog.open) prompterDialog.close();
  const [{ project: savedProject }, savedScript, { milliseconds }] = await Promise.all([
    api(`/${projectId}`), api(`/${projectId}/document`), api(`/${projectId}/visual-hold-default`),
  ]);
  lifetime.signal.throwIfAborted();
  if (accountPanel.accountMode()) {
    const binding = await openLiveAuthoring({ ...accountAccess, projectId,
      csrfToken: accountPanel.headers()["X-VERA-CSRF"] }, generationForProject, {
      signal: lifetime.signal, beforeLock: finishTyping,
      onAccessEnded(denied) {
        updateAccountAccess({ role: denied ? null : accountRole, denied, changed: !denied });
        void accountPanel.refresh();
      },
    });
    lifetime.signal.throwIfAborted();
    liveAuthoring = binding;
    liveSavedHead = { projectId, revision: savedScript.revision, digest: savedScript.digest };
  } else {
    // Local commands can supersede the initial projection while it loads.
    scriptDocument = savedScript.document;
  }
  lastQuoteTarget = null;
  projectVisualHoldMs = milliseconds;
  flashVisualIds = new Set();
  visualFeedback = "";
  documentRevision = savedScript.revision;
  documentDigest = savedScript.digest;
  // Finish the initial projection before exposing editable rows. Otherwise a
  // late projection response remounts the entire row list just as the user
  // selects words, composes text or reaches for an Add row control.
  const generation = ++projectionGeneration;
  clearTimeout(projectionTimer);
  let projection = null;
  try {
    projection = await fetchProjection(savedScript.document);
  } catch {
    // Projection is derived decoration; an unavailable service must not block
    // access to the saved script.
  }
  lifetime.signal.throwIfAborted();
  if (generation !== projectionGeneration) return;
  if (liveAuthoring) scriptDocument = savedScript.document;
  visualProjection = projection;
  undoStack.length = 0;
  typingGroup = null;
  lastSplit = null;
  structuralFocus = null;
  activeReselect = null;
  activeAttach = null;
  occurrenceFootage?.close(false);
  researchPanel?.close();
  researchStillPanel?.close();
  stashPanel?.close(false, true);
  stashPickerLocation = null;
  researchStashDrag = null;
  stashNarrationTarget = null;
  renderEditor();
  updateUndo();
  project = savedProject;
  activeProjectId = projectId;
  // The catalog's name is the project's one name; the script's own title is only its first copy.
  const shownTitle = accountPanel.catalogManaged() ? project.title : savedScript.document.title;
  element("script-title").textContent = shownTitle;
  document.title = `${shownTitle} · VERA Authoring`;
  projectTitle.value = project.title;
  openSaved.href = projectLink(projectId);
  history.replaceState(null, "", projectLink(projectId));
  element("project-home").href = `${editorEntry}?open=${projectId}`;
  home.hidden = true;
  authoring.hidden = false;
  clipBreaker.start({ projectId, ...savedScript }, lifetime.signal);
  if (liveAuthoring) {
    const binding = liveAuthoring;
    binding.subscribe(() => observeLiveAuthoring(binding));
    collaborationPanel = mountLivePanel(binding, lifetime.signal);
    observeLiveAuthoring(binding);
  }
  setSaveStatus("Saved");
  if (accountPanel.accountMode()) updateAccountAccess({ role: accountRole });
  element("script-title").focus();
  void refreshMusicWarnings();
}

const musicWarningLabels = {
  MUSIC_SOURCE_SHORTER: "Sound ends early",
  MUSIC_FILE_MISSING: "Sound file missing",
  MUSIC_SPAN_INVALID: "Sound can’t be placed",
  MUSIC_SETTINGS_UNSUPPORTED: "Sound settings aren’t supported",
  SPEECH_OVER_NARRATION: "Speech over narration",
  MORE_MUSIC_WARNINGS: "Additional warnings",
};
let musicWarningRequest = 0;

async function refreshMusicWarnings() {
  if (!activeProjectId) return;
  const projectId = activeProjectId;
  const request = ++musicWarningRequest;
  const current = () => projectId === activeProjectId && request === musicWarningRequest;
  const status = element("music-warning-status");
  const list = element("music-warning-list");
  try {
    const { report } = await api(`/${projectId}/music-warnings`);
    if (!current()) return;
    list.replaceChildren();
    if (!report) {
      status.textContent = "No completed build report is available for this project yet.";
      return;
    }
    const warnings = report.musicWarnings;
    const overflow = warnings.some((warning) => warning.code === "MORE_MUSIC_WARNINGS");
    const version = report.documentRevision === documentRevision ? "saved script" : "earlier script version";
    status.textContent = `Build ${report.buildId.slice(0, 8)} · ${version} · ` +
      (overflow ? "sound warnings." : warnings.length ? `${warnings.length} sound warning${warnings.length === 1 ? "" : "s"}.` : "no sound warnings.");
    for (const warning of warnings) {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = `${musicWarningLabels[warning.code] ?? "Sound warning"}: `;
      item.append(label, document.createTextNode(warning.message));
      list.append(item);
    }
  } catch {
    if (!current()) return;
    list.replaceChildren();
    status.textContent = "Latest build warnings could not be loaded.";
  }
}

window.addEventListener("focus", () => { void refreshMusicWarnings(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refreshMusicWarnings();
});

function renderEditor() {
  syncSpelling();
  if (liveAuthoring && liveReadReady && !sortingTrial && composingRows.size) {
    scheduleRender(true);
    return;
  }
  // A projection-only redraw may replace the DOM without changing the saved
  // words. Recompute the range after mounting, rather than retiring its identity.
  selectedDropDrag?.beforeRedraw();
  stashPanel?.update();
  const root = element("script-rows");
  const model = editorDocument();
  if (sortingTrial?.preview || !canEditAccount() || accountPanel.accountMode() && !liveReadReady) {
    narrationCleanup.forEach((cleanup) => cleanup());
    narrationCleanup = [];
    rowsCleanup?.();
    rowsCleanup = undefined;
    renderRows(root, model, { projection: editorProjection(), quotePicture: researchPlacedQuotePictureGet,
      lowerThird: { pinned: pinnedLowerThird } });
    selectedDropDrag?.afterRedraw();
    comments?.paint();
    collaborationPanel?.resamplePresence();
    return;
  }
  const requestedFocus = structuralFocus;
  structuralFocus = null;
  const requestedCardFocus = cardFocus;
  cardFocus = null;
  const active = document.activeElement;
  const focusedCard = active?.matches("[data-footage-use]") ? active.closest("[data-footage-placement]") : null;
  const highlightedCard = root.querySelector(".visual-card--footage-use-target");
  const rowId = active?.matches("[data-narration-editor]") ? active.closest("[data-row-id]")?.dataset.rowId : null;
  const framingFocus = active?.matches("[data-visual-framing]") ? {
    rowId: active.closest("[data-row-id]")?.dataset.rowId,
    slotId: active.closest("[data-slot-id]")?.dataset.slotId,
    framing: active.dataset.visualFraming,
  } : null;
  const bracketFocus = active?.matches("[data-range-slot]") ? {
    rowId: active.closest("[data-row-id]")?.dataset.rowId,
    slotId: active.dataset.rangeSlot,
    edge: active.dataset.rangeEdge,
  } : null;
  const musicFocus = active?.matches("[data-music-cue]") ? {
    cueId: active.dataset.musicCue, endpoint: active.dataset.musicEndpoint,
  } : null;
  const audioFocus = active?.matches("[data-audio-cue]") ? {
    cueId: active.dataset.audioCue, endpoint: active.dataset.audioEndpoint,
  } : null;
  const reselectFocus = active?.matches("[data-reselect-open]") ? {
    rowId: active.closest("[data-row-id]")?.dataset.rowId,
    slotId: active.closest("[data-slot-id]")?.dataset.slotId,
    opener: active.dataset.reselectOpen,
  } : null;
  const transitionFocus = active?.matches("[data-row-transition]")
    ? active.closest("[data-row-gap]")?.dataset.rowGap : null;
  let caret = null;
  let liveSelection = null;
  if (rowId && liveAuthoring && !sortingTrial) {
    const row = model.activeDraft.blocks.find((item) => item.id === rowId);
    liveSelection = liveNarrationSelection(active, row?.text ?? "");
  } else if (rowId && document.getSelection()?.rangeCount) {
    const selection = document.getSelection().getRangeAt(0);
    const prefix = selection.cloneRange();
    prefix.selectNodeContents(active);
    prefix.setEnd(selection.endContainer, selection.endOffset);
    caret = prefix.toString().length;
  }
  narrationCleanup.forEach((cleanup) => cleanup());
  narrationCleanup = [];
  renderRows(root, model, {
    projection: editorProjection(), visualCommand: queueVisualCommand, reselect: beginReselect,
    attach: beginAttach, attaching: activeAttach,
    addWordless: addWordlessVisual, projectVisualHoldMs, allowStash: true,
    wallCopyEdit: editWallCopy, wallCopyScope: sortingTrial ?? accountGeneration,
    matchAudio: sortingTrial ? undefined : matchVisualAudio,
    lowerThird: { pinned: pinnedLowerThird, edit: sortingTrial ? undefined : editLowerThird },
    quoteBoxEdit: sortingTrial ? undefined : queueResearchQuoteBoxEdit,
    quoteBoxRangeEdit: sortingTrial ? undefined : queueQuoteBoxRangeEdit,
    quoteBoxStash: sortingTrial ? undefined : captureQuoteBox,
    quotePicture: researchPlacedQuotePictureGet,
    flashIds: flashVisualIds,
  });
  if (!sortingTrial) renderFootageUseShortcuts(root, model, { focusedCard, highlightedCard });
  occurrenceFootage?.observeCards(root);
  occurrenceFootage?.update();
  flashVisualIds = new Set();
  narrationCleanup.push(mountVisualCardMenus(root,
    (command, label, focus) => queueCommand(command, label, { structural: true, cardFocus: focus }),
    stashVisual));

  narrationCleanup.push(mountVisualCardDragging(root));
  if (!sortingTrial) narrationCleanup.push(mountResearchDragging(root));
  narrationCleanup.push(mountWordlessControls(root));
  rowsCleanup = mountRowsEditor(root, model, {
    createBlankRow: createBlankNarrationRow,
    allowMusic: !sortingTrial,
    audioProjects: () => researchCatalogGet(),
    audioChoices: researchAudioGet,
    musicSettings: async (basis, cueId) => {
      if (!await waitForDocumentSave() || scriptDocument !== basis) throw new Error("The script changed. Select the music cue again.");
      const result = await applyBrowserCommand(basis, { kind: "get_music_cue_settings", cueId, expectedRevision: basis.rowEditRevision ?? 0 });
      return result.settings;
    },
    command: (command, label) => queueCommand(command, label, { structural: true }),
    stashRow: async (rowId) => {
      const ok = await stashActions.stashRow(rowId);
      if (ok) stashPanel.open();
      return ok;
    },
    stashGroup,
    onRowDrag(rowIds) {
      stashScriptDrag = rowIds ? { kind: "rows", rowIds, snapshot: model } : null;
    },
  });
  root.querySelectorAll('.script-row .narration-cell').forEach((cell) => {
    narrationCleanup.push(mountNarration(cell, model, queueCommand, {
      projection: projectedPrimaryRow(cell.closest("[data-row-id]")?.dataset.rowId),
      visualCommand: queueVisualCommand,
      reselect: activeReselect?.rowId === cell.closest("[data-row-id]")?.dataset.rowId ? activeReselect : null,
      cancelReselect,
      commitReselect,
      previewReselect,
      attaching: activeAttach?.rowId === cell.closest("[data-row-id]")?.dataset.rowId ? activeAttach : null,
      finishAttach, cancelAttach,
      watchLiveText: sortingTrial ? undefined : liveAuthoring?.watchRowText,
      textRefused: () => editRefused,
      compositionChange(rowId, active) {
        if (active) { composingRows.add(rowId); clearPreparedPrompter("Save your script before exporting."); }
        else { composingRows.delete(rowId); scheduleRender(); }
        updatePrompterControls();
      },
      requestRender: scheduleRender,
      chooseFootage: sortingTrial ? undefined : openFootageForWords,
      chooseStill: sortingTrial ? undefined : openStillForWords,
      chooseGraphic: sortingTrial ? undefined : openLowerThird,
      commentWords: accountPanel.accountMode() && !accountHold ? (...args) => comments?.words(...args) : undefined,
      stashWords(rowId, selection, displayedText) {
        const row = editorDocument()?.activeDraft.blocks.find((item) => item.id === rowId);
        if (row?.text !== displayedText) {
          setSaveStatus("Finish saving the current narration before stashing words.");
          return;
        }
        const projectId = activeProjectId;
        void stashActions.stashWords(rowId, selection).then((ok) => {
          if (ok && activeProjectId === projectId) stashPanel.open();
        });
      },
    }));
  });
  if (sortingTrial) decorateSortingRows(root, model);
  else narrationCleanup.push(mountMusicBrackets(root, model,
    (command, label) => queueCommand(command, label, { structural: true })));
  comments?.paint();
  if (requestedCardFocus) {
    const row = [...root.querySelectorAll("[data-row-id]")]
      .find((item) => item.dataset.rowId === requestedCardFocus.rowId);
    const card = [...(row?.querySelectorAll(".visual-card") ?? [])]
      .find((item) => item.dataset.slotId === requestedCardFocus.slotId);
    (card?.querySelector("[data-visual-action-trigger]") ??
      row?.querySelector("[data-visual-action-trigger]") ??
      row?.querySelector(".visual-card"))?.focus();
    selectedDropDrag?.afterRedraw();
    collaborationPanel?.resamplePresence();
    return;
  }
  const targetRowId = requestedFocus?.rowId ?? rowId;
  const targetCaret = requestedFocus?.offset ?? liveSelection?.start ?? caret;
  if (targetRowId && targetCaret !== null) {
    const row = [...root.querySelectorAll("[data-row-id]")].find((item) => item.dataset.rowId === targetRowId);
    const editor = row?.querySelector("[data-narration-editor]");
    if (editor) {
      editor.focus();
      setNarrationSelection(editor, targetCaret, requestedFocus ? targetCaret : liveSelection?.end ?? targetCaret,
        !requestedFocus && liveSelection?.backward);
    }
  }
  if (framingFocus) {
    const button = [...root.querySelectorAll("[data-visual-framing]")].find((item) =>
      item.dataset.visualFraming === framingFocus.framing &&
      item.closest("[data-row-id]")?.dataset.rowId === framingFocus.rowId &&
      item.closest("[data-slot-id]")?.dataset.slotId === framingFocus.slotId);
    button?.focus();
  }
  if (bracketFocus) {
    const handle = [...root.querySelectorAll("[data-range-slot]")].find((item) =>
      item.dataset.rangeSlot === bracketFocus.slotId && item.dataset.rangeEdge === bracketFocus.edge &&
      item.closest("[data-row-id]")?.dataset.rowId === bracketFocus.rowId);
    handle?.focus();
  }
  if (musicFocus) [...root.querySelectorAll("[data-music-cue]")].find(button =>
    button.dataset.musicCue === musicFocus.cueId && button.dataset.musicEndpoint === musicFocus.endpoint)?.focus();
  if (audioFocus) [...root.querySelectorAll("[data-audio-cue]")].find(button =>
    button.dataset.audioCue === audioFocus.cueId && button.dataset.audioEndpoint === audioFocus.endpoint)?.focus();
  if (reselectFocus) focusReselectOpener(reselectFocus);
  if (transitionFocus) {
    const divider = [...root.querySelectorAll("[data-row-gap]")]
      .find((item) => item.dataset.rowGap === transitionFocus);
    (divider?.querySelector("[data-row-transition]") ?? divider?.querySelector("[data-row-add]"))?.focus();
  }
  selectedDropDrag?.afterRedraw();
  collaborationPanel?.resamplePresence();
}

async function stashGroup(rowIds) {
  const expected = captureWholeRowStash(editorDocument(), rowIds);
  if (!expected) return false;
  const ok = await queueCommand((current) => {
    if (JSON.stringify(captureWholeRowStash(current, rowIds)) !== JSON.stringify(expected)) {
      throw new Error("The selected rows or their Stash location changed.");
    }
    return { kind: "stash_group_rows", rowIds, bundleId: crypto.randomUUID(),
      groupId: crypto.randomUUID(), sectionId: null, parentRowId: null, afterRowId: null };
  }, "Stash group", { structural: true });
  if (ok && expected.projectId === activeProjectId) stashPanel.open();
  return ok;
}

async function stashVisual(rowId, slotId) {
  const expected = editorDocument();
  const ok = await queueCommand((current) => {
    if (current !== expected) throw new Error("The visual or its Stash location changed.");
    return { kind: "stash_visual", rowId, slotId, bundleId: crypto.randomUUID(),
      stashRowId: crypto.randomUUID(), sectionId: null, parentRowId: null, afterRowId: null };
  }, "Stash visual", { structural: true });
  if (ok && expected.projectId === activeProjectId) stashPanel.open();
}

function beginAttach(rowId, slotId) {
  const row = editorDocument()?.activeDraft.blocks.find((item) => item.id === rowId);
  if (row?.type !== "narration" || !row.unattachedVisuals?.some((item) => item.slotId === slotId)) {
    setSaveStatus("The visual is no longer waiting for words.");
    return;
  }
  activeReselect = null;
  activeAttach = { rowId, slotId, projectId: activeProjectId };
  renderEditor();
  const editor = [...element("script-rows").querySelectorAll("[data-narration-editor]")]
    .find((item) => item.closest("[data-row-id]")?.dataset.rowId === rowId);
  editor?.focus();
  setSaveStatus("Select the spoken words for this visual, then choose Attach visual. Esc cancels.");
}

function cancelAttach() {
  if (!activeAttach) return;
  activeAttach = null;
  renderEditor();
  setSaveStatus("Attach cancelled. The visual is still waiting for words.");
}

function finishAttach(state) {
  if (activeAttach !== state) return;
  activeAttach = null;
  renderEditor();
}

function addWordlessVisual(rowId, visualType) {
  const projectId = activeProjectId;
  const payloadId = crypto.randomUUID();
  const slotId = crypto.randomUUID();
  void queueCommand((latest) => {
    if (projectId !== activeProjectId || latest.projectId !== projectId) throw new Error("The project changed before adding the picture.");
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
    if (visualType === "wall_of_text" && !canAddWallOfText(row, latest.rowTransitions)) {
      throw new Error("Add Wall of Text only to an empty row without a transition.");
    }
    if (row?.type !== "visual_only" &&
        !(row?.type === "narration" && row.text === "" && row.tokens.length === 0 && !row.plainDirection)) {
      throw new Error("Add pictures only to rows without narration.");
    }
    return { kind: "add_visual_to_wordless_row", rowId, payloadId, slotId, visualType };
  }, "Add visual", { structural: true });
}

function editWallCopy({ rowId, payloadId, previousText, text }) {
  if (text === previousText) return Promise.resolve(false);
  const projectId = activeProjectId;
  return queueCommand((latest) => {
    if (activeProjectId !== projectId || latest.projectId !== projectId) {
      throw new Error("The project changed before saving the Wall of Text.");
    }
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
    if (row?.type !== "visual_only" || !isWallOfText(row.payload) ||
        row.payload.payloadId !== payloadId || row.payload.source.text !== previousText) {
      throw new Error("The Wall of Text changed. Open the current copy before editing again.");
    }
    return { kind: "set_wall_of_text_copy", rowId, payloadId, text };
  }, "Edit Wall of Text copy", { structural: true });
}

function matchVisualAudio(rowId, payloadId, cueId, previousCueId) {
  const projectId = activeProjectId;
  return queueCommand((latest) => {
    if (activeProjectId !== projectId) throw new Error("The project changed before matching the hold.");
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId && item.type === "visual_only");
    const visual = row && [row, ...(row.additionalVisuals ?? [])].find((item) => item.payload.payloadId === payloadId);
    if (!visual || (visual.visualOnlyTiming.matchAudioDuration?.cueId ?? null) !== previousCueId) {
      throw new Error("The picture or its music match changed. Choose again.");
    }
    return { kind: "set_visual_only_audio_match", rowId, payloadId, cueId };
  }, cueId === null ? "Clear audio duration match" : "Match audio duration", { structural: true });
}

function mountWordlessControls(root) {
  const commitHold = (input) => {
    if (input.dataset.holdCommitting) return;
    const rowId = input.closest("[data-row-id]")?.dataset.rowId;
    const payloadId = input.dataset.visualHold;
    if (!rowId || !payloadId) return;
    const seconds = parseHoldSeconds(input.value);
    if (seconds === null) {
      input.value = input.dataset.savedSeconds;
      setSaveStatus(`Hold must be a positive number of seconds (up to three decimal places). Kept ${input.dataset.savedSeconds} s.`);
      return;
    }
    if (seconds === Number(input.dataset.savedSeconds)) {
      input.value = input.dataset.savedSeconds;
      return;
    }
    input.dataset.holdCommitting = "true";
    const projectId = activeProjectId;
    void queueCommand((latest) => {
      if (projectId !== activeProjectId) throw new Error("The project changed before saving the hold.");
      const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
      if (!visualOnlyIds(row)?.includes(payloadId)) throw new Error("The picture is no longer in the row.");
      return { kind: "set_visual_only_hold", rowId, payloadId, holdSeconds: seconds };
    }, "Set visual hold", { structural: true }).then((ok) => {
      if (input.isConnected) {
        delete input.dataset.holdCommitting;
        if (!ok) input.value = input.dataset.savedSeconds;
      }
    });
  };
  const onKeydown = (event) => {
    const input = event.target.closest("[data-visual-hold]");
    if (input && event.key === "Enter") {
      event.preventDefault();
      commitHold(input);
    } else if (input && event.key === "Escape") {
      event.preventDefault();
      input.value = input.dataset.savedSeconds;
      input.blur();
    } else if (event.key === "Escape") {
      const menu = event.target.closest(".visuals-wordless-choices");
      if (menu && !menu.hidden) {
        event.preventDefault();
        event.stopPropagation();
        menu.hidden = true;
        const trigger = menu.previousElementSibling;
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }
    }
  };
  const onBlur = (event) => {
    const input = event.target.closest("[data-visual-hold]");
    if (input) commitHold(input);
  };
  root.addEventListener("keydown", onKeydown);
  root.addEventListener("focusout", onBlur);
  return () => {
    root.removeEventListener("keydown", onKeydown);
    root.removeEventListener("focusout", onBlur);
  };
}

// Native picture dragging is deliberately independent of rows-editor's row
// handle and gap drag state. No model edit occurs before a valid cross-row drop.
function mountVisualCardDragging(root) {
  let dragging = null;
  let target = null;
  let reorderMarker = null;
  const clear = () => {
    target?.classList.remove("script-row--visual-drop-target");
    reorderMarker?.classList.remove("visual-card--reorder-before");
    root.querySelectorAll(".visual-card--dragging").forEach((card) => card.classList.remove("visual-card--dragging"));
    if (dragging) stashScriptDrag = null;
    dragging = null;
    target = null;
    reorderMarker = null;
  };
  const rowFor = (id, doc = editorDocument()) => doc?.activeDraft.blocks.find((row) => row.id === id);
  const onStart = (event) => {
    if (event.target.closest("button, input, [contenteditable]")) return;
    const card = event.target.closest("[data-visual-drag]");
    const rowId = card?.closest("[data-row-id]")?.dataset.rowId;
    const row = rowFor(rowId);
    if (!card || !event.dataTransfer || !row || isWallOfText(row.payload) ||
        row.type !== "narration" && row.type !== "visual_only") return;
    const slotId = card.dataset.slotId;
    const payloadId = card.dataset.payloadId;
    const content = row.type === "narration" && (row.primaryVisualSequence?.slots.some((slot) =>
      slot.kind === "content" && slot.id === slotId && slot.payload.kind === "visual") ||
      row.unattachedVisuals?.some((item) => item.slotId === slotId && item.payload.kind === "visual"));
    if (row.type === "narration" && !content || row.type === "visual_only" &&
      (!payloadId || !visualOnlyIds(row)?.includes(payloadId))) return;
    dragging = { rowId, slotId, payloadId, projectId: activeProjectId, sourceType: row.type };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-vera-visual", "picture");
    if (row.type === "narration") {
      stashScriptDrag = { kind: "visual", rowId, slotId, payloadId, snapshot: editorDocument() };
    } else if (!row.additionalVisuals?.length) {
      stashScriptDrag = { kind: "rows", rowIds: [rowId], snapshot: editorDocument() };
      event.dataTransfer.setData("application/x-vera-script-rows", "rows");
    }
    if (stashScriptDrag) event.dataTransfer.setDragImage(card, -12, -12);
    card.classList.add("visual-card--dragging");
  };
  const destination = (event) => {
    const row = event.target.closest(".script-row");
    const id = row?.dataset.rowId;
    const model = rowFor(id);
    return dragging && id && (id !== dragging.rowId || dragging.sourceType === "visual_only") &&
      (model?.type === "narration" || model?.type === "visual_only" && !isWallOfText(model.payload)) ? row : null;
  };
  const reorderBefore = (event, row) => {
    const card = event.target.closest(".visual-card[data-payload-id]");
    if (!card || !row.contains(card)) return null;
    const box = card.getBoundingClientRect();
    if (event.clientY <= box.top + box.height / 2) return card.dataset.payloadId;
    return card.nextElementSibling?.matches(".visual-card[data-payload-id]")
      ? card.nextElementSibling.dataset.payloadId : null;
  };
  const onOver = (event) => {
    if (!dragging) return;
    const next = destination(event);
    reorderMarker?.classList.remove("visual-card--reorder-before");
    reorderMarker = null;
    if (target !== next) {
      target?.classList.remove("script-row--visual-drop-target");
      target = next;
      target?.classList.add("script-row--visual-drop-target");
    }
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    if (next.dataset.rowId === dragging.rowId) {
      const before = reorderBefore(event, next);
      reorderMarker = before ? [...next.querySelectorAll(".visual-card[data-payload-id]")]
        .find((card) => card.dataset.payloadId === before) : null;
      reorderMarker?.classList.add("visual-card--reorder-before");
    }
    event.dataTransfer.dropEffect = "move";
  };
  const onDrop = (event) => {
    if (!dragging) return;
    const next = destination(event);
    const from = dragging;
    const before = next && next.dataset.rowId === from.rowId ? reorderBefore(event, next) : null;
    clear();
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    const destinationId = next.dataset.rowId;
    if (destinationId === from.rowId) {
      // A drop back in its original position is cancellation, not a refused
      // model edit or a new Undo entry.
      if (!planVisualOnlyReorder(rowFor(from.rowId), from.payloadId, before)) return;
      const projectId = from.projectId;
      void queueCommand((latest) => {
        if (activeProjectId !== projectId) throw new Error("The project changed during the reorder.");
        const source = rowFor(from.rowId, latest);
        const plan = !isWallOfText(source?.payload) && planVisualOnlyReorder(source, from.payloadId, before);
        if (!plan) throw new Error("The visual order was unchanged or is no longer available.");
        return plan;
      }, "Reorder visuals", { structural: true });
      return;
    }
    const freshSlotId = crypto.randomUUID();
    const replacementPayloadId = crypto.randomUUID();
    const intent = (latest) => {
      if (activeProjectId !== from.projectId) throw new Error("The script changed while dragging the visual.");
      const source = rowFor(from.rowId, latest);
      const dest = rowFor(destinationId, latest);
      if (source?.type !== from.sourceType || !dest || isWallOfText(source.payload) || isWallOfText(dest.payload) ||
          dest.type !== "narration" && dest.type !== "visual_only") {
        throw new Error("The source or destination row changed during the drag.");
      }
      if (source.type === "narration") return {
        kind: "move_visual_to_row", blockId: from.rowId, slotId: from.slotId,
        destinationBlockId: destinationId,
        ...(dest.type === "visual_only" ? { expectedDestinationRowVersion: dest.version } : {}),
      };
      const ids = visualOnlyIds(source);
      if (!ids?.includes(from.payloadId)) throw new Error("The dragged picture is no longer in its source row.");
      const mapped = source.clearedNarration?.slots.some((item) => item.visualId === from.payloadId);
      return { kind: "move_wordless_visual", sourceRowId: from.rowId, payloadId: from.payloadId,
        destinationRowId: destinationId,
        ...(ids.length === 1 ? { replacementPayloadId } : {}),
        ...(!mapped && (dest.type === "narration" || dest.clearedNarration) ? { destinationSlotId: freshSlotId } : {}),
        ...(dest.type === "narration" ? { expectedDestinationSequenceVersion: dest.primaryVisualSequence?.version } : {}),
      };
    };
    void queueCommand(intent, "Move visual", { structural: true });
  };
  const onKey = (event) => {
    if (event.key !== "Escape" || !dragging) return;
    event.preventDefault();
    event.stopPropagation();
    clear();
    setSaveStatus("Visual move cancelled.");
  };
  root.addEventListener("dragstart", onStart);
  root.addEventListener("dragover", onOver);
  root.addEventListener("drop", onDrop);
  root.addEventListener("dragend", clear);
  root.addEventListener("keydown", onKey, true);
  return () => {
    clear();
    root.removeEventListener("dragstart", onStart);
    root.removeEventListener("dragover", onOver);
    root.removeEventListener("drop", onDrop);
    root.removeEventListener("dragend", clear);
    root.removeEventListener("keydown", onKey, true);
  };
}

function reselectOpener(state) {
  return [...element("script-rows").querySelectorAll("[data-reselect-open]")].find((button) =>
    button.dataset.reselectOpen === state.opener &&
    button.closest("[data-row-id]")?.dataset.rowId === state.rowId &&
    button.closest("[data-slot-id]")?.dataset.slotId === state.slotId);
}

function focusReselectOpener(state) {
  const opener = reselectOpener(state);
  // The distinct hover/focus action is not visible until its card receives
  // focus; focusing a CSS-hidden button directly does nothing in Chromium.
  opener?.closest(".visual-card")?.focus();
  opener?.focus();
}

function beginReselect(rowId, slotId, opener) {
  const row = editorDocument()?.activeDraft.blocks.find((item) => item.id === rowId);
  const projection = projectedPrimaryRow(rowId);
  if (row?.type !== "narration" || !projection?.renderable ||
      !projection.brackets?.some((bracket) => bracket.slotId === slotId)) {
    setSaveStatus("That visual's word range is not available to reselect.");
    return;
  }
  activeAttach = null;
  activeReselect = { rowId, slotId, opener, version: row.primaryVisualSequence?.version, text: row.text };
  renderEditor();
}

function cancelReselect() {
  if (!activeReselect) return;
  const state = activeReselect;
  activeReselect = null;
  renderEditor();
  focusReselectOpener(state);
  setSaveStatus("Reselect cancelled. The range didn’t change.");
}

async function commitReselect(command, label) {
  if (!activeReselect) return false;
  const state = activeReselect;
  const accepted = await queueVisualCommand((latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === state.rowId);
    if (row?.type !== "narration" || row.text !== state.text ||
        row.primaryVisualSequence?.version !== state.version) {
      throw new Error("The narration or visual range changed; start Reselect again.");
    }
    return command;
  }, label);
  if (accepted && activeReselect === state) {
    activeReselect = null;
    renderEditor();
    focusReselectOpener(state);
  }
  return accepted;
}

// A visual-command endpoint computes on a private document copy. Calling it
// for review has no save/Undo side effect, and the exact immutable snapshot
// is checked again before any later confirmation is committed.
async function previewReselect(command) {
  const state = activeReselect;
  const snapshot = editorDocument();
  const row = snapshot?.activeDraft.blocks.find((item) => item.id === state?.rowId);
  if (!state || row?.type !== "narration" || row.text !== state.text ||
      row.primaryVisualSequence?.version !== state.version) {
    throw new Error("The narration changed; start Reselect again.");
  }
  const result = await authoringVisualPost("visual-preview", {
    document: snapshot, command, expectedSequenceVersion: state.version,
  });
  if (activeReselect !== state || editorDocument() !== snapshot) {
    throw new Error("The narration changed while checking this range.");
  }
  const oldCards = projectedPrimaryRow(state.rowId)?.cards ?? [];
  const newCards = result.projection?.rows?.find((entry) => entry.blockId === state.rowId)?.cards ?? [];
  const returns = (cards) => cards.filter((card) => card.compact).map((card) => card.slotId);
  const beforeReturns = returns(oldCards);
  const afterReturns = returns(newCards);
  const removed = beforeReturns.filter((slotId) => !afterReturns.includes(slotId)).length;
  const created = afterReturns.filter((slotId) => !beforeReturns.includes(slotId)).length;
  const oc = (cards) => cards.filter((card) => card.kind === "on_camera" &&
    Number.isInteger(card.startTokenIndex) && Number.isInteger(card.endTokenIndexExclusive))
    .reduce((count, card) => count + card.endTokenIndexExclusive - card.startTokenIndex, 0);
  const beforeOc = oc(oldCards);
  const afterOc = oc(newCards);
  const parts = [];
  if (created) parts.push(`${created} return ${created === 1 ? "point is" : "points are"} added.`);
  if (removed) parts.push(`${removed} return ${removed === 1 ? "point is" : "points are"} removed.`);
  if (afterOc !== beforeOc) parts.push(`On Camera changes from ${beforeOc} to ${afterOc} spoken words.`);
  if (!parts.length) parts.push("The projected On Camera and return coverage remains coherent.");
  return parts.join(" ");
}

function cancelScheduledRender() {
  clearTimeout(renderTimer);
  // A cancelled timer cannot clear its own handle. Release the scheduler so
  // a fresh authoritative script can render after explicit discard/reopen.
  renderTimer = undefined;
  renderRequested = false;
  forceRender = false;
}

function scheduleRender(force = false) {
  renderRequested = true;
  forceRender ||= force === true;
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = undefined;
    if (!renderRequested || pendingExtras || editRefused || conflicted || accountHold || commandsPending ||
        sortingTrial?.pending || sortingTrial?.busy || composingRows.size) return;
    const root = element("script-rows");
    // The spelling menu acts on the row it was opened from; closing it schedules this again.
    if (!forceRender && document.querySelector("[data-vera-spelling-menu]")) return;
    const selection = document.getSelection();
    // Programmatic word selections do not necessarily focus the textbox, and
    // pointer-driven row controls need to survive a pending projection refresh.
    // Defer only decorative redraws; a committed structural edit still renders.
    if (!forceRender && (selectedDropDrag?.dragging() || root.contains(document.activeElement) || root.matches(":hover") ||
        selection && !selection.isCollapsed && root.contains(selection.anchorNode) &&
        root.contains(selection.focusNode))) return;
    renderRequested = false;
    forceRender = false;
    renderEditor();
    flushNavigation();
  }, 0);
}

element("script-rows").addEventListener("focusout", () => {
  if (renderRequested) setTimeout(() => scheduleRender(), 0);
});
element("script-rows").addEventListener("pointerleave", () => {
  if (renderRequested) scheduleRender();
});
document.addEventListener("selectionchange", () => {
  const target = selectedNarrationTarget();
  if (target && document.activeElement?.matches?.("[data-narration-editor]")) {
    lastQuoteTarget = target;
    if (target.selected && !element("footage-panel").hidden) {
      libraryClipAudioPlacement = quotePlacementFromSelection(target);
    }
  }
  if (renderRequested) scheduleRender();
});

function saveDocument() {
  if (documentSaveTask) return documentSaveTask;
  if (accountPanel.accountMode()) return;
  if (!canEditAccount() || !project || pendingExtras || conflicted || (!documentDirty && !pendingDocument)) return;
  clearPreparedPrompter("Save your script before exporting.");
  if (!pendingDocument) {
    pendingDocument = { expectedRevision: documentRevision, clientMutationId: crypto.randomUUID(), document: scriptDocument };
    documentDirty = false;
  }
  documentSaving = true;
  setSaveStatus();
  documentSaveTask = api(`/${project.projectId}/document`, "PUT", pendingDocument).then((receipt) => {
    documentRevision = receipt.revision;
    documentDigest = receipt.digest;
    researchPanel?.update();
    captureClipBreakerSaved(pendingDocument.document, receipt.revision, receipt.digest);
    const last = undoStack.at(-1)?.durable;
    if (last && last.document === pendingDocument.document) {
      // Undoing a later text edit saved the exact earlier snapshot again.
      last.revision = receipt.revision;
      last.digest = receipt.digest;
    }
    void refreshMusicWarnings();
    pendingDocument = undefined;
    documentSaveFailure = undefined;
  }).catch((error) => {
    if (error instanceof ApiError && error.status === 409) {
      conflicted = true;
      documentSaveFailure = { message: "A newer script was saved elsewhere. Your unsaved changes are still here.", action: "conflict" };
    } else documentSaveFailure = { message: "Couldn’t save the script. Your unsaved changes are still here.", action: "retry" };
  }).finally(() => {
    documentSaving = false;
    documentSaveTask = null;
    setSaveStatus();
    if (!documentSaveFailure && documentDirty) void saveDocument();
  });
  return documentSaveTask;
}

async function waitForDocumentSave() {
  if (accountPanel.accountMode()) return liveHeadReady();
  while (project && !documentSaveFailure && !conflicted && !pendingExtras) {
    if (!documentSaving && !documentDirty && !pendingDocument) return true;
    await saveDocument();
  }
  return false;
}

async function updateQuoteDisplayDefaultAfterSave({ projectId, rowId, overlayId, displayText }) {
  if (!await waitForDocumentSave() || activeProjectId !== projectId) return;
  const row = scriptDocument?.activeDraft?.blocks.find((item) => item.id === rowId);
  const use = row?.type === "narration" ? row.overlayEvents.find((item) => item.id === overlayId) : null;
  if (use?.quoteBox?.displayText !== displayText) return;
  try {
    const result = await authoringVisualPost("research-quote-display-default", {
      timelineProjectId: projectId, rowId, overlayId,
      expectedRevision: documentRevision, expectedDigest: documentDigest,
    });
    void researchPanel?.refresh?.();
    if (result.undo) return { projectId, rowId, overlayId, undo: result.undo };
  } catch {
    if (activeProjectId === projectId) setSaveStatus("Quote box saved. Its latest Library display text did not update.");
  }
}

function applyLiveNarrationCommand(document, command) {
  const result = liveAuthoring.editRow(document, document.rowEditRevision ?? 0, command, projectVisualHoldMs);
  if (!result.ok) throw new Error(result.diagnostics?.[0]?.message || "Edit could not be applied.");
  return result;
}

async function applyBrowserCommand(document, command, splitProof, expectedSequenceVersion) {
  if (liveAuthoring && command.kind === "edit_narration_text") return applyLiveNarrationCommand(document, command);
  const response = await accountFetch("/authoring/command", {
    method: "POST", headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof },
    body: JSON.stringify({ document, command, ...(splitProof ? { splitProof } : {}),
      ...(expectedSequenceVersion === undefined ? {} : { expectedSequenceVersion }),
      ...(revisionedRowCommandKinds.has(command.kind) ? { expectedRowEditRevision: document.rowEditRevision ?? 0 } : {}) }),
    signal: AbortSignal.timeout(["create_row_audio_span", "get_music_cue_settings", "set_music_cue_source_trim", "set_music_cue_fade_out"].includes(command.kind) ? 135_000 : 12_000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.diagnostics?.[0]?.message || "Edit could not be applied.");
  return result;
}

async function authoringVisualPost(path, body, timeoutMs) {
  await connecting;
  try { sessionProof = localStorage.getItem(sessionKey) ?? sessionProof; } catch { /* Keep enrolled proof. */ }
  const response = await accountFetch(`/authoring/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs ?? (path === "research-clip-audio-prepare" ? 2_300_000 : ["research-replace", "research-audio-prepare"].includes(path) ? 250_000 : 12_000)),
  });
  const result = response.status === 204 ? {} : await response.json();
  if (!response.ok || result.ok === false) {
    throw Object.assign(new Error(result.diagnostics?.[0]?.message || result.error || "Visual edit could not be applied."),
      { status: response.status, code: result.code });
  }
  return result;
}

/** The browser never connects to Research's port or receives its bearer. */
export async function researchCatalogGet(researchProjectId, clipId) {
  const timelineId = activeProjectId;
  if (!uuid.test(timelineId ?? "") ||
      (researchProjectId !== undefined && !uuid.test(researchProjectId)) ||
      (clipId !== undefined && (!researchProjectId || !uuid.test(clipId)))) {
    throw new Error("Choose a current script and Research project.");
  }
  await connecting;
  const path = `/authoring/research/${timelineId}/projects` +
    (researchProjectId ? `/${researchProjectId}/clips${clipId ? `/${clipId}` : ""}` : "");
  const response = await accountFetch(path, {
    headers: { "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof },
    signal: AbortSignal.timeout(12_000),
  });
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the footage list.");
  if (!response.ok) {
    const error = new Error("Research footage is unavailable or no longer authorized.");
    error.status = response.status;
    throw error;
  }
  const catalog = await response.json();
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the footage list.");
  return catalog;
}

/** The browser sees only quotes exposed by the current authorized Research project. */
export async function researchQuoteCatalogGet(researchProjectId, offset = 0) {
  const timelineId = activeProjectId;
  if (!uuid.test(timelineId ?? "") || !uuid.test(researchProjectId ?? "") ||
      !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Choose a current script and Research project.");
  }
  const response = await researchStillRequest(
    `/authoring/research/${timelineId}/projects/${researchProjectId}/quotes?offset=${offset}`);
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the quote list.");
  const page = await response.json();
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the quote list.");
  return page;
}

class ResearchStillApiError extends Error {
  constructor(status, body) {
    super("Saved Research still request failed.");
    this.status = status;
    this.body = body;
  }
}

function researchStillRequestHeaders() {
  try { sessionProof = localStorage.getItem(sessionKey) ?? sessionProof; } catch { /* Keep the current proof. */ }
  return { "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof };
}

async function researchStillRequest(path, timeout = 12_000) {
  await connecting;
  const response = await accountFetch(path, {
    headers: researchStillRequestHeaders(),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    throw new ResearchStillApiError(response.status, await response.json().catch(() => null));
  }
  return response;
}

/** The browser never connects to Research's port or receives its bearer. */
export async function researchStillCatalogGet(researchProjectId, offset = 0) {
  const timelineId = activeProjectId;
  if (!uuid.test(timelineId ?? "") || !uuid.test(researchProjectId ?? "") ||
      !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Choose a current script and Research project.");
  }
  const path = `/authoring/research/${timelineId}/projects/${researchProjectId}/stills?offset=${offset}`;
  const response = await researchStillRequest(path);
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the still list.");
  const page = await response.json();
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the still list.");
  return page;
}

/** Read the verified catalog or re-read a selected version via the same host. */
async function researchAudioGet(researchProjectId, offset = 0, itemId, version) {
  const timelineId = activeProjectId;
  if (!uuid.test(timelineId ?? "") || !uuid.test(researchProjectId ?? "") ||
      (itemId ? !uuid.test(itemId) || !Number.isSafeInteger(version) || version < 1
        : !Number.isSafeInteger(offset) || offset < 0)) {
    throw new Error("Choose a current script and saved Research audio.");
  }
  const suffix = itemId ? `/${itemId}?version=${version}` : `?offset=${offset}`;
  // A page verifies kept originals sequentially; it must not block other kinds.
  const response = await researchStillRequest(
    `/authoring/research/${timelineId}/projects/${researchProjectId}/audio${suffix}`, itemId ? 120_000 : 1_200_000);
  if (timelineId !== activeProjectId) throw new Error("The open script changed.");
  const page = await response.json();
  if (timelineId !== activeProjectId) throw new Error("The open script changed.");
  return page;
}

/** Fetch a kept thumbnail through the same-origin authoring session. */
export async function researchStillThumbnailGet(researchProjectId, itemId, itemVersion) {
  const timelineId = activeProjectId;
  if (!uuid.test(timelineId ?? "") || !uuid.test(researchProjectId ?? "") ||
      !uuid.test(itemId ?? "") || !Number.isSafeInteger(itemVersion) || itemVersion < 1) {
    throw new Error("Choose a current script and saved Research still.");
  }
  const query = new URLSearchParams({ version: String(itemVersion) });
  const response = await researchStillRequest(
    `/authoring/research/${timelineId}/projects/${researchProjectId}/stills/${itemId}/thumbnail?${query}`);
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the still list.");
  const bytes = await response.arrayBuffer();
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the still list.");
  return {
    mimeType: response.headers.get("content-type")?.split(";", 1)[0] || "application/octet-stream",
    bytes,
  };
}

// Freeze the gesture's saved head rather than silently rebasing it to another
// row, project, or pending edit. Only a committed gesture calls this function.
function trimBasis() {
  return prompterReady() ? {
    projectId: activeProjectId, document: scriptDocument, revision: documentRevision, digest: documentDigest,
  } : null;
}

function trimBasisCurrent(basis) {
  return !opening && activeProjectId === basis.projectId && scriptDocument === basis.document &&
    documentRevision === basis.revision && documentDigest === basis.digest &&
    !conflicted && !editRefused && !sortingTrial && !documentSaving && !documentDirty && !pendingDocument && !pendingExtras;
}

function trimEnvelope(basis) {
  return { timelineProjectId: basis.projectId, expectedRevision: basis.revision,
    expectedDigest: basis.digest, expectedRowEditRevision: basis.document.rowEditRevision ?? 0 };
}

async function saveFootageEdit(basis, intent, undo = false) {
  if (!trimBasisCurrent(basis)) throw new Error("The saved script changed. Choose the footage again.");
  const clientMutationId = crypto.randomUUID();
  const path = undo ? "research-replace/undo" : "research-replace";
  const body = {
    timelineProjectId: basis.projectId, expectedRevision: basis.revision, expectedDigest: basis.digest,
    ...(!undo && { expectedRowEditRevision: basis.document.rowEditRevision ?? 0 }),
    clientMutationId, ...intent,
  };
  const confirm = async () => {
    const saved = await authoringVisualPost(path, body);
    if (!trimBasisCurrent(basis)) return null;
    if (saved.clientMutationId !== clientMutationId || saved.revision !== basis.revision + 1 ||
        !savedDigestPattern.test(saved.digest) || saved.document?.projectId !== basis.projectId ||
        saved.document.id !== basis.document.id || (!undo && !/^[0-9a-f]{64}$/u.test(saved.undoProof))) {
      throw new Error("Could not confirm the Footage save.");
    }
    return saved;
  };
  try {
    try {
      return await confirm();
    } catch (error) {
      if (error.status && error.status < 500 || !trimBasisCurrent(basis)) throw error;
      return await confirm();
    }
  } catch (error) {
    if (trimBasisCurrent(basis) && (!error.status || error.status >= 500)) {
      conflicted = true;
      documentSaveFailure = { message: "The Footage save could not be confirmed. Open the saved script to continue.", action: "conflict" };
    }
    throw error;
  }
}

function adoptFootageSave(saved) {
  const previousProjection = visualProjection;
  typingGroup = null;
  lastSplit = null;
  scriptDocument = saved.document;
  documentRevision = saved.revision;
  documentDigest = saved.digest;
  captureClipBreakerSaved(saved.document, saved.revision, saved.digest);
  updateUndo();
  researchPanel?.update();
  void refreshProjection(scriptDocument, true, previousProjection);
  void refreshMusicWarnings();
}

// Phase 3 captures this at gesture start and passes it back on commit.
export function researchTrimBasis() { return trimBasis(); }

export function queueResearchTrim(basis, command) {
  if (!basis || !prompterReady() || !trimBasisCurrent(basis)) {
    setSaveStatus("The saved script changed. Choose the footage again after saving.");
    return Promise.resolve(false);
  }
  return queueCommand(structuredClone(command), "Trim footage", { structural: true, trim: basis });
}

async function researchMediaRequest(basis, owner, action, { signal, frame } = {}) {
  if (!trimBasisCurrent(basis)) throw new Error("The saved script changed. Reopen this footage.");
  const response = await fetch("/authoring/research-media", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...researchStillRequestHeaders(),
      ...accountPanel.headers(), "X-VERA-Write-Session": accountWriteSession },
    body: JSON.stringify({ ...trimEnvelope(basis), ...owner, action,
      ...(frame === undefined ? {} : { frame }) }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(125_000)]) : AbortSignal.timeout(125_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ResearchStillApiError(response.status, body);
  }
  const result = await (action === "describe" || action === "bind" ? response.json() : response.blob());
  if (!trimBasisCurrent(basis)) throw new Error("The saved script changed. Reopen this footage.");
  return result;
}

function queueResearchBinding(basis, owner) {
  if (!basis || !prompterReady() || !trimBasisCurrent(basis)) return Promise.resolve(false);
  return queueCommand(owner, "Bind verified footage", { structural: true, bindResearch: basis });
}

export async function researchTrimTiming(owner) {
  const basis = trimBasis();
  if (!basis) return null;
  try {
    const result = await authoringVisualPost("research-trim-timing", { ...trimEnvelope(basis), ...owner });
    return trimBasisCurrent(basis) && !commandsPending ? result.cues : null;
  } catch { return null; }
  }

/** Fetches a kept quote thumbnail through the same-origin Authoring session. */
export async function researchQuoteThumbnailGet(quote) {
  const timelineId = activeProjectId;
  const researchProjectId = quote?.researchProjectId;
  const itemId = quote?.itemId;
  const itemVersion = quote?.itemVersion;
  if (!uuid.test(timelineId ?? "") || !uuid.test(researchProjectId ?? "") ||
      !uuid.test(itemId ?? "") || !Number.isSafeInteger(itemVersion) || itemVersion < 1) {
    throw new Error("Choose a current script and saved Research quote.");
  }
  const query = new URLSearchParams({ version: String(itemVersion) });
  const response = await researchStillRequest(
    `/authoring/research/${timelineId}/projects/${researchProjectId}/quotes/${itemId}/thumbnail?${query}`);
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the quote list.");
  const bytes = await response.arrayBuffer();
  if (timelineId !== activeProjectId) throw new Error("The open script changed. Reload the quote list.");
  return {
    mimeType: response.headers.get("content-type")?.split(";", 1)[0] || "application/octet-stream",
    bytes,
  };
}

/** Reads a placed quote picture through the host, which resolves the exact saved Research pin. */
export async function researchPlacedQuotePictureGet(payloadId) {
  const timelineId = activeProjectId;
  const trial = sortingTrial;
  if (!uuid.test(timelineId ?? "") || !uuid.test(payloadId ?? "")) {
    throw new Error("Choose a current script and retained quote picture.");
  }
  const current = () => timelineId === activeProjectId &&
    (trial ? sortingBaselineCurrent(trial) : !sortingTrial);
  if ((trial ? !sortingBaselineCurrent(trial) : !await waitForDocumentSave()) || !current()) {
    throw new Error("Save the quote picture before loading its thumbnail.");
  }
  // Resolve only from the saved head, never the speculative trial document.
  const saved = trial ? trial.baseline : scriptDocument;
  const rows = [...(saved?.activeDraft?.blocks ?? []),
    ...(trial ? (saved?.stash ?? []).flatMap((bundle) => bundle.rows) : [])];
  const pin = rows.flatMap((row) => row.type === "narration" && row.state === "active"
    ? (row.primaryVisualSequence?.slots ?? []).flatMap((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.payloadId === payloadId
        ? [quoteBackgroundPicture(row, slot.payload)] : [])
    : [])[0];
  if (!pin) throw new Error("The retained quote picture is no longer in the saved script.");
  const response = await researchStillRequest(`/authoring/research/${timelineId}/quote-pictures/${payloadId}?revision=${pin.revisionId}`);
  if (!current()) throw new Error("The open script changed. Reload the picture.");
  const bytes = await response.arrayBuffer();
  if (!current()) throw new Error("The open script changed. Reload the picture.");
  return { mimeType: response.headers.get("content-type")?.split(";", 1)[0] || pin.original.mimeType, bytes };
}

/** Resolves placement only after earlier typing has produced actual current token IDs. */
export function queueResearchClipInsert({ researchProjectId, clipId, clipVersion, form, placement }) {
  const projectId = activeProjectId;
  const toStash = placement?.kind === "stash";
  return queueCommand((latest) => ({ researchProjectId, clipId, clipVersion, form,
    placement: typeof placement === "function" ? placement(latest) : placement,
  }), toStash ? "Add footage to Stash" : "Add footage", {
    structural: true, research: true, stashFootage: toStash, expectedProjectId: projectId,
  });
}

/** Use the exact selected word bounds, independent of the logged source window. */
export async function queueResearchClipAudioInsert({ researchProjectId, clipId, clipVersion, placement }) {
  const projectId = activeProjectId;
  const generation = accountGeneration;
  const lifetime = projectLifetime;
  const live = liveAuthoring;
  const restoreRevision = live?.read().status?.restoreRevision;
  const current = () => activeProjectId === projectId && scriptDocument?.projectId === projectId &&
    generation === accountGeneration && lifetime === projectLifetime && !lifetime?.signal.aborted &&
    live === liveAuthoring && restoreRevision === live?.read().status?.restoreRevision &&
    !sortingTrial && !conflicted && !editRefused && !pendingExtras && !composingRows.size;
  const refused = reason => ({ ok: false, reason });
  const staleError = () => Object.assign(new Error("The selected narration changed. Select the words again."),
    { code: "stale-selection" });
  const failureFor = error => {
    if ([401, 403].includes(error?.status)) return refused("denied");
    if (error?.code === "stale-selection" || !current()) return refused("stale-selection");
    return { ...refused("unavailable-audio"), detail: error?.message };
  };
  // Copy a direct DTO before yielding; do not reread the DOM or the panel.
  if (placement && typeof placement !== "function") placement = { ...placement };
  clearAudioTarget();
  if (!placement) return refused("stale-selection");
  if (!canEditAccount()) return refused("denied");
  if (!current()) return refused("stale-selection");
  if (!window.confirm("Use only the verified clip audio over the selected narration? Confirm you have rights to acquire and use this logged cut. No picture or narration will be replaced.")) {
    return refused("cancelled");
  }
  // Wait for already queued typing to receive committed token IDs, without
  // reserving a queue position or disabling Undo during media acquisition.
  await commandQueue;
  if (!canEditAccount()) return refused("denied");
  if (!current()) return refused("stale-selection");
  const basis = scriptDocument;
  let snapshot;
  try {
    snapshot = captureSelectedWordsPlacement(basis, typeof placement === "function" ? placement(basis) : placement);
  } catch { return refused("stale-selection"); }
  const selected = selectedDropPlacement(basis, snapshot);
  if (!selected) return refused("stale-selection");
  const intent = { researchProjectId, clipId, clipVersion, cueId: crypto.randomUUID(),
    placement: selected, authorizationConfirmed: true, overlapPolicy: "allow_overlap" };
  let prepared;
  try {
    prepared = await authoringVisualPost("research-clip-audio-prepare", {
      timelineProjectId: projectId, document: basis, expectedDocumentRevision: basis.rowEditRevision ?? 0, ...intent,
    });
  } catch (error) {
    return failureFor(error);
  }
  if (!canEditAccount()) return refused("denied");
  if (!current() || !selectedDropPlacement(scriptDocument, snapshot)) return refused("stale-selection");
  if (prepared.ok !== true || typeof prepared.preparedReceipt !== "string" || !prepared.preparedReceipt) {
    return refused("unavailable-audio");
  }
  let failure = refused("stale-selection");
  const ok = await queueCommand((latest) => {
    if (!current() || !selectedDropPlacement(latest, snapshot)) throw staleError();
    return { ...intent, preparedReceipt: prepared.preparedReceipt };
  }, "Add logged clip audio", { structural: true, research: true, researchClipAudio: true,
    expectedProjectId: projectId, clipAudioCurrent: current,
    onClipAudioError: error => { failure = failureFor(error); } });
  return ok ? { ok: true } : !canEditAccount() ? refused("denied") : failure;
}

function clearAudioTarget() {
  lastQuoteTarget = null;
  selectedDropDrag?.reset();
  document.getSelection()?.removeAllRanges();
}
// Audio is just audio (#1194): a Library label only picks the starting level and
// treatment. The writer is never asked for one, and an unlabelled sound needs none.
const libraryAudioRole = (role) => ({ sound_effect: "effects", ambience: "ambience", speech: "dialogue" })[role] ?? "music";
/** #2444: a saved file prepares outside the shared edit queue, like logged clip
 * audio. Only the sealed-receipt commit for the same selected words is queued. */
export async function queueResearchAudioInsert(item, placement) {
  const projectId = activeProjectId;
  const target = selectedNarrationTarget() ?? lastQuoteTarget;
  if (!placement && target) placement = audioPlacementFromTarget(target);
  if (!placement || sortingTrial || !canEditAccount()) {
    setSaveStatus("Select current spoken words before placing audio.");
    clearAudioTarget();
    return false;
  }
  const role = libraryAudioRole(item.role);
  clearAudioTarget();
  const generation = accountGeneration;
  const lifetime = projectLifetime;
  const live = liveAuthoring;
  const current = () => activeProjectId === projectId && scriptDocument?.projectId === projectId &&
    generation === accountGeneration && lifetime === projectLifetime && !lifetime?.signal.aborted &&
    live === liveAuthoring && canEditAccount() && !sortingTrial && !conflicted && !editRefused;
  const staleWords = "The selected narration changed. Select the words again.";
  // Let queued typing commit its token IDs, without reserving a queue slot.
  await commandQueue;
  if (!current()) return false;
  const basis = scriptDocument;
  let intent, snapshot, prepared;
  try {
    const selected = typeof placement === "function" ? placement(basis) : placement;
    if (selected?.kind !== "selected_words") throw new Error("Select current spoken words.");
    snapshot = captureSelectedWordsPlacement(basis, selected);
    if (!snapshot) throw new Error(staleWords);
    intent = { researchProjectId: item.researchProjectId, itemId: item.itemId, itemVersion: item.itemVersion,
      role, sourceVersion: item.sourceVersion, cueId: crypto.randomUUID(), placement: selected, acknowledgeNarrationOverlap: false };
    prepared = await authoringVisualPost("research-audio-prepare", {
      timelineProjectId: projectId, document: basis, expectedDocumentRevision: basis.rowEditRevision ?? 0, ...intent,
    });
    if (typeof prepared.preparedReceipt !== "string" || !prepared.preparedReceipt) throw new Error("Research audio is unavailable.");
  } catch (error) {
    if (current()) setSaveStatus(error.message || "Research audio is unavailable.");
    return false;
  }
  if (!current()) return false;
  return queueCommand((latest) => {
    if (!current() || !selectedDropPlacement(latest, snapshot)) throw new Error(staleWords);
    return { ...intent, preparedReceipt: prepared.preparedReceipt };
  }, "Place Research audio", { structural: true, research: true, researchAudio: true,
    expectedProjectId: projectId, clipAudioCurrent: current });
}

/** Resolves selected words only after earlier typing has produced current IDs. */
export function queueResearchStillInsert({ researchProjectId, itemId, itemVersion, placement }) {
  const projectId = activeProjectId;
  return queueCommand((latest) => ({ researchProjectId, itemId, itemVersion,
    placement: typeof placement === "function" ? placement(latest) : placement,
  }), "Add still", { structural: true, researchStill: true, expectedProjectId: projectId });
}

export function queueResearchQuoteInsert({ quote, placement }) {
  const projectId = activeProjectId;
  return queueCommand((latest) => ({ researchProjectId: quote.researchProjectId,
    quoteId: quote.itemId, quoteVersion: quote.itemVersion,
    placement: typeof placement === "function" ? placement(latest) : placement,
  }), "Add quote", { structural: true, researchQuote: true, expectedProjectId: projectId });
}

export function queueResearchQuoteBoxEdit({ rowId, overlayId, expectedRowVersion,
  expectedOverlayVersion, edit }) {
  const projectId = activeProjectId;
  return queueCommand((latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
    const overlay = row?.type === "narration" ? row.overlayEvents.find((item) => item.id === overlayId) : null;
    if (row?.type !== "narration" || row.version !== expectedRowVersion ||
        overlay?.version !== expectedOverlayVersion || !overlay.quoteBox) {
      throw new Error("This quote box changed. Reload the script before editing it.");
    }
    return { rowId, expectedRowVersion: row.version, overlayId,
      expectedOverlayVersion: overlay.version, edit };
  }, edit?.delete === true ? "Delete quote box" : "Edit quote box",
  { structural: true, researchQuoteBox: true, expectedProjectId: projectId });
}

function queueQuoteBoxRangeEdit({ rowId, overlayId, expectedRowVersion, expectedOverlayVersion }) {
  const projectId = activeProjectId;
  const target = selectedNarrationTarget() ?? lastQuoteTarget;
  if (!target?.selected || target.rowId !== rowId) {
    setSaveStatus("Select the words for this quote box range first.");
    return Promise.resolve(false);
  }
  return queueCommand((latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
    const overlay = row?.type === "narration" ? row.overlayEvents.find((item) => item.id === overlayId) : null;
    if (row?.type !== "narration" || row.version !== expectedRowVersion || target.rowVersion !== row.version ||
        target.text !== row.text || overlay?.version !== expectedOverlayVersion || !overlay.quoteBox) {
      throw new Error("The quote box or selected narration changed. Select the words again.");
    }
    const selected = selectedSpokenWords(row, target.selection, true);
    if (!selected) throw new Error("Select current spoken words for the quote box range.");
    return { rowId, expectedRowVersion: row.version, overlayId, expectedOverlayVersion: overlay.version,
      edit: { range: { startTokenId: selected.startTokenId, endTokenId: selected.endTokenId } } };
  }, "Adjust quote box range", { structural: true, researchQuoteBox: true, expectedProjectId: projectId });
}

function lowerThirdTiming(row, target) {
  if (row.text !== target?.text) throw new Error("The selected words changed. Select the narration again.");
  const selected = selectedSpokenWords(row, target.selection, true);
  if (!selected) throw new Error("Select spoken words to place the graphic.");
  const anchor = (id, affinity) => ({
    blockId: row.id, tokenId: id, affinity, anchorVersion: row.version,
    quotedWord: row.tokens.find((token) => token.id === id).value,
  });
  return { kind: "timed", start: { kind: "word", anchor: anchor(selected.startTokenId, "before") },
    end: { kind: "audible_word_end", anchor: anchor(selected.endTokenId, "after") } };
}

function openLowerThird({ rowId, text, selection, from, preferred = false }) {
  const projectId = activeProjectId;
  const dialog = document.createElement("dialog");
  dialog.className = "lower-third-dialog";
  dialog.setAttribute("aria-label", "Place graphic");
  const heading = document.createElement("h2");
  heading.textContent = "Place graphic";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { dialog.remove(); if (from?.isConnected) from.focus(); });
  const id = crypto.randomUUID();
  const payloadId = crypto.randomUUID();
  const form = lowerThirdForm(document, {
    pinned: pinnedLowerThird, preferred, anchor: `V4 over “${text.slice(selection.start, selection.end)}”`, submitText: "Place",
    async save(lowerThird) {
      const ok = await queueCommand((latest) => {
        const row = latest.activeDraft.blocks.find((item) => item.id === rowId && item.type === "narration" && item.state === "active");
        if (!row) throw new Error("The selected narration is no longer available.");
        const timing = lowerThirdTiming(row, { text, selection });
        const event = { id, version: 1, timing, lowerThird, payload: {
          kind: "visual", payloadId, pictureKind: "graphic", sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
          // The built-in catalog IDs are stable. The setting hash on the occurrence pins its native revision.
          source: { kind: "graphic_revision", graphicId: "5580321e-660b-4e31-aabc-a922a940055d",
            revisionId: "7abb4e07-a3c6-472f-993e-6b752a862385" },
        } };
        return { kind: "edit_row", rowId, row: { ...row, overlayEvents: [...row.overlayEvents, event] } };
      }, "Place lower third", { structural: true, expectedProjectId: projectId });
      if (ok) dialog.close();
      return ok;
    },
  });
  dialog.append(heading, form, cancel);
  authoring.append(dialog);
  dialog.showModal();
}

function editLowerThird(basis, original, edit) {
  const target = selectedNarrationTarget() ?? lastQuoteTarget;
  if (edit.range && (!target?.selected || target.rowId !== basis.id)) {
    setSaveStatus("Select the words for this lower third first.");
    return Promise.resolve(false);
  }
  return queueCommand((latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === basis.id && item.type === "narration");
    const event = row?.overlayEvents.find((item) => item.id === original.id);
    if (row?.version !== basis.version || event?.version !== original.version || !event.lowerThird) {
      throw new Error("The lower third changed. Reopen its fields.");
    }
    const overlayEvents = edit.remove ? row.overlayEvents.filter((item) => item !== event) : row.overlayEvents.map((item) => {
      if (item !== event) return item;
      return { ...item, version: item.version + 1,
        timing: edit.range ? lowerThirdTiming(row, target) : item.timing,
        lowerThird: edit.value ?? item.lowerThird };
    });
    return { kind: "edit_row", rowId: row.id, row: { ...row, overlayEvents } };
  }, edit.remove ? "Remove lower third" : "Edit lower third", { structural: true, expectedProjectId: activeProjectId });
}

function openFootageForWords({ rowId, text, selection, seed, from }) {
  stashPickerLocation = null;
  stashPanel.close(false);
  const selectedRow = scriptDocument?.activeDraft?.blocks.find((item) => item.id === rowId);
  const expectedRowVersion = selectedRow?.type === "narration" ? selectedRow.version : null;
  const expectedSequenceVersion = selectedRow?.type === "narration" ? selectedRow.primaryVisualSequence?.version : null;
  void researchPanel.open({ quick: true, seed, from, placement: (latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
    if (row?.type !== "narration" || row.text !== text || row.version !== expectedRowVersion ||
        row.primaryVisualSequence?.version !== expectedSequenceVersion) {
      throw new Error("The selected narration changed. Choose the words again.");
    }
    const words = selectedSpokenWords(row, selection, true);
    if (!words) throw new Error("The selected spoken words are no longer available.");
    return { kind: "selected_words", rowId, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence.version,
      startTokenId: words.startTokenId, endTokenId: words.endTokenId };
  } });
}

function openStashClipPicker({ sectionId = null, noteRowId = null, from }) {
  stashPickerLocation = null;
  const projectId = activeProjectId;
  const expected = editorDocument();
  const snapshot = documentStashSnapshot(expected);
  const note = noteRowId && (expected.stash ?? []).flatMap((bundle) => bundle.rows)
    .find((row) => row.id === noteRowId);
  const placement = Object.assign((latest) => {
    if (activeProjectId !== projectId || latest.projectId !== expected.projectId ||
        latest.id !== expected.id || documentStashSnapshot(latest) !== snapshot) {
      throw new Error("The script or Stash changed. Choose the clip again.");
    }
    return { kind: "stash", sectionId, noteRowId, replace: Boolean(note?.attachedFootage) };
  }, { kind: "stash" });
  stashPanel.close(false);
  void researchPanel.open({ quick: true, placement, onClose: () => {
    if (projectId !== activeProjectId) return;
    stashPanel.open();
    if (from?.isConnected) from.focus();
  } });
}

function openLibraryAtCaret(snapshot, from) {
  stashPickerLocation = null;
  stashPanel.close(false);
  void researchPanel.open({ quick: true, from, placement: quotePlacementFromSelection(snapshot),
    stillPlacement: stillPlacementFromTarget(snapshot), audioPlacement: audioPlacementFromTarget(snapshot) });
}

function selectedNarrationTarget() {
  const selection = document.getSelection();
  if (!selection?.rangeCount || !selection.anchorNode || !selection.focusNode) return null;
  const elementFor = (node) => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const editor = elementFor(selection.anchorNode)?.closest?.("[data-narration-editor]");
  if (!editor || !editor.contains(selection.focusNode)) return null;
  const rowId = editor.closest("[data-row-kind='narration']")?.dataset.rowId;
  const row = scriptDocument?.activeDraft?.blocks.find((item) => item.id === rowId);
  if (row?.type !== "narration" || editor.textContent !== row.text || composingRows.has(row.id)) return null;
  const range = selection.getRangeAt(0);
  const offsetAt = (node, offset) => {
    try {
      const prefix = document.createRange();
      prefix.selectNodeContents(editor);
      prefix.setEnd(node, offset);
      return prefix.toString().length;
    } catch { return null; }
  };
  const start = offsetAt(range.startContainer, range.startOffset);
  const end = offsetAt(range.endContainer, range.endOffset);
  if (start === null || end === null) return null;
  const selectedTokens = selection.isCollapsed ? [] : (row.tokens ?? []).filter((token) => token?.spoken !== false &&
    Number.isSafeInteger(token.startOffset) && Number.isSafeInteger(token.endOffset) &&
    token.endOffset > start && token.startOffset < end);
  if (!selection.isCollapsed && !selectedTokens.length) return null;
  return { rowId, text: row.text, rowVersion: row.version,
    sequenceVersion: row.primaryVisualSequence?.version,
    selection: { start, end }, selected: !selection.isCollapsed,
    rects: selectedTokens.flatMap((token) => narrationTokenRects(editor, token)) };
}

function textPointAtOffset(root, wanted) {
  const walker = root.ownerDocument.createTreeWalker(root, root.ownerDocument.defaultView.NodeFilter.SHOW_TEXT);
  let node;
  let cursor = 0;
  let last = null;
  while ((node = walker.nextNode())) {
    last = node;
    const end = cursor + node.nodeValue.length;
    if (wanted <= end) return { node, offset: Math.max(0, wanted - cursor) };
    cursor = end;
  }
  return last ? { node: last, offset: last.nodeValue.length } : { node: root, offset: 0 };
}

function narrationTokenRects(editor, token) {
  try {
    const range = editor.ownerDocument.createRange();
    const start = textPointAtOffset(editor, token.startOffset);
    const end = textPointAtOffset(editor, token.endOffset);
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return [...range.getClientRects()].filter((rect) => rect.width && rect.height).map((rect) => ({
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
    }));
  } catch { return []; }
}

function pointInQuoteRects(rects, x, y) {
  return rects?.some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) ?? false;
}

/**
 * One transient selection target for Library and standalone Stash drags.
 * Capture committed identity before focus changes; calculate geometry from the
 * current narration editor, never from the native Selection after dragstart.
 * Source owners still own all mutations.
 */
function mountSelectedDropDragging(root) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  let candidate = null;
  let active = null;
  let overlay = null;
  let cue = null;
  let geometryKey = "";
  let pointer = null;

  const allowed = () => Boolean(scriptDocument && activeProjectId === scriptDocument.projectId &&
    canEditAccount() && !sortingTrial && !pendingExtras && !editRefused && !conflicted);
  const panelVisible = (panel) => !element(panel).hidden && !element(panel).inert;
  const sourceFor = (node) => {
    const library = node?.closest?.("#footage-panel [data-footage-drag], #footage-panel [data-quote-place-id], #footage-panel [data-audio-drag]");
    if (library) return { node: library, panel: "footage-panel",
      mime: library.hasAttribute("data-audio-drag") ? "application/x-vera-research-audio" : library.hasAttribute("data-footage-drag") ? "application/x-vera-research-clip" : "application/x-vera-research-quote" };
    const item = node?.closest?.("#stash-panel [data-stash-row-id]");
    if (!item || node.closest(".stash-attached-footage, button, input, textarea, select")) return null;
    const entry = stashActions.view().flatMap((section) => section.entries)
      .find((saved) => saved.rowId === item.dataset.stashRowId);
    if (!entry || entry.group || entry.row.type !== "visual_only" ||
        entry.row.clearedNarration || entry.row.additionalVisuals?.length) return null;
    return { node: item, panel: "stash-panel", mime: "application/x-vera-stash-item" };
  };
  // Sidebar controls can retain a real, visible native range. Permit fresh
  // capture within that same sidebar, not from unrelated focus or cached text.
  const capture = (panel) => allowed() && (doc.activeElement?.matches("[data-narration-editor]") ||
    panel && element(panel).contains(doc.activeElement))
    ? captureSelectedDrop(scriptDocument, selectedNarrationTarget()) : null;
  const removeOverlay = () => {
    overlay?.remove();
    overlay = cue = null;
    geometryKey = "";
  };
  const reset = () => {
    const wasDragging = Boolean(active);
    active?.source.node.removeEventListener("dragend", active.end);
    candidate = active = pointer = null;
    removeOverlay();
    if (wasDragging && renderRequested) scheduleRender();
  };
  const remember = (event) => {
    if (active) reset();
    const node = event.target;
    const opener = node.closest?.("#open-footage, #open-stash");
    const source = sourceFor(node);
    const panel = opener ? (opener.id === "open-footage" ? "footage-panel" : "stash-panel") : source?.panel;
    if (!panel || event.button !== 0) { candidate = null; return; }
    const snapshot = capture(panel) ?? (source && candidate?.panel === panel && !candidate.source
      ? candidate.snapshot : null);
    candidate = snapshot ? { snapshot, panel, source: source?.node ?? null } : null;
  };
  const begin = (event) => {
    const source = sourceFor(event.target);
    const remembered = candidate;
    reset();
    if (!source || !allowed() || !panelVisible(source.panel) ||
        !event.dataTransfer?.types.includes(source.mime)) return;
    const snapshot = capture(source.panel) ?? (remembered?.panel === source.panel &&
      (!remembered.source || remembered.source === source.node) ? remembered.snapshot : null);
    if (!snapshot) return;
    const current = { snapshot, source, invalidated: !selectedDropPlacement(scriptDocument, snapshot),
      rects: [], end: () => { if (active === current) reset(); } };
    active = current;
    // A removed source will not bubble dragend through the document.
    source.node.addEventListener("dragend", current.end, { once: true });
    refresh();
  };
  const target = (event) => {
    if (!active) return null;
    const { snapshot, source } = active;
    const placement = !active.invalidated && allowed() && panelVisible(source.panel) && source.node.isConnected &&
      !composingRows.has(snapshot.rowId) ? selectedDropPlacement(scriptDocument, snapshot) : null;
    const rowNode = [...root.querySelectorAll("[data-row-kind='narration']")]
      .find((node) => node.dataset.rowId === snapshot.rowId);
    const editor = rowNode?.querySelector("[data-narration-editor]");
    const surface = editor?.closest(".narration-editor__surface");
    const sameText = editor?.textContent === snapshot.text;
    if (!placement || !editor || !surface || !sameText ||
        editor.contentEditable !== "true") {
      // Keep refusal identity until dragend/drop; a changed editor must not
      // silently fall back to a single word or insertion on the old row.
      active.invalidated = true;
      const rects = sameText ? narrationTokenRects(editor, snapshot) : active.rects;
      const hit = Boolean(event && event.target?.closest?.("[data-narration-editor]") &&
        (rects.length ? pointInQuoteRects(rects, event.clientX, event.clientY) :
          !editor || editor.contains(event.target)));
      return { snapshot, source, placement: null, hit, rects: [] };
    }
    const rects = narrationTokenRects(editor, snapshot);
    active.rects = rects;
    const hit = Boolean(event && editor.contains(event.target) &&
      pointInQuoteRects(rects, event.clientX, event.clientY));
    return { snapshot, source, placement, hit, rects, surface };
  };
  function refresh() {
    const next = target(pointer);
    if (!next?.placement || !next.rects.length) { removeOverlay(); return; }
    const { surface, snapshot, hit, rects } = next;
    if (overlay?.parentElement !== surface) {
      removeOverlay();
      overlay = doc.createElement("div");
      overlay.className = "narration-selected-drop";
      cue = doc.createElement("span");
      cue.className = "narration-selected-drop-cue";
      cue.setAttribute("role", "status");
      cue.setAttribute("aria-live", "polite");
      surface.append(overlay);
      overlay.append(cue);
    }
    const bounds = surface.getBoundingClientRect();
    const scale = surface.offsetWidth ? bounds.width / surface.offsetWidth : 1;
    const local = rects.map((rect) => ({
      left: (rect.left - bounds.left) / scale, top: (rect.top - bounds.top) / scale,
      width: (rect.right - rect.left) / scale, height: (rect.bottom - rect.top) / scale,
    }));
    const key = JSON.stringify(local);
    if (key !== geometryKey) {
      geometryKey = key;
      overlay.querySelectorAll(".narration-selected-drop-fragment").forEach((node) => node.remove());
      for (const rect of local) {
        const fragment = doc.createElement("span");
        fragment.className = "narration-selected-drop-fragment";
        fragment.setAttribute("aria-hidden", "true");
        for (const [name, value] of Object.entries(rect)) fragment.style[name] = value + "px";
        overlay.insertBefore(fragment, cue);
      }
      cue.style.top = Math.max(...local.map((rect) => rect.top + rect.height)) + "px";
    }
    overlay.dataset.selectedDropState = hit ? "active" : "available";
    cue.hidden = !hit;
    const text = hit ? "Attach to “" + snapshot.text.slice(snapshot.startOffset, snapshot.endOffset) + "” · exactly these words" : "";
    if (cue.textContent !== text) cue.textContent = text;
  }
  const over = (event) => {
    if (!active) return;
    pointer = { target: event.target, clientX: event.clientX, clientY: event.clientY };
    refresh();
  };
  const leave = (event) => {
    if (!active || event.relatedTarget) return;
    pointer = null;
    refresh();
  };
  doc.addEventListener("pointerdown", remember, true);
  doc.addEventListener("click", (event) => {
    if (!event.target.closest?.("#open-footage, #open-stash") ||
        candidate && !panelVisible(candidate.panel)) candidate = null;
  });
  doc.addEventListener("selectionchange", () => {
    if (!active && doc.activeElement?.matches("[data-narration-editor]") && !capture()) candidate = null;
  });
  doc.addEventListener("dragstart", begin);
  doc.addEventListener("dragover", over, true);
  doc.addEventListener("dragleave", leave, true);
  doc.addEventListener("dragend", reset, true);
  // Native drag events can run a microtask checkpoint between listeners.
  // Keep the captured range through the source owner's drop handler, even
  // when that handler stops propagation; dragend may clear it earlier.
  doc.addEventListener("drop", () => {
    const dropped = active;
    win.setTimeout(() => { if (active === dropped) reset(); }, 0);
  }, true);
  doc.addEventListener("keydown", (event) => { if (event.key === "Escape") reset(); }, true);
  win.addEventListener("scroll", refresh, true);
  win.addEventListener("resize", refresh);
  return { target, reset, beforeRedraw: removeOverlay,
    afterRedraw() {
      if (pointer) pointer.target = doc.elementFromPoint(pointer.clientX, pointer.clientY);
      refresh();
    },
    dragging: () => Boolean(active) };
}

function narrationTokenAtPoint(row, editor, x, y) {
  return (row.tokens ?? []).find((token) => token?.spoken !== false && typeof token?.id === "string" &&
    token.id && pointInQuoteRects(narrationTokenRects(editor, token), x, y)) ?? null;
}

function quoteInsertBoundary(row, offset) {
  const words = (row.tokens ?? []).filter((token) => token?.spoken !== false &&
    typeof token?.id === "string" && token.id && Number.isSafeInteger(token.startOffset) &&
    Number.isSafeInteger(token.endOffset));
  if (!words.length) return null;
  const boundaries = words.flatMap((token, index) => [
    { offset: token.startOffset, beforeTokenId: token.id },
    { offset: token.endOffset, beforeTokenId: words[index + 1]?.id ?? null },
  ]);
  return boundaries.reduce((best, candidate) =>
    Math.abs(candidate.offset - offset) < Math.abs(best.offset - offset) ? candidate : best).beforeTokenId;
}

function quotePlacementFromSelection(snapshot) {
  return (latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === snapshot.rowId);
    if (row?.type !== "narration" || row.text !== snapshot.text || row.version !== snapshot.rowVersion ||
        row.primaryVisualSequence?.version !== snapshot.sequenceVersion ||
        !Number.isSafeInteger(row.primaryVisualSequence?.version)) {
      throw new Error("The script changed before the quote was placed. Choose the target again.");
    }
    const base = { rowId: row.id, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence.version };
    if (snapshot.selected) {
      const words = selectedSpokenWords(row, snapshot.selection, true);
      if (!words) throw new Error("The selected spoken words are no longer available.");
      return { kind: "selected_words", ...base,
        startTokenId: words.startTokenId, endTokenId: words.endTokenId };
    }
    return { kind: "insert", ...base, beforeTokenId: quoteInsertBoundary(row, snapshot.selection.start) };
  };
}

/** A sound dropped on one word starts there and may play to the end of its row. */
function audioPlacementFromTarget(snapshot) {
  if (snapshot.selected) return quotePlacementFromSelection(snapshot);
  return Object.assign((latest) => {
    const target = quotePlacementFromSelection(snapshot)(latest);
    const row = latest.activeDraft.blocks.find((item) => item.id === snapshot.rowId);
    const words = row.tokens.filter((token) => token.spoken !== false && Number.isSafeInteger(token.startOffset));
    const word = words.find((token) => token.endOffset > snapshot.selection.start) ?? words.at(-1);
    if (!word) throw new Error("Choose a current spoken word for audio.");
    return { kind: "selected_words", rowId: target.rowId, expectedRowVersion: target.expectedRowVersion,
      expectedSequenceVersion: target.expectedSequenceVersion, startTokenId: word.id, endTokenId: words.at(-1).id };
  }, { pointOnly: true });
}

function quoteRowEndPlacement(rowId) {
  return (latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
    if (row?.type !== "narration" || !Number.isSafeInteger(row.primaryVisualSequence?.version)) {
      throw new Error("The destination narration changed before the quote was placed.");
    }
    return { kind: "insert", rowId: row.id, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence.version, beforeTokenId: null };
  };
}

function quoteGapPlacement(gap) {
  return (latest) => {
    const current = rowGaps(latest.activeDraft.blocks).find((item) =>
      item.sectionId === gap.sectionId && item.afterRowId === gap.afterRowId && item.beforeRowId === gap.beforeRowId);
    if (!current) throw new Error("The script gap moved before the quote was placed.");
    return { kind: "gap", destination: current };
  };
}

function placeLibraryQuote(quote, destination) {
  const target = destination ? null : selectedNarrationTarget() ?? lastQuoteTarget;
  if (!destination && !target) return null;
  const placement = destination?.kind === "row-end" ? quoteRowEndPlacement(destination.rowId) :
    destination?.kind === "gap" ? quoteGapPlacement(destination.destination) :
      target ? quotePlacementFromSelection(target) : null;
  if (!placement) return null;
  lastQuoteTarget = null;
  return queueResearchQuoteInsert({ quote, placement });
}

function stillPlacementFromTarget(snapshot) {
  return (latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === snapshot.rowId);
    if (row?.type !== "narration" || row.text !== snapshot.text || row.version !== snapshot.rowVersion ||
        row.primaryVisualSequence?.version !== snapshot.sequenceVersion) {
      throw new Error("The destination narration changed. Choose it again.");
    }
    const base = { rowId: row.id, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence.version };
    if (!snapshot.selected) return { kind: "unattached", ...base };
    const words = selectedSpokenWords(row, snapshot.selection, true);
    if (!words) throw new Error("The selected spoken words are no longer available.");
    return { kind: "selected_words", ...base, startTokenId: words.startTokenId, endTokenId: words.endTokenId };
  };
}

function stillRowTarget(row) {
  return { rowId: row.id, text: row.text, rowVersion: row.version,
    sequenceVersion: row.primaryVisualSequence?.version, selected: false };
}

function placeLibraryStill(still, destination) {
  const row = destination && scriptDocument?.activeDraft?.blocks.find((item) => item.id === destination.rowId);
  const target = destination ? row?.type === "narration" ? stillRowTarget(row) : null :
    selectedNarrationTarget() ?? lastQuoteTarget;
  if (!target || (!destination && !target.selected)) return null;
  lastQuoteTarget = null;
  return queueResearchStillInsert({ ...still, placement: stillPlacementFromTarget(target) });
}

function openStillForWords({ rowId, text, selection, from }) {
  stashPickerLocation = null;
  occurrenceFootage?.close(false);
  stashPanel.close(false);
  comments?.close();
  void researchStillPanel.open({ from, placement: (latest) => {
    const row = latest.activeDraft.blocks.find((item) => item.id === rowId);
    if (row?.type !== "narration" || row.text !== text) {
      throw new Error("The selected narration changed. Choose the words again.");
    }
    const words = selectedSpokenWords(row, selection, true);
    if (!words) throw new Error("The selected spoken words are no longer available.");
    return { kind: "selected_words", rowId, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence.version,
      startTokenId: words.startTokenId, endTokenId: words.endTokenId };
  } });
}

function availableGaps() {
  const blocks = scriptDocument?.activeDraft?.blocks ?? [];
  return rowGaps(blocks).map((destination, index) => ({
    destination, label: `Gap ${index + 1} · ${destination.afterRowId ? "after row" : "section start"}`,
  }));
}

function availableNarrationRows() {
  return (scriptDocument?.activeDraft?.blocks ?? []).filter((row) => row.type === "narration")
    .map((row, index) => ({ rowId: row.id, label: `Row ${index + 1}: ${(row.text || "Blank narration").slice(0, 45)}` }));
}

function caretOffsetAtPoint(editor, x, y) {
  const ownerDocument = editor.ownerDocument;
  let range = ownerDocument.caretRangeFromPoint?.(x, y) ?? null;
  if (!range && ownerDocument.caretPositionFromPoint) {
    const point = ownerDocument.caretPositionFromPoint(x, y);
    if (point) {
      range = ownerDocument.createRange();
      range.setStart(point.offsetNode, point.offset);
      range.collapse(true);
    }
  }
  if (!range || !editor.contains(range.startContainer)) return null;
  try {
    const prefix = ownerDocument.createRange();
    prefix.selectNodeContents(editor);
    prefix.setEnd(range.startContainer, range.startOffset);
    return prefix.toString().length;
  } catch { return null; }
}

function mountResearchDragging(root) {
  let target = null;
  let cue = null;
  let quoteSelection = null;
  let savedPreview = null;
  const ownerDocument = root.ownerDocument;
  const clear = () => {
    target?.classList.remove("script-row--footage-target", "row-divider--footage-target", "visual-card--replace-footage");
    cue?.remove();
    target = null;
    cue = null;
  };
  const destinationNode = (event) => event.target.closest?.("[data-row-gap], .script-row[data-row-kind='narration']");
  const draggingFootage = (event) => [...(event.dataTransfer?.types ?? [])].includes("application/x-vera-research-clip");
  const draggingAudio = (event) => [...(event.dataTransfer?.types ?? [])].includes("application/x-vera-research-audio");
  const draggingStill = (event) => [...(event.dataTransfer?.types ?? [])].includes("application/x-vera-research-still");
  const draggingSavedResearch = (event) => [...(event.dataTransfer?.types ?? [])].includes(savedResearchDragType);
  const draggingQuote = (event) => [...(event.dataTransfer?.types ?? [])].includes("application/x-vera-research-quote") || draggingSavedResearch(event);
  const savedSource = () => researchStashDrag?.model === editorDocument() ? researchStashDrag.source : null;
  const replacementDestination = (event) => {
    if (!draggingFootage(event) || !canEditAccount() || sortingTrial) return null;
    const card = event.target.closest?.("[data-footage-placement]");
    const rowId = card?.closest("[data-row-id]")?.dataset.rowId;
    const placementId = card?.dataset.footagePlacement;
    const row = scriptDocument?.activeDraft.blocks.find((item) => item.id === rowId);
    if (!row || scriptDocument.stashGroups?.some((group) => group.rowIds.includes(row.id))) return null;
    let payloadId;
    if (row.type === "visual_only") {
      const visual = placementId === row.id ? row : row.additionalVisuals?.find((item) => item.payload.payloadId === placementId);
      if (visual?.researchClip && !visual.visualOnlyTiming.matchAudioDuration) payloadId = visual.payload.payloadId;
    } else if (row.type === "narration" && row.state === "active" && !row.attachedFootage) {
      const slot = row.primaryVisualSequence?.slots.find((item) => item.id === placementId);
      if (slot?.kind === "content" && slot.playoutPolicy === "match_structural_interval" && slot.payload.researchClip) {
        payloadId = slot.payload.payloadId;
      }
    }
    return payloadId ? { card, target: { rowId, rowVersion: row.version, placementId, payloadId } } : null;
  };
  const exactDestination = (event) => {
    const next = selectedDropDrag.target(event);
    if (!next?.hit || next.source.panel !== "footage-panel") return null;
    return next;
  };
  const exactPlacement = (snapshot) => (latest) => {
    const placement = selectedDropPlacement(latest, snapshot);
    if (!placement || activeProjectId !== snapshot.projectId || !canEditAccount() ||
        sortingTrial || pendingExtras || editRefused || conflicted) {
      throw new Error("The selected narration changed. Select the words again.");
    }
    return placement;
  };
  const quoteDestination = (event) => {
    const gap = event.target.closest?.("[data-row-gap]");
    if (gap) return { target: gap, mode: "insert", placement: quoteGapPlacement({
      sectionId: gap.dataset.sectionId || null,
      afterRowId: gap.dataset.afterRowId || null,
      beforeRowId: gap.dataset.beforeRowId || null,
    }) };
    const rowNode = event.target.closest?.(".script-row[data-row-kind='narration']");
    if (!rowNode) return null;
    const editor = rowNode.querySelector("[data-narration-editor]");
    const row = scriptDocument?.activeDraft?.blocks.find((item) => item.id === rowNode.dataset.rowId);
    if (!editor || !row || row.type !== "narration") return null;
    const token = narrationTokenAtPoint(row, editor, event.clientX, event.clientY);
    if (token) return { target: rowNode, mode: "attach", placement: quotePlacementFromSelection({
      rowId: row.id, text: row.text, rowVersion: row.version,
      sequenceVersion: row.primaryVisualSequence?.version,
      selection: { start: token.startOffset, end: token.endOffset }, selected: true,
    }) };
    const offset = caretOffsetAtPoint(editor, event.clientX, event.clientY);
    if (offset === null) return null;
    return { target: rowNode, mode: "insert", placement: quotePlacementFromSelection({
      rowId: row.id, text: row.text, rowVersion: row.version,
      sequenceVersion: row.primaryVisualSequence?.version,
      selection: { start: offset, end: offset }, selected: false,
    }) };
  };
  const audioPointDestination = (event) => {
    if (selectedDropDrag.dragging() || quoteSelection?.selected) return null;
    const editor = event.target.closest?.("[data-narration-editor]");
    const rowNode = editor?.closest(".script-row[data-row-kind='narration']");
    const row = scriptDocument?.activeDraft?.blocks.find((item) => item.id === rowNode?.dataset.rowId);
    const token = row?.type === "narration" && editor && narrationTokenAtPoint(row, editor, event.clientX, event.clientY);
    if (!token || !rowNode || editor.textContent !== row.text || composingRows.has(row.id)) return null;
    const snapshot = { rowId: row.id, text: row.text, rowVersion: row.version,
      sequenceVersion: row.primaryVisualSequence?.version,
      selection: { start: token.startOffset, end: token.startOffset }, selected: false };
    return { target: rowNode, placement: audioPlacementFromTarget(snapshot) };
  };
  const savedAudioDestination = (event, item) => {
    const editor = event.target.closest?.("[data-narration-editor]");
    const rowNode = editor?.closest(".script-row[data-row-kind='narration']");
    if (!rowNode) return null;
    // Saved-card dragstart stops bubbling inside Stash; its pointerdown
    // captures the same selected narration before the card takes focus.
    const selection = quoteSelection ?? stashNarrationTarget;
    if (selection?.rowId === rowNode.dataset.rowId && selection.selected &&
        pointInQuoteRects(selection.rects, event.clientX, event.clientY)) {
      return { target: rowNode, mode: "attach", placement: audioPlacementFromTarget(selection) };
    }
    const point = audioPointDestination(event);
    return point && { ...point, mode: "attach" };
  };
  const stillDestination = (event) => {
    const rowNode = event.target.closest?.(".script-row[data-row-kind='narration']");
    if (!rowNode) return null;
    const row = scriptDocument?.activeDraft?.blocks.find((item) => item.id === rowNode.dataset.rowId);
    if (row?.type !== "narration") return null;
    if (quoteSelection?.rowId === row.id && quoteSelection.selected &&
        pointInQuoteRects(quoteSelection.rects, event.clientX, event.clientY)) {
      return { target: rowNode, mode: "attach", placement: stillPlacementFromTarget(quoteSelection) };
    }
    const editor = rowNode.querySelector("[data-narration-editor]");
    const token = editor && narrationTokenAtPoint(row, editor, event.clientX, event.clientY);
    const snapshot = stillRowTarget(row);
    if (token) {
      snapshot.selected = true;
      snapshot.selection = { start: token.startOffset, end: token.endOffset };
    }
    return { target: rowNode, mode: token ? "attach" : "waiting", placement: stillPlacementFromTarget(snapshot) };
  };
  const showCue = (next, mode, kind = "quote") => {
    clear();
    target = next;
    target.classList.add(target.matches("[data-row-gap]") ? "row-divider--footage-target" : "script-row--footage-target");
    cue = ownerDocument.createElement("span");
    cue.className = "research-quote-drop-cue";
    cue.dataset.quoteDropMode = mode;
    cue.textContent = kind === "still" && mode === "waiting" ? "Add still waiting for words" :
      mode === "attach" ? `Attach ${kind} · narration unchanged` :
      target.matches("[data-row-gap]") ? "Insert quote as new row" : "Insert quote";
    cue.setAttribute("role", "status");
    cue.setAttribute("aria-live", "polite");
    (target.matches("[data-row-gap]") ? target : target.querySelector(".narration-cell"))?.append(cue);
  };
  const captureQuoteSelection = (event) => {
    quoteSelection = (draggingSavedResearch(event) || draggingStill(event) || draggingAudio(event)) ? selectedNarrationTarget() ?? (draggingSavedResearch(event) ? stashNarrationTarget : lastQuoteTarget) : null;
  };
  const rememberQuoteTarget = (event) => {
    const targetNode = event.target?.nodeType === Node.ELEMENT_NODE ? event.target : event.target?.parentElement;
    if (targetNode?.closest?.(".visual-card__quote-editor, [data-quote-box-range-edit], .visual-card--lower-third")) return;
    if (targetNode?.closest?.("#open-stash, #stash-panel")) {
      stashNarrationTarget = selectedNarrationTarget() ?? stashNarrationTarget;
    } else if (targetNode?.closest?.("[data-narration-editor]")) stashNarrationTarget = null;
    const target = targetNode?.closest?.("#open-footage, #footage-panel, [data-narration-editor]");
    if (target?.matches("#open-footage")) {
      lastQuoteTarget = selectedNarrationTarget();
    } else if (target?.matches("#footage-panel")) {
      lastQuoteTarget = targetNode.closest("[data-quote-place-id], [data-still-place-id], [data-audio-item], [data-audio-selected], [data-clip-audio-place], [data-footage-kind=graphics], [data-place-graphic]")
        ? selectedNarrationTarget() ?? lastQuoteTarget : null;
    } else lastQuoteTarget = null;
  };
  const endDrag = () => { clear(); quoteSelection = null; savedPreview = null; researchStashDrag = null; };
  const over = (event) => {
    const replacement = replacementDestination(event);
    if (replacement) {
      event.preventDefault();
      event.stopPropagation();
      if (target !== replacement.card) {
        clear();
        target = replacement.card;
        target.classList.add("visual-card--replace-footage");
        cue = ownerDocument.createElement("span");
        cue.className = "research-quote-drop-cue";
        cue.setAttribute("role", "status");
        cue.textContent = "Replace footage";
        target.append(cue);
      }
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      return;
    }
    const exact = (!draggingSavedResearch(event) && draggingQuote(event) || draggingFootage(event) || draggingAudio(event)) && exactDestination(event);
    if (exact) {
      clear();
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = exact.placement ? "copy" : "none";
      return;
    }
    if (draggingAudio(event)) {
      const next = audioPointDestination(event);
      if (!next) { clear(); return; }
      event.preventDefault();
      event.stopPropagation();
      showCue(next.target, "attach", "audio");
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      return;
    }
    if (draggingStill(event)) {
      const next = stillDestination(event);
      if (!next) { clear(); return; }
      event.preventDefault();
      event.stopPropagation();
      showCue(next.target, next.mode, "still");
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      return;
    }
    if (draggingQuote(event)) {
      const saved = draggingSavedResearch(event) ? savedSource() : null;
      const next = saved?.kind === "audio" ? savedAudioDestination(event, saved) : saved?.kind === "still" ? stillDestination(event) : quoteDestination(event);
      if (draggingSavedResearch(event)) {
        savedPreview = null;
        if (!saved || !next) { clear(); return; }
        try { savedPreview = JSON.stringify(next.placement(editorDocument())); }
        catch { clear(); return; }
      }
      if (!next) { clear(); return; }
      event.preventDefault();
      event.stopPropagation();
      showCue(next.target, next.mode, saved?.kind);
      if (event.dataTransfer) event.dataTransfer.dropEffect = saved ? "move" : "copy";
      return;
    }
    if (!draggingFootage(event)) return;
    const next = destinationNode(event);
    clear();
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    target = next;
    target.classList.add(next.matches("[data-row-gap]") ? "row-divider--footage-target" : "script-row--footage-target");
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const drop = (event) => {
    const replacement = replacementDestination(event);
    if (replacement) {
      endDrag();
      event.preventDefault();
      event.stopPropagation();
      const clip = researchPanel.dropClip(event.dataTransfer?.getData("application/x-vera-research-clip"));
      const basis = trimBasis();
      if (!clip || !basis) {
        setSaveStatus("Choose a current Library clip and a saved Footage card.");
        return;
      }
      void queueCommand({ researchProjectId: clip.projectId, clipId: clip.id, clipVersion: clip.version,
        target: replacement.target }, "Replace footage", { structural: true, replaceResearch: basis });
      return;
    }
    const exact = (!draggingSavedResearch(event) && draggingQuote(event) || draggingFootage(event) || draggingAudio(event)) && exactDestination(event);
    if (exact) {
      clear();
      quoteSelection = null;
      event.preventDefault();
      event.stopPropagation();
      const { snapshot, source } = exact;
      const id = event.dataTransfer?.getData(source.mime);
      const quote = draggingQuote(event) && source.mime === "application/x-vera-research-quote" &&
        id === source.node.dataset.quotePlaceId ? researchPanel.dropQuote(id) : null;
      const clip = draggingFootage(event) && source.mime === "application/x-vera-research-clip" &&
        id === source.node.dataset.footageDrag ? researchPanel.dropClip(id) : null;
      const audio = draggingAudio(event) && source.mime === "application/x-vera-research-audio" &&
        id === source.node.dataset.audioDrag ? researchPanel.dropAudio(id) : null;
      if (!exact.placement || (!quote && !clip && !audio)) {
        setSaveStatus("The selected words or Library item changed. Choose them again.");
        return;
      }
      lastQuoteTarget = null;
      const placement = exactPlacement(snapshot);
      const attempt = audio ? queueResearchAudioInsert(audio, placement) : quote ? queueResearchQuoteInsert({ quote, placement }) :
        queueResearchClipInsert({ researchProjectId: clip.projectId, clipId: clip.id,
          clipVersion: clip.version, placement });
      void attempt.then((success) => { if (success) researchPanel.update(); });
      return;
    }
    if (draggingAudio(event)) {
      const next = audioPointDestination(event);
      const audio = researchPanel.dropAudio(event.dataTransfer?.getData("application/x-vera-research-audio"));
      clear();
      quoteSelection = null;
      if (!next || !audio) return;
      event.preventDefault();
      event.stopPropagation();
      void queueResearchAudioInsert(audio, next.placement).then((success) => {
        if (success) researchPanel.update();
      });
      return;
    }
    if (draggingStill(event)) {
      const next = stillDestination(event);
      const still = researchPanel.dropStill(event.dataTransfer?.getData("application/x-vera-research-still"));
      clear();
      quoteSelection = null;
      if (!next || !still) return;
      event.preventDefault();
      event.stopPropagation();
      void queueResearchStillInsert({ ...still, placement: next.placement })
        .then((success) => { if (success) researchPanel.update(); });
      return;
    }
    if (draggingQuote(event)) {
      const source = draggingSavedResearch(event) ? savedSource() : null;
      const next = source?.kind === "audio" ? savedAudioDestination(event, source) : source?.kind === "still" ? stillDestination(event) : quoteDestination(event);
      if (draggingSavedResearch(event)) {
        const expected = researchStashDrag?.model;
        clear();
        quoteSelection = null;
        let exact = false;
        try { exact = Boolean(next && savedPreview && savedPreview === JSON.stringify(next.placement(editorDocument()))); }
        catch { /* The preview is no longer current. */ }
        savedPreview = null;
        if (!exact || !source || event.dataTransfer.getData(savedResearchDragType) !== source.id) return;
        event.preventDefault();
        event.stopPropagation();
        void placeSavedResearch(source, next.placement, expected);
        return;
      }
      const quote = researchPanel.dropQuote(event.dataTransfer?.getData("application/x-vera-research-quote"));
      clear();
      quoteSelection = null;
      if (!next || !quote) return;
      event.preventDefault();
      event.stopPropagation();
      const currentProject = activeProjectId;
      void queueResearchQuoteInsert({ quote, placement: (latest) => {
        if (currentProject !== activeProjectId) throw new Error("The open script changed during the drag.");
        return next.placement(latest);
      } }).then((success) => { if (success) researchPanel.update(); });
      return;
    }
    if (!draggingFootage(event)) return;
    const next = destinationNode(event);
    const clip = researchPanel.dropClip(event.dataTransfer?.getData("application/x-vera-research-clip"));
    clear();
    if (!next || !clip) return;
    event.preventDefault();
    event.stopPropagation();
    const currentProject = activeProjectId;
    const targetRowId = next.dataset.rowId;
    const expected = targetRowId ? scriptDocument.activeDraft.blocks.find((row) => row.id === targetRowId) : null;
    const gap = targetRowId ? null : {
      sectionId: next.dataset.sectionId || null,
      afterRowId: next.dataset.afterRowId || null, beforeRowId: next.dataset.beforeRowId || null,
    };
    void queueResearchClipInsert({ researchProjectId: clip.projectId, clipId: clip.id, clipVersion: clip.version,
      placement: (latest) => {
        if (currentProject !== activeProjectId) throw new Error("The open script changed during the drag.");
        if (gap) {
          if (!rowGaps(latest.activeDraft.blocks).some((candidate) =>
            candidate.sectionId === gap.sectionId && candidate.afterRowId === gap.afterRowId &&
            candidate.beforeRowId === gap.beforeRowId)) throw new Error("The script gap moved during the drag.");
          return { kind: "gap", destination: gap };
        }
        const row = latest.activeDraft.blocks.find((item) => item.id === targetRowId);
        if (row?.type !== "narration" || row.version !== expected?.version) {
          throw new Error("The destination narration changed during the drag.");
        }
        return { kind: "unattached", rowId: row.id, expectedRowVersion: row.version,
          expectedSequenceVersion: row.primaryVisualSequence.version };
      },
    }).then((success) => { if (success) researchPanel.update(); });
  };
  ownerDocument.addEventListener("pointerdown", rememberQuoteTarget, true);
  ownerDocument.addEventListener("dragstart", captureQuoteSelection);
  ownerDocument.addEventListener("dragend", endDrag);
  root.addEventListener("dragover", over, true);
  root.addEventListener("drop", drop, true);
  root.addEventListener("dragend", clear, true);
  return () => {
    clear();
    ownerDocument.removeEventListener("pointerdown", rememberQuoteTarget, true);
    ownerDocument.removeEventListener("dragstart", captureQuoteSelection);
    ownerDocument.removeEventListener("dragend", endDrag);
    root.removeEventListener("dragover", over, true);
    root.removeEventListener("drop", drop, true);
    root.removeEventListener("dragend", clear, true);
  };
}

// Projection is derived, never saved. In-flight responses are tied to the
// exact object snapshot and generation; an older network response cannot
// redraw brackets or On Camera after an edit, Undo or project switch.
function invalidateProjection(refresh = true) {
  ++projectionGeneration;
  const snapshot = scriptDocument;
  visualProjection = null;
  clearTimeout(projectionTimer);
  if (!snapshot || !refresh) return;
  projectionTimer = setTimeout(() => {
    projectionTimer = undefined;
    void refreshProjection(snapshot, Boolean(activeReselect));
  }, 30);
}

export function projectedPrimaryRow(rowId) {
  return editorProjection()?.rows?.find((row) => row.blockId === rowId) ?? null;
}

// A UI intent can be a function: resolve it *inside* the serialized queue,
// after any typing or paragraph action has returned real current token IDs.
export function queueVisualCommand(intent, label) {
  if (intent?.kind === "set_quote_passage_highlight") {
    return queueCommand(latest => ({ ...intent, expectedRevision: latest.rowEditRevision ?? 0 }),
      label, { structural: true });
  }
  return queueCommand(intent, label, { visual: true, structural: true });
}

async function fetchProjection(documentModel) {
  const result = await authoringVisualPost("projection", { document: documentModel });
  if (!Array.isArray(result.projection?.rows)) throw new Error("Visual cues were not returned by the editor.");
  return result.projection;
}

function changedCueIds(before, after) {
  const previous = new Map();
  for (const row of before?.rows ?? []) {
    row.cards.forEach((card, index) => {
      if (card.kind !== "on_camera" && !card.compact) {
        previous.set(`${row.blockId}:${card.slotId}`, { index, start: card.startTokenIndex });
        previous.set(`slot:${card.slotId}`, { rowId: row.blockId });
      }
    });
  }
  const moved = new Set();
  for (const row of after.rows) {
    row.cards.forEach((card, index) => {
      const prior = previous.get(`${row.blockId}:${card.slotId}`);
      const former = previous.get(`slot:${card.slotId}`);
      if (prior && (prior.index !== index || prior.start !== card.startTokenIndex) ||
          former && former.rowId !== row.blockId) moved.add(card.slotId);
    });
  }
  return moved;
}

async function refreshProjection(documentModel, force, previousProjection = visualProjection) {
  const generation = projectionGeneration;
  try {
    const next = await fetchProjection(documentModel);
    // Typing and Undo can overtake a projection request. Never display a
    // read response for an older document (or an earlier open project).
    if (scriptDocument !== documentModel || generation !== projectionGeneration) return;
    flashVisualIds = changedCueIds(previousProjection, next);
    visualProjection = next;
  } catch (error) {
    if (scriptDocument !== documentModel || generation !== projectionGeneration) return;
    visualProjection = null;
    setSaveStatus(error.message || "Couldn’t refresh visual cues. Reload to try again.");
  }
  scheduleRender(force);
}

// Every intermediate document is private to this queued operation: a refusal
// or failed request discards *all* steps without a save or an Undo snapshot.
async function applyPlainPaste(document, intent, apply = applyBrowserCommand) {
  const { rowId, startOffset, endOffset, blocks } = intent;
  const row = document.activeDraft.blocks.find((item) => item.id === rowId);
  const editableRow = row?.type === "narration" || row?.type === "visual_only" && row.clearedNarration;
  if (!editableRow || !Array.isArray(blocks) || !blocks.length ||
      blocks.some((block) => typeof block !== "string")) throw new Error("The paste target changed.");
  const insertedText = blocks.join("\n\n");
  const boundaries = [];
  for (let index = 0, offset = 0; index < blocks.length - 1; index += 1) {
    offset += blocks[index].length;
    boundaries.push({ start: startOffset + offset, end: startOffset + offset + 2 });
    offset += 2;
  }

  let working = document;
  // Always retokenize the complete first write before resolving any split:
  // later commands MUST use the token IDs returned by the actual model.
  const oldText = row.type === "narration" ? row.text : "";
  if (oldText.slice(startOffset, endOffset) !== insertedText) {
    const edited = await apply(working, {
      kind: "edit_narration_text", rowId, startOffset, endOffset, insertedText, editId: crypto.randomUUID(),
    });
    working = edited.document;
  }
  let currentRowId = rowId;
  let shifted = 0;
  let caret = startOffset + insertedText.length;
  for (const boundary of boundaries) {
    const current = working.activeDraft.blocks.find((item) => item.id === currentRowId);
    if (current?.type !== "narration") throw new Error("The pasted row cannot be split safely.");
    const from = boundary.start - shifted;
    const to = boundary.end - shifted;
    if (current.text.slice(from, to) !== "\n\n") throw new Error("The pasted row boundary changed.");
    const hasLeftWords = current.tokens.some((token) => token.endOffset <= from);
    const firstRight = current.tokens.find((token) => token.startOffset >= to);
    if (hasLeftWords && firstRight) {
      const newRowId = crypto.randomUUID();
      const result = await apply(working, {
        kind: "split_row", rowId: currentRowId, newRowId, at: { beforeTokenId: firstRight.id },
      });
      working = result.document;
      const created = working.activeDraft.blocks.find((item) => item.id === newRowId);
      if (created?.type !== "narration" || !current.text.endsWith(created.text)) {
        throw new Error("The model changed the pasted row boundary.");
      }
      const removed = current.text.length - created.text.length;
      shifted += removed;
      caret -= removed;
      currentRowId = newRowId;
      continue;
    }
    // The pure split command rightly refuses wordless halves. Remove the
    // separator with a model edit, then use the existing exact-gap Add row.
    // This also preserves the existing row's token/visual identities.
    const withoutBreak = await apply(working, {
      kind: "edit_narration_text", rowId: currentRowId, startOffset: from,
      endOffset: to, insertedText: "", editId: crypto.randomUUID(),
    });
    working = withoutBreak.document;
    shifted += to - from;
    caret -= to - from;
    const above = !hasLeftWords;
    const gap = rowGaps(working.activeDraft.blocks).find((item) => above
      ? item.beforeRowId === currentRowId : item.afterRowId === currentRowId);
    if (!gap) throw new Error("The paste insertion gap changed.");
    const newRowId = crypto.randomUUID();
    const created = await apply(working, {
      kind: "create_row", row: createBlankNarrationRow({ id: newRowId }), destination: gap,
    });
    working = created.document;
    if (!above) { currentRowId = newRowId; caret = 0; }
  }
  return { document: working, focusAfter: { rowId: currentRowId, offset: Math.max(0, caret) } };
}

// Sorting is a separate, in-memory working view of a pinned saved head.
export function currentSortingTrial() {
  return sortingTrial && {
    document: sortingTrial.document, movedRowIds: [...sortingTrial.movedRowIds],
    busy: sortingTrial.busy,
  };
}

export function beginSortingTrial() {
  if (!prompterReady()) return false;
  sortingTrial = {
    projectId: activeProjectId, revision: documentRevision, digest: documentDigest,
    baseline: scriptDocument, document: scriptDocument, projection: visualProjection,
    operations: [], history: [], movedRowIds: [], expanded: new Set(), busy: false, pending: 0, queue: Promise.resolve(),
    rebasing: false, conflict: null, attemptedKey: null, rebaseRetry: null, narrationPending: 0,
  };
  typingGroup = null;
  clearPreparedPrompter();
  return true;
}

function sortingBaselineCurrent(trial) {
  return sortingTrial === trial && activeProjectId === trial.projectId &&
    scriptDocument === trial.baseline && documentRevision === trial.revision &&
    documentDigest === trial.digest && !conflicted && !editRefused &&
    !documentSaving && !documentDirty && !pendingDocument && !commandsPending;
}

// The host replays the operations on the saved head that `basis` names.
async function sortingRequest(trial, operations, action, outcome, basis = trial) {
  try {
    const result = await api(`/${trial.projectId}/sorting-trial`, "POST", {
      expectedRevision: basis.revision, expectedDigest: basis.digest, operations, action,
      ...(outcome ? { outcome } : {}),
    });
    if (!result.ok) {
      throw Object.assign(new Error(result.diagnostics?.[0]?.message || "Sorting could not be applied."), { refused: true });
    }
    return result;
  } catch (error) {
    throw Object.assign(new Error(error.body?.diagnostics?.[0]?.message || error.message || "Sorting could not be applied."),
      { status: error.status, refused: error.refused });
  }
}

// Account mode only: the trial's operations follow the live saved head. An
// unrelated collaborator change is merged in; a conflicting one is reported
// and the trial is kept until it is discarded or the conflict goes away.
const sortingHeadKey = () => `${documentRevision}:${documentDigest}`;

function sortingHeadMoved(trial) {
  return Boolean(liveAuthoring) && sortingTrial === trial && activeProjectId === trial.projectId &&
    (scriptDocument !== trial.baseline || documentRevision !== trial.revision || documentDigest !== trial.digest);
}

function sortingStaleMessage(trial) {
  if (trial.conflict) return trial.conflict.message;
  return sortingHeadMoved(trial) ? "A collaborator's change is being merged into this trial. Try again in a moment." :
    "The saved script changed. Discard this trial and reload before sorting again.";
}

function reportSortingConflict(trial, message) {
  trial.conflict = { message: `Conflict: ${message} Your trial is kept as you left it. Discard it to return to the current script, or wait in case your collaborator undoes their change.` };
  sortingStatus("Your trial conflicts with a collaborator's change. Nothing was discarded.");
  updateSortingControls();
}

function conflictRows(trial, rowIds) {
  const rows = [...(trial.baseline.activeDraft?.blocks ?? []), ...(trial.baseline.stash ?? []).flatMap((bundle) => bundle.rows ?? [])];
  const names = rowIds.slice(0, 3).map((id) => `“${rowLabel(rows.find((row) => row.id === id) ?? {})}”`);
  return rowIds.length > 3 ? `${names.join(", ")} and ${rowIds.length - 3} more` : names.join(", ");
}

async function rebaseSortingTrial(trial) {
  if (!sortingHeadMoved(trial) || !liveHeadReady()) return;
  const key = sortingHeadKey();
  const previousRetry = trial.rebaseRetry;
  // A different saved head can be tried immediately; repeated failures on the
  // same head must wait even if another live status or trial action arrives.
  if (previousRetry?.key === key && previousRetry.timer !== null) return;
  clearTimeout(previousRetry?.timer);
  trial.rebaseRetry = null;
  const head = { baseline: scriptDocument, revision: documentRevision, digest: documentDigest };
  trial.attemptedKey = key;
  const sameHead = () => sortingTrial === trial && Boolean(liveAuthoring) && scriptDocument === head.baseline &&
    documentRevision === head.revision && documentDigest === head.digest;
  const clash = sortingConflict(trial.baseline, head.baseline, trial.operations);
  if (clash) {
    reportSortingConflict(trial, `a collaborator changed ${conflictRows(trial, clash.rowIds)}, which your trial also moves or edits.`);
    return;
  }
  let result;
  try {
    result = await sortingRequest(trial, trial.operations, "preview", undefined, head);
  } catch (error) {
    if (!sameHead()) return;
    if (error.refused) {
      reportSortingConflict(trial, `a collaborator's change means this trial can no longer be applied (${error.message.replace(/\.$/u, "")}).`);
      return;
    }
    // The host's head is not the one this page last saw. The next live status retries.
    if (error.status === 409) return;
    const delay = previousRetry?.key === key ? Math.min(previousRetry.delay * 2, 30_000) : 1_000;
    const retry = { key, delay, timer: null };
    trial.rebaseRetry = retry;
    retry.timer = setTimeout(() => {
      retry.timer = null;
      // A discarded/replaced trial or superseded head must never issue a retry.
      if (trial.rebaseRetry !== retry || !sortingHeadMoved(trial) || sortingHeadKey() !== key) return;
      trial.attemptedKey = null;
      scheduleSortingRebase();
    }, delay);
    throw error;
  }
  const projection = result.projection ?? await fetchProjection(result.document).catch(() => null);
  if (!sameHead()) return;
  const active = document.activeElement;
  const focusRowId = active?.closest?.("[data-sorting-row-id]")?.dataset.sortingRowId;
  Object.assign(trial, { baseline: head.baseline, revision: head.revision, digest: head.digest,
    document: result.document, projection, movedRowIds: result.movedRowIds, conflict: null });
  comments?.refreshTargets();
  sortingStatus("A collaborator's change was merged into this trial. Accept to save this order, or discard to keep the original.");
  // A redraw would unmount a narration editor that is mid-composition and lose
  // its input. The composition's end requests the forced redraw instead.
  // Refused text is the only copy; discarding it redraws from the merged trial.
  // Typed narration queued behind this merge exists only in the editor until
  // it settles: defer the redraw (the scheduler waits for pending commands and
  // never redraws refused text), so a refusal still finds the person's words.
  if (editRefused) updateSortingControls();
  else if (composingRows.size || trial.narrationPending) { updateSortingControls(); scheduleRender(true); }
  else if (trial.preview) renderEditor();
  else renderSorting(focusRowId, active?.dataset?.sortingMove);
}

function scheduleSortingRebase() {
  const trial = sortingTrial;
  if (!trial || trial.rebasing || trial.busy || !sortingHeadMoved(trial) || !liveHeadReady() ||
      trial.attemptedKey === sortingHeadKey() ||
      (trial.rebaseRetry?.key === sortingHeadKey() && trial.rebaseRetry.timer !== null)) return;
  trial.rebasing = true;
  trial.pending++;
  if (!trial.conflict) sortingStatus("Merging a collaborator's change into this trial…");
  updateSortingControls();
  trial.queue = trial.queue.then(() => rebaseSortingTrial(trial)).catch((error) => {
    if (sortingTrial === trial) sortingStatus(`A collaborator's change could not be merged yet. ${error.message}`);
  }).finally(() => {
    trial.rebasing = false;
    trial.pending--;
    if (sortingTrial !== trial) return;
    // A refusal that settled while this merge was queued left Discard disabled.
    if (editRefused) element("discard-edit").disabled = trial.pending > 0;
    updateSortingControls();
    stashPanel?.update();
    // The head may have moved again while this one was being merged.
    scheduleSortingRebase();
  });
}

async function updateSortingDocument(trial, operations, result) {
  if (!sortingBaselineCurrent(trial)) return false;
  const projection = result.projection ?? await fetchProjection(result.document).catch(() => null);
  if (!sortingBaselineCurrent(trial)) return false;
  trial.projection = projection;
  trial.operations = operations;
  trial.document = result.document;
  trial.movedRowIds = result.movedRowIds;
  comments?.refreshTargets();
  return true;
}

// Pin against the provisional document after earlier queued operations, not
// the saved head. Rebase reuses the recorded command without recalculating it.
function pinSortingJoin(document, command) {
  if (command?.kind !== "join_rows" || Object.hasOwn(command, "destinationRowId")) return command;
  if (command.direction !== "previous" && command.direction !== "next") return command;
  const blocks = document.activeDraft.blocks;
  const index = blocks.findIndex((block) => block.id === command.rowId);
  const target = index < 0 ? undefined : blocks[index + (command.direction === "previous" ? -1 : 1)];
  // The model supplies the existing refusal for an invalid neighbour.
  return target?.type === "narration" ? { ...command, destinationRowId: target.id } : command;
}

function queueSortingCommand(command, label, options) {
  if (!canEditAccount()) return Promise.resolve(false);
  const trial = sortingTrial;
  if (editRefused || trial.preview || trial.busy || trial.acceptance || options.structural && composingRows.size) return Promise.resolve(false);
  trial.pending++;
  const typed = Boolean(options.expectedRow);
  if (typed) trial.narrationPending++;
  updateSortingControls();
  trial.queue = trial.queue.then(async () => {
    // Follow a merged collaborator change before this edit, so it applies to the live head.
    if (sortingHeadMoved(trial) && !trial.conflict && liveHeadReady()) await rebaseSortingTrial(trial);
    if (!sortingBaselineCurrent(trial)) {
      // A typed edit must stay visible and recoverable, never silently dropped.
      if (options.expectedRow && sortingTrial === trial) {
        throw new Error(trial.conflict ? "A collaborator's change conflicts with this trial." : "The script changed while you were typing.");
      }
      return false;
    }
    const before = trial.document;
    if (options.prepareSplitInput) {
      const next = options.prepareSplitInput(before);
      if (!next) return true;
      ({ command, label, options } = next);
    }
    if (options.expectedRow) {
      const expected = options.expectedRow;
      const row = before.activeDraft.blocks.find((block) => block.id === expected.id);
      const matches = row?.type === "narration" && row.text === expected.text &&
        Boolean(row.plainDirection) === expected.plainDirection;
      const cleared = row?.type === "visual_only" && row.clearedNarration &&
        expected.text === "" && !expected.plainDirection;
      if (!matches && !cleared) throw new Error("The row changed while you were typing.");
    }
    const resolved = pinSortingJoin(before, typeof command === "function" ? command(before) : command);
    const operations = [...trial.operations];
    const apply = (operation) => {
      operations.push(operation);
      return sortingRequest(trial, operations, "preview");
    };
    let latest;
    if (options.research && options.stashFootage) {
      const prepared = await authoringVisualPost("research-insert", {
        timelineProjectId: trial.projectId, document: before,
        expectedDocumentRevision: before.rowEditRevision ?? 0, ...resolved,
      });
      if (!sortingBaselineCurrent(trial)) return false;
      if (!Array.isArray(prepared.rowCommands) || prepared.rowCommands.length === 0) {
        throw new Error("The authorized footage is unavailable.");
      }
      const additions = prepared.rowCommands.map((item) => ({ kind: "command", command: item }));
      latest = await apply(additions.length === 1 ? additions[0] : { kind: "batch", operations: additions });
    } else if (options.research || options.researchStill || options.researchStash) {
      throw new Error("Choose existing Stash material while Sorting.");
    } else if (options.paste) {
      const pasted = await applyPlainPaste(before, resolved, async (_model, part) => {
        latest = await apply({ kind: "command", command: part });
        return latest;
      });
      if (pasted.document !== before) structuralFocus = pasted.focusAfter;
    } else {
      const operation = options.visual ? {
        kind: "visual", command: resolved,
        expectedSequenceVersion: before.activeDraft.blocks.find((row) => row.id === resolved.blockId)?.primaryVisualSequence?.version,
      } : { kind: "command", command: resolved };
      latest = await apply(operation);
    }
    if (latest) {
      const originalLength = trial.operations.length;
      if (!await updateSortingDocument(trial, operations, latest)) {
        // The head moved while this preview was in flight. Typed text exists
        // only in the editor: refuse it visibly rather than drop it.
        if (options.expectedRow && sortingTrial === trial) throw new Error("The script changed while you were typing.");
        return false;
      }
      trial.history.push(originalLength);
    }
    if (options.focusAfter) structuralFocus = options.focusAfter;
    if (options.cardFocus) cardFocus = options.cardFocus;
    options.onSplitApplied?.(trial.document, structuralFocus);
    sortingStatus(label);
    if (!options.renderAfterAction) scheduleRender(options.structural || options.paste || Boolean(options.onSplitApplied));
    return true;
  }).catch((error) => {
    if (sortingTrial === trial) {
      sortingStatus(error.message);
      if (options.expectedRow && (!options.structural || options.paste)) {
        editRefused = true;
        refusedMessage = `${error.message} Your unsaved text is still here. Copy it or discard the text to continue.`;
        element("discard-edit").hidden = false;
        setSaveStatus();
      }
    }
    options.onSplitRefused?.(error);
    return false;
  }).finally(() => {
    trial.pending--;
    if (typed) trial.narrationPending--;
    if (sortingTrial === trial) {
      if (editRefused) element("discard-edit").disabled = trial.pending > 0;
      updateSortingControls();
      stashPanel?.update();
      if (renderRequested) scheduleRender();
      scheduleSortingRebase();
    }
  });
  return trial.queue;
}

export function moveSortingTrial(command) {
  return command?.kind === "move_rows" ? queueSortingCommand(command, "Move rows", { structural: true, renderAfterAction: true }) : Promise.resolve(false);
}

export function discardSortingTrial() {
  if (!sortingTrial) return false;
  sortingTrial = null;
  updatePrompterControls();
  return true;
}

export async function acceptSortingTrial(outcome = "all") {
  if (!canEditAccount()) return false;
  const trial = sortingTrial;
  if (!trial || trial.busy || trial.pending || !sortingBaselineCurrent(trial)) return false;
  trial.busy = true;
  try {
    if (!trial.acceptance) {
      const result = await sortingRequest(trial, trial.operations, "accept", outcome);
      if (!sortingBaselineCurrent(trial)) return false;
      if (!result.changed) { sortingTrial = null; return true; }
      if (liveAuthoring) {
        const previousProjection = visualProjection;
        adoptCommandDocument(trial.baseline, result.document, "Sort rows");
        sortingTrial = null;
        invalidateProjection(false);
        updateUndo();
        setSaveStatus();
        void refreshProjection(scriptDocument, true, previousProjection);
        return true;
      }
      trial.acceptance = { body: { expectedRevision: trial.revision, clientMutationId: crypto.randomUUID(),
        document: result.document }, receipt: null };
    }
    // Keep the original CAS basis and mutation ID if the response is lost.
    const acceptance = trial.acceptance;
    const path = `/${trial.projectId}/document`;
    if (!acceptance.receipt) {
      const receipt = await api(path, "PUT", acceptance.body);
      if (receipt.projectId !== trial.projectId || receipt.clientMutationId !== acceptance.body.clientMutationId ||
          receipt.revision !== trial.revision + 1 || !savedDigestPattern.test(receipt.digest)) {
        throw new Error("The save receipt could not be verified.");
      }
      acceptance.receipt = receipt;
    }
    const saved = await api(path);
    if (!sortingBaselineCurrent(trial)) return false;
    if (saved.revision !== acceptance.receipt.revision || saved.digest !== acceptance.receipt.digest ||
        saved.document?.id !== trial.baseline.id || saved.document?.projectId !== trial.projectId) {
      trial.acceptance = null;
      throw new Error("The saved script changed after acceptance. Reload to see the latest script.");
    }
    undoStack.push({ document: scriptDocument, label: "Sort rows",
      durable: { revision: saved.revision, digest: saved.digest, document: saved.document },
      sortingBasis: { revision: trial.revision, digest: trial.digest } });
    scriptDocument = saved.document;
    documentRevision = saved.revision;
    documentDigest = saved.digest;
    captureClipBreakerSaved(saved.document, saved.revision, saved.digest);
    sortingTrial = null;
    lastSplit = null;
    const previousProjection = visualProjection;
    invalidateProjection(false);
    updateUndo();
    setSaveStatus("Saved");
    void refreshMusicWarnings();
    void refreshProjection(scriptDocument, true, previousProjection);
    return true;
  } catch (error) {
    if (!trial.acceptance && liveAuthoring && error.status === 409 && sortingTrial === trial) {
      // A collaborator saved first. Merge it into the trial rather than losing it.
      trial.attemptedKey = null;
      throw new Error("A collaborator saved a change. It is being merged into this trial; accept again once that finishes.");
    }
    if (!trial.acceptance) throw error;
    if (!trial.acceptance.receipt && error.status >= 400 && error.status < 500) {
      trial.acceptance = null;
      if (error.status === 409) throw new Error("The saved script changed. Discard this trial and reload before sorting again.");
      throw new Error("Saving was refused. Your Sorting changes are still pending.");
    }
    throw new Error("The save could not be confirmed. Retry acceptance to check the same save.");
  } finally {
    trial.busy = false;
    if (sortingTrial === trial) scheduleSortingRebase();
  }
}

// Sorting and preview share the script renderer with the saved Draft.
function setSortingMode(active) {
  if (active) selectedDropDrag?.reset();
  const preview = active && sortingTrial.preview;
  authoring.classList.toggle("sorting-mode", active);
  element("sorting-view").hidden = !active;
  authoring.classList.toggle("sorting-edit", active && !preview);
  projectTitle.readOnly = active || !canRename();
  if (!active) {
    stashScriptDrag = null;
    element("script-rows").inert = false;
  }
  for (const id of ["undo", "open-footage", "open-prompter"]) element(id).hidden = active;
  element("undo").parentElement.querySelector(".undo-menu").hidden = active;
  const toggle = element("open-sorting");
  toggle.textContent = preview ? "Return to Sorting" : active ? "← Back to script" : "Sort rows";
  toggle.setAttribute("aria-expanded", String(active));
  if (!active) {
    showSortingChoices(false);
    element("sorting-accept").textContent = "Accept";
    element("sorting-conflict").hidden = true;
  }
}

function leaveSorting() {
  if (!sortingTrial || sortingTrial.busy || sortingTrial.pending || sortingTrial.acceptance || composingRows.size) return;
  if ((sortingTrial.operations.length || editRefused) &&
      !window.confirm("Discard this Sorting trial and return to the script?")) return;
  finishSorting(false);
}

function finishSorting(accepted) {
  if (!accepted && (sortingTrial?.acceptance || !discardSortingTrial())) return;
  if (editRefused) {
    editRefused = false;
    refusedMessage = "";
    element("discard-edit").hidden = true;
    setSaveStatus();
  }
  setSortingMode(false);
  pendingNavigation = null;
  renderEditor();
  stashPanel?.update();
  updatePrompterControls();
  // Accept may start a save, so focus the script heading while the toggle is disabled.
  (element("open-sorting").disabled ? element("script-title") : element("open-sorting")).focus();
}

function sortingStatus(message) {
  element("sorting-status").textContent = message;
}

function sortingButton(label, text) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.setAttribute("aria-label", label);
  return button;
}

function updateSortingControls() {
  if (!sortingTrial) return;
  // Settled rebases, commands and refusals release a deferred discussion target.
  if (pendingNavigation) queueMicrotask(flushNavigation);
  const { busy, pending, preview, operations, conflict } = sortingTrial;
  const waiting = busy || pending > 0 || composingRows.size > 0;
  // Until a collaborator's change is merged (or reported as a conflict), nothing may be saved.
  const holding = Boolean(conflict) || sortingHeadMoved(sortingTrial);
  element("sorting-conflict").hidden = !conflict;
  element("sorting-conflict").textContent = conflict?.message ?? "";
  element("script-rows").inert = Boolean(busy || sortingTrial.acceptance);
  element("open-sorting").disabled = waiting || editRefused;
  element("sorting-accept").disabled = waiting || editRefused || !operations.length || holding;
  element("sorting-accept").textContent = sortingTrial.acceptance ? "Retry acceptance" : "Accept";
  element("sorting-outcomes").disabled = waiting || editRefused || !operations.length || !!sortingTrial.acceptance || holding;
  if (element("sorting-outcomes").disabled) showSortingChoices(false);
  element("sorting-discard").disabled = waiting || !!sortingTrial.acceptance;
  element("sorting-undo").disabled = waiting || editRefused || preview || !operations.length || !!sortingTrial.acceptance || holding;
}

function decorateSortingRows(root, model) {
  const trial = sortingTrial;
  const gaps = rowGaps(model.activeDraft.blocks);
  const rows = new Map(model.activeDraft.blocks.map((row) => [row.id, row]));
  const headings = [...root.querySelectorAll("[data-section-id].script-section-heading")];
  headings.forEach((heading, index) => {
    const sectionId = heading.dataset.sectionId;
    const menu = heading.querySelector("[data-section-action-menu]");
    const move = (label, after, before) => {
      const button = sortingButton(label, label);
      button.setAttribute("role", "menuitem");
      button.addEventListener("click", () => {
        menu.hidden = true;
        const destination = { afterSectionId: after?.dataset.sectionId ?? null,
          beforeSectionId: before?.dataset.sectionId ?? null };
        void queueSortingCommand({ kind: "move_section", sectionId, destination }, label, { structural: true });
      });
      menu.append(button);
    };
    if (index > 0) move("Move section up", headings[index - 2], headings[index - 1]);
    if (index + 1 < headings.length) move("Move section down", headings[index + 1], headings[index + 2]);
  });
  for (const item of root.querySelectorAll(".script-row")) {
    const row = rows.get(item.dataset.rowId);
    item.dataset.sortingRowId = row.id;
    const expanded = trial.expanded.has(row.id);
    item.classList.toggle("sorting-row--collapsed", !expanded);
    let cleanConnectors;
    const mountConnectors = () => {
      if (row.type !== "narration" || cleanConnectors) return;
      cleanConnectors = mountVisualConnectors(item, row);
      narrationCleanup.push(cleanConnectors);
    };
    item.classList.toggle("sorting-row--moved", trial.movedRowIds.includes(row.id));
    const controls = document.createElement("div");
    controls.className = "sorting-row-controls";
    const label = rowLabel(row);
    const expand = sortingButton(`${expanded ? "Collapse" : "Expand"} ${label}`, expanded ? "▾" : "▸");
    expand.setAttribute("aria-expanded", String(expanded));
    expand.addEventListener("click", () => {
      if (trial.pending || trial.busy) return;
      if (trial.expanded.delete(row.id)) {
        item.classList.add("sorting-row--collapsed");
        expand.textContent = "▸";
      } else {
        trial.expanded.add(row.id);
        item.classList.remove("sorting-row--collapsed");
        mountConnectors();
        expand.textContent = "▾";
      }
      expand.setAttribute("aria-expanded", String(trial.expanded.has(row.id)));
      expand.setAttribute("aria-label", `${trial.expanded.has(row.id) ? "Collapse" : "Expand"} ${label}`);
    });
    const summary = document.createElement("span");
    summary.textContent = label;
    controls.append(expand, summary);
    const before = gaps.findIndex((gap) => gap.beforeRowId === row.id);
    const after = gaps.findIndex((gap) => gap.afterRowId === row.id);
    for (const [step, destination] of [["up", gaps[before - 1]], ["down", gaps[after + 1]]]) {
      const button = sortingButton(`Move ${label} ${step}`, step === "up" ? "↑" : "↓");
      button.dataset.sortingMove = step;
      button.disabled = !destination;
      button.addEventListener("click", () => {
        if (trial.pending || trial.busy) return;
        void runSortingAction(() => moveSortingTrial({ kind: "move_rows", rowIds: [row.id], destination }), row.id, step);
      });
      controls.append(button);
    }
    item.prepend(controls);
    if (expanded) mountConnectors();
  }
}

function renderSorting(focusRowId, direction) {
  if (!sortingTrial) return;
  renderEditor();
  updateSortingControls();
  if (focusRowId) {
    const row = [...element("script-rows").querySelectorAll("[data-sorting-row-id]")]
      .find((item) => item.dataset.sortingRowId === focusRowId);
    const buttons = [...(row?.querySelectorAll(".sorting-row-controls button[data-sorting-move]:not(:disabled)") ?? [])];
    (buttons.find((button) => button.dataset.sortingMove === direction) ?? buttons[0] ?? element("sorting-discard")).focus();
  }
}

async function runSortingAction(action, rowId, direction) {
  const trial = sortingTrial;
  if (!trial || trial.busy || trial.pending || editRefused || composingRows.size) return;
  // The command queue settles before this action restores focus.
  sortingActionAwaitingFocus = trial;
  try {
    const pending = action();
    updateSortingControls();
    sortingStatus("Checking trial…");
    try {
      if (!await pending) {
        sortingStatus(sortingStaleMessage(trial));
        // Let a click retry a merge that is waiting on the host.
        if (sortingHeadMoved(trial)) { trial.attemptedKey = null; scheduleSortingRebase(); }
      }
      else if (!sortingTrial) { finishSorting(true); return; }
      else sortingStatus("Trial only. Accept to save this order, or discard to keep the original.");
    } catch (error) {
      sortingStatus(error.message);
      // A refused request may have blocked a merge of a head that moved meanwhile.
      scheduleSortingRebase();
    }
    if (sortingTrial === trial) {
      renderSorting(rowId, direction);
      if (!rowId) element("sorting-accept").focus();
    }
  } finally {
    if (sortingActionAwaitingFocus === trial) sortingActionAwaitingFocus = null;
    flushNavigation();
  }
}

element("open-sorting").addEventListener("click", () => {
  if (sortingTrial) {
    if (!element("footage-panel").hidden) researchPanel?.close();
    sortingTrial.preview = !sortingTrial.preview;
    setSortingMode(true);
    if (sortingTrial.preview) renderEditor();
    else renderSorting();
    sortingStatus(sortingTrial.preview ? "Previewing the pending script. Return to Sorting to make changes." :
      "Trial only. Your saved Draft is unchanged.");
    stashPanel?.update();
    return;
  }
  if (!beginSortingTrial()) return;
  occurrenceFootage?.close(false);
  researchPanel?.close();
  researchStillPanel?.close();
  activeAttach = null;
  activeReselect = null;
  setSortingMode(true);
  sortingStatus("Trial only. Your saved Draft is unchanged.");
  renderSorting();
  element("sorting-heading").focus();
});
element("sorting-discard").addEventListener("click", leaveSorting);
element("sorting-accept").addEventListener("click", () => { void runSortingAction(acceptSortingTrial); });

function showSortingChoices(open) {
  const choices = element("sorting-choices");
  choices.hidden = !open;
  element("sorting-outcomes").setAttribute("aria-expanded", String(open));
  if (open) choices.querySelector("button").focus();
}
element("sorting-outcomes").addEventListener("click", () => {
  showSortingChoices(element("sorting-choices").hidden);
});
element("sorting-choices").addEventListener("click", (event) => {
  const outcome = event.target.closest("[data-sorting-outcome]")?.dataset.sortingOutcome;
  if (outcome) void runSortingAction(() => acceptSortingTrial(outcome));
});
element("sorting-choices").addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  showSortingChoices(false);
  element("sorting-outcomes").focus();
});
function undoSorting() {
  const trial = sortingTrial;
  if (!trial || trial.preview || trial.acceptance || !trial.operations.length) return;
  void runSortingAction(async () => {
    trial.busy = true;
    try {
      const operations = trial.operations.slice(0, trial.history.at(-1));
      if (!await updateSortingDocument(trial, operations, await sortingRequest(trial, operations, "preview"))) return false;
      trial.history.pop();
      return true;
    } finally { trial.busy = false; }
  });
}
element("sorting-undo").addEventListener("click", undoSorting);

// Own the saved-head lane until an exact receipt and readback agree.
function lockExtrasEditor(locked) {
  for (const id of ["script-rows", "stash-panel", "footage-panel", "research-still-panel"]) {
    element(id).inert = locked;
  }
  projectTitle.readOnly = locked || !canRename() || !canEditAccount();
  for (const id of ["open-footage", "open-stash"]) element(id).disabled = locked;
  updateUndo();
}

element("project-home").addEventListener("click", (event) => {
  if (pendingExtras || historyRestore?.busy) event.preventDefault();
});

export function queueExtrasOperation(resolve, label) {
  if (!canEditAccount()) return Promise.resolve(false);
  if (sortingTrial) return queueSortingCommand(resolve, label, { structural: true });
  return startExtrasWrite(resolve, label, false);
}

function startExtrasWrite(resolve, label, isUndo, sortingBasis, history) {
  if (!prompterReady() || prompterDialog.open) {
    setSaveStatus(history ? `Finish saving the script before using ${history.direction === "undo" ? "Undo" : "Redo"}.` :
      "Finish saving the script before using Stash.");
    return Promise.resolve(false);
  }
  extrasFailure = undefined;
  const prior = scriptDocument;
  let operation;
  try {
    operation = resolve(prior);
  } catch (error) {
    setSaveStatus(error.message || "Choose the Stash material again.");
    return Promise.resolve(false);
  }
  const body = Object.freeze({ expectedRevision: documentRevision, clientMutationId: crypto.randomUUID(),
    ...(isUndo ? { document: operation } : { operation }),
    ...(liveAuthoring && !history && { recordHistory: true }),
    ...(liveSavedHead && { liveHead: { digest: liveSavedHead.digest, liveSequence: liveSavedHead.liveSequence } }) });
  pendingExtras = { projectId: activeProjectId, prior, body, digest: documentDigest,
    label, isUndo, sortingBasis, history, live: liveAuthoring, restoreRevision: liveAuthoring?.read().status?.restoreRevision,
    receipt: null, uncertain: false };
  clearPreparedPrompter("Save your script before exporting.");
  lockExtrasEditor(true);
  setSaveStatus();
  return retryExtrasWrite();
}

function retryExtrasWrite() {
  if (!pendingExtras || extrasRunning) return Promise.resolve(false);
  extrasRunning = true;
  extrasFailure = undefined;
  commandsPending += 1;
  const pending = pendingExtras;
  setSaveStatus();
  commandQueue = commandQueue.then(async () => {
    const { projectId, prior, body, digest, label, isUndo } = pending;
    const path = `/${projectId}/document`;
    const sameBasis = () => activeProjectId === projectId && scriptDocument === prior &&
      documentRevision === body.expectedRevision && documentDigest === digest &&
      !documentSaving && !documentDirty && !pendingDocument && (!pending.live || liveHeadReady());
    const sameBinding = pending.live && pending.live === liveAuthoring;
    if (!sameBasis() && !(pending.uncertain && sameBinding)) {
      pendingExtras = undefined;
      if (pending.live) {
        extrasFailure = { message: staleExtrasMessage(pending) };
        return false;
      }
      extrasFailure = { message: "The open script changed. Reload the saved script.", action: "conflict" };
      conflicted = true;
      return false;
    }
    if (!pending.receipt) {
      const receipt = await api(isUndo ? path : path + "/extras-operations", isUndo ? "PUT" : "POST", body);
      if (receipt.projectId !== projectId || receipt.clientMutationId !== body.clientMutationId ||
          receipt.revision !== body.expectedRevision + 1 || !savedDigestPattern.test(receipt.digest)) {
        throw new Error("The saved Stash receipt could not be verified.");
      }
      pending.receipt = receipt;
    }
    if (pending.live) {
      pendingExtras = undefined;
      if (pending.live !== liveAuthoring || !canEditAccount()) return false;
      if (pending.restoreRevision === pending.live.read().status?.restoreRevision) {
        if (pending.history) pending.live.completeExtrasHistory(pending.history.direction, pending.history.action);
        else pending.live.recordExtras(label, body.clientMutationId, body.operation);
      }
      typingGroup = null;
      return savedNotice(pending.receipt) || true;
    }
    const saved = await api(path);
    if (!sameBasis() || saved.document?.projectId !== projectId || saved.document.id !== prior.id ||
        saved.revision !== pending.receipt.revision || saved.digest !== pending.receipt.digest) {
      conflicted = true;
      undoStack.length = 0;
      pendingExtras = undefined;
      extrasFailure = { message: "The saved head changed. Open the saved script to continue.", action: "conflict" };
      return false;
    }
    const previousProjection = visualProjection;
    scriptDocument = saved.document;
    documentRevision = saved.revision;
    documentDigest = saved.digest;
    captureClipBreakerSaved(saved.document, saved.revision, saved.digest);
    if (isUndo && pending.sortingBasis) {
      undoStack.pop();
      // The exact pre-Sorting document is saved again at a new revision.
      const earlier = undoStack.at(-1)?.durable;
      if (earlier?.revision === pending.sortingBasis.revision && earlier.digest === pending.sortingBasis.digest) {
        earlier.revision = saved.revision;
        earlier.digest = saved.digest;
        earlier.document = saved.document;
      }
    } else {
      // Older snapshots cannot cross a whole-row Extras mutation boundary.
      undoStack.length = 0;
      if (!isUndo) undoStack.push({ document: prior, label,
        durable: { revision: saved.revision, digest: saved.digest, document: saved.document } });
    }
    typingGroup = null;
    lastSplit = null;
    structuralFocus = null;
    activeAttach = null;
    activeReselect = null;
    visualFeedback = "";
    pendingExtras = undefined;
    invalidateProjection(false);
    researchPanel?.update();
    researchStillPanel?.update();
    void refreshProjection(scriptDocument, true, previousProjection);
    void refreshMusicWarnings();
    scheduleRender(true);
    return savedNotice(pending.receipt) || true;
  }).catch((error) => {
    // A live saved-head guard refuses only after the server checks for a
    // previously committed mutation. Other errors cannot settle a lost receipt.
    const savedHeadRefused = liveAuthoring?.projectId === pending.projectId && pending.body.liveHead &&
      error instanceof ApiError && error.status === 409 && error.body?.error === "version_conflict" &&
      (["conflict", "pending", "unstorable"].includes(error.body?.liveHead) ||
        error.body?.operationCode === "EXTRAS_HISTORY_INCOMPATIBLE");
    if (!pending.receipt && (!pending.uncertain || savedHeadRefused) && error instanceof ApiError &&
        [400, 401, 403, 404, 409].includes(error.status)) {
      pendingExtras = undefined;
      if (pending.history && error.body?.operationCode === "EXTRAS_HISTORY_INCOMPATIBLE") {
        extrasFailure = { message: `${pending.label} could not be applied. The affected rows or Stash placement changed.` };
      } else if (error.status === 409) {
        if (liveAuthoring) {
          extrasFailure = { message: staleExtrasMessage(pending) };
        } else {
          conflicted = true;
          undoStack.length = 0;
          extrasFailure = { message: "A newer script was saved elsewhere. Open the saved script to continue.", action: "conflict" };
        }
      } else {
        extrasFailure = { message: "Stash change refused. The saved script was not changed." };
      }
    } else {
      pending.uncertain = true;
      extrasFailure = { message: pending.receipt ?
        "Stash change was saved, but its saved script could not be read. Retry readback." :
        "Stash delivery is unconfirmed. Retry the same change.", action: "retry" };
    }
    return false;
  }).finally(() => {
    extrasRunning = false;
    commandsPending -= 1;
    lockExtrasEditor(Boolean(pendingExtras));
    if (!pendingExtras && !extrasFailure && !pending.isUndo && !pending.history && canEditAccount()) stashPanel.open();
    setSaveStatus();
    if (renderRequested) scheduleRender();
  });
  return commandQueue;
}

function staleExtrasMessage({ history, label }) {
  return history ? `${label} could not be applied to the current saved head. Try again after the script is saved.` :
    "The script changed before that Stash edit. Try again after the current script is saved.";
}

const staleNarrationEdit = "The script changed while you were typing.";

function rebaseNarrationEdit(row, command, basis, authoredEdit) {
  const map = (edit) => basis.map(edit.startOffset, edit.endOffset, true);
  const range = map(command);
  const normalized = map(authoredEdit);
  if (!range || !normalized) throw new Error(staleNarrationEdit);
  const edit = normalizedTextEdit(row, range.start, range.end, command.insertedText);
  // A direction-edge edit can also remove brackets or whitespace. Require
  // those characters to be exactly the ones on the writer's original basis.
  if (edit.startOffset !== normalized.start || edit.endOffset !== normalized.end ||
      edit.insertedText !== authoredEdit.insertedText) throw new Error(staleNarrationEdit);
  return { ...command, startOffset: range.start, endOffset: range.end };
}

function queueCommand(command, label, options = {}) {
  if (!canEditAccount() || liveAuthoring && !liveReadReady) return Promise.resolve(false);
  if (sortingTrial) return options.selectedStashDrop ? Promise.resolve(false) : queueSortingCommand(command, label, options);
  if (pendingExtras || historyRestore?.busy || options.structural && composingRows.size) return Promise.resolve(false);
  if (extrasFailure && !extrasFailure.action) extrasFailure = undefined;
  const generation = accountGeneration;
  const inputAt = performance.now();
  commandsPending += 1;
  if (liveAuthoring) updateUndo();
  clearPreparedPrompter("Save your script before exporting.");
  setSaveStatus();
  let commandError;
  commandQueue = commandQueue.then(async () => {
    if (generation !== accountGeneration || !canEditAccount() || conflicted || editRefused) return false;
    // Input arriving during a Tab split occupies its normal place in this
    // queue, but must be resolved against the accepted destination row.
    if (options.prepareSplitInput) {
      const next = options.prepareSplitInput(scriptDocument);
      if (!next) return true;
      ({ command, label, options } = next);
    }
    if (options.expectedProjectId && (activeProjectId !== options.expectedProjectId ||
        scriptDocument?.projectId !== options.expectedProjectId)) {
      if (options.researchClipAudio) throw Object.assign(new Error("The open script changed."), { code: "stale-selection" });
      throw new Error(`The open script changed before the ${options.researchQuote ? "quote" : options.researchStill ? "still" : "footage"} was inserted.`);
    }
    const liveText = liveAuthoring && command?.kind === "edit_narration_text" && options.liveText;
    let rebasedText = false;
    let textRow;
    if (options.expectedRow) {
      const expected = options.expectedRow;
      const row = scriptDocument.activeDraft.blocks.find((item) => item.id === expected.id);
      const matchesNarration = row?.type === "narration" && row.text === expected.text &&
        Boolean(row.plainDirection) === expected.plainDirection;
      const matchesCleared = row?.type === "visual_only" && row.clearedNarration &&
        expected.text === "" && !expected.plainDirection;
      if (liveText) textRow = row;
      const basis = liveText && liveText.basis();
      if (liveText?.mayRebase && basis && (!matchesNarration || basis.changed) &&
          row?.type === "narration" && Boolean(row.plainDirection) === expected.plainDirection) {
        command = rebaseNarrationEdit(row, command, basis, liveText.edit);
        rebasedText = true;
      } else if (!matchesNarration && !matchesCleared || basis?.changed) {
        throw new Error(staleNarrationEdit);
      }
    }
    // A keyboard structural intent is resolved against the latest document,
    // after any earlier typed words have received their real model token IDs.
    const resolved = typeof command === "function" ? command(scriptDocument) : command;
    if (options.bindResearch) {
      const basis = options.bindResearch;
      let receipt, saved;
      try {
        receipt = await researchMediaRequest(basis, resolved, "bind");
        if (receipt.bound && receipt.revision === basis.revision && receipt.digest === basis.digest) return true;
        saved = await api(`/${basis.projectId}/document`);
      } catch (error) {
        // A lost response can follow a successful commit. Stop editing this
        // local head until the user opens the authoritative saved script.
        const definitelyRefused = error instanceof ResearchStillApiError && [400, 403, 404, 422].includes(error.status);
        if (trimBasisCurrent(basis) && (receipt || !definitelyRefused)) {
          conflicted = true;
          documentSaveFailure = { message: "The binding could not be confirmed. Open the saved script to continue.", action: "conflict" };
        }
        throw error;
      }
      // The binding endpoint uses the saved-document CAS directly. Adopt that
      // exact receipt before releasing the queue to any editor command.
      if (!trimBasisCurrent(basis)) return false;
      if (saved.document?.projectId !== basis.projectId || saved.document.id !== basis.document.id ||
          saved.revision !== receipt.revision || saved.digest !== receipt.digest) {
        conflicted = true;
        documentSaveFailure = { message: "The saved script changed. Open the saved script to continue.", action: "conflict" };
        return false;
      }
      typingGroup = null;
      lastSplit = null;
      if (!liveAuthoring) undoStack.push({ document: basis.document, label });
      const previousProjection = visualProjection;
      scriptDocument = saved.document;
      documentRevision = saved.revision;
      documentDigest = saved.digest;
      captureClipBreakerSaved(saved.document, saved.revision, saved.digest);
      updateUndo();
      void refreshProjection(scriptDocument, true, previousProjection);
      void refreshMusicWarnings();
      return true;
    }
    if (options.replaceResearch) {
      const basis = options.replaceResearch;
      const saved = await saveFootageEdit(basis, resolved);
      if (!saved) return false;
      undoStack.push({ document: basis.document, label, footageUndo: {
        originalRevision: basis.revision, undoProof: saved.undoProof,
      } });
      adoptFootageSave(saved);
      return true;
    }
    if (options.trim) {
      const basis = options.trim;
      if (!trimBasisCurrent(basis)) throw new Error("The saved script changed. Choose the footage again.");
      const result = await authoringVisualPost("research-trim", { ...trimEnvelope(basis), command: resolved });
      if (!trimBasisCurrent(basis) || result.document?.projectId !== basis.projectId ||
          JSON.stringify(result.document) === JSON.stringify(basis.document)) {
        throw new Error("The saved script changed or the trim did not change the footage.");
      }
      typingGroup = null;
      if (!liveAuthoring) undoStack.push({ document: basis.document, label });
      const previousProjection = visualProjection;
      adoptCommandDocument(basis.document, result.document, label);
      lastSplit = null;
      updateUndo();
      // saveDocument uses the same expectedRevision, never a refreshed head.
      void saveDocument();
      void refreshProjection(scriptDocument, true, previousProjection);
      return true;
    }
    if (options.research || options.researchStill || options.researchQuote || options.researchStash) {
      typingGroup = null;
      const prior = scriptDocument;
      const quote = options.researchQuote === true;
      const path = options.researchAudio ? "research-audio-insert" : options.researchClipAudio ? "research-clip-audio-insert" : options.researchStash ? "research-stash" : quote ? "research-quote-insert" :
        options.researchStill ? "research-still-insert" : "research-insert";
      const result = await authoringVisualPost(path, {
        timelineProjectId: options.expectedProjectId, document: prior,
        expectedDocumentRevision: prior.rowEditRevision ?? 0, ...resolved,
      });
      if (activeProjectId !== options.expectedProjectId || scriptDocument !== prior ||
          options.clipAudioCurrent && !options.clipAudioCurrent()) {
        if (options.researchClipAudio) throw Object.assign(new Error("The script changed before clip audio was placed."), { code: "stale-selection" });
        throw new Error(`The open script changed before the ${quote ? "quote" : options.researchStill ? "still" : "footage"} was inserted.`);
      }
      if (JSON.stringify(result.document) === JSON.stringify(prior)) {
        throw new Error(`${quote ? "Quote" : options.researchStill ? "Still" : "Footage"} insertion did not change the script.`);
      }
      if (!liveAuthoring) undoStack.push({ document: prior, label });
      const previousProjection = visualProjection;
      try {
        adoptCommandDocument(prior, result.document, label);
      } catch (error) {
        if (options.researchClipAudio) error.code = "stale-selection";
        throw error;
      }
      researchPanel?.update();
      researchStillPanel?.update();
      stashPanel?.update();
      lastSplit = null;
      updateUndo();
      void saveDocument();
      void refreshProjection(scriptDocument, true, previousProjection);
      return true;
    }
    if (options.researchQuoteBox) {
      typingGroup = null;
      const prior = scriptDocument;
      const result = await authoringVisualPost("research-quote-box-edit", {
        document: prior, expectedDocumentRevision: prior.rowEditRevision ?? 0, ...resolved,
      });
      if (activeProjectId !== options.expectedProjectId || scriptDocument !== prior) {
        throw new Error("The open script changed before the quote box was edited.");
      }
      if (JSON.stringify(result.document) === JSON.stringify(prior)) {
        throw new Error("The quote box edit did not change the script.");
      }
      const previousProjection = visualProjection;
      adoptCommandDocument(prior, result.document, label);
      const undoEntry = { document: prior, label };
      if (!liveAuthoring) undoStack.push(undoEntry);
      researchPanel?.update();
      lastSplit = null;
      updateUndo();
      void saveDocument();
      void refreshProjection(scriptDocument, true, previousProjection);
      if (typeof resolved.edit?.displayText === "string") {
        undoEntry.quoteDefault = updateQuoteDisplayDefaultAfterSave({ projectId: options.expectedProjectId,
          rowId: resolved.rowId, overlayId: resolved.overlayId, displayText: resolved.edit.displayText });
      }
      return true;
    }
    if (options.visual) {
      typingGroup = null;
      const row = scriptDocument.activeDraft.blocks.find((item) => item.id === resolved?.blockId);
      if (!row?.primaryVisualSequence) throw new Error("The visual's row is no longer available.");
      const prior = scriptDocument;
      const result = await authoringVisualPost("visual-command", {
        document: prior, command: resolved, expectedSequenceVersion: row.primaryVisualSequence.version,
      });
      if (JSON.stringify(result.document) === JSON.stringify(prior)) {
        throw new Error("This visual edit did not change the script.");
      }
      if (!liveAuthoring) undoStack.push({ document: prior, label });
      const previousProjection = visualProjection;
      adoptCommandDocument(prior, result.document, label);
      lastSplit = null;
      ++projectionGeneration;
      clearTimeout(projectionTimer);
      visualProjection = result.projection ?? null;
      flashVisualIds = visualProjection ? changedCueIds(previousProjection, visualProjection) : new Set();
      if (!visualProjection) invalidateProjection();
      updateUndo();
      void saveDocument();
      scheduleRender(true);
      return true;
    }
    const sequenceVersion = visualCommandKinds.has(resolved?.kind) ? (() => {
      const row = scriptDocument.activeDraft.blocks.find((item) => item.id === resolved.blockId);
      if (row?.type !== "narration" || !Number.isSafeInteger(row.primaryVisualSequence?.version)) {
        throw new Error("The selected visual sequence is no longer available.");
      }
      return row.primaryVisualSequence.version;
    })() : undefined;
    if (options.paste) {
      typingGroup = null;
      const prior = scriptDocument;
      const result = await applyPlainPaste(prior, resolved);
      if (result.document === prior && prior === scriptDocument) {
        options.onSplitApplied?.(scriptDocument, structuralFocus);
        scheduleRender(true);
        return true;
      }
      if (!liveAuthoring) undoStack.push({ document: scriptDocument, label });
      const previousProjection = visualProjection;
      adoptCommandDocument(prior, result.document, label);
      invalidateProjection(false);
      lastSplit = null;
      structuralFocus = result.focusAfter;
      options.onSplitApplied?.(scriptDocument, structuralFocus);
      updateUndo();
      void saveDocument();
      void refreshProjection(scriptDocument, true, previousProjection);
      return true;
    }
    const replay = resolved.kind === "join_rows" && resolved.direction === "previous" &&
      resolved.words === null && lastSplit?.newRowId === resolved.rowId &&
      lastSplit.revision === scriptDocument.rowEditRevision ? lastSplit : null;
    const previous = options.focusPrevious ? scriptDocument.activeDraft.blocks[
      scriptDocument.activeDraft.blocks.findIndex((item) => item.id === resolved.rowId) - 1
    ] : null;
    const prior = scriptDocument;
    if (["add_row_transition", "edit_row_transition"].includes(resolved.kind) &&
        (!await waitForDocumentSave() || scriptDocument !== prior)) {
      throw new Error("Save the current script and refresh timing before choosing a transition.");
    }
    if (["set_music_cue_source_trim", "set_music_cue_fade_out"].includes(resolved.kind) &&
        (!await waitForDocumentSave() || scriptDocument !== prior)) {
      throw new Error("Save the current script before adjusting this music cue.");
    }
    const result = options.selectedStashDrop
      ? await applySelectedStashTransfer(prior, resolved, options.selectedStashDrop, applyBrowserCommand, () => {
        if (scriptDocument !== prior || activeProjectId !== options.selectedStashDrop.projectId ||
            !canEditAccount() || sortingTrial || pendingExtras || editRefused || conflicted || composingRows.size) {
          throw new Error("The script changed before the saved visual could be attached.");
        }
      })
      : liveText ? applyLiveNarrationCommand(prior, resolved)
      : await applyBrowserCommand(prior, resolved, replay?.proof, sequenceVersion);
    let exactTextEdit, acceptedRow, acceptedCaret;
    if (liveText) {
      acceptedRow = result.document.activeDraft.blocks.find((item) => item.id === resolved.rowId);
      const after = acceptedRow.type === "narration" ? acceptedRow.text : "";
      const before = textRow.type === "narration" ? textRow.text : "";
      const edit = textRow.type === "narration"
        ? normalizedTextEdit(textRow, resolved.startOffset, resolved.endOffset, resolved.insertedText) : resolved;
      const spliced = before.slice(0, edit.startOffset) + edit.insertedText + before.slice(edit.endOffset);
      if (rebasedText && spliced !== after) throw new Error(staleNarrationEdit);
      if (textRow.type === "narration" && acceptedRow.type === "narration" && spliced === after) {
        exactTextEdit = { ...edit, rowId: resolved.rowId };
      }
      acceptedCaret = Math.min(edit.startOffset + edit.insertedText.length, after.length);
    }
    if (resolved.kind === "move_visual_to_row" || resolved.kind === "move_wordless_visual") activeAttach = null;
    // Never join a paragraph, paste, selection replacement, stage action or
    // structural command to typing. Consecutive scalar insertions/backspaces
    // at the same caret are eligible; a changed cursor/session breaks the run.
    const plainTyping = options.typingSession && resolved.kind === "edit_narration_text" &&
      !options.structural && !options.paste && typeof resolved.insertedText === "string";
    const deleted = plainTyping && resolved.insertedText === "" &&
      resolved.endOffset > resolved.startOffset && resolved.endOffset - resolved.startOffset <= 2;
    const inserted = plainTyping && resolved.startOffset === resolved.endOffset &&
      resolved.insertedText.length > 0 && resolved.insertedText.length <= 2 && !resolved.insertedText.includes("\n");
    const editKind = inserted ? "insert" : deleted ? "delete" : null;
    const last = typingGroup;
    const adjacent = editKind === "insert" && last?.endOffset === resolved.startOffset ||
      editKind === "delete" && (last?.startOffset === resolved.startOffset || last?.startOffset === resolved.endOffset);
    const merge = !!(editKind && last && last.kind === editKind && adjacent &&
      last.rowId === resolved.rowId && last.session === options.typingSession &&
      last.boundary === options.typingBoundary && inputAt >= last.at && inputAt - last.at <= 1000);
    if (!liveAuthoring && !merge) undoStack.push({ document: scriptDocument, label });
    typingGroup = editKind ? {
      kind: editKind, rowId: resolved.rowId, startOffset: resolved.startOffset,
      endOffset: resolved.startOffset + resolved.insertedText.length,
      session: options.typingSession, boundary: options.typingBoundary, at: inputAt,
    } : null;
    const previousProjection = visualProjection;
    adoptCommandDocument(prior, result.document, label, {
      draftEdit: exactTextEdit, continueUndo: merge && !liveText?.composition,
      groupTyping: editKind && !liveText?.composition,
    });
    // Apply and adopt live text without yielding between them. This also
    // gives the mounted editor a fresh basis before its next input event.
    if (liveText) liveText.accepted(acceptedRow, acceptedCaret);
    invalidateProjection(false);
    visualFeedback = [
      ...(result.evidence?.dropped ?? []),
      ...(result.diagnostics ?? []).filter((item) => item.code === "VISUAL_AUDIO_MATCH_CLEARED"),
    ].map((item) => item.message).join(" ");
    lastSplit = resolved.kind === "split_row" && typeof result.splitProof === "string" ? {
      proof: result.splitProof, newRowId: resolved.newRowId, originalRowId: resolved.rowId,
      revision: scriptDocument.rowEditRevision, caret: options.splitCaret,
    } : null;
    if (options.focusAfter) structuralFocus = options.focusAfter;
    else if (previous?.type === "narration") structuralFocus = replay
      ? { rowId: replay.originalRowId, offset: replay.caret }
      : { rowId: previous.id, offset: previous.text.length + (previous.text.endsWith("\n") ? 0 : 1) };
    options.onSplitApplied?.(scriptDocument, structuralFocus);
    if (options.cardFocus) cardFocus = options.cardFocus;
    updateUndo();
    void saveDocument();
    // Clearing narration can change the row's controls while its editor still has focus.
    const clearedNarration = resolved.kind === "edit_narration_text" && resolved.insertedText === "" &&
      scriptDocument.activeDraft.blocks.some((row) => row.id === resolved.rowId && row.type === "visual_only");
    void refreshProjection(scriptDocument, options.structural || Boolean(options.onSplitApplied) || clearedNarration, previousProjection);
    return true;
  }).catch((error) => {
    typingGroup = null;
    options.onSplitRefused?.(error);
    options.onClipAudioError?.(error);
    if (options.expectedRow && (!options.structural || options.paste)) {
      editRefused = true;
      refusedMessage = `${error.message || "Edit could not be applied."} Your unsaved text is still here; copy it or discard it to continue.`;
      element("discard-edit").hidden = false;
      element("discard-edit").disabled = true;
    }
    if (!options.onClipAudioError) {
      commandError = refusedMessage || (options.bindResearch ? "Could not confirm the media binding." : error.message) || "Edit could not be applied.";
    }
    if (options.bindResearch) options.bindError = error;
    return false;
  }).finally(() => {
    commandsPending -= 1;
    if (liveAuthoring) updateUndo();
    setSaveStatus(commandError);
    if (editRefused && commandsPending === 0) element("discard-edit").disabled = false;
    if (renderRequested) scheduleRender();
  });
  return options.bindResearch ? commandQueue.then(ok => {
    if (options.bindError) throw options.bindError;
    return ok;
  }) : commandQueue;
}

function updateUndo() {
  const button = element("undo");
  const actions = liveAuthoring?.history("undo") ?? undoStack;
  const action = actions.at(-1);
  const label = action ? `Undo ${action.label}` : "Undo";
  button.disabled = Boolean(pendingExtras) || !action ||
    Boolean(liveAuthoring && (!liveReadReady || !canEditAccount() || commandsPending || editRefused || conflicted));
  button.textContent = `↶ ${label}`;
  button.setAttribute("aria-label", label);
  button.title = action ? button.textContent : "Nothing to undo in this session";
  const history = element("undo-history");
  history.replaceChildren(...actions.slice(-10).reverse().map(({ label }) => {
    const item = document.createElement("li");
    item.textContent = label;
    return item;
  }));
  if (!history.childElementCount) {
    const item = document.createElement("li");
    item.textContent = "Nothing to undo in this session";
    history.append(item);
  }
}

function runLiveHistory(direction) {
  if (!liveAuthoring || !liveReadReady || !canEditAccount() || pendingExtras || historyRestore?.busy || sortingTrial ||
      prompterDialog.open || composingRows.size || editRefused || conflicted) return;
  const action = liveAuthoring.history(direction).at(-1);
  if (!action) return;
  const label = `${direction === "undo" ? "Undo" : "Redo"} ${action.label}`;
  if (commandsPending) {
    setSaveStatus(`Finish the current edit before using ${label}.`);
    return;
  }
  if (extrasFailure && !extrasFailure.action) extrasFailure = undefined;
  if (action.extras) {
    void startExtrasWrite(() => ({ kind: "extras_history", direction, ...action.extras }),
      label, false, undefined, { direction, action });
    return;
  }
  typingGroup = null;
  if (!liveAuthoring[direction]()) {
    setSaveStatus(`${label} could not be applied because the affected edit changed.`);
  }
}

function undo() {
  if (!canEditAccount()) return;
  if (pendingExtras || historyRestore?.busy || sortingTrial || prompterDialog.open || composingRows.size) return;
  if (liveAuthoring) { runLiveHistory("undo"); return; }
  const entry = undoStack.at(-1);
  if (entry?.durable) {
    if (entry.durable.revision !== documentRevision || entry.durable.digest !== documentDigest) {
      setSaveStatus("This Stash Undo no longer matches the saved head.");
      return;
    }
    void startExtrasWrite(() => entry.document, "Undo " + entry.label, true, entry.sortingBasis);
    return;
  }
  clearPreparedPrompter("Save your script before exporting.");
  activeAttach = null;
  typingGroup = null;
  commandsPending += 1;
  setSaveStatus();
  let undoError;
  commandQueue = commandQueue.then(async () => {
    // Earlier requests may have completed after Undo was queued, restoring
    // a typing group. Undo is a history boundary at *execution* as well.
    typingGroup = null;
    if (conflicted || editRefused || !undoStack.length || undoStack.at(-1)?.durable) return;
    const undone = undoStack.at(-1);
    if (undone.footageUndo) {
      try {
        const saved = await saveFootageEdit({
          projectId: activeProjectId, document: scriptDocument, revision: documentRevision, digest: documentDigest,
        }, undone.footageUndo, true);
        if (saved && undoStack.at(-1) === undone) {
          undoStack.pop();
          adoptFootageSave(saved);
        }
      } catch (error) { undoError = error.message; }
      return;
    }
    const restoreQuoteDefault = await undone.quoteDefault;
    if (conflicted || editRefused || undoStack.at(-1) !== undone) return;
    const previousProjection = visualProjection;
    scriptDocument = undoStack.pop().document;
    researchPanel?.update();
    invalidateProjection(false);
    visualFeedback = "";
    lastSplit = null;
    structuralFocus = null;
    updateUndo();
    documentDirty = true;
    void saveDocument();
    void refreshProjection(scriptDocument, true, previousProjection);
    if (restoreQuoteDefault && await waitForDocumentSave() && activeProjectId === restoreQuoteDefault.projectId) {
      const { projectId, rowId, overlayId, undo } = restoreQuoteDefault;
      try {
        await authoringVisualPost("research-quote-display-default", {
          timelineProjectId: projectId, rowId, overlayId, undo,
          expectedRevision: documentRevision, expectedDigest: documentDigest,
        });
        void researchPanel?.refresh?.();
      } catch {
        setSaveStatus("Quote box undo saved. The Library display default could not be restored.");
      }
    }
  }).finally(() => {
    commandsPending -= 1;
    setSaveStatus(undoError);
    if (editRefused && commandsPending === 0) element("discard-edit").disabled = false;
    if (renderRequested) scheduleRender();
  });
}
element("undo").addEventListener("click", undo);
document.addEventListener("keydown", (event) => {
  // Modal controls own keys while the editor behind them is inactive.
  if (document.querySelector("dialog[open]") || pendingExtras || historyRestore?.busy) return;
  // Sidebar inputs own native text undo, never script or Sorting history.
  if (event.target?.closest?.("#comments-sidebar, #history-sidebar")) return;
  // Unsaved Wall of Text typing belongs to the textarea's native undo/redo,
  // not the script's history. The toolbar Undo still reverses a saved copy.
  if (event.target?.matches?.("[data-wall-copy-input]") &&
      (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") return;
  if (sortingTrial) {
    if (!event.isComposing && (event.metaKey || event.ctrlKey) && !event.shiftKey &&
        event.key.toLowerCase() === "z" && !event.defaultPrevented) {
      event.preventDefault();
      undoSorting();
    }
    if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
      event.preventDefault();
      if (!sortingTrial.busy) leaveSorting();
    }
    return;
  }
  if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && activeAttach) {
    event.preventDefault();
    cancelAttach();
    return;
  }
  if (liveAuthoring && canEditAccount() && !composingRows.size && !event.isComposing &&
      (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "z") {
    event.preventDefault();
    runLiveHistory("redo");
    return;
  }
  if (!event.isComposing && (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
    event.preventDefault();
    undo();
  }
  if (!event.isComposing && (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    if (!activeProjectId) return;
    const selection = document.getSelection();
    const text = selection && !selection.isCollapsed ? selection.toString().trim() : "";
    const editor = selection?.anchorNode?.parentElement?.closest?.("[data-narration-editor]");
    if (editor && editor.contains(selection.focusNode)) {
      const rowId = editor.closest("[data-row-kind='narration']")?.dataset.rowId;
      const row = scriptDocument?.activeDraft.blocks.find((item) => item.id === rowId);
      const target = selectedNarrationTarget();
      if (row?.type === "narration" && target?.selected && text) {
        const range = selection.getRangeAt(0);
        const prefix = range.cloneRange();
        prefix.selectNodeContents(editor);
        prefix.setEnd(range.startContainer, range.startOffset);
        openFootageForWords({ rowId, text: row.text, selection: {
          start: prefix.toString().length, end: prefix.toString().length + range.toString().length,
        }, seed: text, from: editor });
        return;
      }
      if (row?.type === "narration" && target && !target.selected) {
        openLibraryAtCaret(target, editor);
        return;
      }
    }
    if (text && editor && editor.contains(selection.focusNode)) {
      const range = selection.getRangeAt(0);
      const prefix = range.cloneRange();
      prefix.selectNodeContents(editor);
      prefix.setEnd(range.startContainer, range.startOffset);
      const rowId = editor.closest("[data-row-id]")?.dataset.rowId;
      const row = scriptDocument?.activeDraft.blocks.find((item) => item.id === rowId);
      if (row?.type === "narration") {
        openFootageForWords({ rowId, text: row.text, selection: {
          start: prefix.toString().length, end: prefix.toString().length + range.toString().length,
        }, seed: text, from: editor });
        return;
      }
    }
    stashPanel.close(false);
    void researchPanel.open({ from: document.activeElement });
  }
});

function showOpenError(error) {
  if (error instanceof ApiError && error.status === 401) {
    homeStatus.textContent = browserRequired;
    return;
  }
  homeStatus.textContent = error instanceof ApiError && [403, 404].includes(error.status) ?
    "Couldn’t open that script. Check the link or project ID." :
    "Couldn’t load the script. Check that VERA Authoring is running and try again.";
}

async function openScript(projectId) {
  if (pendingExtras || historyRestore?.busy || sortingTrial?.acceptance) return;
  if (opening && (!accountPanel.accountMode() || !openRequest || openRequest.projectId === projectId)) return;
  occurrenceFootage?.close(false);
  opening = true;
  const request = openRequest = { projectId };
  occurrenceFootage?.update();
  homeStatus.textContent = "Opening script…";
  try {
    if (classicEntry) await showScript(projectId);
    else {
      // Retain the chooser's existing authorization/error feedback. The new
      // page independently reads the requested project's saved receipt.
      await api(`/${projectId}`);
      if (openRequest === request) {
        homeStatus.textContent = "Opening script… If it doesn’t open, press Open script again.";
        location.assign(projectLink(projectId));
      }
    }
  }
  catch (error) { if (openRequest === request && !accountEnded) showOpenError(error); }
  finally {
    if (openRequest === request) {
      openRequest = undefined;
      opening = false;
      syncHistory();
      updatePrompterControls();
      occurrenceFootage?.update();
    }
  }
}

function newScript(title) {
  const projectId = crypto.randomUUID();
  return {
    projectId, title, clientRequestId: crypto.randomUUID(),
    document: {
      schemaVersion: "script-document/v2", id: crypto.randomUUID(), projectId, title,
      activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
      liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}`,
    },
  };
}

newForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (opening || pendingExtras) return;
  const title = newTitle.value.trim();
  if (!title) {
    homeStatus.textContent = "Enter a name for the new script.";
    return;
  }
  // This page stays usable until the editor's page arrives. Pressing Start again opens
  // the script just made; it never makes a second one.
  if (createdScript?.title === title) { location.assign(projectLink(createdScript.projectId)); return; }
  opening = true;
  newTitle.readOnly = true;
  homeStatus.textContent = "Saving new script…";
  if (pendingCreate?.title !== title) pendingCreate = newScript(title);
  let created = false;
  try {
    await api("", "POST", pendingCreate);
    created = true;
    const projectId = pendingCreate.projectId;
    if (classicEntry) await showScript(projectId);
    pendingCreate = undefined;
    if (!classicEntry) {
      createdScript = { projectId, title };
      homeStatus.textContent = "Script saved. Opening it… If it doesn’t open, press Start script again.";
      location.assign(projectLink(projectId));
    }
  } catch (error) {
    homeStatus.textContent = error instanceof ApiError && error.status === 401 ? browserRequired : created ?
      "Script saved. Couldn’t open it. Try Start script again." :
      "Couldn’t save the new script. Its name is still here. Try Start script again.";
  } finally {
    newTitle.readOnly = false;
    opening = false;
    syncHistory();
    updatePrompterControls();
  }
});

openForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const id = readProjectId(openLink.value);
  if (id) void openScript(id);
  else homeStatus.textContent = "Enter a saved script link or project ID.";
});

function setSaveStatus(message = "Saved") {
  // A failure belongs to its outstanding mutation, not the last UI event.
  // A conflict prevents either retry; otherwise document Retry takes priority.
  const failure = [extrasFailure, documentSaveFailure, nameSaveFailure].find((item) => item?.action === "conflict") ??
    documentSaveFailure ?? nameSaveFailure ?? extrasFailure;
  let action;
  if (failure) ({ message, action } = failure);
  else if (editRefused) message = refusedMessage;
  else if (message === "Saved") {
    if (pendingExtras || documentSaving || saving || commandsPending) message = "Saving…";
    else if (project && !projectTitle.value.trim()) {
      message = "Project name is required. Your change is unsaved.";
      if (liveAuthoring) {
        const live = liveAuthoring.read();
        if (live.state === "offline" || live.connectionRefused) action = "retry";
      }
    }
    else if (pendingDocument || documentDirty || pendingName || composingRows.size ||
        (project && projectTitle.value.trim() !== project.title)) message = "Unsaved changes";
    else if (liveAuthoring) {
      const live = liveAuthoring.read();
      const materializationWarning = live.status?.materialization === "unstorable"
        ? "Live changes cannot be saved yet" : "";
      message = live.connectionRefused ? [live.state, materializationWarning].filter(Boolean).join(" · ") :
        materializationWarning || (live.state === "synced" ? liveHeadReady() ? "Saved" : "Saving…" : live.state);
      // The panel owns failed-save retries; a refused connection still needs
      // the existing immediate reconnect action even with no unsaved edits.
      if (live.state === "offline" || live.connectionRefused) action = "retry";
    }
    else if (visualFeedback) message = `Saved · ${visualFeedback}`;
  }
  if (saveStatus.textContent !== message) saveStatus.textContent = message;
  retrySave.hidden = action !== "retry" || !canEditAccount();
  openSaved.hidden = action !== "conflict";
  updatePrompterControls();
  occurrenceFootage?.update();
  syncHistory();
}

element("discard-edit").addEventListener("click", () => {
  if (!editRefused || commandsPending || sortingTrial?.pending || !window.confirm("Discard the unsaved text? Copy anything you want to keep first.")) return;
  if (accountPanel.accountMode()) { element("account-discard").click(); return; }
  editRefused = false;
  refusedMessage = "";
  element("discard-edit").hidden = true;
  forceRender = false;
  renderRequested = false;
  renderEditor();
  setSaveStatus();
  flushNavigation();
});

async function saveName() {
  clearTimeout(saveTimer);
  if (!canRename() || !canEditAccount()) return;
  if (!project || pendingExtras || saving || conflicted) return;
  const title = projectTitle.value.trim();
  if (!pendingName) {
    if (!title) {
      setSaveStatus();
      return;
    }
    if (title === project.title) {
      setSaveStatus();
      return;
    }
    pendingName = {
      title, expectedProjectVersion: project.projectVersion, clientMutationId: crypto.randomUUID(),
    };
  }
  saving = true;
  setSaveStatus();
  try {
    ({ project } = await api(`/${project.projectId}`, "PATCH", pendingName));
    pendingName = undefined;
    nameSaveFailure = undefined;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      conflicted = true;
      nameSaveFailure = { message: "A newer project name was saved elsewhere. Your unsaved name is still here.", action: "conflict" };
    } else if (error instanceof ApiError && error.status === 401) {
      nameSaveFailure = { message: "Your unsaved name is still here. Open the private VERA launch link in another tab, then retry here.", action: "retry" };
    } else {
      nameSaveFailure = { message: "Couldn’t save the project name. Your unsaved name is still here.", action: "retry" };
    }
    return;
  } finally {
    saving = false;
    setSaveStatus();
  }
  // Replay the same receipt after a failed request. Any newer typing is saved
  // only after that request confirms the next project version.
  if (projectTitle.value.trim() !== project.title) void saveName();
}

projectTitle.addEventListener("input", () => {
  clearPreparedPrompter("Save your script before exporting.");
  if (saving || conflicted || pendingName) return;
  clearTimeout(saveTimer);
  setSaveStatus();
  saveTimer = setTimeout(() => { void saveName(); }, 350);
});
projectTitle.addEventListener("blur", () => {
  if (!pendingName) void saveName();
});
projectTitle.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    projectTitle.blur();
  }
});
retrySave.addEventListener("click", () => {
  if (pendingExtras) void retryExtrasWrite().then((saved) => {
    if (typeof saved === "string") stashPanel.copied(saved);
  });
  else if (documentSaveFailure) void saveDocument();
  else if (nameSaveFailure) void saveName();
  else liveAuthoring?.retry();
});

function hasPendingDraft() {
  return Boolean(sortingTrial?.operations.length || sortingTrial?.pending || sortingTrial?.busy ||
    sortingTrial?.acceptance || pendingExtras || pendingCreate || pendingName || pendingDocument || documentDirty ||
    documentSaving || commandsPending || editRefused || accountHold || composingRows.size ||
    liveAuthoring?.read().hasUnsyncedChanges || comments?.hasUnposted() ||
    project && projectTitle.value.trim() !== project.title);
}
function protectDraft(event) {
  if (hasPendingDraft()) { event.preventDefault(); event.returnValue = ""; }
}

window.addEventListener("beforeunload", protectDraft);
async function connectBrowser() {
  await accountPanel.connect();
  if (accountPanel.accountMode()) {
    mountBuildMessages(document.body);
    return;
  }
  try { sessionProof = localStorage.getItem(sessionKey) ?? ""; } catch { /* The current page can still connect. */ }
  const launchCode = new URLSearchParams(location.hash.slice(1)).get("launch");
  if (!launchCode) return;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    const response = await accountFetch("/authoring/session", {
      method: "POST", headers: { "X-VERA-Authoring": "1", "X-VERA-Launch": launchCode },
      signal: AbortSignal.timeout(12_000),
    });
    if (response.ok) {
      ({ sessionProof } = await response.json());
      try { localStorage.setItem(sessionKey, sessionProof); } catch { /* Keep the proof in this page. */ }
      return;
    }
  } catch { /* Show the same recovery for an unavailable host. */ }
  if (!sessionProof) homeStatus.textContent = browserRequired;
}

const launchOnArrival = new URLSearchParams(location.hash.slice(1)).has("launch");
const connecting = connectBrowser();
const stashActions = createStashActions((command, label, options) => {
  const projectId = activeProjectId;
  return queueCommand((current) => {
    if (current.projectId !== projectId) throw new Error("The open script changed.");
    return command(current);
  }, label, options);
}, editorDocument, undefined, queueExtrasOperation);
stashPanel = mountStashPanel({
  root: element("stash-panel"), script: element("script-rows"), actions: stashActions,
  getDocument: editorDocument, sorting: () => Boolean(sortingTrial), readOnly: () => Boolean(sortingTrial?.preview || sortingTrial?.acceptance || pendingExtras || editRefused || !canEditAccount()),
  applyCommand: applyBrowserCommand, fetchProjection, pickClip: openStashClipPicker,
  getProjectVisualHoldMs: () => projectVisualHoldMs,
  previewLocalClip: (rowId, opener) => occurrenceFootage.showStashed(rowId, opener),
  closeLocalPreview: () => occurrenceFootage?.closeStashed(),
  loadClip: async ({ researchProjectId, clipId, clipVersion }) => {
    const { clip } = await researchCatalogGet(researchProjectId, clipId);
    return clip?.version === clipVersion ? clip : null;
  },
  selectedDropTarget: (event) => selectedDropDrag?.target(event),
  getScriptDrag: () => stashScriptDrag, clearScriptDrag: () => { stashScriptDrag = null; },
  onOpen: () => { closeHistory(false); comments?.close(); occurrenceFootage?.close(false); },
  pickResearch: openResearchStashPicker,
  startResearchDrag: (event, source, model) => {
    researchStashDrag = { source, model };
    event.dataTransfer.setData(savedResearchDragType, source.id);
    event.dataTransfer.effectAllowed = "move";
  },
  getResearchDrag: () => {
    const source = researchStashDrag;
    if (!source?.panel) return source;
    if (element(source.panel).hidden) return null;
    const project = source.panel === "footage-panel" ? researchPanel.currentProject() : researchStillPanel.currentProject();
    return project === source.source.researchProjectId ? source : null;
  },
  captureResearch: captureLibraryResearch,
  placeResearch: (item, gap, model) => {
    const selection = selectedNarrationTarget() ?? stashNarrationTarget;
    const placement = item.kind === "audio" ? selection && !gap ? audioPlacementFromTarget(selection) : null :
      item.kind === "still" ? selection && !gap ? stillPlacementFromTarget(selection) : null :
      gap ? quoteGapPlacement(gap) : selection ? quotePlacementFromSelection(selection) : null;
    if (!placement) {
      setSaveStatus("Choose current narration or spoken words first.");
      return Promise.resolve(false);
    }
    return placeSavedResearch(item, placement, model);
  },
});
element("open-footage").addEventListener("click", () => { stashPickerLocation = null; });
occurrenceFootage = mountOccurrenceFootage({
  root: element("occurrence-footage"), getDocument: () => scriptDocument,
  getBasis: researchTrimBasis, commit: queueResearchTrim, excerpt: cueExcerpt,
  mediaRequest: researchMediaRequest, bind: queueResearchBinding,
});
element("script-rows").addEventListener("click", event => {
  const card = event.target.closest("[data-footage-placement]");
  const entry = "[data-inspect-footage], [data-preview-research-source]";
  if (!card || (event.target.closest("button,input,a") && !event.target.closest(entry))) return;
  if (sortingTrial || pendingExtras || !card.querySelector(entry)) return;
  researchPanel?.close();
  researchStillPanel?.close();
  stashPanel?.close(false);
  closeHistory(false);
  comments?.close();
  occurrenceFootage.show(card.closest("[data-row-id]").dataset.rowId, card.dataset.footagePlacement);
});
researchPanel = mountResearchPanel({
  root: element("footage-panel"),
  onOpen: () => {
    const target = selectedNarrationTarget() ?? lastQuoteTarget;
    libraryClipAudioPlacement = target?.selected ? quotePlacementFromSelection(target) : null;
    closeHistory(false); comments?.close(); occurrenceFootage.close(false);
  },
  usageBasis: () => ({
    timelineProjectId: activeProjectId, expectedRevision: documentRevision,
    expectedDigest: documentDigest, expectedRowEditRevision: editorDocument()?.rowEditRevision ?? 0,
  }),
  readOverlap: body => authoringVisualPost("research-footage-overlap", body, 75_000),
  catalog: researchCatalogGet,
  quotesCatalog: researchQuoteCatalogGet,
  quoteThumbnail: researchQuoteThumbnailGet,
  stillsCatalog: researchStillCatalogGet,
  audioCatalog: researchAudioGet,
  audioItem: (projectId, itemId, version) => researchAudioGet(projectId, 0, itemId, version),
  stillThumbnail: researchStillThumbnailGet,
  insertStill: (still, placement) => queueResearchStillInsert({ ...still, placement }),
  onPlaceStill: placeLibraryStill,
  getDocument: editorDocument,
  insert: (clip, placement) => queueResearchClipInsert({ researchProjectId: clip.projectId,
    clipId: clip.id, clipVersion: clip.version, placement }),
  insertKeptAudio: queueResearchAudioInsert,
  getAudioPlacement: () => {
    const target = selectedNarrationTarget() ?? lastQuoteTarget;
    return target ? audioPlacementFromTarget(target) : null;
  },
  insertAudio: (clip) => queueResearchClipAudioInsert({ researchProjectId: clip.projectId,
    clipId: clip.id, clipVersion: clip.version, placement: libraryClipAudioPlacement }),
  insertQuote: (quote, placement) => queueResearchQuoteInsert({ quote, placement }),
  onPlaceQuote: placeLibraryQuote,
  onPlaceGraphic: (from) => {
    const target = selectedNarrationTarget() ?? lastQuoteTarget;
    if (!target?.selected) {
      element("footage-panel").querySelector("[data-footage-status]").textContent = "Select spoken words to place the graphic.";
      return;
    }
    openLowerThird({ ...target, from, preferred: true });
  },
  stashAudio: (item) => addPickerResearch({ ...item, kind: "audio" }),
  dragAudio: (event, item) => startResearchStashDrag(event, { ...item, kind: "audio" }, "footage-panel"),
  stashClipAudio: (clip) => addPickerResearch({ kind: "clip_audio", researchProjectId: clip.projectId,
    itemId: clip.id, itemVersion: clip.version }),
  dragClipAudio: (event, clip) => startResearchStashDrag(event, { kind: "clip_audio", researchProjectId: clip.projectId,
    itemId: clip.id, itemVersion: clip.version }, "footage-panel"),
  stashQuote: (quote) => addPickerResearch({ kind: "quote", researchProjectId: quote.researchProjectId,
    itemId: quote.itemId, itemVersion: quote.itemVersion }),
  dragQuote: (event, quote) => startResearchStashDrag(event, { kind: "quote",
    researchProjectId: quote.researchProjectId, itemId: quote.itemId, itemVersion: quote.itemVersion }),
  stashStill: (still) => addPickerResearch({ kind: "still", researchProjectId: still.researchProjectId, itemId: still.itemId, itemVersion: still.itemVersion }),
  dragStill: (event, still) => startResearchStashDrag(event, { kind: "still", researchProjectId: still.researchProjectId, itemId: still.itemId, itemVersion: still.itemVersion }, "footage-panel"),
  gapChoices: availableGaps, rowChoices: availableNarrationRows,
  onStatus: (message) => setSaveStatus(message),
  onClose: () => { stashPickerLocation = null; lastQuoteTarget = null; libraryClipAudioPlacement = null; },
});
researchStillPanel = mountResearchStillPanel({
  root: element("research-still-panel"),
  catalog: async (researchProjectId, offset) => researchProjectId === undefined
    ? await researchCatalogGet() : await researchStillCatalogGet(researchProjectId, offset),
  thumbnail: researchStillThumbnailGet,
  stashStill: (still, researchProjectId) => addPickerResearch({ kind: "still", researchProjectId,
    itemId: still.itemId, itemVersion: still.itemVersion }),
  dragStill: (event, still, researchProjectId) => startResearchStashDrag(event, { kind: "still",
    researchProjectId, itemId: still.itemId, itemVersion: still.itemVersion }),
  insert: (still, placement, researchProjectId) => queueResearchStillInsert({
    researchProjectId,
    itemId: still.itemId, itemVersion: still.itemVersion, placement,
  }),
  onStatus: (message) => setSaveStatus(message),
  onClose: () => { stashPickerLocation = null; },
});
selectedDropDrag = mountSelectedDropDragging(element("script-rows"));
// A discussion's target is shown only when nothing else owns the rows: refused
// Sorting text, a rebase in flight or a pending command keep their redraw guard.
function navigationBlocked() {
  // Only a Sorting redraw can destroy refused text or race a rebase.
  return Boolean(sortingTrial && !sortingTrial.preview) && Boolean(pendingExtras || editRefused || conflicted ||
    accountHold || commandsPending || sortingTrial.pending || sortingTrial.busy || composingRows.size ||
    sortingActionAwaitingFocus === sortingTrial);
}
function scrollToDiscussionTarget(anchor, block) {
  const row = discussionBlockElement(element("script-rows"), block);
  const card = anchor.kind === "card" && [...(row?.querySelectorAll(".visual-card") ?? [])]
    .find(el => (el.dataset.slotId || el.dataset.payloadId) === anchor.cardId);
  const target = card || row;
  if (!target) return;
  // The app bar is sticky: start-aligned scrolling would leave the target behind it.
  const bar = document.querySelector(".app-bar");
  target.style.scrollMarginTop = `${(bar ? bar.getBoundingClientRect().height : 0) + 12}px`;
  target.scrollIntoView({ block: "start", inline: "nearest" });
}
function flushNavigation() {
  if (!pendingNavigation || navigationBlocked()) return;
  const { anchor, threadId } = pendingNavigation;
  pendingNavigation = null;
  if (!comments?.canNavigate(threadId, anchor)) return;
  const blockId = anchor.kind === "between_blocks" ? anchor.beforeBlockId : anchor.blockId;
  const block = editorDocument()?.activeDraft.blocks.find(item => item.id === blockId);
  if (!block || !discussionBlockElement(element("script-rows"), block)) return;
  // Section headings are always visible in Sorting and have no row expansion state.
  if (sortingTrial && !sortingTrial.preview && block.type !== "section") {
    sortingTrial.expanded.clear();
    sortingTrial.expanded.add(block.id);
    renderEditor();
  }
  scrollToDiscussionTarget(anchor, block);
}
comments = mountAuthoringComments({
  sidebar: element("comments-sidebar"), root: element("comments-panel"), toggle: element("open-comments"),
  closeButton: element("close-comments"), feedback: element("comments-feedback"), rows: element("script-rows"),
  request: async (path, options) => {
    await connecting;
    return accountFetch(path.replace(/^\/v1\/projects\//u, "/authoring/projects/"), {
      ...options, headers: { ...options.headers, "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof },
      signal: AbortSignal.any([AbortSignal.timeout(12_000), ...(options.signal ? [options.signal] : [])]),
    });
  },
  getContext: () => {
    const member = accountPanel.accountMode() && !accountHold && !accountEnded &&
      ["producer", "editor", "researcher", "viewer"].includes(accountRole) && scriptDocument?.projectId === activeProjectId;
    return {
      projectId: activeProjectId, actorId: accountAccess?.actorId,
      // Resolving a comment changes no words, so an Editor may while the script is locked (#2046).
      canComment: Boolean(member), canEdit: Boolean(member && mayEditAccount()),
      liveSequence: liveAuthoring?.read().status?.liveSequence,
    };
  },
  getModel: editorDocument,
  capture: async (basis, anchor) => {
    const binding = liveAuthoring;
    if (!binding || accountHold || accountEnded || !liveHeadReady() || composingRows.size ||
        basis !== editorDocument() || basis?.projectId !== activeProjectId) return null;
    // Sorting can move rows provisionally. Its order is not an anchor basis:
    // only targets still identical to the synchronized document are eligible.
    const row = basis.activeDraft.blocks.find(item => item.id === anchor.blockId);
    const saved = scriptDocument.activeDraft.blocks.find(item => item.id === anchor.blockId);
    // Persisted and live-tree rows can have different object key ordering.
    // Compare all JSON values (including ordered tokens), not their encoding.
    if (!row || !saved || !binding.sameCommentRow(row, saved)) return null;
    return binding.captureCommentAnchor(scriptDocument, anchor);
  },
  focusTarget(anchor, threadId) {
    // D103: navigation never touches the trial's commands, undo, or order. It
    // only chooses which row is expanded, and redraws once nothing else owns the rows.
    pendingNavigation = { anchor, threadId };
    if (navigationBlocked()) {
      if (editRefused) sortingStatus("Your unsaved text is kept. The discussion opens after you copy or discard it.");
      scheduleRender(true);
      return;
    }
    flushNavigation();
  },
  onOpen() {
    closeHistory(false);
    if (!element("footage-panel").hidden) researchPanel?.close();
    if (!element("research-still-panel").hidden) researchStillPanel?.close();
    if (!element("stash-panel").hidden) stashPanel?.close(false);
    if (!element("occurrence-footage").hidden) occurrenceFootage?.close(false);
  },
});
// History owns only saved revision/checkpoint controls. It never reloads the
// editor, flushes a live head, or adopts a response as an editable document.
function historyCapabilities() {
  if (opening || authoring.hidden || !activeProjectId || project?.projectId !== activeProjectId ||
      scriptDocument?.projectId !== activeProjectId || accountHold || accountEnded) return [];
  const role = accountPanel.accountMode() ? accountRole : "producer";
  if (!["producer", "editor", "researcher", "viewer"].includes(role)) return [];
  return ["view_history", ...(!["viewer", "researcher"].includes(role) ? ["create_checkpoint",
    ...(accountPanel.accountMode() ? ["edit_document"] : [])] : []),
    ...(role === "producer" ? ["approve_checkpoint"] : [])];
}
function closeHistory(returnFocus = true) {
  const sidebar = element("history-sidebar"), toggle = element("open-history");
  if (sidebar.hidden) return;
  sidebar.hidden = true;
  historyControls?.clearComparison();
  toggle.setAttribute("aria-expanded", "false");
  if (returnFocus && !toggle.hidden) toggle.focus();
}
function syncHistory() {
  if (!historyControls) return;
  historyRestore?.sync();
  const capabilities = historyCapabilities();
  const toggle = element("open-history");
  toggle.hidden = !capabilities.includes("view_history");
  if (toggle.hidden) closeHistory(false);
  // Until first open, avoid fetching history during ordinary authoring.
  if (!historyContext && element("history-sidebar").hidden) return;
  const visibleCapabilities = historyDenied ? [] : capabilities;
  const next = {
    projectId: visibleCapabilities.length ? activeProjectId : null,
    capabilities: visibleCapabilities,
    savedHead: visibleCapabilities.length && prompterReady() && !liveAuthoring?.read().hasUnsyncedChanges ?
      documentRevision : null,
  };
  if (historyContext?.projectId === next.projectId && historyContext.savedHead === next.savedHead &&
      historyContext.capabilities.join() === next.capabilities.join()) return;
  historyContext = next;
  void historyControls.setContext(next);
}
async function historyRequest(projectId, suffix, method = "GET", body) {
  const generation = accountGeneration;
  if (projectId !== activeProjectId || historyDenied || !historyCapabilities().includes("view_history")) {
    throw new ApiError(403, { error: "access_changed" });
  }
  try {
    return await api(`/${projectId}/${suffix}`, method, body);
  } catch (error) {
    if (generation === accountGeneration && projectId === activeProjectId &&
        [401, 403].includes(error.status)) {
      // Immediately discard cached history, even before the membership poll.
      // A later explicit open can retry; never remove the user's script draft.
      historyDenied = true;
      syncHistory();
    }
    throw error;
  }
}
historyControls = mountHistoryPanel({
  root: element("history-panel"),
  showCheckpointDetails: true,
  api: {
    listDocumentRevisions: (id, query) => historyRequest(id, "history?" + new URLSearchParams(query)),
    listCheckpoints: (id, query) => historyRequest(id, "checkpoints?" + new URLSearchParams(query)),
    getCheckpoint: (id, checkpoint) => historyRequest(id, "checkpoints/" + checkpoint),
    createCheckpoint: (id, input) => historyRequest(id, "checkpoints", "POST", input),
    approveCheckpoint: (id, checkpoint, input) => historyRequest(id, "checkpoints/" + checkpoint + "/approve", "POST", input),
  },
  onCompare: ({ mount, checkpoint, checkpoints, toRevision }) => {
    const child = mountHistoryCompare({
      root: mount, projectId: checkpoint.projectId, checkpoint, checkpoints, savedHead: toRevision,
      getRevision: (id, revision) => historyRequest(id, "history/" + revision),
      compareRevisions: (id, fromRevision, toRevision) => historyRequest(id, "history/compare?" +
        new URLSearchParams({ fromRevision, toRevision })),
    });
    mount.querySelector("select")?.focus();
    return child;
  },
  onRestore: selection => { void historyRestore.restore(selection); },
});
const restoreStatus = document.createElement("div");
element("history-panel").insertBefore(restoreStatus, element("history-panel").children[1]);
historyRestore = mountHistoryRestore({
  root: restoreStatus,
  getIdentity: () => accountPanel.accountMode() && !historyDenied && canEditAccount() &&
    liveAuthoring && accountWriteSession && !accountHold && !accountEnded
    ? activeProjectId + ":" + accountGeneration + ":" + accountWriteSession : null,
  getHead: () => {
    if (!prompterReady() || prompterDialog.open || !accountWriteSession || !liveAuthoring ||
        liveAuthoring.read().hasUnsyncedChanges || liveAuthoring.read().failure) return null;
    const { head, pending, refused } = acknowledgedSavedHead();
    return head && !pending && !refused ? head : null;
  },
  request: (id, checkpoint, input) => historyRequest(id, "checkpoints/" + checkpoint + "/restore", "POST", input),
  onBusy: busy => {
    commandsPending += busy ? 1 : -1;
    lockExtrasEditor(busy || Boolean(pendingExtras));
    setSaveStatus();
    if (!busy && renderRequested) scheduleRender();
  },
  onSettled: () => { void historyControls.refresh(); },
});
element("open-history").addEventListener("click", () => {
  if (!element("history-sidebar").hidden) { closeHistory(); return; }
  if (!historyCapabilities().includes("view_history")) return;
  comments?.close();
  researchPanel?.close(); researchStillPanel?.close(); stashPanel?.close(false);
  occurrenceFootage?.close(false);
  const alreadyLoaded = historyContext?.projectId === activeProjectId;
  historyDenied = false;
  element("history-sidebar").hidden = false;
  positionAuthoringPanels();
  element("open-history").setAttribute("aria-expanded", "true");
  syncHistory();
  if (alreadyLoaded) void historyControls.refresh();
  element("close-history").focus();
});
const authoringBar = document.querySelector(".app-bar");
function positionAuthoringPanels() {
  if (authoring.hidden) return;
  // Fixed sidebars must clear the actual sticky header, including account
  // controls, wrapped action labels, and changes while a panel is open.
  authoring.style.setProperty("--authoring-panel-top",
    Math.max(8, authoringBar.getBoundingClientRect().bottom + 8) + "px");
}
const authoringBarObserver = new ResizeObserver(positionAuthoringPanels);
authoringBarObserver.observe(authoringBar);
authoringBarObserver.observe(element("account-panel"));
window.addEventListener("resize", positionAuthoringPanels);
window.addEventListener("scroll", positionAuthoringPanels, { passive: true });
element("close-history").addEventListener("click", () => closeHistory());
element("history-sidebar").addEventListener("keydown", event => {
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeHistory(); }
});

const entryParams = new URLSearchParams(location.search);
const selectedProject = readProjectId(entryParams.get("open") ?? "");
otherEditor.href = classicEntry ? "/" : "/classic";
if (selectedProject) {
  if (!openLink.value) openLink.value = selectedProject;
  otherEditor.href = classicEntry ? `/?open=${selectedProject}` : `/classic?project=${selectedProject}`;
}
const initialProject = entryParams.get("project");
if (initialProject !== null) {
  openLink.value = initialProject;
  if (uuid.test(initialProject)) void openScript(initialProject.toLowerCase());
  else homeStatus.textContent = "Enter a saved script link or project ID.";
}
// A browser that keeps this page for Back restores it as it was left: start afresh.
window.addEventListener("pageshow", event => {
  if (!event.persisted || !createdScript) return;
  createdScript = undefined;
  newTitle.value = homeStatus.textContent = "";
});
// The rebuilt page hands a private launch link here to connect the browser, then opens its script.
if (selectedProject && !classicEntry && launchOnArrival) {
  void connecting.then(() => { if (sessionProof) void openScript(selectedProject); });
}
// Activate chooser controls only after both handlers and the selected-project links are ready.
// Before hydration a classic link must not silently lose the project being reopened.
otherEditor.removeAttribute("aria-disabled");
for (const form of [newForm, openForm]) form.querySelector("button[type=submit]").disabled = false;
