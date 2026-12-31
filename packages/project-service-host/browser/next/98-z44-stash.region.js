import { putPendingRowBack } from "./z56-pending-stash.js";
import { rehomeStashNoteEditor } from "./z57-stash-placement.js";
import { mountStashAdd } from "./z44-stash-add.js";
import { syncStashSize } from "./view-preferences.js";
import * as header from "./z40-library-header.generated.js";
import { renderSidePanelHeader } from "./z40-library-controls.js";
import { closeSidebar, openAddress } from "./sidebar-navigation.js";
import { requestSortExit, sortingRequested } from "./z56-sorting.js";
import { viewAddress } from "./z68-extras.js";
import { sidebarPanel } from "./z11-row2-data.js";
import { projectZ44, stashPictureRequest, visibleZ44Entries } from "./z44-stash-model.js";
import { revealCommentTarget } from "./comment-navigation.js";
import { paintZ44Picture, renderZ44Shell, z44Template } from "./z44-stash.js";

// Stash's From the script view is DF-68's region (98-z68-extras.region.js).
const selected = ctx => ctx.params.get("stash-view") === "script" ? null :
  z44Template(ctx.savedProject, sidebarPanel(ctx.params));
const mounted = new WeakSet();
const foldsByOwner = new WeakMap();

export default {
  id: "z44-stash",
  styleOrder: 144,
  shouldLoadStyles: ctx => Boolean(selected(ctx)),
  styles: ["z44-stash-base.generated.css", "z44-stash.css"],
  // Main now mounts the shared Z40 header in Stash, without mounting Library.
  sharedStyles: ["z40-library-header.generated.css", "z40-library.css"],
  styleStates(ctx) {
    const template = selected(ctx);
    return template ? [template] : [];
  },
  mount(ctx) {
    const template = selected(ctx);
    if (!template) return;
    const firstMount = !mounted.has(ctx);
    mounted.add(ctx);
    const saved = ctx.savedProject;
    const trial = saved.sortTrial;
    const pictures = new Map();
    const owner = ctx.edits ?? ctx;
    const key = saved.head.document.projectId + ":" + saved.head.document.id;
    let foldState = foldsByOwner.get(owner);
    if (foldState?.key !== key) {
      foldState = { key, folded: new Set(), foldedSections: new Set(), foldedNotes: new Set(), hideCompleted: false };
      foldsByOwner.set(owner, foldState);
    }
    const toggle = (set, marker, id) => {
      if (set.has(id)) set.delete(id);
      else set.add(id);
      render();
      [...root.querySelectorAll("[" + marker + "]")]
        .find(node => node.getAttribute(marker) === id)?.focus();
    };
    const folding = { folded: foldState.folded, foldedSections: foldState.foldedSections, foldedNotes: foldState.foldedNotes,
      toggleNote: id => toggle(foldState.foldedNotes, "data-z44-note-fold", id),
      toggle: id => toggle(foldState.folded, "data-z44-group-fold", id),
      toggleSection: id => toggle(foldState.foldedSections, "data-z44-section-fold", id) };
    let title, root, viewport, renderedHidden, disposed = false, completing = false;
    const preferences = ctx.viewPreferences;
    const hidden = () => preferences?.get().hideCompleted ?? foldState.hideCompleted;
    const setHideCompleted = value => {
      if (disposed) return;
      if (preferences) preferences.set("hideCompleted", value);
      else { foldState.hideCompleted = value; render(); }
    };
    async function complete(entry, completed, basis) {
      if (disposed || completing || trial || !ctx.edits?.writable ||
          ["viewer", "researcher"].includes(saved.headerContext?.role)) return;
      completing = true;
      const focus = { selector: "[data-done=" + JSON.stringify(entry.rowId) + "]", fallbackSelector: "[data-hidedone]" };
      try {
        await ctx.edits.stashCommand(() => ({ kind: "set_stash_completion", rowId: entry.rowId, completed }),
          (completed ? "Complete" : "Reopen") + " Stash " + entry.kind, focus, basis);
      } finally { completing = false; }
    }
    // Find the target in the projection because folded sections and groups can
    // hide it from the DOM. Open its folds before focusing the item.
    saved.revealCommentStash = rowId => {
      if (disposed) return false;
      const section = projectZ44(saved.head.document).sections
        .find(({ entries }) => entries.some(entry => entry.rowId === rowId));
      const entry = section?.entries.find(entry => entry.rowId === rowId);
      const openedSection = section && foldState.foldedSections.delete(section.id);
      const openedGroup = entry?.groupId && foldState.folded.delete(entry.groupId);
      let openedNote = false;
      if (entry) {
        const byId = new Map(section.entries.map(item => [item.rowId, item]));
        for (let parentId = entry.parentRowId; parentId !== null; parentId = byId.get(parentId).parentRowId) {
          if (foldState.foldedNotes.delete(parentId)) openedNote = true;
        }
      }
      if (entry && hidden() && !visibleZ44Entries(section.entries, null, true).includes(entry)) setHideCompleted(false);
      else if (openedSection || openedGroup || openedNote) render();
      return revealCommentTarget(root, "data-sitem", rowId);
    };
    const unsubscribe = preferences?.subscribe(values => {
      if (!root) return;
      if (renderedHidden !== values.hideCompleted) render();
      else syncStashSize(root, values);
    });
    ctx.defer(() => {
      delete saved.revealCommentStash;
      disposed = true;
      unsubscribe?.();
      title?.remove();
      root?.remove();
    });
    const render = () => {
      if (disposed) return;
      viewport = ctx.viewport();
      const basis = saved.head.document;
      renderedHidden = hidden();
      const checklist = { hideCompleted: renderedHidden, setHideCompleted,
        complete: !trial && ctx.edits?.writable && ctx.edits.stashCommand
          ? (entry, checked) => complete(entry, checked, basis) : null };
      const next = renderZ44Shell(ctx.document, viewport, saved, template, Boolean(!trial && ctx.edits?.writable), pictures, preferences, folding, trial?.read(), id => putPendingRowBack(ctx.document, saved, id), checklist);
      if (trial || projectZ44(saved.head.document)?.scriptResearch?.length || ["viewer", "researcher"].includes(saved.headerContext?.role)) {
        const picker = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", "button");
        picker.setAttribute("type", "button");
        picker.setAttribute("data-z44-readonly-extras", "");
        picker.append(ctx.document.createTextNode("From the script"));
        picker.addEventListener("click", () => openAddress(saved, ctx.document.defaultView,
          viewAddress(ctx.document.defaultView.location.href, "script")));
        next.querySelectorAll("[data-stashctl]")[0].append(picker);
      }
      const sliderFocused = Boolean(root) && root.querySelectorAll("[data-strel]")[0] === ctx.document.activeElement;
      const filterFocused = Boolean(root) && root.querySelectorAll("[data-hidedone]")[0] === ctx.document.activeElement;
      const focusedNote = root && [...root.querySelectorAll("[data-z44-note-fold]")]
        .find(node => node === ctx.document.activeElement)?.getAttribute("data-z44-note-fold");
      const scrollTop = root?.scrollTop;
      const nextTitle = renderSidePanelHeader(ctx.document, viewport, header, "Stash");
      nextTitle.querySelectorAll("button")[0].addEventListener("click", () => {
        const go = () => closeSidebar(ctx, "stash");
        if (sortingRequested(ctx.params)) requestSortExit(ctx.document.defaultView, saved, go);
        else go();
      });
      ctx.requireSlot("sidePanel").append(nextTitle, next);
      rehomeStashNoteEditor(ctx.edits, next);
      title?.remove();
      root?.remove();
      title = nextTitle;
      root = next;
      if (scrollTop !== undefined) root.scrollTop = scrollTop;
      if (filterFocused) root.querySelectorAll("[data-hidedone]")[0].focus({ preventScroll: true });
      if (sliderFocused) root.querySelectorAll("[data-strel]")[0].focus({ preventScroll: true });
      if (focusedNote != null) [...root.querySelectorAll("[data-z44-note-fold]")]
        .find(node => node.getAttribute("data-z44-note-fold") === focusedNote)?.focus({ preventScroll: true });
    };
    render();
    ctx.onResize(render);
    if (trial) ctx.defer(trial.subscribe(render));
    if (!trial && ctx.edits?.writable && ctx.edits.stashCommand) ctx.defer(mountStashAdd({ host: ctx.frame, edits: ctx.edits, onResize: ctx.onResize }));
    if (!saved.pictures?.loadClipPicture) return;
    const reads = new Map();
    for (const section of projectZ44(saved.head.document).sections) {
      for (const entry of section.entries) {
        const row = entry.kind === "clip" ? entry.row : entry.attachment?.row;
        const path = stashPictureRequest(row, saved.project?.projectId);
        if (!path) continue;
        if (!reads.has(path)) reads.set(path, []);
        reads.get(path).push(row.id);
      }
    }
    const settled = Promise.allSettled([...reads].map(async ([path, rowIds]) => {
      const picture = await saved.pictures.loadClipPicture(path);
      if (disposed || !picture) return;
      for (const rowId of rowIds) {
        pictures.set(rowId, picture);
        paintZ44Picture(ctx.document, viewport, root, rowId, picture);
      }
    }));
    // Initial readiness includes pictures, but script redraws must not hold the
    // editing queue or focus restoration while a new pin's picture is pending.
    if (firstMount) return settled;
    ctx.readyAfter?.(settled);
  },
};
