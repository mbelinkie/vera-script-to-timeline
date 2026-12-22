// Shared page navigation state, independent of region rendering or projections.
// Captured row-two templates. The live selection follows the saved role and sidebar.
// Never use this state as an authorization role.
export const row2States = Object.freeze(["default", "role-producer", "role-viewer", "stash", "comments"]);
export function row2State(value) {
  return value === "viewer-comments" || row2States.includes(value) ? value : "default";
}

// Only the real sidebar panels can be selected by address. Role templates are
// never URL-selectable.
export function sidebarPanel(params) {
  const requested = params?.get("panel");
  return requested === "stash" || requested === "comments" ? requested : "library";
}

// Viewer chrome follows only the real role. A Viewer may open Comments (DF-58)
// but never the Stash.
export function row2Selected(role, requested) {
  if (role === "viewer") return requested === "comments" ? "viewer-comments" : "role-viewer";
  if (role === "producer" || role === "editor") {
    if (requested === "stash" || requested === "comments") return requested;
    if (role === "producer") return "role-producer";
  }
  return "default";
}

// Row 2's controls, by the marker each keeps when a redraw replaces the row.
export const row2TabMarkers = Object.freeze({ library: "data-foot-btn", stash: "data-stash-btn", comments: "data-cmt-view-btn" });
export const row2Markers = Object.freeze(["data-otosort", "data-oback", "data-undo", "data-undomenu", "data-r32hist-btn",
  "data-cxbtn", ...Object.values(row2TabMarkers), "data-r32build-btn"]);

// Which sidebar tab each state has open. Viewer chrome defaults to the Library.
export function row2Tab(state) {
  return state === "viewer-comments" ? "comments" : state === "stash" || state === "comments" ? state : "library";
}

// The address that opens a sidebar tab: the same project, that tab's state.
export function tabAddress(href, tab) {
  const url = new URL(href);
  if (tab === "library") url.searchParams.delete("panel");
  else if (tab === "stash" || tab === "comments") url.searchParams.set("panel", tab);
  else throw new RangeError("Unknown sidebar tab: " + tab);
  return url.href;
}

export function shouldMountLibrary(ctx) {
  const selected = row2Tab(row2Selected(ctx.savedProject?.headerContext?.role, sidebarPanel(ctx.params)));
  return Boolean(ctx.savedProject) && selected !== "stash" && selected !== "comments";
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
