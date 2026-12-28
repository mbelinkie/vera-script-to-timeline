// RS#292 owns the dialog and authenticated import transport. Until that
// shared mount exists the Library shows its explicit unavailable message.
import { createImportPlacement } from "./library-import-placement.js";
import { captureGapTarget, capturePickerTarget } from "./z53-card-drag-model.js";
import { currentVisualPicker } from "./z51-library-picker.js";
import { audioPlacementTarget } from "./z71-audio-placement.js";

export function openLibraryImport(ctx, port, { opener, query, current }) {
  const capability = ctx.savedProject?.libraryImport;
  let closed = false, cleanup;
  const captured = new Map(), captures = new Map();
  const placement = capability && createImportPlacement({
    edits: ctx.edits, current, ...capability,
    destinationCurrent(kind, destination) {
      const basis = captured.get(kind);
      return !!basis && JSON.stringify(destination) === basis.key &&
        (!basis.picker || currentVisualPicker(ctx.edits) === basis.picker);
    },
  });
  const live = () => !closed && current();
  const close = () => {
    if (closed) return;
    closed = true;
    placement?.cancel();
    if (typeof cleanup === "function") cleanup();
    if (current() && opener.isConnected) opener.focus?.({ preventScroll: true });
  };
  try {
    cleanup = port.open({
      opener, query, current: live, onClose: close,
      ...(placement ? {
        target: capability.scope(),
        async capturePlacement(kind, raw) {
          if (!live() || !ctx.edits?.writable) return null;
          captured.delete(kind);
          const generation = {};
          captures.set(kind, generation);
          let picker, destination;
          if ((kind === "clip" || kind === "still") && raw) {
            // The Place window's choice: { gap } for a row of its own, or { rowId, selection? }.
            const model = ctx.edits.state()?.document;
            if (raw.gap) destination = kind === "clip" ? captureGapTarget(model, raw.gap) : null;
            else {
              const range = raw.selection ? await ctx.edits.captureSelection(raw.selection) : null;
              if (!raw.selection || range) destination = capturePickerTarget(ctx.edits.state()?.document, raw.rowId, range);
            }
          } else if (kind === "clip" || kind === "still") {
            picker = currentVisualPicker(ctx.edits);
            if (picker?.media === kind) destination = structuredClone(picker.destination);
          } else if (kind === "quote") destination = await ctx.edits.captureQuoteTarget(raw);
          else if (kind === "audio") {
            const target = audioPlacementTarget(ctx.edits.state()?.document, raw);
            if (target) destination = await ctx.edits.captureSelection(target);
          }
          if (!live() || !destination || captures.get(kind) !== generation) return null;
          captured.set(kind, { key: JSON.stringify(destination), picker });
          return destination;
        },
        confirmPlacement: (...args) => placement.confirm(...args),
        refresh: () => live() ? capability.refreshView(live) : undefined,
      } : {}),
    });
    if (closed && typeof cleanup === "function") cleanup();
    return close;
  } catch {
    close();
    return undefined;
  }
}
