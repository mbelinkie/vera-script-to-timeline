import { row2Selected, row2Tab, sidebarPanel, tabAddress } from "./sidebar-navigation.js";
import { createCommentAccountCapability } from "./comment-account-capability.js";
import { createProjectSettings, paceInUse } from "./project-settings.js";
import { holdPanelPlace } from "./body-row.js";
import { leaveForProjects, leavingText } from "./project-closure.js";
import { createCardPictures } from "./card-pictures.js";
import { readProjectSession } from "./read-project.js";
import { regions } from "./regions-index.js";
import { createRegionRuntime } from "./region-runtime.js";
import { createScriptWriter } from "./z50-script-writer.js";
import { createEdits, mountHistoryBlur, mountUndoKeys, mountWritingInput } from "./z50-typing.js";
import { createSortingTrial } from "./sorting-trial.js";
import { openLiveScript } from "./live-script.js";
import { keepStatusOffTyping } from "./status-place.js";
import { settleLibraryLoad, startHiddenLibraryBadgeRead } from "./library-badge-read.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
keepStatusOffTyping(document, status, () => edits.hasRetainedInput());
// The approved screens are 1280 and 1024 wide. Below 1152 the wide layout's cards lose their
// padding, then clip Wide/Tight, so in-between windows that narrow use the 1024 layout,
// stretched to the window by frame.css (#1879).
const compact = matchMedia("(max-width: 1151px)");
const params = new URLSearchParams(location.search);
// VERA's own address names the project in its path (Research #287); /next/ keeps the query.
const addressed = /^\/p\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/authoring$/u.exec(location.pathname)?.[1];
if (addressed) params.set("project", addressed);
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
let membershipVersion;
let admissionGeneration;
let commentAccount;
let sessionGet;
let badgeGet;
let activeLoad;
let openingComment = false;
let projectSettings;
let sortTrial;
let scriptWriter;
let liveScript;
export function currentProject() { return savedProject; }
export function currentEdits() { return edits.state(); }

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
    frame.dataset.state = "ready";
  });
}

// One set of settings for the page's life; a live role change only renews its access. A confirmed
// name or pace also updates the page's own copy, so a later redraw keeps it.
function openSettings(options, loading) {
  const project = () => savedProject ?? loading;
  projectSettings = createProjectSettings({ ...options, onClosed: leaveProject,
    script: () => edits.state()?.document ?? project()?.head.document,
    onTitle: title => { const saved = project(); if (saved) saved.project.title = title; },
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
  let stayed;
  leaving = new Promise(resolve => { stayed = resolve; });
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
      else if (now.state === "archived") leaveProject({ kind: "archived", name: now.name, interrupted: true });
      return;
    } catch { await new Promise(resolve => { setTimeout(resolve, wait); }); }
  }
}

let mountedReceipt;
function regionReceipt(project) {
  const receipt = mountedReceipt = { ...project, libraryBadgeRead: activeLoad?.badge, pictures, requestHeaders, actorId, membershipVersion, admissionGeneration,
    projectSettings, sortTrial, commentAccount, openComment,
    openCommentThread: commentAccount?.active ? openCommentThread : undefined,
    accessEnded: () => void explainEnd(),
    refreshPresenceAccess(fresh) {
      // Archived while it was open here. A project opened while archived stays, to be looked at.
      const left = fresh.archived && !receipt.headerContext.archived && projectSettings?.closure &&
        leaveProject({ kind: "archived", name: savedProject?.project.title ?? project.project.title, interrupted: true });
      receipt.headerContext.archived = fresh.archived === true;
      // Only the guarded, same-actor presence refresh reaches this callback.
      // Keep later region receipts current without renewing other capabilities.
      const context = receipt.headerContext;
      const changed = context.role !== fresh.role;
      if (changed || membershipVersion !== fresh.membershipVersion ||
          admissionGeneration !== fresh.admissionGeneration ||
          receipt.requestHeaders?.["X-VERA-CSRF"] !== fresh.csrfToken) {
        // The initial verified GET closure cannot authorize a new count with
        // refreshed account credentials. A normal page read will renew it.
        badgeGet = undefined;
        activeLoad?.badge?.cancel();
      }
      const headers = { ...receipt.requestHeaders, "X-VERA-CSRF": fresh.csrfToken };
      projectSettings?.setAccess({ headers, role: fresh.role });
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
      return left;
    } };
  if (liveScript) receipt.freshComment = capture => liveScript.freshComment(capture, commentAccount);
  return receipt;
}

