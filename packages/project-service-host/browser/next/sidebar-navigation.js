import { isAuthoringRole, isAuthoringReadOnly } from "./authoring-role.js";

// Shared page navigation state, independent of region rendering or projections.
// Captured row-two templates. The live selection follows the saved role and sidebar.
// Never use this state as an authorization role.
export const row2States = Object.freeze(["default", "role-producer", "role-viewer", "stash", "comments"]);
export function row2State(value) {
  return value === "viewer-closed" || value === "viewer-comments" || value === "recording" || value === "viewer-recording" || value === "closed" || row2States.includes(value) ? value : "default";
}

/** What an address asks for. VERA's own address names the project in its path (Research #287); /next/ keeps the query. */
export function addressParams(href) {
  const { pathname, searchParams } = new URL(href);
  const addressed = /^\/p\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/authoring$/u.exec(pathname)?.[1];
  if (addressed) searchParams.set("project", addressed);
  else if (pathname === "/" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(searchParams.get("project") ?? "")) {
    searchParams.set("project", searchParams.get("project").toLowerCase());
  }
  return searchParams;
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
    if (isAuthoringRole(role) && requested === "closed") return "viewer-closed";
    return isAuthoringRole(role) && (requested === "comments" || requested === "recording") ? "viewer-" + requested : "role-viewer";
  }
  if (["stash", "comments", "recording", "closed"].includes(requested)) return requested;
  return role === "producer" ? "role-producer" : "default";
}

// Row 2's controls, by the marker each keeps when a redraw replaces the row.
export const row2TabMarkers = Object.freeze({ library: "data-foot-btn", stash: "data-stash-btn", comments: "data-cmt-view-btn", recording: "data-rec-btn" });
export const row2Markers = Object.freeze(["data-otosort", "data-oback", "data-undo", "data-undomenu", "data-r32hist-btn",
  "data-cxbtn", ...Object.values(row2TabMarkers), "data-prompter-btn", "data-r32build-btn"]);

/** The Prompter page of the same project (#2010). The panel stays in the address, for the way back. */
export const showsPrompter = params => params?.get("float") === "prompter";
export function prompterAddress(href) {
  const url = new URL(href);
  url.searchParams.set("float", "prompter");
  return url.href;
}

// Keep each shortcut with its own tab history entry, including through reload.
export function openRecordingPrompter(saved, view, selection) {
  const { filters } = selection;
  view.history.replaceState({ ...view.history.state, recordingFilters: filters }, "");
  openAddress(saved, view, prompterAddress(view.location.href), { recordingPrompter: selection });
}

// Which sidebar tab each state has open. Viewer chrome defaults to the Library.
export function row2Tab(state) {
  if (state === "closed" || state === "viewer-closed") return null;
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

// An explicit jump to a Stash item must not reopen From the script.
export function stashItemAddress(href) {
  const url = new URL(tabAddress(href, "stash"));
  url.searchParams.delete("stash-view");
  return url.href;
}

// Keep the Stash picker selection in the address when closing any sidebar.
export function closeExtrasAddress(href) {
  const url = new URL(href);
  url.searchParams.set("panel", "closed");
  return url.href;
}

// A control in the script can open a panel too: a card's comment marker, or + Visual's footage picker.
// Closing that panel goes back to it. A toolbar tab forgets it, because then the tab is what opened it.
let opener = null;
export function rememberOpener(tab, ...selectors) { opener = tab ? { tab, selectors } : null; }

export function closeSidebar(ctx, tab) {
  const view = ctx.document.defaultView;
  if (!view) return;
  const from = opener?.tab === tab ? opener.selectors : null;
  opener = null;
  const destination = closeExtrasAddress(view.location.href);
  // The toolbar's own button takes focus if the script's control is gone by then.
  rememberArrival(view, tab, destination);
  const shown = openAddress(ctx.savedProject, view, destination);
  if (from) void Promise.resolve(shown).then(ok => {
    const active = view.document.activeElement;
    // Never take focus from where the person has gone since.
    if (!ok || active && active !== view.document.body && !active.closest?.("#next-z11-row2")) return;
    for (const selector of from) {
      const control = view.document.querySelector(selector);
      control?.focus({ preventScroll: true });
      if (control && view.document.activeElement === control) return;
    }
  });
}

export function sidebarClosed(role, params) {
  return row2Tab(row2Selected(role, sidebarPanel(params))) === null;
}

export function shouldMountLibrary(ctx) {
  const selected = row2Tab(row2Selected(ctx.savedProject?.headerContext?.role, sidebarPanel(ctx.params)));
  return Boolean(ctx.savedProject) && selected === "library";
}

/** Show another view of this project: in place (#1982) when the page can, else by loading it. */
export function openAddress(saved, view, destination, state) {
  if (saved?.openView) return saved.openView(destination, { state });
  rememberViewState(view, destination, state);
  view.location.assign(destination);
  return undefined;
}

// The full-navigation fallback transfers state once to the exact arriving view.
const viewStateKey = "vera.next.view-state";
export function rememberViewState(view, destination, state) {
  if (!state) return;
  try { view.sessionStorage.setItem(viewStateKey, JSON.stringify({ destination, state })); } catch { /* Navigation still works. */ }
}
export function takeViewState(view) {
  try {
    const raw = view.sessionStorage.getItem(viewStateKey);
    if (!raw) return;
    view.sessionStorage.removeItem(viewStateKey);
    const { destination, state } = JSON.parse(raw);
    if (destination === view.location.href) return state;
  } catch { /* Missing or inaccessible tab state. */ }
}

// Opening a tab or History from the keyboard changes the address. The arriving
// view puts focus back where the design's single page would have left it, once,
// and only at the exact address that was opened.
// A keyboard or screen-reader press reports no pointer. A real pointer press asks for
// no focus of its own, as the design draws no ring for it.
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
