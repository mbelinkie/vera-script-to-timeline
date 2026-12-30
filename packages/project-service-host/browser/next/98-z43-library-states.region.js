import { mountLibraryStatus } from "./z43-library-states.js";
import { shouldMountLibrary } from "./z40-library.js";

export default {
  id: "z43-library-states",
  styleOrder: 143,
  backgroundRead: true,
  shouldLoadStyles: ctx => shouldMountLibrary(ctx) &&
    ["empty", "media"].includes(ctx.savedProject?.libraryStatus),
  styles: ["z43-empty.generated.css", "z43-media.generated.css"],
  async read(ctx, get) {
    if (!shouldMountLibrary(ctx)) return;
    const { readLibraryStatus } = await import("./z43-library-state-data.js");
    const saved = ctx.savedProject;
    // Z41's ordered pre-read supplies the same authorized catalog, without another clip request.
    saved.libraryStatus = await readLibraryStatus(get, saved.project.projectId, saved.libraryFootage);
  },
  mount: mountLibraryStatus,
};
