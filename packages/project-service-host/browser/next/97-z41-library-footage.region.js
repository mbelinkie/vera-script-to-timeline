import { footageTemplate, mountLibraryFootage } from "./z41-library-footage.js";
import { refreshLibraryUses } from "./z41-library-data.js";
import { shouldMountLibrary } from "./z40-library.js";

export default {
  id: "z41-library-footage",
  styleOrder: 141,
  backgroundRead: true,
  shouldLoadStyles: ctx => shouldMountLibrary(ctx) && ctx.savedProject?.libraryFootage?.status === "available",
  styles: ["z41-footage-base.generated.css", "z41-library.css"],
  async read(ctx, get) {
    // Only a visible Library needs the full card catalog. Hidden Stash and
    // Comments use Z11's count-only pre-read instead.
    if (!ctx.savedProject || !shouldMountLibrary(ctx)) return;
    const saved = ctx.savedProject;
    const { readFootageCatalog } = await import("./z41-library-data.js");
    const current = () => ctx.savedProject === saved;
    const catalog = await readFootageCatalog(get, saved.project.projectId, saved.head.document, current);
    if (current()) saved.libraryFootage = catalog;
  },
  async refreshRead({ project, receipt, redrawing = () => undefined, get, params, document, current }) {
    // Existing pins stay untouched. Invalidate old cards even if the
    // mutation answer was lost, and never read with a superseded actor.
    const publish = catalog => {
      for (const saved of new Set([project(), receipt(), redrawing()])) if (saved) saved.libraryFootage = catalog;
    };
    if (!current()) return;
    publish({ status: "unavailable", projectId: null, cards: null });
    if (!shouldMountLibrary({ params, savedProject: project() })) return;
    const { readFootageCatalog } = await import("./z41-library-data.js");
    const active = () => current() && shouldMountLibrary({ params, savedProject: project() });
    const catalog = await readFootageCatalog(get, document.projectId, document, active);
    if (active()) publish(catalog);
  },
  styleStates(ctx) {
    const saved = ctx.savedProject;
    if (saved?.libraryFootage) saved.libraryFootage = refreshLibraryUses(saved.libraryFootage, saved.head.document);
    const catalog = saved?.libraryFootage;
    return catalog?.status === "available" ? [...new Set(catalog.cards.map(footageTemplate))] : [];
  },
  mount: mountLibraryFootage,
};
