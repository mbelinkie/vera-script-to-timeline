import { createFloatingShell, inertClose } from "./z70-floating-shell.js";
import { selectedLowerThird } from "./z72-lower-third-model.js";
import { pinnedLowerThirdSchema } from "./z72-pinned-schema.js";
import { createLowerThirdPanel, lowerThirdTemplate, resizeLowerThirdPanel } from "./z72-lower-third.js";
import { instantiate as side } from "./z70-side-shell.generated.js";
import { instantiate as header } from "./z70-side-header.generated.js";
import { firstSavedMusicPanel } from "./z70-dark-panel-model.js";

export function createFloatingPanel(document, viewport, cue) {
  const root = createFloatingShell(document, viewport, cue.title);
  root.setAttribute("data-z70-dark-panel", cue.id);
  root.setAttribute("data-z70-shell-tone", "audio-trim");
  return root;
}

// The only floating-layer selector. Unknown or absent requests mount nothing.
export function requestedFloat(params) {
  const value = params.get("float");
  return value === "music" || value === "lower-third" || value === "history" ? value : null;
}

// A reusable S17 side shell, not a second Library column. The existing Z12
// sidePanel slot belongs to the composed shell and must remain untouched here.
export function createSidePanel(document, viewport, title) {
  const heading = "z70-side-title";
  const root = side(document, viewport, {
    "0:data-f": "panel",
    "0:aria-labelledby": heading,
  });
  root.append(header(document, viewport, {
    "0.0:id": heading,
    "0.0:data-f": "ptitle",
    "0.0.0.0:text": title,
    "0.1:data-f": "pclose",
    "0.1:aria-label": "Close panel",
    "0.1.0:text": "✕",
  }));
  inertClose(root);
  return root;
}

export function mountZ70(ctx, pinned = pinnedLowerThirdSchema) {
  const request = requestedFloat(ctx.params);
  if (!request) return;
  const cue = request === "music" ? firstSavedMusicPanel(ctx.savedProject?.head?.document) : null;
  const fields = request === "lower-third" ? selectedLowerThird(ctx.savedProject, pinned) : null;
  // Revision mismatch is an inline Z72 alert, never a floating dialog.
  if (!cue && (!fields || fields.schemaStatus === "revision-mismatch")) return;
  ctx.requireSlot("sidePanel");
  if (ctx.frame.querySelector('[data-f="float"]')) throw Error("Duplicate floating panel");

  let owned;
  const dispose = () => {
    owned?.remove();
    owned = undefined;
  };
  ctx.defer(dispose);
  const renderMusic = () => {
    dispose();
    owned = createFloatingPanel(ctx.document, ctx.viewport(), cue); owned = ctx.composeZ71Music?.(owned, cue) ?? owned;
    ctx.frame.append(owned);
  };
  if (cue) {
    renderMusic();
    ctx.onResize(renderMusic);
  } else {
    const template = lowerThirdTemplate(fields);
    owned = createLowerThirdPanel(ctx.document, fields, ctx.viewport(), template);
    ctx.frame.append(owned);
    ctx.onResize(() => {
      if (owned) resizeLowerThirdPanel(owned, ctx.viewport(), template);
    });
  }
}
