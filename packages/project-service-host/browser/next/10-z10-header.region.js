import { createViewSettings } from "./z64-view-settings.js";
import { mountScriptPresence } from "./z10-presence.js";
import { mountHeaderShell } from "./header-shell.js";
import { loadStateStyles } from "./region-runtime.js";
import { waitForPresenceRetry } from "./read-project.js";
import { headerState, headerTemplate, headerStyleStates, mountHeader, refreshHeader, releaseHeader } from "./z10-header.js";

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
    "project-settings.css",
    "countdown-settings.css",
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
    ctx.defer(mountHeader(host, ctx.savedProject, ctx.compact, ctx.savedProject.projectSettings, reportOpen =>
      createViewSettings({ document: ctx.document, params: ctx.params, preferences: ctx.viewPreferences, reportOpen, recordingWarnings: ctx.savedProject.recordingWarnings }), ctx.edits, () => ctx.savedProject));
    const receipt = ctx.savedProject;
    const document = ctx.document;
    ctx.defer(mountScriptPresence(host, receipt, ctx.compact, async (fresh, current, signal) => {
      const changed = receipt.headerContext.role !== fresh.role;
      if (changed) {
        const template = headerTemplate(headerState({ role: fresh.role }));
        // A failed delta is not an access refusal. Retry within this epoch;
        // the style loader serializes and deduplicates installations.
        for (let delay = 250; current(); delay = Math.min(delay * 2, 4000)) {
          try { await loadStateStyles(document, template); break; }
          catch { await waitForPresenceRetry(signal, delay); }
        }
      }
      if (!current()) return;
      const leaving = receipt.refreshPresenceAccess(fresh);
      if (changed) refreshHeader(host);
      await leaving;
    }, ctx.edits?.openPresence));
  },
  // Report a problem outlives remounts; a real teardown ends it.
  release(ctx) { releaseHeader(ctx.requireSlot("header")); },
};
