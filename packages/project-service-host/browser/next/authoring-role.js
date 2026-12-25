// The verified Authoring receipt has a closed role vocabulary. UI predicates
// are presentation only: server authorization and write-session checks remain
// authoritative. An absent or unrecognized role gets read-only chrome.
export function isAuthoringRole(role) {
  return role === "producer" || role === "editor" || role === "researcher" || role === "viewer";
}

export function canEditAuthoring(role) {
  return role === "producer" || role === "editor";
}

export function isAuthoringReadOnly(role) {
  return !canEditAuthoring(role);
}

/** The role the script's own page is drawn for. A locked script (#2046) reads as it does
 * for a Viewer; the header and the side panel keep the person's real role. */
export function scriptPageRole(receipt) {
  return receipt?.scriptLocked ? "viewer" : receipt?.headerContext?.role;
}