async function remount(scriptDocument, restore) {
  if (!savedProject) return;
  const load = activeLoad;
  const scroller = document.getElementById("next-page-scroller");
  const scrollTop = scroller?.scrollTop ?? 0;
  const state = edits.state();
  const project = { ...savedProject, head: { ...savedProject.head, document: scriptDocument,
    revision: state.revision, digest: state.digest } };
  try {
    await liveScript?.withComments(project);
    load?.badge?.checkDocument(scriptDocument);
    const restorePanel = holdPanelPlace(document);
    const redraw = runtime.remount(regionReceipt(project));
    if (load) load.redraw = redraw;
    await redraw;
    if (activeLoad !== load) return;
    savedProject = project;
    restorePanel();
  } catch {
    if (activeLoad === load) failProject();
    return;
  } finally {
    if (load) load.redraw = undefined;
  }
  const next = document.getElementById("next-page-scroller");
  if (next) next.scrollTop = scrollTop;
  // Someone working in an open dialog (writing a problem report) keeps their place: the
  // script's focus target (after an undo or a structural edit) never pulls focus out of it.
  if (!document.activeElement?.closest?.('[role="dialog"], #next-z10-header')) await restore();
}

const showingComments = () => row2Tab(row2Selected(savedProject?.headerContext?.role, sidebarPanel(params))) === "comments";
// Marked words open their thread, from whichever sidebar tab is showing (#1278).
// `keepCaret` is a click in words being edited: it never moves focus or rebuilds the page. Showing
// Comments still rebuilds it (#1982), so from another tab such a click only places the caret.
const openCommentThread = (threadId, { keepCaret = false } = {}) =>
  keepCaret && !showingComments() ? false : openComment(undefined, threadId, keepCaret);
