import { scriptPageRole } from "./authoring-role.js";
import { z32Rows } from "./z32-card-model.js";
import { z32Template } from "./z32-card-renderer.js";
import { mountZ32Cards } from "./z32-card-mounts.js";

const roleOf = ctx => scriptPageRole(ctx.savedProject);
export default {
  id: "z32-cards",
  styleOrder: 72,
  styles: [
    "z32-still-base.generated.css",
    "z32-still-standalone.generated.css",
    "z32-capture.generated.css",
    "z32-placeholder.generated.css",
    "z32-need-to-find.generated.css",
    "z32-undefined.generated.css",
    // After the card sheets: inside a card, its equal-specificity node rules must win.
    "z32-reselect.generated.css",
    "z32-cards.css",
  ],
  styleStates(ctx) {
    const templates = z32Rows(ctx.savedProject.head.document)
      .flatMap(row => row.cards.map(card => z32Template(card, roleOf(ctx))));
    return [...new Set(templates)].filter(template => template?.styleFiles);
  },
  mount(ctx) {
    const mounted = mountZ32Cards(ctx.requireSlot("z20Root"), ctx.savedProject.head.document,
      ctx.viewport(), roleOf(ctx), !!ctx.edits?.writable, ctx.edits, ctx.frame, ctx.savedProject.pictures);
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
