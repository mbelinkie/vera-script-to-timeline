import { selectedLowerThird } from "./z72-lower-third-model.js";
import { lowerThirdTemplate, mountLowerThirdAlert } from "./z72-lower-third.js";

import { pinnedLowerThirdSchema } from "./z72-pinned-schema.js";

export default {
  id: "z72-lower-third",
  styleOrder: 172,
  styles: ["z72-fields-base.generated.css", "z72-template-missing.generated.css"],
  styleStates(ctx) {
    const fields = selectedLowerThird(ctx.savedProject, pinnedLowerThirdSchema);
    if (!fields) return [];
    const template = lowerThirdTemplate(fields);
    return template.styleFiles ? [template] : [];
  },
  mount(ctx) {
    const fields = selectedLowerThird(ctx.savedProject, pinnedLowerThirdSchema);
    const mounted = mountLowerThirdAlert(ctx.frame, ctx.requireSlot("sidePanel"), fields, ctx.viewport());
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
