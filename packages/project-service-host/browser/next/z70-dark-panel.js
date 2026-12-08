import { instantiate as floating } from "./z70-floating-shell.generated.js";
import { instantiate as side } from "./z70-side-shell.generated.js";
import { instantiate as header } from "./z70-side-header.generated.js";
import { firstSavedMusicPanel } from "./z70-dark-panel-model.js";

function inertClose(root) {
  const button = root.querySelector("button");
  button.setAttribute("aria-disabled", "true");
  button.setAttribute("tabindex", "-1");
  button.setAttribute("disabled", "");
}

export function createFloatingPanel(document, viewport, cue) {
  const heading = "z70-floating-title";
  const root = floating(document, viewport, {
    "0:data-f": "float",
    "0:aria-labelledby": heading,
    "0.0.0.0:id": heading,
    "0.0.0.0:data-f": "ftitle",
    "0.0.0.0.0.0:text": cue.title,
    "0.0.1:data-f": "fclose",
    "0.0.1:aria-label": "Close",
    "0.0.1.0:text": "✕",
  });
  root.setAttribute("data-z70-dark-panel", cue.id);
  inertClose(root);
  return root;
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

export function mountZ70(ctx) {
  let owned;
  const dispose = () => {
    owned?.remove();
    owned = undefined;
  };
  ctx.defer(dispose);
  const render = () => {
    dispose();
    const cue = firstSavedMusicPanel(ctx.savedProject?.head?.document);
    if (!cue) return;
    // Validate that the composed shell exists, without replacing or filling it.
    ctx.requireSlot("sidePanel");
    owned = createFloatingPanel(ctx.document, ctx.viewport(), cue);
    ctx.frame.append(owned);
  };
  render();
  ctx.onResize(render);
}
