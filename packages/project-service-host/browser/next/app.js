import { readProject } from "./read-project.js";
import { narrationTemplate, renderNarration } from "./narration-region.js";
import { createFooter } from "./footer.js";
import { createPageScroller } from "./page-scroller.js";
import { mountZ20 } from "./z20-row-frame.js";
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
let unmountZ20;
export function currentProject() { return savedProject; }

function renderSavedNarration() {
  if (savedProject) renderNarration(narration, savedProject.head.document,
    compact.matches ? "1024x768" : "1280x800", template);
}
compact.addEventListener("change", renderSavedNarration);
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
    status.textContent = "";
  }
  mounted = { root, rowMount, footer };
}
compact.addEventListener("change", () => {
  if (frame.dataset.state === "ready") mountRegions();
});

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
    mountRegions();
    unmountZ20 = mountZ20(mounted.rowMount, savedProject.head.document);
    frame.dataset.projectId = savedProject.project.projectId;
    frame.dataset.revision = String(savedProject.head.revision);
    frame.dataset.state = "ready";
  } catch {
    unmountHeader?.();
    unmountRow2?.();
    unmountZ20?.();
    savedProject = undefined;
    narration.replaceChildren();
    frame.dataset.state = "error";
    status.textContent = "Could not load the project. Open it in an authorized browser.";
  }
}
void start();
