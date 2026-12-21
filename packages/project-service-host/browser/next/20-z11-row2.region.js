import { mountRow2, row2StyleStates } from "./z11-row2.js";
import { row2Counts, row2Selected, sidebarPanel, tabAddress, historyAddress } from "./z11-row2-data.js";
import { authorizedQuoteCatalog } from "./z42-catalog.js";
import { pressedWithoutPointer, rememberArrival, takeArrival } from "./sidebar-navigation.js";
import { shouldMountLibrary } from "./z40-library.js";
import { decorateUndo } from "./z50-typing.js";
import { mountUndoMenu } from "./z50-undo-menu.js";
import { decorateSortRows, sortingRequested, createSortNavigation, consumeSortFocus, requestSortExit } from "./z56-sorting.js";

import { canSort } from "./z56-sort-bar-model.js";

const tabMarkers = { library: "data-foot-btn", stash: "data-stash-btn", comments: "data-cmt-view-btn" };
// Every control that a redraw of the row replaces while it may hold focus.
const focusMarkers = ["data-otosort", "data-oback", "data-undo", "data-undomenu", "data-r32hist-btn",
  "data-cxbtn", ...Object.values(tabMarkers), "data-r32build-btn"];

const selected = ctx => row2Selected(ctx.savedProject.headerContext?.role, sidebarPanel(ctx.params));

export default {
  id: "z11-row2",
  styleOrder: 30,
  styles: [
    "z11-row2-base.generated.css",
    "z11-row2.css",
  ],
  styleStates: ctx => row2StyleStates(selected(ctx)),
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
    const sorting = canSort(saved) && sortingRequested(ctx.params);
    const edits = !sorting && ctx.edits?.writable ? ctx.edits : null;
    const menu = edits ? mountUndoMenu(host, edits, ctx.compact) : null;
    // DF-56: Sort rows opens the Sorting list for an Editor or Producer.
    // Capture focus before mountRow2 replaces the focused control, but never
    // steal focus after the user has moved elsewhere.
    let restoreMarker;
    const rememberFocus = () => {
      const focused = ctx.document.activeElement;
      restoreMarker = focused && host.contains(focused) ?
        focusMarkers.find(marker => focused.hasAttribute(marker)) : undefined;
    };
    ctx.compact.addEventListener("change", rememberFocus);
    ctx.defer(() => ctx.compact.removeEventListener("change", rememberFocus));
    let first = true;
    const libraryVisible = shouldMountLibrary(ctx);
    const row = mountRow2(host, selected(ctx), row2Counts(saved, null,
      libraryVisible ? undefined : (saved.libraryBadgeRead?.counts ?? null)), ctx.compact,
      (tab, event) => {
        const go = () => {
          const destination = tabAddress(view.location.href, tab);
          if (pressedWithoutPointer(event)) rememberArrival(view, tab, destination);
          view.location.assign(destination);
        };
        if (sorting) requestSortExit(view, saved, go); else go();
      },
      event => {
        const href = view.location.href;
        const destination = historyAddress(href);
        if (destination === href || ctx.edits?.state()?.restoreLocked) return;
        // Use the normal address navigation (including beforeunload for
        // unacknowledged edits) and the same sorting exit guard as tabs.
        const go = () => {
          if (pressedWithoutPointer(event)) rememberArrival(view, "history", destination);
          view.location.assign(destination);
        };
        if (sorting) requestSortExit(view, saved, go); else go();
      },
      root => {
        if (edits) { decorateUndo(root, edits); menu.decorate(); }
        if (saved.headerContext?.role === "viewer" && saved.commentAccount?.active && selected(ctx) === "role-viewer") {
          const button = root.querySelector("[data-cmt-view-btn]");
          button?.removeAttribute("data-z11-unwired");
          button?.setAttribute("data-z11-tab", "comments");
        }
        decorateSortRows(root, saved, sorting, ctx.compact.matches ? "1024x768" : "1280x800");
        const marker = restoreMarker ?? (sorting ? "data-oback" : "data-otosort");
        const button = marker && root.children[0]?.querySelectorAll("[" + marker + "]")[0];
        if (restoreMarker) button?.focus({ preventScroll: true });
        else if (first && !consumeSortFocus(view, button)) {
          for (const [tab, tabMarker] of Object.entries(tabMarkers)) {
            if (takeArrival(view, tab)) root.querySelector("[" + tabMarker + "]")?.focus({ preventScroll: true });
          }
        }
        restoreMarker = undefined;
        first = false;
      });
    const controller = new AbortController();
    ctx.defer(() => { controller.abort(); menu?.stop(); row.stop(); });
    const sort = createSortNavigation(view, saved, sorting);
    host.addEventListener("click", sort);
    ctx.defer(() => { host.removeEventListener("click", sort); sort.dispose(); });
    if (edits) {
      ctx.defer(edits.subscribe(() => row.decorate()));
      const undo = event => { if (event.target.closest?.("[data-undo]")) void edits.undo("button"); };
      host.addEventListener("click", undo);
      ctx.defer(() => host.removeEventListener("click", undo));
    }
    // Hidden Stash/Comments subscribe to the page-owned count, without returning
    // its promise to the runtime (which also awaits mounts on script redraw).
    // Keep the existing full quote catalog path only while Library is visible.
    if (!libraryVisible) {
      const counts = () => row2Counts(saved, null, saved.libraryBadgeRead?.counts ?? null);
      ctx.defer(saved.libraryBadgeRead?.subscribe(() => row.updateLibrary(counts().library)) ?? (() => {}));
      let active = counts().comments;
      const changed = () => {
        const next = counts();
        if (next.comments === active) return;
        active = next.comments;
        rememberFocus();
        row.update(next);
      };
      ctx.frame.addEventListener("vera-comments-changed", changed);
      ctx.defer(() => ctx.frame.removeEventListener("vera-comments-changed", changed));
      return;
    }
    // The Library count needs the quote catalog too: the same authorized read
    // Z42 makes. Until it settles (or if it fails) the visible-path count is left out.
    let proof = "";
    try { proof = view.localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    const current = () => !controller.signal.aborted && ctx.savedProject === saved;
    return authorizedQuoteCatalog(saved, (path, options) => view.fetch(path, options), proof, controller.signal, current)
      .then(quotes => { if (current()) { rememberFocus(); row.update(row2Counts(saved, quotes)); } });
  },
};
