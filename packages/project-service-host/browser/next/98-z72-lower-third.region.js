import { selectedLowerThird } from "./z72-lower-third-model.js";
import { lowerThirdTemplate, mountLowerThird } from "./z72-lower-third.js";

// This existing public, same-origin schema module has no project data and no
// write path. Its absence is unknown metadata, never an installation verdict.
// Node discovery/pure tests do not load browser-only HTTP modules.
const pinned = typeof window === "undefined" ? undefined :
  await import("/ev24-lower-third-schema.js").then(module => module.default, () => undefined);

export default {
  id: "z72-lower-third",
  styleOrder: 172,
  styles: ["z72-fields-base.generated.css", "z72-template-missing.generated.css"],
  styleStates(ctx) {
    const fields = selectedLowerThird(ctx.savedProject, pinned);
    if (!fields) return [];
    const template = lowerThirdTemplate(fields);
    return template.styleFiles ? [template] : [];
  },
  mount(ctx) {
    const fields = selectedLowerThird(ctx.savedProject, pinned);
    const mounted = mountLowerThird(ctx.frame, ctx.requireSlot("sidePanel"), fields, ctx.viewport());
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
