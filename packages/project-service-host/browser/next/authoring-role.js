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
