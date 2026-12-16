// Captured row-two templates. The live selection below follows the saved role and sidebar.
export const row2States = Object.freeze(["default", "role-producer", "role-viewer", "stash", "comments"]);
export function row2State(value) {
  return row2States.includes(value) ? value : "default";
}

// Only the real sidebar panels can be selected by address. Role templates are
// never URL-selectable, and the Viewer keeps the existing Library-only surface.
export function sidebarPanel(params) {
  const requested = params?.get("panel");
  return requested === "stash" || requested === "comments" ? requested : "library";
}

export function row2Selected(role, requested) {
  if (role === "viewer") return "role-viewer";
  if (role === "producer" || role === "editor") {
    if (requested === "stash" || requested === "comments") return requested;
    if (role === "producer") return "role-producer";
  }
  return "default";
}

// The locked stCount counts saved rows individually (including group members),
// notes, clip cards and clips attached to notes. The current product additionally
// counts saved Research items. Legacy documents have rows but no outline.
export function savedStashCount(document) {
  if (!document || document.schemaVersion !== "script-document/v2") return null;
  const rows = (document.stash ?? []).flatMap((bundle) => bundle.rows);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const outline = document.stashOutline ?? rows.map((row) => ({ rowId: row.id, kind: "row" }));
  if (rows.length !== byId.size || outline.length !== byId.size || new Set(outline.map((entry) => entry.rowId)).size !== byId.size ||
      outline.some((entry) => !byId.has(entry.rowId))) return null;
  return outline.length + outline.filter((entry) =>
    entry.kind === "note" && byId.get(entry.rowId)?.attachedFootage?.clip).length +
    (document.stashResearchItems ?? []).length;
}

// Which sidebar tab each state has open. Viewer chrome opens the Library.
export function row2Tab(state) {
  return state === "stash" || state === "comments" ? state : "library";
}

// The locked r36 Library count is quotes plus logged clips, from the same
// authorized catalogs the Library panel shows. Either one unread: unknown.
export function libraryCount(footage, quotes) {
  if (footage?.status !== "available" || quotes?.status !== "available" ||
      !Array.isArray(footage.cards) || !Array.isArray(quotes.cards)) return null;
  return { quotes: quotes.cards.length, clips: footage.cards.length };
}

// Hidden Library surfaces receive only this validated count projection. Keep
// the full-catalog path above as the sole source whenever the panel is visible.
export function libraryBadgeCount(counts) {
  if (!counts || typeof counts !== "object" || Array.isArray(counts) ||
      Object.keys(counts).length !== 2 || !Object.hasOwn(counts, "quotes") || !Object.hasOwn(counts, "clips") ||
      !Number.isSafeInteger(counts.quotes) || counts.quotes < 0 ||
      !Number.isSafeInteger(counts.clips) || counts.clips < 0 ||
      !Number.isSafeInteger(counts.quotes + counts.clips)) return null;
  return { quotes: counts.quotes, clips: counts.clips };
}

