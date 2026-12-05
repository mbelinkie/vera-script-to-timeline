import { readProject } from "./read-project.js";
import { createFooter } from "./footer.js";
import { createPageScroller } from "./page-scroller.js";

const frame = document.getElementById("next-frame");
const status = document.getElementById("next-status");
// The saved project is available to later region modules; no document data in the DOM.
let savedProject;
export function currentProject() { return savedProject; }

const compact = matchMedia("(max-width: 1024px)");
let mounted;
function mountRegions() {
  const viewport = compact.matches ? "1024x768" : "1280x800";
  const { root, rowMount } = createPageScroller(document, viewport, savedProject);
  const footer = createFooter(document, viewport, savedProject);
  if (mounted) {
    // Replace only our two regions and retain the future row mount's contents.
    const scrollTop = mounted.root.scrollTop;
    rowMount.append(...mounted.rowMount.childNodes);
    mounted.root.replaceWith(root);
    mounted.footer.replaceWith(footer);
    root.scrollTop = scrollTop;
  } else {
    frame.append(root, footer);
    status.remove();
  }
  mounted = { root, rowMount, footer };
}
compact.addEventListener("change", () => {
  if (frame.dataset.state === "ready") mountRegions();
});

async function start() {
  const projectId = new URLSearchParams(location.search).get("project");
  if (projectId === null) return;
  frame.dataset.state = "loading";
  status.textContent = "Loading project…";
  try {
    let proof = "";
    try { proof = localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    savedProject = await readProject(projectId, proof);
    mountRegions();
    frame.dataset.projectId = savedProject.project.projectId;
    frame.dataset.revision = String(savedProject.head.revision);
    frame.dataset.state = "ready";
  } catch {
    savedProject = undefined;
    frame.dataset.state = "error";
    status.textContent = "Could not load the project. Open it in an authorized browser.";
  }
}
void start();
