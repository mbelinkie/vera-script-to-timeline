import { footageTemplate, mountLibraryFootage } from "./z41-library-footage.js";
import { shouldMountLibrary } from "./z40-library.js";

export default {
  id: "z41-library-footage",
  styleOrder: 141,
  styles: ["z41-footage-base.generated.css"],
  async read(ctx, get) {
    if (!shouldMountLibrary(ctx)) return;
    const { readFootageCatalog } = await import("./z41-library-data.js");
    const saved = ctx.savedProject;
    saved.libraryFootage = await readFootageCatalog(get, saved.project.projectId, saved.head.document);
  },
  styleStates(ctx) {
    const catalog = ctx.savedProject?.libraryFootage;
    return catalog?.status === "available" ? [...new Set(catalog.cards.map(footageTemplate))] : [];
  },
  mount: mountLibraryFootage,
};
