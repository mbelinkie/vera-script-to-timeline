import { footageTemplate, mountLibraryFootage } from "./z41-library-footage.js";
import { shouldMountLibrary } from "./z40-library.js";

export default {
  id: "z41-library-footage",
  styleOrder: 141,
  shouldLoadStyles: ctx => shouldMountLibrary(ctx) &&
    ctx.savedProject?.libraryFootage?.status === "available",
  styles: ["z41-footage-base.generated.css"],
  styleStates(ctx) {
    const catalog = ctx.savedProject?.libraryFootage;
    return catalog?.status === "available" ? [...new Set(catalog.cards.map(footageTemplate))] : [];
  },
  mount: mountLibraryFootage,
};
