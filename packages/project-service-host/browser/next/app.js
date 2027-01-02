import { canEditAuthoring } from "./authoring-role.js";
import { addressParams, rememberOpener, row2Selected, row2Tab, shouldMountLibrary, sidebarPanel, stashItemAddress, tabAddress } from "./sidebar-navigation.js";
import { cardPayloadIdentity, cardAnchorPayload, cardCommentEvidence, cardCommentThreads } from "./z45-comments-model.js";
import { createViewSwitch } from "./view-switch.js";
import { adoptComments } from "./comment-refresh.js";
import { revealCommentTarget } from "./comment-navigation.js";
import { mountSpelling } from "./spelling.js";
import { createCommentAccountCapability } from "./comment-account-capability.js";
import { createProjectSettings, paceInUse } from "./project-settings.js";
import { holdPanelPlace } from "./body-row.js";
import { leaveForProjects, leavingText } from "./project-closure.js";
import { discussionWork, warnForUnsentComments } from "./comment-work.js";
import { createCardPictures } from "./card-pictures.js";
import { startCatchUp } from "./catch-up.js";
import { readProjectSession } from "./read-project.js";
import { regions } from "./regions-index.js";
import { createRegionRuntime } from "./region-runtime.js";
import { createScriptWriter } from "./z50-script-writer.js";
import { createEdits, mountHistoryBlur, mountUndoKeys, mountWritingInput } from "./z50-typing.js";
import { createSortingTrial } from "./sorting-trial.js";
import { holdWallActionPlace, holdWallReaders, openLiveScript } from "./live-script.js";
import { mountBuildHandoff } from "./build-handoff.js";
import { mountBuildMessages } from "./build-messages.js";
import { keepRefusedInput, waitingEdits } from "./waiting-edits.js";
import { keepStatusOffTyping } from "./status-place.js";
import { settleLibraryLoad, startHiddenLibraryBadgeRead } from "./library-badge-read.js";
import { createRecordingWarnings } from "./recording-warning-preference.js";
import { keepRecordingRead, startRecordingRead } from "./recording-read.js";
import { createLibraryImportCapability } from "./library-import-target.js";
import { veraLogo } from "./vera-logo.js";
import { mountClipBreaker } from "../clip-breaker.js";
import { mountYouTubeComments } from "./youtube-comments.js";
import { createYouTubeCommentsSettings } from "./youtube-comments-settings.js";
import { mountMusicWarnings } from "./music-warnings.js";
import { readRuntimePace } from "./footer.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
keepStatusOffTyping(document, status, () => edits.hasRetainedInput());
// The approved screens are 1280 and 1024 wide. Below 1152 the wide layout's cards lose their
// padding, then clip Wide/Tight, so in-between windows that narrow use the 1024 layout,
// stretched to the window by frame.css (#1879).
const compact = matchMedia("(max-width: 1151px)");
const params = addressParams(location.href);
// DF-50: a writable local session types and undoes through one edit controller;
// every region still renders from the saved project, redrawn after edits.
const edits = createEdits({ document, status, remount });
mountWritingInput(document, edits);
// Page-owned so a region remount between two presses cannot swallow the second Undo.
mountUndoKeys(document, edits);
mountHistoryBlur(document, edits);
const runtime = createRegionRuntime({ document, frame, status, compact, params, edits }, regions);
let savedProject;
let pictures;
// The verified read's request headers, for regions that call the host (Report a problem).
let requestHeaders;
let actorId;
let recordingWarnings;
let membershipVersion;
let admissionGeneration;
let commentAccount;
let youtubeComments;
let youtubeCommentsSettings;
let youtubeCommentsEnabled = true;
let youtubeCommentsEnded = false;
addEventListener("pagehide", event => {
  youtubeCommentsSettings?.close(false);
  if (!event.persisted) { youtubeCommentsEnded = true; youtubeCommentsSettings?.dispose(); }
});
// What other people changed since this person last reviewed it (#793). Undefined where the host has it off.
let catchUp;
let sessionGet;
let sharedLibrary = false;
const libraryImportOperations = new Map();
let badgeGet;
let activeLoad;
let openingComment = false;
let projectSettings;
let sortTrial;
let scriptWriter;
let liveScript;
let buildHandoff;
let syncClipBreaker;
let musicWarnings;
const musicWarningLifetime = new AbortController();
let warningPageActive = true;
let warningSaved, warningLocalReceipt;
function warningBasis(head) {
  return head && { documentId: head.document.id, revision: head.revision };
}
function syncMusicWarnings(state) {
  // A local redraw can contain unsaved words. Only a settled writer receipt
  // (or the accepted Sorting receipt) can advance the saved basis.
  if (!liveScript && state?.settled && JSON.stringify([state.revision, state.digest]) !== warningLocalReceipt) {
    warningLocalReceipt = JSON.stringify([state.revision, state.digest]);
    warningSaved = warningBasis(state);
  }
  musicWarnings?.syncSaved();
}
function refreshMusicWarnings(returning = false) {
  if (!warningPageActive || musicWarningLifetime.signal.aborted) return;
  // Local pages still show their last confirmed saved script on return; their
  // own accepted writer receipts advance that basis. A non-live account page
  // may have missed collaboration updates. Do not force materialization with
  // a document GET just to compare a report.
  if (returning && !liveScript && savedProject?.headerContext?.mode !== "local") {
    warningSaved = null;
    musicWarnings?.syncSaved();
  }
  void musicWarnings?.refresh();
}
function stopMusicWarnings() {
  musicWarningLifetime.abort();
  warningPageActive = false;
  musicWarnings?.stop();
}
const clipBreakerLifetime = new AbortController();
// Whether the first load has been drawn; a view opened since does not hold back the live script.
let opened = false;
let startSorting = () => null;
const redrawView = () => edits.state() ? edits.show() : remount(savedProject.head.document, async () => {}).then(() => true);
const views = createViewSwitch({ view: window, frame, params, runtime, edits, page: {
  project: () => savedProject, receipt: () => mountedReceipt, trial: () => sortTrial, get: () => sessionGet, ready: showReady,
  // Without a writer nothing else redraws the page, so there is nothing to wait for.
  redraw: redrawView,
  sorting(open) {
    if (open && sortTrial && !sortTrial.read().accepted) return true;
    sortTrial?.dispose();
    sortTrial = undefined;
    if (!open) return true;
    const { document, revision, digest } = edits.state();
    sortTrial = startSorting({ ...savedProject.head, document, revision, digest }) ?? undefined;
    return !!sortTrial;
  },
} });
const spelling = mountSpelling(document, () => requestHeaders);
function syncSpelling(project = savedProject) {
  spelling.setAccess(project && { projectId: project.project.projectId,
    accessId: JSON.stringify([actorId, membershipVersion, admissionGeneration, project.headerContext?.role,
      requestHeaders?.["X-VERA-CSRF"]]),
    writable: ["editor", "producer"].includes(project.headerContext?.role) && edits.writable && !edits.state()?.restoreLocked });
}
edits.subscribe(() => syncSpelling());
export function currentProject() { return savedProject; }
export function currentEdits() { return edits.state(); }
export function currentCatchUp() { return catchUp; }

