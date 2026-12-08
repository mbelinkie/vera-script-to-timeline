import { mountRow2, row2StyleStates } from "./z11-row2.js";
import { row2Selected } from "./z11-row2-data.js";

const selected = ctx => row2Selected(ctx.savedProject.headerContext?.role, ctx.params.get("z11-state"));

export default {
  id: "z11-row2",
  styleOrder: 30,
  styles: [
    "z11-row2-base.generated.css",
    "z11-row2.css",
  ],
  styleStates: ctx => row2StyleStates(selected(ctx)),
  prepare(ctx) {
    // Z10 composes both prepared anchors under the lifted product nav.
    ctx.anchor("row2", "div", "next-z11-row2");
  },
  mount(ctx) {
    const host = ctx.requireSlot("row2");
    ctx.defer(() => host.replaceChildren());
    // The query selects inert draft chrome, never project permissions.
    ctx.defer(mountRow2(host, ctx.savedProject.head.document, selected(ctx), ctx.compact));
  },
};
