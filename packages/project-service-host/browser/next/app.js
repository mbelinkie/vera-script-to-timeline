import { createCardPictures } from "./card-pictures.js";
import { readProject } from "./read-project.js";
import { regions } from "./regions-index.js";
import { createRegionRuntime, loadStyles } from "./region-runtime.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
const compact = matchMedia("(max-width: 1024px)");
const params = new URLSearchParams(location.search);
const runtime = createRegionRuntime({ document, frame, status, compact, params }, regions);
// The saved project remains the read-only source for each region.
let savedProject;
let pictures;
export function currentProject() { return savedProject; }

async function start() {
  const projectId = params.get("project");
  if (projectId !== null) {
    frame.dataset.state = "loading";
    status.textContent = "Loading project…";
  }
  try {
    await loadStyles(document, runtime.prepare());
    if (projectId === null) return;
    let proof = "";
    try { proof = localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    // The Comments panel projection reuses the one /comments read; row 2 counts its active group.
    const { pictureHeaders, ...project } = await readProject(projectId, proof, fetch, { includeHeaderContext: true, includeCommentContext: true, includePictureHeaders: true, includeCommentPanel: true, includeLibraryFootage: regions.some(region => region.id === "z40-library"), includeLibraryStatus: regions.some(region => region.id === "z43-library-states") });
    pictures = createCardPictures({ headers: pictureHeaders });
    await runtime.loadStateStyles(project);
    const settled = runtime.mount({ ...project, pictures });
    savedProject = project;
    frame.dataset.projectId = project.project.projectId;
    frame.dataset.revision = String(project.head.revision);
    await settled;
    status.textContent = "";
    frame.dataset.state = "ready";
  } catch {
    try { runtime.dispose(); } catch { /* Continue clearing the saved receipt even if cleanup fails. */ }
    pictures?.dispose();
    pictures = undefined;
    savedProject = undefined;
    delete frame.dataset.projectId;
    delete frame.dataset.revision;
    frame.dataset.state = "error";
    status.textContent = "Could not load the project. Open it in an authorized browser.";
  }
}
void start();
