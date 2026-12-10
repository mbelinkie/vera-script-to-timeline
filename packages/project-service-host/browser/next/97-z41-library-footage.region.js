import { footageTemplate, mountLibraryFootage } from "./z41-library-footage.js";

export default {
  id: "z41-library-footage",
  styleOrder: 141,
  styles: ["z41-footage-base.generated.css", "z41-library.css"],
  styleStates(ctx) {
    const catalog = ctx.savedProject?.libraryFootage;
    return catalog?.status === "available" ? [...new Set(catalog.cards.map(footageTemplate))] : [];
  },
  mount: mountLibraryFootage,
};
