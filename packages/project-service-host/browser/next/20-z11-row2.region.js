import { canEditAuthoring, isAuthoringRole, isAuthoringReadOnly } from "./authoring-role.js";
import { mountRow2, row2StyleStates, syncPresenterTakesToolbar } from "./z11-row2.js";
import { row2Counts, row2Selected, sidebarPanel, tabAddress, historyAddress } from "./z11-row2-data.js";
import { recordingRead } from "./recording-read.js";
import { authorizedQuoteCatalog } from "./z42-catalog.js";
import { openAddress, prompterAddress, pressedWithoutPointer, rememberArrival, rememberOpener, row2Markers, row2TabMarkers, takeArrival } from "./sidebar-navigation.js";
import { shouldMountLibrary } from "./z40-library.js";
import { decorateUndo } from "./z50-typing.js";
import { mountUndoMenu } from "./z50-undo-menu.js";
import { decorateSortRows, sortingRequested, createSortNavigation, consumeSortFocus, requestSortExit } from "./z56-sorting.js";

import { canSort } from "./z56-sort-bar-model.js";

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
    const opensBuild = saved.openBuild && !sorting && canEditAuthoring(saved.headerContext?.role);
    const edits = !sorting && canEditAuthoring(saved.headerContext?.role) && (ctx.edits?.writable || saved.scriptLocked) ? ctx.edits : null;
    const menu = edits ? mountUndoMenu(host, edits, ctx.compact) : null;
    // DF-56: Sort rows opens the Sorting list for an Editor or Producer.
    // Capture focus before mountRow2 replaces the focused control, but never
    // steal focus after the user has moved elsewhere.
    let restoreMarker;
    const rememberFocus = () => {
      const focused = ctx.document.activeElement;
      restoreMarker = focused && host.contains(focused) ?
        row2Markers.find(marker => focused.hasAttribute(marker)) : undefined;
    };
    ctx.compact.addEventListener("change", rememberFocus);
    ctx.defer(() => ctx.compact.removeEventListener("change", rememberFocus));
    let first = true;
    const libraryVisible = shouldMountLibrary(ctx);
    // The quotes last read, so a script redraw keeps the Library count while it reads them again.
    let known = null;
    known = ctx.carry?.(() => known) ?? null;
    const row = mountRow2(host, selected(ctx), row2Counts(saved, known,
      libraryVisible ? undefined : (saved.libraryBadgeRead?.counts ?? null)), ctx.compact,
      (tab, event) => {
        const go = () => {
          const destination = tabAddress(view.location.href, tab);
          rememberOpener(null);
          if (pressedWithoutPointer(event)) rememberArrival(view, tab, destination);
          openAddress(saved, view, destination);
        };
        if (sorting) requestSortExit(view, saved, go); else go();
      },
      event => {
        const href = view.location.href;
        const destination = historyAddress(href);
        if (destination === href || ctx.edits?.state()?.restoreLocked) return;
        // Open it as a tab opens, with the same sorting exit guard.
        const go = () => {
          if (pressedWithoutPointer(event)) rememberArrival(view, "history", destination);
          openAddress(saved, view, destination);
        };
        if (sorting) requestSortExit(view, saved, go); else go();
      },
      root => {
        if (opensBuild) {
          const build = root.querySelector("[data-r32build-btn]");
          build.removeAttribute("data-z11-unwired");
          build.removeAttribute("aria-expanded");
          build.setAttribute("aria-haspopup", "dialog");
        }
        if (edits) { decorateUndo(root, edits); menu.decorate(); }
        if (isAuthoringRole(saved.headerContext?.role) && isAuthoringReadOnly(saved.headerContext.role)) {
          const stash = root.querySelector("[data-stash-btn]");
          stash?.removeAttribute("data-z11-unwired");
          if (selected(ctx) !== "viewer-stash") stash?.setAttribute("data-z11-tab", "stash");
        }
        if (isAuthoringRole(saved.headerContext?.role) && isAuthoringReadOnly(saved.headerContext.role) && saved.commentAccount?.active && ["role-viewer", "viewer-recording", "viewer-stash", "viewer-closed"].includes(selected(ctx))) {
          const button = root.querySelector("[data-cmt-view-btn]");
          button?.removeAttribute("data-z11-unwired");
          button?.setAttribute("data-z11-tab", "comments");
          button?.setAttribute("data-audit-tab-permitted", "true");
        }
        decorateSortRows(root, saved, sorting, ctx.compact.matches ? "1024x768" : "1280x800");
        // #2046: Undo and Sort rows keep their place in the row and say why they do nothing.
        if (saved.scriptLocked && !sorting) for (const marker of ["data-undo", "data-undomenu", "data-otosort"]) {
          if (marker === "data-undo" && edits?.state()?.commentUndo === true) continue;
          const button = root.querySelector("[" + marker + "]");
          button?.removeAttribute("data-z56-sort");
          button?.setAttribute("aria-disabled", "true");
          button?.setAttribute("title", "The script is locked");
        }
        syncPresenterTakesToolbar(ctx.frame);
        const marker = restoreMarker ?? (sorting ? "data-oback" : "data-otosort");
        const button = marker && root.children[0]?.querySelectorAll("[" + marker + "]")[0];
        if (restoreMarker) button?.focus({ preventScroll: true });
        else if (first && !consumeSortFocus(view, button)) {
          for (const [tab, tabMarker] of Object.entries(row2TabMarkers)) {
            if (takeArrival(view, tab)) root.querySelector("[" + tabMarker + "]")?.focus({ preventScroll: true });
          }
        }
        restoreMarker = undefined;
        first = false;
      }, () => { if (!ctx.edits?.state()?.restoreLocked) openAddress(saved, view, prompterAddress(view.location.href)); });
    const controller = new AbortController();
    if (opensBuild) host.addEventListener("click", event => {
      const button = event.target.closest?.("[data-r32build-btn]");
      if (button) saved.openBuild(button);
    }, { signal: controller.signal });
    const redrawn = !!ctx.scriptRemountToken;
    ctx.defer(() => { controller.abort(); menu?.stop(); row.stop(); });
    const sort = createSortNavigation(view, saved, sorting);
    host.addEventListener("click", sort);
    ctx.defer(() => { host.removeEventListener("click", sort); sort.dispose(); });
    if (edits) {
      ctx.defer(edits.subscribe(() => row.decorate()));
      const undo = event => { if (event.target.closest?.("[data-undo]") && (edits.writable || edits.state()?.commentUndo === true)) void edits.undo("button"); };
      host.addEventListener("click", undo);
      ctx.defer(() => host.removeEventListener("click", undo));
    }
    const recording = recordingRead(saved);
    ctx.defer(saved.catchUp?.subscribe(({ pendingCount }) => row.updateContributions(pendingCount)) ?? (() => {}));
    ctx.defer(recording?.subscribe(() => row.updateRecording(recording.count, recording.status?.lastPrompter)) ?? (() => {}));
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
    if (saved.libraryPending) return;
    // The Library count needs the quote catalog too: the same authorized read
    // Z42 makes. Until it settles (or if it fails) the visible-path count is left out.
    let proof = "";
    try { proof = view.localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    const current = () => !controller.signal.aborted && ctx.savedProject === saved;
    const counting = authorizedQuoteCatalog(saved, (path, options) => view.fetch(path, options), proof, controller.signal, current)
      .then(quotes => {
        if (!current()) return;
        known = quotes;
        if (redrawn) { row.updateLibrary(row2Counts(saved, quotes).library); return; }
        rememberFocus();
        row.update(row2Counts(saved, quotes));
      });
    // Only the first load waits for the count. A script redraw gives focus and the place on
    // the page back once every read it waits on has finished, so it must not wait on the
    // network, and by then the toolbar is in use: only the count itself may change.
    if (!redrawn) return counting;
    ctx.readyAfter?.(counting);
  },
};