// Page-load ownership is separate from the region runtime's temporary receipt
// and script redraws. Only this load may publish its full-settled signal.
function endLoad() {
  const old = activeLoad;
  activeLoad = undefined;
  old?.badge?.cancel();
}
function beginLoad(project) {
  endLoad();
  const badge = startHiddenLibraryBadgeRead(project, params, badgeGet);
  const load = activeLoad = { badge };
  frame.dataset.state = "loading";
  return load;
}
function finishLoad(load, mounted) {
  return settleLibraryLoad(load, mounted, () => activeLoad, () => {
    if (status.textContent === "Loading project…") status.textContent = "";
    opened = true;
    if (!views.opening()) showReady();
  });
}
function showReady() { frame.dataset.state = "ready"; }
// Uncovers the mounted script once its words can be drawn. Panels still reading fill in afterwards.
// Bounded: past the limit the words show in the system font until theirs arrives (font.css).
async function showOpened() {
  let timer;
  const fonts = [400, 500, 600, 700].map(weight => document.fonts.load(`${weight} 16px Inter`));
  await Promise.race([Promise.allSettled(fonts),
    new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
  clearTimeout(timer);
  if (frame.dataset.state === "error") return;
  delete frame.dataset.opening;
  if (status.textContent === "Loading project…") {
    status.textContent = "";
    // Anything the writer had to say while the loading message held the line.
    if (edits.state()) edits.changed();
  }
}
// A view that hides the Library keeps the count the page already has, or is reading.
function beginView(project) {
  const badge = activeLoad?.badge;
  if (badge && (badge.pending || badge.counts) && !shouldMountLibrary({ savedProject: project, params })) activeLoad = { badge };
  else beginLoad(project);
  return activeLoad;
}

// One set of settings for the page's life; a live role change only renews its access. A confirmed
// name or pace also updates the page's own copy, so a later redraw keeps it.
function openSettings(options, loading) {
  const project = () => savedProject ?? loading;
  projectSettings = createProjectSettings({ ...options, onClosed: leaveProject,
    onDictionaryChanged: projectId => document.dispatchEvent(
      new CustomEvent("vera-project-dictionary-changed", { detail: { projectId } })),
    script: () => edits.state()?.document ?? project()?.head.document,
    onTitle: title => { const saved = project(); if (saved) saved.project.title = title;
      if (location.pathname === "/") document.title = `${title} · VERA Authoring`; },
    onCountdown: () => frame.dispatchEvent(new CustomEvent("vera-countdown")),
    onPace: pace => {
      const saved = project(), detail = paceInUse(pace);
      if (saved) saved.runtimePace = detail;
      frame.dispatchEvent(new CustomEvent("vera-narration-pace", { detail }));
    },
  });
}

// The project closed under this page (Research #286): say so, and go to the project list. Nothing typed
// from here on is sent. Words that were never saved stay on the page if the person chooses not to leave.
// Settles only for someone who stayed: until then the page opens no new live connection.
let leaving;
function leaveProject(left) {
  if (leaving) return leaving;
  // This person's own archive or deletion, heard here before its answer: wait, and say what they did.
  const own = left.interrupted && projectSettings?.closure?.pending;
  if (own) return own.answer.then(outcome => leaveProject(outcome !== "done" ? { ...left } :
    { kind: own.kind === "delete" ? "deleted" : "archived", name: left.name }));
  let stayed;
  leaving = new Promise(resolve => { stayed = resolve; });
  youtubeComments?.dispose();
  youtubeCommentsSettings?.dispose();
  clipBreakerLifetime.abort();
  stopMusicWarnings();
  const say = staying => {
    // Kept words follow this in the same narrow line, so nothing more goes in front of them.
    // They can also come back after this, so each redraw asks again.
    const text = () => leavingText(left.kind, left.name, staying) +
      (staying && !edits.hasRetainedInput() ? " Copy anything you want to keep, then reload the page." : "");
    status.textContent = text();
    edits.setNotice(text);
  };
  status.setAttribute("role", "alert");
  say(false);
  leaveForProjects(window, { actorId, ...left });
  // Still here: the browser asked, and this person chose to stay.
  setTimeout(() => { say(true); stayed(); }, 1500);
  return leaving;
}
// Access ended for good. Only the catalog can say that the project itself is closed to this person;
// a sign-in that ended, or no answer, keeps the page and its own message.
async function explainEnd() {
  const closure = projectSettings?.closure, name = savedProject?.project.title;
  if (!closure || !name) return;
  for (let wait = 500; !leaving && wait <= 8000; wait *= 2) {
    try {
      const now = await closure.read();
      if (now === "gone") leaveProject({ kind: "gone", name, interrupted: true });
      else if (now.state === "archived") {
        leaveProject({ kind: "archived", name: now.name, interrupted: true });
        // A terminal presence response can reach this path without a fresh role receipt.
        projectSettings?.setAccess({ headers: requestHeaders, role: "viewer", archived: true });
      }
      return;
    } catch { await new Promise(resolve => { setTimeout(resolve, wait); }); }
  }
}

let mountedReceipt;
// The copy a redraw is about to make current: a region read that ends meanwhile must reach it too.
let redrawing;
function regionReceipt(project) {
  const receipt = mountedReceipt = { ...project, libraryBadgeRead: activeLoad?.badge, pictures, requestHeaders, actorId, membershipVersion, admissionGeneration,
    projectSettings, youtubeCommentsSettings, sortTrial, commentAccount, recordingWarnings, catchUp, openComment, captureReattachment, ...(liveScript && { submitReattachment }), openView: views.open, showCommentDestination, openBuild: buildHandoff?.open,
    observeBuild: buildHandoff?.observe,
    // The page supplies current writer and navigation capabilities; regions own their choices.
    scriptActions: {
      state: () => edits.state(),
      captureCurrent() {
        const address = location.href, projectId = project.project.projectId, actor = actorId;
        return () => location.href === address && savedProject?.project.projectId === projectId && actorId === actor;
      },
      request: (path, options) => (edits.request ?? fetch)(path, options),
      headers: () => requestHeaders,
      sortingTrial: () => sortTrial,
    },
    openCommentThread: commentAccount?.active ? openCommentThread : undefined,
    accessEnded() {
      // Leave the comment in place so any unposted text can still be copied.
      commentAccount?.dispose();
      youtubeCommentsEnded = true;
      youtubeComments?.dispose();
      youtubeCommentsSettings?.dispose();
      clipBreakerLifetime.abort();
      stopMusicWarnings();
      if (projectSettings?.canManageMembers || projectSettings?.canManageCatalogMembers) projectSettings.setAccess({ headers: requestHeaders, role: null });
      void explainEnd();
    },
    refreshPresenceAccess(fresh) {
      // Archived while it was open here. A project opened while archived stays, to be looked at.
      const left = fresh.archived && !receipt.headerContext.archived && projectSettings?.closure &&
        leaveProject({ kind: "archived", name: savedProject?.project.title ?? project.project.title, interrupted: true });
      receipt.headerContext.archived = fresh.archived === true;
      // Only the guarded, same-actor presence refresh reaches this callback.
      // Keep later region receipts current without renewing other capabilities.
      const context = receipt.headerContext;
      const changed = context.role !== fresh.role;
      const accessChanged = changed || membershipVersion !== fresh.membershipVersion ||
          admissionGeneration !== fresh.admissionGeneration ||
          requestHeaders?.["X-VERA-CSRF"] !== fresh.csrfToken;
      if (accessChanged) {
        musicWarnings?.suspend();
        // The initial verified GET closure cannot authorize a new count with
        // refreshed account credentials. A normal page read will renew it.
        badgeGet = undefined;
        activeLoad?.badge?.cancel();
      }
      const headers = { ...receipt.requestHeaders, "X-VERA-CSRF": fresh.csrfToken };
      projectSettings?.setAccess({ headers, role: fresh.role, archived: fresh.archived === true });
      membershipVersion = fresh.membershipVersion;
      admissionGeneration = fresh.admissionGeneration;
      requestHeaders = headers;
      // The header keeps its first receipt; a redraw since then mounted the script with another.
      for (const mounted of new Set([receipt, mountedReceipt])) Object.assign(mounted, { membershipVersion, admissionGeneration, requestHeaders });
      if (changed) {
        context.role = fresh.role;
        // This lightweight refresh does not read the producer roster.
        context.memberCount = null;
      }
      if (accessChanged && !left) refreshMusicWarnings(true);
      if (changed || left) void buildHandoff?.refresh();
      syncSpelling();
      // An open discussion shows its writing controls at once. When the page is closing it stays as it
      // is, so that words not posted yet can still be copied.
      if (!left && commentAccount?.setArchived(fresh.archived === true, fresh.role)) frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
      return left;
    } };
  if (sharedLibrary) receipt.libraryImport = createLibraryImportCapability({
    operations: libraryImportOperations,
    project: () => savedProject,
    receipt: () => mountedReceipt,
    session: () => sessionGet,
    state: () => edits.state(),
    access: () => ({ actorId, membershipVersion, admissionGeneration }),
    redrawing: () => redrawing,
    async redraw(doc) {
      if (edits.state()) await edits.show();
      else await remount(doc, async () => {});
    },
  });
  if (liveScript) Object.assign(receipt, { freshComment: capture => liveScript.freshComment(capture, commentAccount),
    showsRevision: liveScript.showsRevision, keepComments: liveScript.keepComments });
  return receipt;
}

async function remount(scriptDocument, restore, wallAction) {
  if (!savedProject) return;
  const scroller = document.getElementById("next-page-scroller");
  const view = views.take();
  const scrollTop = view?.scrollTop ?? scroller?.scrollTop ?? 0;
  const samePanel = !view?.changed.has("panel");
  const library = samePanel && activeLoad?.library;
  const { revision, digest } = edits.state() ?? savedProject.head;
  const project = { ...(view?.project ?? savedProject), ...(library || {}),
    head: { ...savedProject.head, document: scriptDocument, revision, digest } };
  // History and Sorting keep the Library's initial read when the sidebar stays open.
  const newViewLoad = view && !(samePanel && savedProject.libraryPending);
  const load = newViewLoad ? beginView(project) : activeLoad;
  redrawing = project;
  let restoreWall, restoreReaders;
  try {
    await liveScript?.withComments(project);
    load?.badge?.checkDocument(scriptDocument);
    const restorePanel = view?.changed.has("panel") ? () => {} : holdPanelPlace(document);
    restoreReaders = holdWallReaders(document);
    if (wallAction) restoreWall = holdWallActionPlace(document, wallAction);
    // Keep the Library controls in place while the catalog's card owners redraw.
    const redraw = runtime.remount(regionReceipt(project), view?.changed ?? (library ? new Set() : undefined));
    if (load) load.redraw = redraw;
    const { settled } = await redraw;
    if (activeLoad !== load) return;
    savedProject = project;
    if (library) {
      load.library = undefined;
      load.libraryMounted = settled;
    }
    restorePanel();
    if (newViewLoad) void finishLoad(load, settled).catch(() => { if (activeLoad === load) failProject(); });
  } catch {
    // The address already names the view: load it, as before #1982.
    if (view) location.reload();
    else if (activeLoad === load) failProject();
    return;
  } finally {
    if (load) load.redraw = undefined;
    redrawing = undefined;
  }
  restoreReaders();
  const next = document.getElementById("next-page-scroller");
  if (next) next.scrollTop = scrollTop;
  // Someone working in an open dialog (writing a problem report) keeps their place: the
  // script's focus target (after an undo or a structural edit) never pulls focus out of it.
  if (restoreWall) restoreWall();
  else if (!document.activeElement?.closest?.('dialog, [role="dialog"], [role="alertdialog"], #next-z10-header')) await restore();
  musicWarnings?.syncSaved();
  if (view) { views.focus(view); view.shown(); refreshMusicWarnings(); }
}

async function finishInitialLibrary(load, read, accessAtOpen) {
  const catalog = await read;
  if (activeLoad !== load) return;
  // A read started under a different admission must not publish here.
  const current = accessAtOpen.membershipVersion === membershipVersion &&
    accessAtOpen.admissionGeneration === admissionGeneration &&
    accessAtOpen.csrfToken === requestHeaders?.["X-VERA-CSRF"];
  const library = { ...(current && catalog), libraryPending: false };
  // The Library's cards can need styles the page doesn't have yet. Read them while the script stays
  // up: a redraw clears it first, and would leave the page blank for the wait. Until then no other
  // redraw may take the Library either. A failure is the redraw's to report.
  await runtime.prepareView({ ...savedProject, ...library }, params).catch(() => {});
  if (activeLoad !== load) return;
  load.library = library;
  while (activeLoad === load && load.library) {
    if (!await redrawView()) await new Promise(resolve => setTimeout(resolve, 40));
  }
  await load.libraryMounted;
}

// Read-only, page-owned jump. Recheck the current receipt immediately before
// moving focus and after a panel switch. Never call the script/comment writer.
async function showCommentDestination(intent, view, resolveDestination) {
  const receipt = mountedReceipt, cap = commentAccount;
  const matches = (current, snapshot) => {
    const found = resolveDestination(snapshot, current?.head, intent.threadId, current?.headerContext?.role);
    return found && found.kind === intent.kind && found.rowId === intent.rowId &&
      found.projectId === intent.projectId && found.documentRevision === intent.documentRevision;
  };
  if (!cap?.active || cap.projectId !== intent.projectId || !receipt || !matches(receipt, view) || !showingComments() || views.opening()) return false;
  if (intent.kind === "row") {
    return revealCommentTarget(document.getElementById("z20-script"), "data-z20-block", intent.rowId);
  }
  const destination = stashItemAddress(location.href);
  const membership = receipt.membershipVersion, generation = receipt.admissionGeneration;
  try {
    if (!await views.open(destination)) return false;
    const current = mountedReceipt;
    if (!cap.active || cap !== commentAccount || !current || views.opening() ||
        current.membershipVersion !== membership || current.admissionGeneration !== generation ||
        location.href !== destination) return false;
    // A newer verified view, if available after the remount, must agree too.
    if (matches(current, view) && (!current.commentDiscussions?.view ||
        matches(current, current.commentDiscussions.view)) && current.revealCommentStash?.(intent.rowId)) return true;
    status.textContent = "The original location is no longer available.";
    status.setAttribute("role", "status");
    return false;
  } catch { return false; }
}

const showingComments = () => row2Tab(row2Selected(savedProject?.headerContext?.role, sidebarPanel(params))) === "comments";
// Marked words open their thread, from whichever sidebar tab is showing (#1278).
// `keepCaret` is a click in words being edited: it never moves focus or rebuilds the page. Showing
// Comments redraws the script under it, so from another tab such a click only places the caret.
const openCommentThread = (threadId, { keepCaret = false, cardAnchor } = {}) =>
  keepCaret && !showingComments() ? false : openComment(undefined, threadId, keepCaret, cardAnchor);
// The canonical writer orders the confirmed attachment with ordinary script
// history. Each replay uses this same account capability and a new editing lease.
function submitReattachment(intent, submit, createReplay) {
  const cap = commentAccount;
  if (!cap?.canStatus || !scriptWriter?.live || intent.projectId !== cap.projectId)
    return Promise.resolve({changed:false, denied:true});
  const replay = createReplay(cap, intent.threadId, fresh => {
    if (cap !== commentAccount || !cap.active) return;
    const current = mountedReceipt;
    if (current?.head.projectId === cap.projectId && adoptComments(current, fresh))
      frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
  });
  return scriptWriter.reattachDiscussion(() => cap === commentAccount && cap.canStatus ? submit() :
    {changed:false, denied:true}, replay);
}

// Only the tab address enters browser history. Capture, proof and draft never do.
async function captureReattachment(anchor, intent) {
  const cap = commentAccount;
  if (!cap?.canStatus || !canEditAuthoring(savedProject?.headerContext?.role) || !showingComments() || discussionWork(cap).reattach !== intent) return null;
  if (liveScript) await liveScript.current();
  const project = savedProject;
  if (!project || project.head.projectId !== intent.projectId || project.head.revision !== intent.documentRevision ||
      cap !== commentAccount || discussionWork(cap).reattach !== intent) return null;
  const evidence = await cap.capture(project.head, anchor, {reattach:true});
  return cap === commentAccount && cap.canStatus && discussionWork(cap).reattach === intent &&
    savedProject?.head.revision === intent.documentRevision && showingComments() ? evidence : null;
}

function openComment(anchor, threadId, keepCaret = false, cardAnchor) {
  if (openingComment || !commentAccount?.active || !savedProject || !threadId && !commentAccount.canComment) return false;
  if (threadId && showingComments()) {
    // The discussion is already on the page: nothing to read, save or draw first.
    frame.dispatchEvent(new CustomEvent("vera-open-thread", {detail:{threadId, keepCaret, cardAnchor}}));
    return true;
  }
  const payloadId = anchor?.kind === "card" ? cardPayloadIdentity(cardAnchorPayload(savedProject.head.document, anchor)) : undefined;
  if (anchor?.kind === "card" && !payloadId) return false;
  // Close goes back to the card that opened the panel; its ⋯ stands in until it has a comment marker.
  const card = cardAnchor ?? (anchor?.kind === "card" ? anchor : null);
  if (!showingComments()) {
    if (anchor?.kind === "block") rememberOpener("comments", "#z20-script [data-cmt-addrow=" + JSON.stringify(anchor.blockId) + "]");
    else rememberOpener(card ? "comments" : null, ...[["data-cmt-marker", card?.cardId], ["data-vmore", card?.cardId],
      // The first card of a row without words has the row's own ID on its ⋯.
      ["data-vmore", card?.blockId]].map(([name, id]) =>
      "#z20-script [data-rowid=" + JSON.stringify(card?.blockId) + "] [" + name + "=" + JSON.stringify(id) + "]"));
  }
  openingComment = true;
  let project = savedProject;
  void (async () => {
    try {
      if (liveScript) { await liveScript.current(); project = savedProject; }
      if (payloadId && cardPayloadIdentity(cardAnchorPayload(project.head.document, anchor)) !== payloadId) throw Error("Stale card");
      const capture = threadId ? null : await commentAccount.capture(project.head, anchor);
      if (!threadId && !capture || project !== savedProject || !commentAccount.active) throw Error("Stale selection");
      status.textContent = "";
      status.setAttribute("role", "status");
      await showComments(project, threadId ? "vera-open-thread" : "vera-open-comment", threadId ? {threadId, cardAnchor} : capture);
    } catch {
      status.textContent = threadId ? "Couldn’t open this comment. Reload the project and try again." :
        anchor?.kind === "card" ? "Couldn’t capture this visual. Reload the project and try again." :
        anchor?.kind === "block" ? "Couldn’t capture this row. Reload the project and try again." :
        "Couldn’t capture these words. Reload the project and select them again.";
      status.setAttribute("role", "alert");
    } finally { openingComment = false; }
  })();
  return true;
}

async function showComments(project, event, detail) {
  if (showingComments()) {
    if (!project.commentDiscussions) throw Error("Comments unavailable");
    frame.dispatchEvent(new CustomEvent(event, {detail}));
    return;
  }
  if (!await views.open(tabAddress(location.href, "comments"), { replace: true })) return;
  if (!savedProject.commentDiscussions || !commentAccount?.active) throw Error("Comments unavailable");
  // Someone else's save can have arrived while the panel opened.
  if (detail.anchor && detail.documentRevision !== savedProject.head.revision) detail = await liveScript?.freshComment(detail, commentAccount);
  if (!detail) throw Error("Stale selection");
  if (detail.cardAnchor && !cardCommentThreads(cardCommentEvidence(savedProject.commentDiscussions.view, savedProject.head), savedProject.head, detail.cardAnchor).includes(detail.threadId)) throw Error("Stale card discussion");
  frame.dispatchEvent(new CustomEvent(event, {detail}));
}

function startClipBreaker(projectId, initialHead) {
  const read = (path, signal) => fetch(path, {
    method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: requestHeaders, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  const game = mountClipBreaker({
    dialog: document.getElementById("clip-breaker"), status: document.getElementById("clip-breaker-status"), heading: status,
    async readBuild(id, signal) {
      const response = await read(`/authoring/projects/${id}/builds/latest-display`, signal);
      if (!response.ok) throw Object.assign(new Error("Build display unavailable"), { status: response.status });
      return response.json();
    },
    readPace: (id, signal) => readRuntimePace(path => read(path, signal), id),
    openResult(build, result) {
      const where = build.mode === "studio" ? "Verified timeline. View it in Resolve." : "Verified import package. Import it in Resolve.";
      result.textContent = `${where} Build ${build.jobId} · Target ${build.targetId}`;
      result.hidden = false;
      result.focus();
    },
  });
  const snapshot = state => {
    if (!liveScript && state && !state.settled) return null;
    const head = liveScript ? liveScript.clipBreakerHead() : state ?? initialHead;
    return head && { ...head, projectId };
  };
  const resume = () => game.start(snapshot(edits.state()), clipBreakerLifetime.signal);
  addEventListener("pageshow", event => { if (event.persisted) resume(); }, { signal: clipBreakerLifetime.signal });
  resume();
  return state => game.setSaved(snapshot(state));
}

async function start() {
  const projectId = params.get("project");
  // A private launch link connects this browser on the home page, which then opens the script.
  if (location.pathname === "/" && projectId !== null && new URLSearchParams(location.hash.slice(1)).has("launch")) {
    location.replace("/?open=" + encodeURIComponent(projectId) + location.hash);
    return;
  }
  if (projectId !== null) {
    frame.dataset.state = "loading";
    // Until the script can be shown whole, only this message is on screen (frame.css).
    frame.dataset.opening = "";
    // The served page already draws it; drawing it again would announce it twice.
    if (status.textContent !== "Loading project…") status.replaceChildren(veraLogo(document, 36), "Loading project…");
  }
  try {
    // The region CSS and the project session are independent requests: start both,
    // and let nothing read or mount until the CSS has settled (a failure still fails closed).
    runtime.prepare();
    const styles = runtime.loadBaseStyles();
    styles.catch(() => {});
    if (projectId === null) { await styles; return; }
    let proof = "";
    try { proof = localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    const sessionRead = readProjectSession(projectId, proof, fetch, { includeHeaderContext: true, includePictureHeaders: true });
    sessionRead.catch(() => {});
    await styles;
    const { savedProject: { pictureHeaders, ...project }, get, actorId: verifiedActor, membershipVersion: verifiedMembershipVersion, accountAccess, sharedCatalog, contributions, youtubeComments: commentsSupported } = await sessionRead;
    sessionGet = badgeGet = get;
    recordingWarnings?.dispose();
    recordingWarnings = createRecordingWarnings(window, verifiedActor, projectId);
    const recording = startRecordingRead(get, projectId);
    keepRecordingRead(project, recording);
    sharedLibrary = sharedCatalog === true;
    async function refreshLibraryCatalog(scriptDocument) {
      const owner = scriptWriter, actor = actorId, admission = admissionGeneration;
      const current = () => scriptWriter === owner && actorId === actor && admissionGeneration === admission &&
        !leaving && savedProject?.project.projectId === projectId;
      if (!current()) return;
      await runtime.refreshRead("z41-library-footage", {
        project: () => savedProject, receipt: () => mountedReceipt, redrawing: () => redrawing, get: sessionGet, params,
        document: scriptDocument, current,
      });
    }
    const writeScript = live => scriptWriter = createScriptWriter({ projectId, head: project.head, headers: pictureHeaders,
      libraryCatalog: () => (savedProject ?? project).libraryFootage, refreshLibraryCatalog, ...live,
      recording: () => recording, recordingWarnings,
      onRecordingResult: result => edits.recordingApplied(result),
      onChange: state => {
        activeLoad?.badge?.checkDocument(state.document);
        frame.dataset.revision = String(state.revision);
        frame.dataset.save = state.save;
        syncClipBreaker?.(state);
        syncMusicWarnings(state);
        edits.changed();
      } });
    addEventListener("pagehide", event => { if (!event.persisted) { scriptWriter?.dispose(); recordingWarnings?.dispose(); } });
    if (accountAccess && verifiedMembershipVersion) {
      liveScript = await openLiveScript({ document, frame, edits, project, get, params, headers: { ...pictureHeaders },
        access: { projectId, ...accountAccess, csrfToken: pictureHeaders["X-VERA-CSRF"] },
        mounted: () => savedProject, opening: () => openingComment, drawn: () => opened && frame.dataset.state !== "error", createWriter: writeScript }).catch(() => undefined);
      if (liveScript) { sessionGet = liveScript.reading; edits.attach(scriptWriter); }
      if (liveScript) {
        startSorting = head => createSortingTrial({ projectId, head, context: project.headerContext, headers: pictureHeaders,
          writer: scriptWriter, request: scriptWriter.request });
        if (params.get("z56-state") === "sorting") sortTrial = startSorting(project.head);
        edits.subscribe(() => sortTrial?.sync());
      }
    }
    const load = beginLoad(project);
    const libraryRead = shouldMountLibrary({ savedProject: project, params }) && (async () => {
      // Keep only the fields added by the reads when merging into a later script.
      const catalog = Object.create(project);
      await runtime.readRegions(catalog, sessionGet, { background: true });
      return { ...catalog };
    })();
    if (libraryRead) {
      project.libraryPending = true;
      void libraryRead.catch(() => {});
    }
    await runtime.readRegions(project, sessionGet, { background: false });
    pictures = createCardPictures({ headers: pictureHeaders });
    requestHeaders = { ...pictureHeaders };
    actorId = verifiedActor;
    membershipVersion = verifiedMembershipVersion;
    admissionGeneration = accountAccess?.admissionGeneration;
    commentAccount = createCommentAccountCapability({mode: project.headerContext?.mode, projectId, access: accountAccess, headers: pictureHeaders});
    // Back can bring this page back from the browser's cache. The header's presence then reads the
    // access again (accessEnded above), and each comment is checked again before it is sent.
    addEventListener("pagehide", event => { if (!event.persisted) commentAccount?.dispose(); });
    catchUp = startCatchUp({ enabled: contributions, projectId, access: accountAccess, headers: () => requestHeaders });
    addEventListener("pagehide", event => { if (!event.persisted) catchUp?.dispose(); });
    // An enrolled local Editor or Producer saves here; a signed-in session writes
    // through its live script (#1979), opened above.
    const context = project.headerContext;
    if (context?.role) {
      openSettings({ projectId, headers: requestHeaders, role: context.role, sharedCatalog, actorId,
        signedIn: !!accountAccess, archived: context.archived === true }, project);
      addEventListener("pagehide", event => { if (!event.persisted) projectSettings?.dispose(); });
    }
    if (context?.mode === "local" && ["editor", "producer"].includes(context.role)) {
      const writer = writeScript();
      if (actorId) {
        const kept = waitingEdits(projectId, actorId, project.head.document.id);
        const refused = keepRefusedInput(document, edits, kept);
        void kept.load().then(refused.show).catch(() => {});
      }
      startSorting = head => createSortingTrial({ projectId, head, context, headers: pictureHeaders, writer,
        onAccepted: head => {
          activeLoad?.badge?.checkDocument(head.document);
          savedProject = { ...savedProject, head };
          warningLocalReceipt = JSON.stringify([head.revision, head.digest]);
          warningSaved = warningBasis(head);
          musicWarnings?.syncSaved();
        } });
      if (params.get("z56-state") === "sorting") {
        sortTrial = startSorting(project.head);
        if (sortTrial) edits.attach(writer);
      } else edits.attach(writer);
    }
    // Guard pending work even while optional region reads are still settling.
    addEventListener("beforeunload", event => {
      const writing = edits.state(), trial = sortTrial?.read();
      warnForUnsentComments(event, commentAccount, savedProject?.commentDiscussions?.view);
      if (runtime.hasUnsavedChanges() || projectSettings?.hasUnsavedName() ||
          (writing && (writing.save !== "saved" || edits.hasRetainedInput())) || trial?.pending || trial?.busy) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    await runtime.loadBaseStyles(project);
    await runtime.loadStateStyles(project);
    if (liveScript && context) {
      const live = liveScript;
      buildHandoff = mountBuildHandoff(frame, { projectId, headers: () => requestHeaders,
        role: () => context.archived ? null : context.role, shownHead: live.shownHead, scriptDocument: live.scriptDocument, onGuard: live.guardHandoff });
      addEventListener("pagehide", event => { if (!event.persisted) buildHandoff?.stop(); });
    }
    // The region runtime loads browser-local view preferences only from the
    // verified actor in this receipt, never from the address or a pending read.
    const commentsCurrent = () => !youtubeCommentsEnded && actorId === verifiedActor && !!savedProject && !leaving && frame.dataset.state !== "error";
    if (commentsSupported === true && verifiedActor && accountAccess) {
      youtubeCommentsSettings = createYouTubeCommentsSettings({ document, actorId: verifiedActor, current: commentsCurrent,
        onConfirmed(value) { youtubeCommentsEnabled = value; youtubeComments?.setEnabled(value); },
        onDispose() { youtubeCommentsEnded = true; youtubeComments?.dispose(); } });
    }
    const settled = runtime.mount(regionReceipt(project));
    savedProject = project;
    syncClipBreaker = startClipBreaker(projectId, project.head);
    // A completed report is optional: only request it for a verified project
    // member, never hold the script's readiness on this independent read.
    if (context?.role && actorId && !musicWarningLifetime.signal.aborted) {
      const state = edits.state();
      warningSaved = warningBasis(state ? (state.settled ? state : null) : project.head);
      warningLocalReceipt = state && !state.settled ? undefined : JSON.stringify([state?.revision ?? project.head.revision, state?.digest ?? project.head.digest]);
      musicWarnings = mountMusicWarnings(document, {
        projectId: project.project.projectId,
        headers: () => requestHeaders,
        access: () => warningPageActive && !leaving && savedProject?.project.projectId === project.project.projectId &&
          requestHeaders && actorId && savedProject.headerContext?.role ? JSON.stringify([actorId, membershipVersion,
            admissionGeneration, savedProject.headerContext.role, requestHeaders]) : null,
        saved: () => liveScript ? warningBasis(liveScript.clipBreakerHead()) : warningSaved,
      });
      const listeners = { signal: musicWarningLifetime.signal };
      const returned = () => { if (!document.hidden) refreshMusicWarnings(true); };
      addEventListener("focus", returned, listeners);
      document.addEventListener("visibilitychange", returned, listeners);
      addEventListener("pagehide", event => {
        warningPageActive = false;
        if (event.persisted) musicWarnings?.suspend();
        else stopMusicWarnings();
      }, listeners);
      addEventListener("pageshow", event => {
        if (event.persisted) { warningPageActive = true; refreshMusicWarnings(true); }
      }, listeners);
      refreshMusicWarnings();
    }
    syncSpelling(project);
    if (location.pathname === "/") document.title = `${project.project.title} · VERA Authoring`;
    frame.dataset.projectId = project.project.projectId;
    frame.dataset.revision = String(project.head.revision);
    // The live writer may redraw as soon as the script is mounted. Optional
    // Library reads still contribute to the full-data readiness signal.
    opened = true;
    if (commentsSupported === true && verifiedActor && accountAccess) {
      // Optional styling must load before the first notification; failure is silent.
      const sheet = document.createElement("link");
      const version = document.documentElement.dataset.nextStyleVersion;
      sheet.rel = "stylesheet"; sheet.href = "/next/youtube-comments.css" + (version ? "?v=" + version : "");
      sheet.addEventListener("load", () => {
        if (commentsCurrent()) {
          youtubeComments = mountYouTubeComments({ document, actorId: verifiedActor, current: commentsCurrent });
          youtubeComments.setEnabled(youtubeCommentsEnabled);
        }
      }, { once: true });
      document.head.append(sheet);
    }
    const shown = showOpened();
    const catalogMounted = libraryRead && finishInitialLibrary(load, libraryRead, {
      membershipVersion: verifiedMembershipVersion,
      admissionGeneration: accountAccess?.admissionGeneration,
      csrfToken: pictureHeaders["X-VERA-CSRF"],
    });
    void finishLoad(load, Promise.all([settled, shown, catalogMounted])).catch(() => {
      if (activeLoad === load) failProject();
    });
    // Keep unsaved typing from being lost to a reload or a closed tab.
    addEventListener("beforeunload", event => {
      const state = edits.state();
      if (state && (state.save !== "saved" || (state.restoreLocked && !state.restoreVerified))) event.preventDefault();
    });
  } catch (error) {
    failProject(error?.reason ?? "unavailable", error?.memberCode);
  }
}

addEventListener("pagehide", event => { if (!event.persisted) endLoad(); });

const failures = {
  "signed-out": "You’re signed out. Sign in, then come back to this page to open the script.",
  "not-connected": "Open the private link printed by VERA Authoring to connect this browser.",
  "no-access": "Couldn’t open that script. Check the link, or ask a Producer for access.",
  archived: "This project is archived and has no script yet. A Producer can restore it from the project list.",
  unavailable: "Couldn’t load the script. Check that VERA Authoring is running, then reload this page.",
};

function signInButton() {
  const button = Object.assign(document.createElement("button"), { type: "button", textContent: "Sign in" });
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const response = await fetch("/authoring/account/sign-in", { method: "POST",
        headers: { "X-VERA-Authoring": "1" }, signal: AbortSignal.timeout(12_000) });
      const destination = new URL((await response.json()).url, location.origin);
      if (!response.ok || destination.username || destination.password ||
          (destination.origin !== location.origin && destination.protocol !== "https:")) throw Error("Sign-in unavailable");
      location.assign(destination.href);
    } catch { status.firstChild.textContent = "Sign-in is unavailable. Try again later."; }
    finally { button.disabled = false; }
  });
  return button;
}

function failProject(reason, memberCode) {
  youtubeCommentsEnded = true;
  youtubeComments?.dispose();
  youtubeCommentsSettings?.dispose();
  youtubeComments = undefined;
  youtubeCommentsSettings = undefined;
  stopMusicWarnings();
  musicWarnings = undefined;
  clipBreakerLifetime.abort();
  buildHandoff?.stop();
  buildHandoff = undefined;
  spelling.setAccess(null);
  try { endLoad(); } catch { /* Continue teardown if a badge subscriber failed. */ }
  badgeGet = undefined;
  // A real teardown, not a remount: regions also release what outlives remounts.
  scriptWriter?.dispose();
  liveScript = undefined;
  try { runtime.close(); } catch { /* Continue clearing the saved receipt even if cleanup fails. */ }
  sortTrial?.dispose();
  sortTrial = undefined;
  projectSettings?.dispose();
  projectSettings = undefined;
  pictures?.dispose();
  pictures = undefined;
  requestHeaders = undefined;
  recordingWarnings?.dispose();
  recordingWarnings = undefined;
  actorId = undefined;
  membershipVersion = undefined;
  admissionGeneration = undefined;
  commentAccount?.dispose();
  commentAccount = undefined;
  catchUp?.dispose();
  catchUp = undefined;
  sessionGet = undefined;
  savedProject = undefined;
  delete frame.dataset.projectId;
  delete frame.dataset.revision;
  delete frame.dataset.opening;
  frame.dataset.state = "error";
  status.textContent = "Could not load the project. Open it in an authorized browser.";
  if (location.pathname === "/") {
    if (reason) status.textContent = failures[reason];
    document.title = "VERA Authoring";
    const home = document.createElement("a");
    home.href = "/?open=" + encodeURIComponent(params.get("project") ?? "");
    home.textContent = "Back to Authoring home";
    status.append(...(reason === "signed-out" ? [" ", signInButton()] : []), " ", home);
  }
  if (reason === "no-access" && memberCode) {
    const code = document.createElement("span");
    code.textContent = `Member code: ${memberCode}`;
    status.append("\n", code);
  }
}
void start().then(() => {
  if (savedProject?.headerContext?.mode !== "local") {
    mountBuildMessages(frame, () => buildHandoff && savedProject?.project.projectId);
  }
});
