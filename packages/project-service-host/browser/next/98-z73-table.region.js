import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { pinnedTableSchema } from "./z73-pinned-schema.js";
import { mountTablePanel } from "./z73-table-panel.js";

export default {
  id: "z73-table",
  styleOrder: 173,
  shouldLoadStyles(ctx) {
    return !isAuthoringReadOnly(scriptPageRole(ctx.savedProject)) ||
      Boolean(ctx.savedProject?.head?.document?.activeDraft?.blocks.some(row => row.overlayEvents?.some(event => event.table)));
  },
  styles: ["z73-table.css"],
  mount(ctx) {
    // The open panel outlives the redraw that each of its own edits causes.
    let session;
    const kept = ctx.carry?.(() => session?.carry());
    session = mountTablePanel(ctx, pinnedTableSchema, kept);
  },
};
