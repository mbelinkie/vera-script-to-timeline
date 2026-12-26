import { debt, identifyUnavailable } from "./unavailable-control.js";
import { createFloatingShell, inertClose } from "./z70-floating-shell.js";
import { selectedLowerThird } from "./z72-lower-third-model.js";
import { pinnedLowerThirdSchema } from "./z72-pinned-schema.js";
import { createLowerThirdPanel, lowerThirdTemplate, resizeLowerThirdPanel } from "./z72-lower-third.js";
import { instantiate as side } from "./z70-side-shell.generated.js";
import { instantiate as header } from "./z70-side-header.generated.js";
import { firstSavedMusicPanel, savedMusicPanels } from "./z70-dark-panel-model.js";

export function createFloatingPanel(document, viewport, cue) {
  const root = createFloatingShell(document, viewport, "Trim and timing · ♪ " + cue.title);
  root.setAttribute("data-z70-dark-panel", cue.id);
  root.setAttribute("data-z70-shell-tone", "audio-trim");
  // S17's second heading line names the source and its length. The saved cue
  // has no file name or measured file length, so say only what was saved.
  const source = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
  source.setAttribute("data-f", "tsrcid");
  source.append(document.createTextNode("Audio file · " + (cue.selection ? "saved selection " + cue.selection : "length not saved")));
  root.children[0].children[0].append(source);
  // S17's trim transport is a separate, non-scrolling footer, not part of
  // the Z71 body. The saved-cue preview has no playback service: expose its
  // chrome without inventing a playhead or enabling any transport action.
  root.append(createTrimFooter(document));
  return root;
}

function createTrimFooter(document) {
  const element = (tag, attrs = {}, label) => {
    const node = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (label !== undefined) node.append(document.createTextNode(label));
    return node;
  };
  const footer = element("div", { "data-f": "tfoot" });
  const group = element("div", { "data-f": "transport", role: "group", "aria-label": "Playback" });
  const row = (kind) => element("div", { "data-z70-transport-row": kind });
  const button = (f, label, aria, key) => {
    const control = element("button", { type: "button", "data-f": f, "aria-label": aria,
      "aria-pressed": "false", disabled: "", tabindex: "-1",
      title: "Not available yet" });
    identifyUnavailable(control, {
      "step-back": debt("audio.trim.step-back"),
      "play": debt("audio.trim.play"),
      "step-fwd": debt("audio.trim.step-fwd"),
      "prange": debt("audio.trim.prange"),
      "loop": debt("audio.trim.loop"),
      "set-in": debt("audio.trim.set-in"),
      "set-out": debt("audio.trim.set-out")
    }[f]);
    control.append(element("span", {}, label));
    if (key) {
      const cap = element("span", { "aria-hidden": "true", "data-z70-key": "" });
      cap.append(element("span", {}, key));
      control.append(cap);
    }
    return control;
  };
  const main = row("main");
  main.append(button("step-back", "◂ 1 f", "Back one frame (←)"),
    button("play", "▶ Play", "Play from the playhead (Space)"),
    button("step-fwd", "1 f ▸", "Forward one frame (→)"),
    element("span", { "data-f": "phlabel", "aria-label": "Playhead unavailable" }));
  main.children[3].append(element("span", {}, "—"));
  const secondary = row("secondary");
  secondary.append(button("prange", "Play range", "Play what will play, Source In to Out (P)"),
    button("loop", "Loop", "Loop the range (L)"),
    button("set-in", "Set In", "Set Source In at the playhead (I)", "I"),
    button("set-out", "Set Out", "Set Source Out at the playhead (O)", "O"));
  group.append(main, secondary);
  footer.append(group);
  return footer;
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
  const editable = ctx.edits?.writable && !ctx.isolated;
  const selected = editable ? ctx.edits.audioCueId : null;
  // The ordinary audio cue face is a real button; the diagnostic query preview
  // remains read-only. The selection survives script region redraws.
  if (editable) {
    const faces = ctx.frame.querySelectorAll("[data-bed-face]");
    const open = event => {
      const face = event.target.closest?.("[data-bed-face]");
      if (!face || !ctx.frame.contains(face)) return;
      event.preventDefault();
      void ctx.edits.openAudio(face.getAttribute("data-bed-face"));
    };
    for (const face of faces) {
      face.removeAttribute("data-z23-unwired");
      face.setAttribute("aria-expanded", String(face.getAttribute("data-bed-face") === selected));
    }
    ctx.frame.addEventListener("click", open);
    ctx.defer(() => ctx.frame.removeEventListener("click", open));
  }
  const request = selected ? "music" : requestedFloat(ctx.params);
  if (!request) return;
  const cue = request === "music" ? (selected
    ? savedMusicPanels(ctx.savedProject?.head?.document).find(item => item.id === selected)
    : firstSavedMusicPanel(ctx.savedProject?.head?.document)) : null;
  const fields = request === "lower-third" ? selectedLowerThird(ctx.savedProject, pinned) : null;
  // Revision mismatch is an inline Z72 alert, never a floating dialog.
  if (!cue && (!fields || fields.schemaStatus === "revision-mismatch")) return;
  ctx.requireSlot("sidePanel");
  if (ctx.frame.querySelector('[data-f="float"]')) throw Error("Duplicate floating panel");

  let owned;
  const dispose = () => {
    if (owned && cue) ctx.disposeZ71Music?.(owned);
    owned?.remove();
    owned = undefined;
  };
  ctx.defer(dispose);
  const renderMusic = () => {
    dispose();
    owned = createFloatingPanel(ctx.document, ctx.viewport(), cue); owned = ctx.composeZ71Music?.(owned, cue) ?? owned;
    if (selected) {
      owned.setAttribute("data-z70-audio-editable", "");
      const close = owned.querySelector('[data-f="fclose"]');
      close.disabled = false;
      for (const attr of ["disabled", "aria-disabled", "tabindex"]) close.removeAttribute(attr);
      close.addEventListener("click", () => void ctx.edits.closeAudio());
    }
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
