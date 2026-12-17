import { createCountdownSettings } from "./countdown-settings.js";
import { createAppearanceSettings } from "./highlight-appearance-settings.js";
import { createCardPictures } from "./card-pictures.js";
import { readProjectSession } from "./read-project.js";
import { regions } from "./regions-index.js";
import { createRegionRuntime, loadStyles } from "./region-runtime.js";
import { createScriptWriter } from "./z50-script-writer.js";
import { createEdits, mountUndoKeys, mountWritingInput } from "./z50-typing.js";
import { createSortingTrial } from "./sorting-trial.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
const compact = matchMedia("(max-width: 1024px)");
const params = new URLSearchParams(location.search);
// DF-50: a writable local session types and undoes through one edit controller;
// every region still renders from the saved project, redrawn after edits.
const edits = createEdits({ document, status, remount });
mountWritingInput(document, edits);
// Page-owned so a region remount between two presses cannot swallow the second Undo.
mountUndoKeys(document, edits);
const runtime = createRegionRuntime({ document, frame, status, compact, params, edits }, regions);
let savedProject;
let pictures;
// The verified read's request headers, for regions that call the host (Report a problem).
let requestHeaders;
let actorId;
let appearanceSettings;
let countdownSettings;
let sortTrial;
let scriptWriter;
export function currentProject() { return savedProject; }
export function currentEdits() { return edits.state(); }

async function remount(scriptDocument, restore) {
  if (!savedProject) return;
  const scroller = document.getElementById("next-page-scroller");
  const scrollTop = scroller?.scrollTop ?? 0;
  const state = edits.state();
  const project = { ...savedProject, head: { ...savedProject.head, document: scriptDocument,
    revision: state.revision, digest: state.digest } };
  try {
    await runtime.remount({ ...project, pictures, requestHeaders, actorId, appearanceSettings, countdownSettings, sortTrial });
    savedProject = project;
  } catch {
    failProject();
    return;
  }
  const next = document.getElementById("next-page-scroller");
  if (next) next.scrollTop = scrollTop;
  // Someone working in an open dialog (writing a problem report) keeps their place: the
  // script's focus target (after an undo or a structural edit) never pulls focus out of it.
  if (!document.activeElement?.closest?.('[role="dialog"], #next-z10-header')) await restore();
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
    const styles = loadStyles(document, runtime.prepare());
    styles.catch(() => {});
    if (projectId === null) { await styles; return; }
    let proof = "";
    try { proof = localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    const sessionRead = readProjectSession(projectId, proof, fetch, { includeHeaderContext: true, includePictureHeaders: true });
    sessionRead.catch(() => {});
    await styles;
    const { savedProject: { pictureHeaders, ...project }, get, actorId: verifiedActor, membershipVersion } = await sessionRead;
    await runtime.readRegions(project, get);
    pictures = createCardPictures({ headers: pictureHeaders });
    requestHeaders = { ...pictureHeaders };
    actorId = verifiedActor;
    // Only an enrolled local Editor or Producer writes here; account sessions
    // use live collaboration for presence only on this saved snapshot.
    const context = project.headerContext;
    if (context?.role) {
      const options = { projectId, headers: requestHeaders, role: context.role };
      appearanceSettings = createAppearanceSettings(options);
      countdownSettings = createCountdownSettings(options);
    }
    if (context?.mode === "local" && ["editor", "producer"].includes(context.role)) {
      const writer = scriptWriter = createScriptWriter({ projectId, head: project.head, headers: pictureHeaders,
        libraryCatalog: () => (savedProject ?? project).libraryFootage,
        onChange: state => {
          frame.dataset.revision = String(state.revision);
          frame.dataset.save = state.save;
          edits.changed();
        } });
      if (params.get("z56-state") === "sorting") {
        sortTrial = createSortingTrial({ projectId, head: project.head, context, headers: pictureHeaders, writer,
          onAccepted: head => { savedProject = { ...savedProject, head }; } });
        if (sortTrial) edits.attach(writer);
      } else edits.attach(writer);
      addEventListener("pagehide", event => { if (!event.persisted) writer.dispose(); });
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
    await runtime.loadStateStyles(project);
    const settled = runtime.mount({ ...project, pictures, requestHeaders, actorId, membershipVersion, appearanceSettings, countdownSettings, sortTrial });
    savedProject = project;
    frame.dataset.projectId = project.project.projectId;
    frame.dataset.revision = String(project.head.revision);
    await settled;
    status.textContent = "";
    frame.dataset.state = "ready";
    // Keep unsaved typing from being lost to a reload or a closed tab.
    addEventListener("beforeunload", event => {
      const state = edits.state();
      if (state && (state.save !== "saved" || (state.restoreLocked && !state.restoreVerified))) event.preventDefault();
    });
  } catch {
    failProject();
  }
}

function failProject() {
  // A real teardown, not a remount: regions also release what outlives remounts.
  scriptWriter?.dispose();
  try { runtime.close(); } catch { /* Continue clearing the saved receipt even if cleanup fails. */ }
  sortTrial?.dispose();
  sortTrial = undefined;
  appearanceSettings?.dispose();
  appearanceSettings = undefined;
  countdownSettings?.dispose();
  countdownSettings = undefined;
  pictures?.dispose();
  pictures = undefined;
  requestHeaders = undefined;
  actorId = undefined;
  savedProject = undefined;
  delete frame.dataset.projectId;
  delete frame.dataset.revision;
  frame.dataset.state = "error";
  status.textContent = "Could not load the project. Open it in an authorized browser.";
}
void start();
