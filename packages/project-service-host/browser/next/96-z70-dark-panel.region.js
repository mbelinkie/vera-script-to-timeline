import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { mountZ70, requestedFloat } from "./z70-dark-panel.js";
import { firstSavedMusicPanel } from "./z70-dark-panel-model.js";
import { selectedLowerThird } from "./z72-lower-third-model.js";
import { pinnedLowerThirdSchema } from "./z72-pinned-schema.js";

export default {
  id: "z70-dark-panel",
  styleOrder: 170,
  shouldLoadStyles(ctx) {
    if (ctx.edits?.audioCueId) return true;
    const requested = requestedFloat(ctx.params);
    if (requested === "music") {
      return Boolean(firstSavedMusicPanel(ctx.savedProject?.head?.document));
    }
    if (!requested && canEditAuthoring(scriptPageRole(ctx.savedProject))) return true;
    if (requested !== "lower-third") return false;
    const fields = selectedLowerThird(ctx.savedProject, pinnedLowerThirdSchema);
    return Boolean(fields && fields.schemaStatus !== "revision-mismatch");
  },
  styles: [
    "z70-floating-shell.generated.css",
    "z70-side-shell.generated.css",
    "z70-side-header.generated.css",
    "z70-dark-panel.css",
  ],
  mount: mountZ70,
};
