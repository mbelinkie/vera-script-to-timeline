import { shouldMountLibrary } from "./z40-library.js";
import { createLocalFiles } from "./z46-local-files-store.js";
import { mountLocalFiles } from "./z46-local-files.js";

// #85: Mac install only. The host answers "available: false" anywhere else and nothing is drawn.
const writer = saved => saved?.headerContext?.mode === "local" && ["editor", "producer"].includes(saved.headerContext.role);
let store = null, owner = null;
const release = () => { store?.dispose(); store = owner = null; };

export default {
  id: "z46-local-files",
  styleOrder: 146,
  styles: ["z46-local-files.css"],
  async read(ctx, get) {
    const saved = ctx.savedProject;
    if (!writer(saved) || !shouldMountLibrary(ctx)) return;
    try {
      // A moved or restored original is measured again here, which can take a while.
      const response = await get("/authoring/projects/" + saved.project.projectId + "/local-files", { timeoutMs: 60_000 });
      const answer = response.ok ? await response.json() : null;
      if (answer?.available === true && Array.isArray(answer.files)) saved.localFiles = answer.files;
    } catch { /* The rest of the Library still opens. */ }
  },
  mount(ctx) {
    const saved = ctx.savedProject;
    if (!saved?.localFiles || !writer(saved) || !shouldMountLibrary(ctx) || !ctx.edits?.writable) return;
    if (owner !== saved.localFiles) {
      release();
      owner = saved.localFiles;
      store = createLocalFiles({ projectId: saved.project.projectId, headers: saved.requestHeaders, files: saved.localFiles });
    }
    mountLocalFiles({ ctx, store, researchProjectId: saved.libraryFootage?.projectId ?? null });
  },
  release,
};