// Only the tab address enters browser history. Capture, proof and draft never do.
function openComment(anchor, threadId, keepCaret = false) {
  if (openingComment || !commentAccount?.active || !savedProject) return false;
  if (threadId && showingComments()) {
    // The discussion is already on the page: nothing to read, save or draw first.
    frame.dispatchEvent(new CustomEvent("vera-open-thread", {detail:{threadId, keepCaret}}));
    return true;
  }
  openingComment = true;
  let project = savedProject;
  void (async () => {
    try {
      if (liveScript) { await liveScript.current(); project = savedProject; }
      const capture = await commentAccount.capture(project.head, anchor);
      if (!threadId && !capture || project !== savedProject || !commentAccount.active) throw Error("Stale selection");
      status.textContent = "";
      status.setAttribute("role", "status");
      await showComments(project, threadId ? "vera-open-thread" : "vera-open-comment", threadId ? {threadId} : capture);
    } catch {
      status.textContent = threadId ? "Couldn’t open this comment. Reload the project and try again." :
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
  const scrollTop = document.getElementById("next-page-scroller")?.scrollTop ?? 0;
  const next = {project:project.project, head:project.head, headerContext:project.headerContext};
  runtime.dispose();
  params.set("panel", "comments");
  const load = beginLoad(next);
  try {
    await runtime.readRegions(next, sessionGet);
    if (!next.commentDiscussions) throw Error("Comments unavailable");
    await runtime.loadBaseStyles(next);
    await runtime.loadStateStyles(next);
    if (!commentAccount.active) throw Error("Access changed");
    savedProject = next;
    const mounted = runtime.mount(regionReceipt(next));
    await mounted;
    if (activeLoad !== load) return;
    void finishLoad(load, mounted).catch(() => {
      if (activeLoad === load) failProject();
    });
  } catch (error) {
    // Restore an ordinary authorized read rather than leaving a half-mounted page.
    if (activeLoad === load) endLoad();
    location.reload();
    return;
  }
  history.replaceState(null, "", tabAddress(location.href, "comments"));
  const scroller = document.getElementById("next-page-scroller");
  if (scroller) scroller.scrollTop = scrollTop;
  frame.dispatchEvent(new CustomEvent(event, {detail}));
}

async function start() {
  const projectId = params.get("project");
  if (projectId !== null) {
    frame.dataset.state = "loading";
    status.textContent = "Loading project…";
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
    const { savedProject: { pictureHeaders, ...project }, get, actorId: verifiedActor, membershipVersion: verifiedMembershipVersion, accountAccess, sharedCatalog } = await sessionRead;
    sessionGet = badgeGet = get;
    const writeScript = live => scriptWriter = createScriptWriter({ projectId, head: project.head, headers: pictureHeaders,
      libraryCatalog: () => (savedProject ?? project).libraryFootage, ...live,
      onChange: state => {
        activeLoad?.badge?.checkDocument(state.document);
        frame.dataset.revision = String(state.revision);
        frame.dataset.save = state.save;
        edits.changed();
      } });
    addEventListener("pagehide", event => { if (!event.persisted) scriptWriter?.dispose(); });
    if (accountAccess && verifiedMembershipVersion) {
      liveScript = await openLiveScript({ document, frame, edits, project, get, params, headers: { ...pictureHeaders },
        access: { projectId, ...accountAccess, csrfToken: pictureHeaders["X-VERA-CSRF"] },
        mounted: () => savedProject, opening: () => openingComment, createWriter: writeScript }).catch(() => undefined);
      if (liveScript) { sessionGet = liveScript.reading; edits.attach(scriptWriter); }
      if (liveScript && params.get("z56-state") === "sorting") {
        sortTrial = createSortingTrial({ projectId, head: project.head, context: project.headerContext, headers: pictureHeaders,
          writer: scriptWriter, request: scriptWriter.request });
        edits.subscribe(() => sortTrial?.sync());
      }
    }
    const load = beginLoad(project);
    await runtime.readRegions(project, sessionGet);
    pictures = createCardPictures({ headers: pictureHeaders });
    requestHeaders = { ...pictureHeaders };
    actorId = verifiedActor;
    membershipVersion = verifiedMembershipVersion;
    admissionGeneration = accountAccess?.admissionGeneration;
    commentAccount = createCommentAccountCapability({mode: project.headerContext?.mode, projectId, access: accountAccess, headers: pictureHeaders});
    addEventListener("pagehide", () => commentAccount?.dispose(), {once: true});
    // An enrolled local Editor or Producer saves here; a signed-in session writes
    // through its live script (#1979), opened above.
    const context = project.headerContext;
    if (context?.role) {
      openSettings({ projectId, headers: requestHeaders, role: context.role, sharedCatalog, actorId }, project);
      addEventListener("pagehide", event => { if (!event.persisted) projectSettings?.dispose(); });
    }
    if (context?.mode === "local" && ["editor", "producer"].includes(context.role)) {
      const writer = writeScript();
      if (params.get("z56-state") === "sorting") {
        sortTrial = createSortingTrial({ projectId, head: project.head, context, headers: pictureHeaders, writer,
          onAccepted: head => { activeLoad?.badge?.checkDocument(head.document); savedProject = { ...savedProject, head }; } });
        if (sortTrial) edits.attach(writer);
      } else edits.attach(writer);
    }
    // Guard the provisional trial as well as ordinary unsaved typing, even
    // while optional region reads are still settling.
    addEventListener("beforeunload", event => {
      const writing = edits.state(), trial = sortTrial?.read();
      if ((writing && (writing.save !== "saved" || edits.hasRetainedInput())) || trial?.pending || trial?.busy) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    await runtime.loadBaseStyles(project);
    await runtime.loadStateStyles(project);
    const settled = runtime.mount(regionReceipt(project));
    savedProject = project;
    frame.dataset.projectId = project.project.projectId;
    frame.dataset.revision = String(project.head.revision);
    // The writer is already attached and mounted. Only the full-data signal
    // waits for the optional hidden count; never reset a newer writer message.
    if (load.badge && status.textContent === "Loading project…") status.textContent = "";
    void finishLoad(load, settled).catch(() => {
      if (activeLoad === load) failProject();
    });
    // Keep unsaved typing from being lost to a reload or a closed tab.
    addEventListener("beforeunload", event => {
      const state = edits.state();
      if (state && (state.save !== "saved" || (state.restoreLocked && !state.restoreVerified))) event.preventDefault();
    });
  } catch {
    failProject();
  }
}

addEventListener("pagehide", event => { if (!event.persisted) endLoad(); });

function failProject() {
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
  actorId = undefined;
  membershipVersion = undefined;
  admissionGeneration = undefined;
  commentAccount?.dispose();
  commentAccount = undefined;
  sessionGet = undefined;
  savedProject = undefined;
  delete frame.dataset.projectId;
  delete frame.dataset.revision;
  frame.dataset.state = "error";
  status.textContent = "Could not load the project. Open it in an authorized browser.";
}
void start();
