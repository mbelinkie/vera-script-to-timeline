import { cssZoom } from "./css-zoom.js";

// #1984: a Research clip logged before its words were timed uses its captions'
// edges. The clip is usable, but In and Out can't be set from its transcript.
export const APPROXIMATE_TIMES = "Approximate times. Set In and Out by ear.";

// `selection` is a catalog clip's selection or a placed clip's loggedSelection. A range
// that differs from the transcript's was set by hand; a player-marked clip has no
// transcript times. Neither is approximate.
export function hasApproximateTimes(selection) {
  if (!selection || !["cue", "estimated"].includes(selection.timingPrecision)) return false;
  if (selection.selectionType !== undefined && selection.selectionType !== "transcript_range") return false;
  const { transcriptStartMs, transcriptEndMs, exportStartMs, exportEndMs } = selection;
  return [transcriptStartMs, transcriptEndMs].every(Number.isSafeInteger) &&
    transcriptStartMs === exportStartMs && transcriptEndMs === exportEndMs;
}

/** A saved row whose own footage, or footage added to it, is approximate. */
export const rowHasApproximateTimes = row => row?.type === "visual_only" &&
  [row, ...(row.additionalVisuals ?? [])].some(visual => hasApproximateTimes(visual.researchClip?.loggedSelection));

/**
 * The small warning mark for a card that has no room for the sentence. Hover and
 * keyboard focus show it; Escape hides it. The tip lives inside the mark, so a
 * redraw that takes the card away takes its tip too.
 */
export function approximateTimesMark(document) {
  const element = tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag);
  const mark = element("span");
  mark.setAttribute("data-approximate-times", "");
  mark.setAttribute("class", "approximate-times"); // A dragged card's picture keeps classes, not this data attribute.
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", APPROXIMATE_TIMES);
  mark.setAttribute("tabindex", "0");
  mark.setAttribute("title", ""); // Not the browser's tooltip for whatever the mark sits in.
  mark.append(document.createTextNode("⚠\uFE0E")); // The text glyph, never a color emoji.
  let tip = null;
  const hide = () => {
    tip?.remove();
    tip = null;
    document.removeEventListener("keydown", escape, true);
    document.removeEventListener("scroll", place, true);
  };
  const escape = event => {
    if (event.key !== "Escape") return;
    if (mark.isConnected) { event.preventDefault(); event.stopPropagation(); }
    hide();
  };
  // The top layer keeps the tip fixed to the window even inside a composited row.
  // Focus can scroll the mark into view after it opens, so the tip follows it.
  function place() {
    if (!tip || !mark.isConnected) { hide(); return; }
    const at = mark.getBoundingClientRect(), size = tip.getBoundingClientRect(), view = document.defaultView;
    // Text size zooms the script and the sidebar, and with them the lengths set here (#2228).
    const zoom = cssZoom(tip, size) || 1;
    const below = at.bottom + 3, above = at.top - size.height - 3;
    tip.style.left = Math.max(8, Math.min(at.left, view.innerWidth - size.width - 8)) / zoom + "px";
    tip.style.top = (below + size.height > view.innerHeight - 8 ? above : below) / zoom + "px";
    // Scrolled away under the panel's edge, the mark takes its tip with it until it is back.
    const seen = document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
    tip.style.visibility = seen && mark.contains(seen) ? "visible" : "hidden";
  }
  const show = () => {
    if (tip || !mark.isConnected) return;
    tip = element("span");
    tip.setAttribute("role", "tooltip");
    tip.setAttribute("data-approximate-times-tip", "");
    tip.setAttribute("popover", "manual");
    tip.append(document.createTextNode(APPROXIMATE_TIMES));
    mark.append(tip);
    tip.showPopover();
    place();
    document.addEventListener("keydown", escape, true);
    document.addEventListener("scroll", place, true);
  };
  mark.addEventListener?.("pointerenter", show);
  mark.addEventListener?.("focus", show);
  mark.addEventListener?.("pointerleave", () => { if (document.activeElement !== mark) hide(); });
  mark.addEventListener?.("blur", hide);
  mark.addEventListener?.("pointerdown", hide); // A press may start dragging the card.
  return mark;
}
