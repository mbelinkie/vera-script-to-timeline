import { canEditAuthoring, isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { narrationTemplate } from "./narration-region.js";
import { mountNarration } from "./narration-mounts.js";

export default {
  id: "z21-narration",
  styleOrder: 40,
  styles: [
    "z21-prose-base.generated.css",
    "z21-prose.css",
  ],
  styleStates: ctx => [narrationTemplate(ctx.params, ctx.viewPreferences?.fixture ?? true)],
  mount(ctx) {
    const mounted = mountNarration(ctx.requireSlot("z20Root"), ctx.savedProject.head.document,
      ctx.viewport(), narrationTemplate(ctx.params, ctx.viewPreferences?.fixture ?? true), { viewer: isAuthoringReadOnly(scriptPageRole(ctx.savedProject)), editable: canEditAuthoring(scriptPageRole(ctx.savedProject)) && !!ctx.edits?.writable });
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
