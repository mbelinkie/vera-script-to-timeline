import { mountLibraryQuotes, quoteTemplates } from "./z42-quotes.js";
import { shouldMountLibrary } from "./z40-library.js";

export default {
  id: "z42-quotes",
  styleOrder: 142,
  shouldLoadStyles: shouldMountLibrary,
  styles: ["z42-quote-base.generated.css", "z42-quotes.css"],
  // The catalog resolves after mount; its promise holds the page short of
  // ready until it settles. Preload the full lifted family
  // of shapes so a later resize never fetches styles or catalog data.
  styleStates: ctx => ctx.savedProject ? quoteTemplates : [],
  mount: mountLibraryQuotes,
};
