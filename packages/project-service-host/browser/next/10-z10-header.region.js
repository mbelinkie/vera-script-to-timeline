import { mountHeaderShell } from "./header-shell.js";
import { headerStyleStates, mountHeader } from "./z10-header.js";

export default {
  id: "z10-header",
  styleOrder: 20,
  styles: [
    "z10-header-shell.generated.css",
    "z10-header-base.generated.css",
    "z10-header.css",
    "highlight-appearance-settings.css",
    // After the header's own sheets: the panel and tooltip sit inside row 1.
    "z10-report-base.generated.css",
    "z10-report-tip.generated.css",
  ],
  styleStates: ctx => headerStyleStates(ctx.savedProject),
  prepare(ctx) {
    ctx.anchor("header", "div", "next-z10-header", true);
  },
  mount(ctx) {
    mountHeaderShell(ctx);
    const host = ctx.requireSlot("header");
    ctx.defer(() => host.replaceChildren());
    ctx.defer(mountHeader(host, ctx.savedProject, ctx.compact, ctx.savedProject.appearanceSettings));
  },
};
