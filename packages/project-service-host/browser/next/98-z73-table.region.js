import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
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
    const panel = mountTablePanel(ctx);
    ctx.slots.set("tablePanel", panel);
    ctx.defer(() => { ctx.slots.delete("tablePanel"); panel.dispose(); });
    ctx.onResize(panel.resize);
    return panel.ready;
  },
};
