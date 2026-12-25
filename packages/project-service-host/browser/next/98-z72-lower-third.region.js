import { mountLowerThirdController } from "./z72-lower-third-controller.js";
import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { selectedLowerThird } from "./z72-lower-third-model.js";
import { lowerThirdTemplate, mountLowerThirdAlert } from "./z72-lower-third.js";

import { pinnedLowerThirdSchema } from "./z72-pinned-schema.js";
import { requestedFloat } from "./z70-dark-panel.js";

export default {
  id: "z72-lower-third",
  styleOrder: 172,
  shouldLoadStyles(ctx) {
    if (!requestedFloat(ctx.params) && canEditAuthoring(scriptPageRole(ctx.savedProject))) return true;
    const fields = selectedLowerThird(ctx.savedProject, pinnedLowerThirdSchema);
    return Boolean(fields && (fields.schemaStatus === "revision-mismatch" ||
      requestedFloat(ctx.params) === "lower-third"));
  },
  styles: ["z72-fields-base.generated.css", "z72-template-missing.generated.css", "z72-lower-third.css"],
  styleStates(ctx) {
    const fields = selectedLowerThird(ctx.savedProject, pinnedLowerThirdSchema);
    if (!fields) return [];
    const template = lowerThirdTemplate(fields);
    return template.styleFiles ? [template] : [];
  },
  mount(ctx) {
    // The open panel outlives the redraw that each of its own edits causes.
    let session;
    const kept = ctx.carry?.(() => session?.carry());
    if (ctx.edits?.writable && canEditAuthoring(scriptPageRole(ctx.savedProject)) && !requestedFloat(ctx.params)) {
      session = mountLowerThirdController(ctx, pinnedLowerThirdSchema, kept);
      return;
    }
    kept?.close(false);
    const fields = selectedLowerThird(ctx.savedProject, pinnedLowerThirdSchema);
    const mounted = mountLowerThirdAlert(ctx.frame, ctx.requireSlot("sidePanel"), fields, ctx.viewport());
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
