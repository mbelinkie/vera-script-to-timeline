import { mountRow2, row2StyleStates } from "./z11-row2.js";
import { row2Counts, row2Selected, tabAddress } from "./z11-row2-data.js";
import { readLibraryBadgeCounts } from "./z11-library-counts.js";
import { authorizedQuoteCatalog } from "./z42-catalog.js";
import { shouldMountLibrary } from "./z40-library.js";
import { decorateUndo } from "./z50-typing.js";
import { mountUndoMenu } from "./z50-undo-menu.js";
import { decorateSortRows, sortingAddress } from "./z56-sorting.js";

const selected = ctx => row2Selected(ctx.savedProject.headerContext?.role, ctx.params.get("z11-state"));

export default {
  id: "z11-row2",
  styleOrder: 30,
  styles: [
    "z11-row2-base.generated.css",
    "z11-row2.css",
  ],
  styleStates: ctx => row2StyleStates(selected(ctx)),
  async read(ctx, get) {
    const saved = ctx.savedProject;
    if (!saved || shouldMountLibrary(ctx)) return;
    // A hidden Library needs only the badge projection. Unknown remains null;
    // known zero is retained as a real count pair.
    saved.libraryBadgeCounts = null;
    saved.libraryBadgeCounts = await readLibraryBadgeCounts(get, saved.project.projectId,
      () => ctx.savedProject === saved);
  },
  prepare(ctx) {
    // Z10 composes both prepared anchors under the lifted product nav.
    ctx.anchor("row2", "div", "next-z11-row2");
  },
  mount(ctx) {
    const host = ctx.requireSlot("row2");
    const saved = ctx.savedProject;
    const view = ctx.document.defaultView;
    // The tab state is presentation only; the panels read the same address.
    // DF-50: a writable session's Undo is wired (title, enabled state, click).
    const edits = ctx.edits?.writable ? ctx.edits : null;
    const menu = edits ? mountUndoMenu(host, edits, ctx.compact) : null;
    // DF-56: Sort rows opens the Sorting list for an Editor or Producer.
    const sorts = ["producer", "editor"].includes(saved.headerContext?.role);
    const libraryVisible = shouldMountLibrary(ctx);
    const row = mountRow2(host, selected(ctx), row2Counts(saved, null,
      libraryVisible ? undefined : saved.libraryBadgeCounts), ctx.compact,
      tab => view.location.assign(tabAddress(view.location.href, tab)),
      root => { if (edits) { decorateUndo(root, edits); menu.decorate(); } if (sorts) decorateSortRows(root); });
    const controller = new AbortController();
    ctx.defer(() => { controller.abort(); menu?.stop(); row.stop(); });
    const sort = event => {
      if (event.target.closest?.("[data-otosort][data-z56-sort]")) view.location.assign(sortingAddress(view.location.href));
    };
    host.addEventListener("click", sort);
    ctx.defer(() => host.removeEventListener("click", sort));
    if (edits) {
      ctx.defer(edits.subscribe(() => row.decorate()));
      const undo = event => { if (event.target.closest?.("[data-undo]")) void edits.undo("button"); };
      host.addEventListener("click", undo);
      ctx.defer(() => host.removeEventListener("click", undo));
    }
    // Hidden Stash/Comments already awaited the count-only pre-read above.
    // Keep the existing full quote catalog path only while Library is visible.
    if (!libraryVisible) return;
    // The Library count needs the quote catalog too: the same authorized read
    // Z42 makes. Until it settles (or if it fails) the visible-path count is left out.
    let proof = "";
    try { proof = view.localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    const current = () => !controller.signal.aborted && ctx.savedProject === saved;
    return authorizedQuoteCatalog(saved, (path, options) => view.fetch(path, options), proof, controller.signal, current)
      .then(quotes => { if (current()) row.update(row2Counts(saved, quotes)); });
  },
};
