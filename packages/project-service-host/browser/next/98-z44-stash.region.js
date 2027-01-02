import { researchClipPicture } from "./clip-pictures.js";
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
import { projectZ44, stashPictureRequest, visibleZ44Entries, missingStashOriginal } from "./z44-stash-model.js";
import { revealCommentTarget } from "./comment-navigation.js";
import { paintZ44Picture, renderZ44Shell, z44Template } from "./z44-stash.js";
import { localFileStore } from "./z46-local-files-store.js";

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
    const files = localFileStore(saved);
    let recoveryMessage = null, recovering = false;
    const canRecover = () => !disposed && !trial && ctx.edits?.writable &&
      !["viewer", "researcher"].includes(saved.headerContext?.role);
    const findEntry = id => projectZ44(saved.head.document)?.sections.flatMap(section => section.entries).find(entry => entry.rowId === id);
    const fresh = (entry, file, basis) => canRecover() && saved.head.document === basis &&
      missingStashOriginal(findEntry(entry.rowId), files?.read().files)?.fileId === file.fileId;
    const focusRecovery = (id, marker = "data-stfind") => {
      const node = [...root.querySelectorAll("[" + marker + "]")].find(node => node.getAttribute(marker) === id) ??
        [...root.querySelectorAll("[data-more]")].find(node => node.getAttribute("data-more") === id);
      node?.focus({ preventScroll: true });
    };
    const showRecovery = (entry, text, marker) => {
      if (disposed) return;
      recoveryMessage = { rowId: entry.rowId, text };
      render();
      focusRecovery(entry.rowId, marker);
    };
    async function findOriginal(entry, file, control, basis) {
      if (recovering || !fresh(entry, file, basis) || files.read().phase !== "idle") return;
      recovering = true;
      control.setAttribute("aria-expanded", "true");
      const group = control.closest("[data-strec]");
      for (const button of group.querySelectorAll("button")) button.disabled = true;
      const status = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", "span");
      status.setAttribute("role", "status");
      status.textContent = "Choose the original in the window that opened on this Mac.";
      group.append(status);
      try {
        await files.find(file.fileId);
        showRecovery(entry, files.read().message, "data-stfind");
      } finally { recovering = false; }
    }
    function replaceOriginal(entry, file, control, basis) {
      if (recovering || !fresh(entry, file, basis)) return;
      const group = control.closest("[data-strec]");
      if (group.querySelector("[data-strecpanel]")) return;
      const make = (tag, text) => {
        const node = ctx.document.createElementNS("http://www.w3.org/1999/xhtml", tag);
        if (text) node.textContent = text;
        return node;
      };
      const panel = make("div"), status = make("span", "Choose a different logged Research clip. Its logged range will replace the old source range.");
      panel.setAttribute("data-strecpanel", entry.rowId);
      status.setAttribute("role", "status");
      const choices = make("div"), cancel = make("button", "Cancel"), confirm = make("button", "Replace clip");
      cancel.type = confirm.type = "button";
      confirm.disabled = true;
      let selected = null, generation = 0, closed = false;
      const alive = () => !closed && !disposed && panel.isConnected && fresh(entry, file, basis);
      const close = () => {
        if (recovering) return;
        closed = true; generation++;
        panel.remove(); control.setAttribute("aria-expanded", "false"); control.focus();
      };
      cancel.addEventListener("click", close);
      panel.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); close(); } });
      const choiceButton = (name, run) => {
        const button = make("button", name); button.type = "button"; button.addEventListener("click", run); return button;
      };
      async function load(project) {
        const started = ++generation;
        selected = null; confirm.disabled = true;
        choices.replaceChildren(); status.textContent = "Loading logged clips…";
        try {
          const cards = await ctx.edits.stashCatalog(project.id);
          if (!alive() || started !== generation) return;
          status.textContent = cards.length ? "Choose a clip, then confirm Replace clip." : "No logged clips are available in this project.";
          for (const card of cards) {
            const button = choiceButton(card.title + " · " + card.transcript, () => {
              if (!alive() || recovering) return;
              selected = card; confirm.disabled = false;
              for (const item of choices.querySelectorAll("button")) item.setAttribute("aria-pressed", String(item === button));
            });
            button.setAttribute("aria-pressed", "false"); choices.append(button);
          }
        } catch { if (alive() && started === generation) status.textContent = "Research footage is unavailable."; }
      }
      confirm.addEventListener("click", async () => {
        if (!selected || !alive() || recovering) return;
        const card = selected;
        recovering = true; confirm.disabled = cancel.disabled = true;
        for (const button of choices.querySelectorAll("button")) button.disabled = true;
        try {
          const focus = { selector: "[data-more=" + JSON.stringify(entry.rowId) + "]" };
          const result = await ctx.edits.stashCommand(() => ({ researchProjectId: card.projectId, clipId: card.clipId,
            clipVersion: card.clipVersion, placement: { kind: "stash_replacement", rowId: entry.rowId,
              expectedRowVersion: entry.row.version, missingFileId: file.fileId } }), "Replace missing Stash clip", focus, basis, true);
          if (result?.ok) { closed = true; panel.remove(); }
          else if (!disposed) status.textContent = result?.message || "The clip was not replaced. Nothing changed.";
        } catch { if (!disposed) status.textContent = "The clip was not replaced. Nothing changed."; }
        finally {
          recovering = false;
          if (alive()) { confirm.disabled = !selected; cancel.disabled = false;
            for (const button of choices.querySelectorAll("button")) button.disabled = false; }
        }
      });
      panel.append(status, choices, cancel, confirm);
      group.append(panel); control.setAttribute("aria-expanded", "true"); cancel.focus();
      void ctx.edits.stashCatalog().then(projects => {
        if (!alive()) return;
        status.textContent = projects.length ? "Choose a Research project." : "No authorized Research projects are available.";
        for (const project of projects) choices.append(choiceButton(project.title, () => void load(project)));
      }).catch(() => { if (alive()) status.textContent = "Research projects are unavailable."; });
    }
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
      const next = renderZ44Shell(ctx.document, viewport, saved, template, Boolean(!trial && ctx.edits?.writable), pictures, preferences, folding, trial?.read(), id => putPendingRowBack(ctx.document, saved, id), checklist,
        files ? { files: files.read().files, message: recoveryMessage,
          find: canRecover() ? (entry, file, control) => void findOriginal(entry, file, control, basis) : null,
          replace: canRecover() && ctx.edits.stashCatalog && ctx.edits.stashCommand
            ? (entry, file, control) => replaceOriginal(entry, file, control, basis) : null } : null);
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
    if (files) ctx.defer(files.subscribe(() => { if (!recovering && !root?.querySelector("[data-strecpanel]")) render(); }));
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
        if (!reads.has(path)) reads.set(path, { pin: row.researchClip, rowIds: [] });
        reads.get(path).rowIds.push(row.id);
      }
    }
    const settled = Promise.allSettled([...reads.values()].map(async ({ pin, rowIds }) => {
      const picture = await researchClipPicture(saved.pictures, saved.project?.projectId, {
        researchProjectId: pin.researchProjectId, clipId: pin.clipId, clipVersion: pin.clipVersion,
        youtubeVideoId: pin.video?.youtubeVideoId ?? pin.source?.youtubeVideoId,
        plain: "transcriptEvidence" in pin,
      });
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
