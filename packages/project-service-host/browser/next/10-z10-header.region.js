import { mountHeaderShell } from "./header-shell.js";
import { mountHeader } from "./z10-header.js";

export default {
  id: "z10-header",
  styleOrder: 20,
  styles: [
    "z10-header-shell.generated.css",
    "z10-header-default.generated.css",
    "z10-header-role-producer.generated.css",
    "z10-header-role-viewer.generated.css",
    "z10-header-sync-offline.generated.css",
    "z10-header-sync-hold.generated.css",
    "z10-header-presence-jonah.generated.css",
    "z10-header-long-title.generated.css",
    "z10-header-made-viewer.generated.css",
    "z10-header.css",
  ],
  prepare(ctx) {
    ctx.anchor("header", "div", "next-z10-header", true);
  },
  mount(ctx) {
    mountHeaderShell(ctx);
    const host = ctx.requireSlot("header");
    ctx.defer(() => host.replaceChildren());
    ctx.defer(mountHeader(host, ctx.savedProject, ctx.compact));
  },
};
