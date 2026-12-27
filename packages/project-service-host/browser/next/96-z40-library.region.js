import { controlTemplates, mountLibrary, shouldMountLibrary } from "./z40-library.js";

export default {
  id: "z40-library",
  // The search, its caret and the filters are the reader's own; Z41 and Z42 redraw the cards.
  persistOnScriptRemount: true,
  view: "panel",
  styleOrder: 140,
  shouldLoadStyles: shouldMountLibrary,
  styles: [
    "z40-library-shell.generated.css",
    "z40-library-header.generated.css",
    "z40-library-controls-base.generated.css",
    "z40-library-quotes-list.generated.css",
    "z40-library-footage-list.generated.css",
    "z40-library.css",
  ],
  // All three Show kinds, so picking one never fetches styles.
  styleStates: ctx => shouldMountLibrary(ctx) ? Object.values(controlTemplates) : [],
  mount(ctx) {
    if (shouldMountLibrary(ctx)) mountLibrary(ctx);
  },
};
