import { mountLibraryStatus } from "./z43-library-states.js";
import { shouldMountLibrary } from "./z40-library.js";

export default {
  id: "z43-library-states",
  styleOrder: 143,
  shouldLoadStyles: ctx => shouldMountLibrary(ctx) &&
    ["empty", "media"].includes(ctx.savedProject?.libraryStatus),
  styles: ["z43-empty.generated.css", "z43-media.generated.css"],
  // readProject reads the status from the authorized Research catalog
  // (z43-library-state-data.js); unknown or healthy shows no card.
  mount: mountLibraryStatus,
};
