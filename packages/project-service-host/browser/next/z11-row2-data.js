// Row-two design preview only. Never use this state as an authorization role.
export const row2States = Object.freeze(["default", "role-producer", "role-viewer", "stash", "comments"]);
export function row2State(value) {
  return row2States.includes(value) ? value : "default";
}

// Viewer chrome follows only the real role; the preview switch can't select it.
export function row2Selected(role, requested) {
  if (role === "viewer") return "role-viewer";
  return requested === "role-viewer" ? "default" : row2State(requested);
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

// Paths come from the settled r36 slot inventory, identical at both sizes.
// Viewer has fewer controls, so its History, Contributions and tab paths differ.
export function row2Bindings(state, document) {
  const viewer = state === "role-viewer";
  const history = viewer ? "0.1" : "0.3";
  const contributions = viewer ? "0.2" : "0.4";
  const tabs = viewer ? "0.4" : "0.6";
  const build = viewer ? "0.6" : "0.8";
  const count = savedStashCount(document);
  const unknown = "—";
  const values = {
    "0:data-topline2": "1",
    "0.0:data-topundo": "1",
    [history + ":data-r32hist-btn"]: "1",
    [history + ":aria-controls"]: "",
    [history + ".0:text"]: "History",
    [contributions + ":data-cxbtn"]: "1",
    [contributions + ":aria-label"]: "Show contributions, count unavailable (read-only draft)",
    [contributions + ".0.0:text"]: "Show contributions",
    [contributions + ".1:data-cxpend"]: "1",
    [contributions + ".1.0.0:text"]: unknown,
    [tabs + ":data-r33side"]: "1",
    [tabs + ":aria-label"]: "Sidebar",
    [tabs + ".0:data-foot-btn"]: "1",
    [tabs + ".0:aria-controls"]: "",
    [tabs + ".0:aria-label"]: "Library, count unavailable (read-only draft)",
    [tabs + ".0.0.0:text"]: "Library",
    [tabs + ".0.1:data-fpcount"]: "1",
    [tabs + ".0.1.0.0:text"]: unknown,
    [tabs + ".1:data-stash-btn"]: "1",
    [tabs + ".1:aria-controls"]: "",
    [tabs + ".1:aria-label"]: count === null ? "Stash, count unavailable (read-only draft)" :
      `Stash, ${count} ${count === 1 ? "item" : "items"} (read-only draft)`,
    [tabs + ".1.0.0:text"]: "Stash",
    [tabs + ".1.1.0.0:text"]: count === null ? unknown : String(count),
    [tabs + ".2:data-cmt-view-btn"]: "1",
    [tabs + ".2:aria-controls"]: "",
    [tabs + ".2:aria-label"]: "Comments, count unavailable (read-only draft)",
    [tabs + ".2.0.0:text"]: "Comments",
    [tabs + ".2.1.0.0:text"]: unknown,
    [build + ":data-r32build-btn"]: "1",
    [build + ":aria-controls"]: "",
    [build + ".0.0:text"]: viewer ? "Build results" : "Build",
  };
  if (!viewer) Object.assign(values, {
    "0.0.0:data-undo": "1",
    "0.0.0:title": "Undo unavailable (read-only draft)",
    "0.0.0:aria-label": "Undo unavailable (read-only draft)",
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
