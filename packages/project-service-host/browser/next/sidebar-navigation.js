// Shared page navigation state, independent of region rendering or projections.
// Row-two design preview only. Never use this state as an authorization role.
export const row2States = Object.freeze(["default", "role-producer", "role-viewer", "stash", "comments"]);
export function row2State(value) {
  return value === "viewer-comments" || row2States.includes(value) ? value : "default";
}

// Viewer chrome follows only the real role; the preview switch can't select it.
export function row2Selected(role, requested) {
  if (role === "viewer") return requested === "comments" ? "viewer-comments" : "role-viewer";
  return ["role-viewer", "viewer-comments"].includes(requested) ? "default" : row2State(requested);
}

// Which sidebar tab each state has open. Viewer chrome defaults to the Library.
export function row2Tab(state) {
  return state === "viewer-comments" ? "comments" : state === "stash" || state === "comments" ? state : "library";
}

// The address that opens a sidebar tab: the same project, that tab's state.
export function tabAddress(href, tab) {
  const url = new URL(href);
  if (tab === "library") url.searchParams.delete("z11-state");
  else url.searchParams.set("z11-state", tab);
  return url.href;
}
