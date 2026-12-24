// Page-owned authorized count task, independent of region rendering.
import { activeResearchProjects, savedLibraryUses, validId } from "./saved-research-uses.js";
import { shouldMountLibrary } from "./sidebar-navigation.js";

export const LIBRARY_BADGE_COUNTS_TIMEOUT_MS = 60_000;

/** Parse only the two public badge totals; malformed or extended bodies stay unknown. */
export function parseLibraryBadgeCounts(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "clips" || keys[1] !== "quotes") return null;
  const { quotes, clips } = value;
  if (!Number.isSafeInteger(quotes) || quotes < 0 || !Number.isSafeInteger(clips) || clips < 0 ||
      !Number.isSafeInteger(quotes + clips)) return null;
  return { quotes, clips };
}

/** Use read-project's already-authorized GET closure; never fetch either catalog in the browser. */
export async function readLibraryBadgeCounts(get, timelineProjectId, current = () => true) {
  if (typeof get !== "function" || !validId(timelineProjectId) || !current()) return null;
  try {
    const response = await get(`/authoring/research/${timelineProjectId.toLowerCase()}/library-counts`,
      { timeoutMs: LIBRARY_BADGE_COUNTS_TIMEOUT_MS });
    if (!response?.ok || !current()) {
      // An unread body holds the connection open until the 60 s limit.
      await response?.body?.cancel();
      return null;
    }
    const counts = parseLibraryBadgeCounts(await response.json());
    return current() ? counts : null;
  } catch {
    return null;
  }
}

// Count authorization is server-owned. This signature only invalidates a
// previously requested projection when the saved Script's selection changes.
export function libraryCountScope(document) {
  const ids = values => [...new Set(values.map(value =>
    validId(value) ? value.toLowerCase() : "invalid"))].sort();
  return JSON.stringify([
    ids(savedLibraryUses(document).filter(use => use.surface === "script").map(use => use.projectId)),
    ids(activeResearchProjects(document)),
  ]);
}

// One task belongs to an authorized hidden-Library page load, not to a region
// mount or a writer revision. Consumers read counts on mount and unsubscribe
// on disposal. Cancellation settles readiness immediately; the bounded GET
// may finish later, but can never publish again.
export function startLibraryBadgeRead(get, projectId, document) {
  const scope = libraryCountScope(document);
  let live = true, pending = true, counts = null;
  let resolveSettled, rejectSettled;
  const settled = new Promise((resolve, reject) => {
    resolveSettled = resolve;
    rejectSettled = reject;
  });
  // A render failure may precede the page's readiness await. Keep that error
  // observable through settled without an unhandled rejection in the interim.
  void settled.catch(() => {});
  const listeners = new Set();
  function publish(next) {
    const wasPending = pending;
    const changed = counts !== next;
    counts = next;
    pending = false;
    try {
      if (wasPending || changed) {
        for (const notify of [...listeners]) {
          if (listeners.has(notify)) notify();
        }
      }
      if (wasPending) resolveSettled();
    } catch (error) {
      if (wasPending) rejectSettled(error);
      else throw error;
    }
  }
  function cancel() {
    if (!live) return;
    live = false;
    try { publish(null); }
    finally { listeners.clear(); }
  }
  const handle = {
    get counts() { return counts; },
    get pending() { return pending; },
    settled,
    subscribe(notify) {
      if (live) listeners.add(notify);
      return () => listeners.delete(notify);
    },
    cancel,
    checkDocument(next) {
      if (!live) return;
      let nextScope;
      try { nextScope = libraryCountScope(next); }
      catch { cancel(); return; }
      if (nextScope !== scope) cancel();
    },
  };
  void readLibraryBadgeCounts(get, projectId, () => live).then(result => {
    if (live) publish(result);
  });
  return handle;
}

// The role-aware panel selector is shared with the catalog region.
export function startHiddenLibraryBadgeRead(project, params, get) {
  if (!project || shouldMountLibrary({ savedProject: project, params }) || !get) return undefined;
  return startLibraryBadgeRead(get, project.project.projectId, project.head.document);
}

// Full-data readiness belongs to the load, not to the lifetime of any one
// mounted script receipt. A redraw can begin while counts are outstanding.
export async function settleLibraryLoad(load, mounted, current, publish) {
  await Promise.all([mounted, load.badge?.settled]);
  while (current() === load && load.redraw) await load.redraw;
  if (current() === load) publish();
}
