// Personal to a verified account and project, never stored with the script.
// Unknown identities cannot turn off the warning.
export function createRecordingWarnings(view, actorId, projectId) {
  const personal = typeof actorId === "string" && !!actorId && typeof projectId === "string" && !!projectId;
  const key = personal ? "vera.recordingWarnings:" + JSON.stringify([actorId, projectId]) : null;
  let enabled = true, disposed = false;
  const listeners = new Set();
  try { if (key) enabled = view.localStorage.getItem(key) !== "off"; } catch { /* Private browsing. */ }
  function update(next) {
    if (enabled === next) return;
    enabled = next;
    for (const listener of [...listeners]) listener();
  }
  function storage(event) {
    if (!disposed && key && (event.key === key || event.key === null)) update(event.key === null || event.newValue !== "off");
  }
  if (key) view.addEventListener("storage", storage);
  return {
    personal,
    get enabled() { return enabled; },
    set(value) {
      if (!personal || disposed) return;
      const next = value !== false;
      try { if (next) view.localStorage.removeItem(key); else view.localStorage.setItem(key, "off"); } catch { /* Page-local fallback. */ }
      update(next);
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() { disposed = true; enabled = true; listeners.clear(); if (key) view.removeEventListener("storage", storage); },
  };
}
