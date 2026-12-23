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

/**
 * The small warning mark for a card that has no room for the sentence. Hover and
 * keyboard focus show it; Escape hides it. The tip lives inside the mark, so a
 * redraw that takes the card away takes its tip too.
 */
export function approximateTimesMark(document) {
  const element = tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag);
  const mark = element("span");
  mark.setAttribute("data-approximate-times", "");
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
    document.removeEventListener("scroll", hide, true);
  };
  const escape = event => {
    if (event.key !== "Escape") return;
    if (mark.isConnected) { event.preventDefault(); event.stopPropagation(); }
    hide();
  };
  const show = () => {
    if (tip) return;
    tip = element("span");
    tip.setAttribute("role", "tooltip");
    tip.setAttribute("data-approximate-times-tip", "");
    tip.append(document.createTextNode(APPROXIMATE_TIMES));
    mark.append(tip);
    // Fixed to the window, so neither the card nor a scrolling panel cuts it off.
    const at = mark.getBoundingClientRect(), size = tip.getBoundingClientRect(), view = document.defaultView;
    const below = at.bottom + 3, above = at.top - size.height - 3;
    tip.style.left = Math.max(8, Math.min(at.left, view.innerWidth - size.width - 8)) + "px";
    tip.style.top = (below + size.height > view.innerHeight - 8 ? above : below) + "px";
    document.addEventListener("keydown", escape, true);
    document.addEventListener("scroll", hide, true);
  };
  mark.addEventListener?.("pointerenter", show);
  mark.addEventListener?.("focus", show);
  mark.addEventListener?.("pointerleave", () => { if (document.activeElement !== mark) hide(); });
  mark.addEventListener?.("blur", hide);
  return mark;
}
