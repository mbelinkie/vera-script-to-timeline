import { readProject } from "./read-project.js";
import { narrationTemplate, renderNarration } from "./narration-region.js";
import { mountHeader } from "./z10-header.js";
import { mountRow2 } from "./z11-row2.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
const narration = document.getElementById("next-narration");
const compact = matchMedia("(max-width: 1024px)");
const template = narrationTemplate(new URLSearchParams(location.search));
// The saved project remains the read-only source for each region.
let savedProject;
let unmountHeader;
let unmountRow2;
export function currentProject() { return savedProject; }

function renderSavedNarration() {
  if (savedProject) renderNarration(narration, savedProject.head.document,
    compact.matches ? "1024x768" : "1280x800", template);
}
compact.addEventListener("change", renderSavedNarration);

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
    renderSavedNarration();
    frame.dataset.projectId = savedProject.project.projectId;
    frame.dataset.revision = String(savedProject.head.revision);
    frame.dataset.state = "ready";
    status.textContent = "";
  } catch {
    unmountHeader?.();
    unmountRow2?.();
    savedProject = undefined;
    narration.replaceChildren();
    frame.dataset.state = "error";
    status.textContent = "Could not load the project. Open it in an authorized browser.";
  }
}
void start();
