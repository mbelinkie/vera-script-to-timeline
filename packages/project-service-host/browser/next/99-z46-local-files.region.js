import { shouldMountLibrary, sidebarPanel } from "./sidebar-navigation.js";
import { localFileStore, releaseLocalFiles } from "./z46-local-files-store.js";
import { mountLocalFiles } from "./z46-local-files.js";
import { localVideoId } from "./z31-footage-model.js";

// #85: Mac install only. The host answers "available: false" anywhere else and nothing is drawn.
const writer = saved => saved?.headerContext?.mode === "local" && ["editor", "producer"].includes(saved.headerContext.role);
export default {
  id: "z46-local-files",
  styleOrder: 146,
  styles: ["z46-local-files.css"],
  async read(ctx, get) {
    const saved = ctx.savedProject;
    if (ctx.isolated || saved.headerContext?.mode !== "local") return;
    if (!(writer(saved) && shouldMountLibrary(ctx))) {
      const rows = [...saved.head.document.activeDraft.blocks, ...(saved.head.document.stash ?? []).flatMap(bundle => bundle.rows)];
      if ((saved.localFiles && sidebarPanel(ctx.params) !== "stash") || !rows.some(row => row.type === "visual_only" &&
        [row, ...(row.additionalVisuals ?? [])].some(localVideoId))) return;
    }
    try {
      const response = await get("/authoring/projects/" + saved.project.projectId + "/local-files");
      const answer = response.ok ? await response.json() : null;
      if (answer?.available === true && Array.isArray(answer.files)) saved.localFiles = answer.files;
    } catch { /* The rest of the Library still opens. */ }
  },
  mount(ctx) {
    const saved = ctx.savedProject;
    if (!saved?.localFiles || !writer(saved) || !shouldMountLibrary(ctx) || !ctx.edits?.writable) return;
    mountLocalFiles({ ctx, store: localFileStore(saved), researchProjectId: saved.libraryFootage?.projectId ?? null });
  },
  release: releaseLocalFiles,
};
