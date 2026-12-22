import { isAuthoringRole, isAuthoringReadOnly } from "./authoring-role.js";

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

// Verified read-only members may read Comments but never Stash. Unknown
// receipts render the conservative Library chrome, without granting a tab.
export function row2Selected(role, requested) {
  if (isAuthoringReadOnly(role)) {
    return isAuthoringRole(role) && requested === "comments" ? "viewer-comments" : "role-viewer";
  }
  if (requested === "stash" || requested === "comments") return requested;
  return role === "producer" ? "role-producer" : "default";
}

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
