import { readProject } from "./read-project.js";
import { mountHeader } from "./z10-header.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
// The saved project is available to later region modules; no document data in the DOM.
let savedProject;
let unmountHeader;
export function currentProject() { return savedProject; }

async function start() {
  const projectId = new URLSearchParams(location.search).get("project");
  if (projectId === null) return;
  frame.dataset.state = "loading";
  status.textContent = "Loading project…";
  try {
    let proof = "";
    try { proof = localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    savedProject = await readProject(projectId, proof, fetch, { includeHeaderContext: true });
    unmountHeader = mountHeader(document.getElementById("next-z10-header"), savedProject);
    frame.dataset.projectId = savedProject.project.projectId;
    frame.dataset.revision = String(savedProject.head.revision);
    frame.dataset.state = "ready";
    status.textContent = "";
  } catch {
    unmountHeader?.();
    savedProject = undefined;
    frame.dataset.state = "error";
    status.textContent = "Could not load the project. Open it in an authorized browser.";
  }
}
void start();
