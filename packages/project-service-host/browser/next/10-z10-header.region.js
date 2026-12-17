import { createViewSettings } from "./z64-view-settings.js";
import { mountScriptPresence } from "./z10-presence.js";
import { mountHeaderShell } from "./header-shell.js";
import { headerStyleStates, mountHeader, releaseHeader } from "./z10-header.js";

export default {
  id: "z10-header",
  persistOnScriptRemount: true,
  styleOrder: 20,
  styles: [
    "z10-header-shell.generated.css",
    "z10-header-base.generated.css",
    "z10-header-authoring-not-available.generated.css",
    "z10-presence.generated.css",
    "z10-header.css",
    "z10-sync-retry.generated.css",
    "highlight-appearance-settings.css",
    "countdown-settings.css",
    "image-background-settings.css",
    // After the header's own sheets: the panel and tooltip sit inside row 1.
    "z10-report-base.generated.css",
    "z10-report-tip.generated.css",
    "z10-account.generated.css",
    // Row 1's own tooltips: the gear's and "Not available yet" (z10-row1-tips.js).
    "z10-gear-tip.generated.css",
    "z10-na-tip.generated.css",
    "z64-view-settings.generated.css",
    "z64-overlays.css",
  ],
  styleStates: ctx => headerStyleStates(ctx.savedProject),
  prepare(ctx) {
    ctx.anchor("header", "div", "next-z10-header", true);
  },
  mount(ctx) {
    mountHeaderShell(ctx);
    const host = ctx.requireSlot("header");
    ctx.defer(() => host.replaceChildren());
    ctx.defer(mountHeader(host, ctx.savedProject, ctx.compact, ctx.savedProject.appearanceSettings, reportOpen =>
      createViewSettings({ document: ctx.document, params: ctx.params, reportOpen }), ctx.edits));
    ctx.defer(mountScriptPresence(host, ctx.savedProject, ctx.compact));
  },
  // Report a problem outlives remounts; a real teardown ends it.
  release(ctx) { releaseHeader(ctx.requireSlot("header")); },
};