// The Comments panel's "Active" group, as r36 counts it; null when unread.
export function activeCommentCount(panelView) {
  const count = panelView?.groups?.find?.((group) => group.key === "active")?.count;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

// Counts the row shows. `null` is unknown, never guessed.
// Show contributions has no read route yet (#356), so its count stays unknown.
export function row2Counts(savedProject, quotes = null, hiddenLibraryCounts = undefined) {
  return {
    library: hiddenLibraryCounts === undefined ? libraryCount(savedProject?.libraryFootage, quotes) :
      libraryBadgeCount(hiddenLibraryCounts),
    stash: savedStashCount(savedProject?.head?.document),
    comments: activeCommentCount(savedProject?.commentPanelView),
    contributions: null,
  };
}

// The address that opens a sidebar tab: the same project, that tab's state.
export function tabAddress(href, tab) {
  const url = new URL(href);
  if (tab === "library") url.searchParams.delete("panel");
  else if (tab === "stash" || tab === "comments") url.searchParams.set("panel", tab);
  else throw new RangeError("Unknown sidebar tab: " + tab);
  return url.href;
}

// History is a floating panel, not a sidebar tab. An already selected
// History must not navigate again (including while a restore is pending).
export function historyAddress(href) {
  const url = new URL(href);
  if (url.searchParams.get("float") !== "history") url.searchParams.set("float", "history");
  return url.href;
}

const plural = (count, one, many = one + "s") => count + " " + (count === 1 ? one : many);

// Paths come from the settled r36 slot inventory, identical at both sizes.
// Viewer has fewer controls, so its History, Contributions and tab paths differ.
// Labels are r36's own wording (fpBtnAria, stashBtnAria, cmViewBtnAria, cxBtnAria).
export function row2Bindings(state, counts) {
  const viewer = state === "role-viewer";
  const tab = row2Tab(state);
  const history = viewer ? "0.1" : "0.3";
  const contributions = viewer ? "0.2" : "0.4";
  const tabs = viewer ? "0.4" : "0.6";
  const build = viewer ? "0.6" : "0.8";
  const { library, stash, comments, contributions: pending } = counts;
  const toggle = (name, rest) => (tab === name ? "Closes" : "Opens") + rest;
  const libraryTotal = library === null ? null : library.quotes + library.clips;
  const unknown = "—";
  const libraryAria = (library === null ? "Library, count unavailable. " : libraryTotal === 0 ? "Library, empty. " :
    "Library, " + library.quotes + " quotes and " + library.clips + " clips. ") + toggle("library", " the library panel.");
  const values = {
    "0:data-topline2": "1",
    "0.0:data-topundo": "1",
    [history + ":data-r32hist-btn"]: "1",
    [history + ":aria-controls"]: "r32-history",
    [history + ".0:text"]: "History",
    [contributions + ":data-cxbtn"]: "1",
    [contributions + ":aria-label"]: "Show contributions" + (pending === null ? ", count unavailable" :
      pending ? ", " + pending + " unreviewed changes by others" : "") + ". Shows the contributions bar.",
    [contributions + ".0.0:text"]: "Show contributions",
    [contributions + ".1:data-cxpend"]: "1",
    [contributions + ".1.0.0:text"]: pending === null ? unknown : String(pending),
    [tabs + ":data-r33side"]: "1",
    [tabs + ":aria-label"]: "Sidebar",
    [tabs + ".0:data-foot-btn"]: "1",
    [tabs + ".0:aria-controls"]: "cmt-sidebar",
    [tabs + ".0:aria-label"]: libraryAria,
    [tabs + ".0.0.0:text"]: "Library",
    [tabs + ".0.1:data-fpcount"]: "1",
    [tabs + ".0.1.0.0:text"]: libraryTotal === null ? "" : String(libraryTotal),
    [tabs + ".1:data-stash-btn"]: "1",
    [tabs + ".1:aria-controls"]: "cmt-sidebar",
    [tabs + ".1:aria-label"]: (stash === null ? "Stash, count unavailable. " : "Stash, " + plural(stash, "item") + ". ") +
      toggle("stash", " Stash in the sidebar."),
    [tabs + ".1.0.0:text"]: "Stash",
    [tabs + ".1.1.0.0:text"]: stash === null ? unknown : String(stash),
    [tabs + ".2:data-cmt-view-btn"]: "1",
    [tabs + ".2:aria-controls"]: "cmt-sidebar",
    [tabs + ".2:aria-label"]: (comments === null ? "Comments, count unavailable. " : "Comments, " + comments + " active. ") +
      toggle("comments", " the sidebar."),
    [tabs + ".2.0.0:text"]: "Comments",
    [tabs + ".2.1.0.0:text"]: comments === null ? unknown : String(comments),
    [build + ":data-r32build-btn"]: "1",
    [build + ":aria-controls"]: "r32-build",
    [build + ".0.0:text"]: viewer ? "Build results" : "Build",
  };
  if (!viewer) Object.assign(values, {
    "0.0.0:data-undo": "1",
    "0.0.0:title": "Nothing to undo in this session",
    "0.0.0:aria-label": "Nothing to undo in this session",
    "0.0.0.0:text": "↶ Undo",
    "0.0.1:data-undomenu": "1",
    "0.0.1:aria-haspopup": "menu",
    "0.0.1:aria-label": "Show recent actions",
    "0.0.1.0:text": "▾",
    "0.1:data-otosort": "1",
    "0.1.0:text": "Sort rows",
  });
  return values;
}

// Badges r36 leaves out: the Library count it cannot read (fpCountOn), and the
// pending badge at zero (cxPendOn). Other unknown counts keep their badge with
// a dash, so the row keeps r36's shape rather than suggesting "none".
export function row2OmittedBadges(counts) {
  return [
    ...(counts.library === null ? ["data-fpcount"] : []),
    ...(counts.contributions === 0 ? ["data-cxpend"] : []),
  ];
}
