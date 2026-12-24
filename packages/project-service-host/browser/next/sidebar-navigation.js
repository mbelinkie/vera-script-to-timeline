import { isAuthoringRole, isAuthoringReadOnly } from "./authoring-role.js";

// Shared page navigation state, independent of region rendering or projections.
// Captured row-two templates. The live selection follows the saved role and sidebar.
// Never use this state as an authorization role.
export const row2States = Object.freeze(["default", "role-producer", "role-viewer", "stash", "comments"]);
export function row2State(value) {
  return value === "viewer-comments" || value === "recording" || value === "viewer-recording" || value === "closed" || row2States.includes(value) ? value : "default";
}

// The address selects a real panel or explicit closure. Role templates are
// never URL-selectable.
export function sidebarPanel(params) {
  const requested = params?.get("panel");
  if (["stash", "comments", "recording", "closed"].includes(requested)) return requested;
  // r36's srtStart: Sorting opens with Stash where the Library was. Sorting has no Library tab.
  return params?.get("z56-state") === "sorting" ? "stash" : "library";
}

// Verified read-only members may read Comments and Recording but never Stash. Unknown
// receipts render the conservative Library chrome, without granting a tab.
export function row2Selected(role, requested) {
  if (isAuthoringReadOnly(role)) {
    return isAuthoringRole(role) && (requested === "comments" || requested === "recording") ? "viewer-" + requested : "role-viewer";
  }
  if (["stash", "comments", "recording", "closed"].includes(requested)) return requested;
  return role === "producer" ? "role-producer" : "default";
}

// Row 2's controls, by the marker each keeps when a redraw replaces the row.
export const row2TabMarkers = Object.freeze({ library: "data-foot-btn", stash: "data-stash-btn", comments: "data-cmt-view-btn", recording: "data-rec-btn" });
export const row2Markers = Object.freeze(["data-otosort", "data-oback", "data-undo", "data-undomenu", "data-r32hist-btn",
  "data-cxbtn", ...Object.values(row2TabMarkers), "data-r32build-btn"]);

// Which sidebar tab each state has open. Viewer chrome defaults to the Library.
export function row2Tab(state) {
  if (state === "closed") return null;
  if (state === "viewer-comments" || state === "viewer-recording") return state.slice("viewer-".length);
  return state === "stash" || state === "comments" || state === "recording" ? state : "library";
}

// The address that opens a sidebar tab: the same project, that tab's state.
export function tabAddress(href, tab) {
  const url = new URL(href);
  if (tab === "library") url.searchParams.delete("panel");
  else if (tab === "stash" || tab === "comments" || tab === "recording") url.searchParams.set("panel", tab);
  else throw new RangeError("Unknown sidebar tab: " + tab);
  return url.href;
}

// Only Extras wires this close action. Keep its picker selection in the address
// so opening Stash again returns to the same view, not to Notes.
export function closeExtrasAddress(href) {
  const url = new URL(href);
  url.searchParams.set("panel", "closed");
  return url.href;
}

export function sidebarClosed(role, params) {
  return row2Selected(role, sidebarPanel(params)) === "closed";
}

export function shouldMountLibrary(ctx) {
  const selected = row2Tab(row2Selected(ctx.savedProject?.headerContext?.role, sidebarPanel(ctx.params)));
  return Boolean(ctx.savedProject) && selected === "library";
}

// Opening a tab or History from the keyboard loads a new address. The arriving
// page puts focus back where the design's single page would have left it, once,
// and only at the exact address that was opened.
// A keyboard or screen-reader press reports no pointer. A real pointer press keeps
// the plain page load, as the design draws no ring for it.
export const pressedWithoutPointer = (event) => !event?.pointerType;
const arrivalKey = (target) => "vera.next.arrival-focus." + target;
export function rememberArrival(view, target, destination) {
  try { view.sessionStorage.setItem(arrivalKey(target), destination); } catch { /* Navigation still works. */ }
}
export function takeArrival(view, target) {
  try {
    const destination = view.sessionStorage.getItem(arrivalKey(target));
    if (destination === null || destination === undefined) return false;
    view.sessionStorage.removeItem(arrivalKey(target));
    return destination === view.location.href;
  } catch { return false; }
}
