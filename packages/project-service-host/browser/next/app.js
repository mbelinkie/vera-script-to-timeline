import { readProject } from "./read-project.js";
import { mountZ20 } from "./z20-row-frame.js";
import { mountHeader } from "./z10-header.js";
import { mountRow2 } from "./z11-row2.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
// The saved project is available to later region modules; no document data in the DOM.
let savedProject;
let unmountHeader;
let unmountRow2;
export function currentProject() { return savedProject; }

async function start() {
  const params = new URLSearchParams(location.search);
  const projectId = params.get("project");
  if (projectId === null) return;
  frame.dataset.state = "loading";
  status.textContent = "Loading project…";
  try {
    let proof = "";
    try { proof = localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    savedProject = await readProject(projectId, proof, fetch, { includeHeaderContext: true });
    unmountHeader = mountHeader(document.getElementById("next-z10-header"), savedProject);
    // z11-state selects locked draft chrome only, never project permissions.
    unmountRow2 = mountRow2(document.getElementById("next-z11-row2"), savedProject.head.document,
      params.get("z11-state"), matchMedia("(max-width: 1024px)"));
    mountZ20(frame, savedProject.head.document);
    frame.dataset.projectId = savedProject.project.projectId;
    frame.dataset.revision = String(savedProject.head.revision);
    frame.dataset.state = "ready";
    status.textContent = "";
  } catch {
    unmountHeader?.();
    unmountRow2?.();
    savedProject = undefined;
    frame.dataset.state = "error";
    status.textContent = "Could not load the project. Open it in an authorized browser.";
  }
}
void start();
