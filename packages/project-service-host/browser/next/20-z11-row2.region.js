import { mountRow2 } from "./z11-row2.js";

export default {
  id: "z11-row2",
  styleOrder: 30,
  styles: [
    "z11-row2-default.generated.css",
    "z11-row2-role-producer.generated.css",
    "z11-row2-role-viewer.generated.css",
    "z11-row2-stash.generated.css",
    "z11-row2-comments.generated.css",
    "z11-row2.css",
  ],
  prepare(ctx) {
    // Z10 composes both prepared anchors under the lifted product nav.
    ctx.anchor("row2", "div", "next-z11-row2");
  },
  mount(ctx) {
    const host = ctx.requireSlot("row2");
    ctx.defer(() => host.replaceChildren());
    // The query selects inert draft chrome, never project permissions.
    ctx.defer(mountRow2(host, ctx.savedProject.head.document, ctx.params.get("z11-state"), ctx.compact));
  },
};
