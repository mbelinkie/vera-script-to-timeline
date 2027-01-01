import * as header from "./z40-library-header.generated.js";
import { renderSidePanelHeader } from "./z40-library-controls.js";
import { keepRecordingRead, recordingRead, startRecordingRead } from "./recording-read.js";
import { closeExtrasAddress, openRecordingPrompter, rememberArrival, row2Selected, row2Tab, showsPrompter, sidebarPanel, tabAddress } from "./sidebar-navigation.js";
import { requestSortExit, sortingRequested } from "./z56-sorting.js";
import { cssZoom } from "./css-zoom.js";
import { createRecordingList, entryRange, lineBoxes } from "./z75-recording.js";
import { filterEntries, recordingRangeKey } from "./z75-recording-model.js";

const showing = ctx => Boolean(ctx.savedProject) &&
  row2Tab(row2Selected(ctx.savedProject.headerContext?.role, sidebarPanel(ctx.params))) === "recording";
/** How far below the header a row is brought to, as r6.3 draws it. */
const ROW_TOP = 22;
const EXPORT_CHECK_MS = 5000;

export default {
  id: "z75-recording",
  styleOrder: 175,
  shouldLoadStyles: showing,
  styles: ["z75-recording.css"],
  // The panel's header is the one Library and Stash share.
  sharedStyles: ["z40-library-header.generated.css", "z40-library.css"],
  read(ctx, get) {
    // Not awaited: the script never waits for its recording status.
    if (!recordingRead(ctx.savedProject)) keepRecordingRead(ctx.savedProject, startRecordingRead(get, ctx.savedProject.project.projectId));
  },
  mount(ctx) {
    const saved = ctx.savedProject, read = recordingRead(saved), { document } = ctx, view = document.defaultView;
    if (!read) return;
    // The page's own headers: a refreshed sign-in replaces the ones of the first read.
    const request = path => view.fetch(path, { method: "GET", headers: { ...saved.requestHeaders }, credentials: "same-origin",
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) });
    let timer;
    const current = () => ctx.edits?.state?.() ?? { revision: saved.head.revision, save: "saved", document: saved.head.document };
    const follow = () => {
      if (read.revision === null) {
        // No answer yet. After a failure it asks again by itself, or the tab would have no count until the page is reloaded.
        clearTimeout(timer);
        if (read.failed && read.wait !== null) timer = setTimeout(() => void read.refresh(request), read.wait);
        return;
      }
      const { revision, save } = current();
      if (save !== "saved" || revision <= read.revision || read.wait === null) return;
      clearTimeout(timer);
      timer = setTimeout(() => void read.refresh(request), read.wait);
    };
    // Someone else can publish a shoot without changing the script.
    const visible = () => { if (!document.hidden) void read.refresh(request); };
    document.addEventListener("visibilitychange", visible);
    ctx.defer(() => { clearTimeout(timer); document.removeEventListener("visibilitychange", visible); });
    // A new export at the same revision can clear a visible count or update
    // the open Prompter. In other views the usual status reads are sufficient.
    let exportTimer, stopped = false;
    const checkExports = async () => {
      const status = read.status;
      if (!document.hidden && status && read.wait !== null && (status.lastPrompter?.count || showsPrompter(ctx.params))) {
        try {
          const response = await request(`/authoring/projects/${saved.project.projectId}/presenter-recordings/export-sequence`);
          if (response.ok) {
            const { sequence } = await response.json();
            if (!stopped && (sequence === null || typeof sequence === "string") &&
                sequence !== (read.status?.prompterExportSequence ?? null)) await read.refresh(request);
          }
        } catch { /* The next check can pick up the shared export. */ }
      }
      if (!stopped) exportTimer = setTimeout(checkExports, EXPORT_CHECK_MS);
    };
    exportTimer = setTimeout(checkExports, EXPORT_CHECK_MS);
    ctx.defer(() => { stopped = true; clearTimeout(exportTimer); });
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(follow));
    follow();
    ctx.defer(read.subscribe(follow));
    if (!showing(ctx)) return;

    const kept = ctx.carry?.(() => reader);
    const filters = view.history.state?.recordingFilters ?? view.history.state?.recordingPrompter?.filters;
    const reader = kept ?? { filters: { ...filters }, selected: null, place: null };
    const boxes = document.createElement("div");
    boxes.className = "z75-words";
    boxes.setAttribute("aria-hidden", "true");
    const list = createRecordingList(document, { read, view: reader, retry: () => void read.refresh(request), select: goTo });
    const shortcut = document.createElement("button");
    shortcut.type = "button";
    shortcut.className = "z75-prompter";
    const labelShortcut = () => {
      shortcut.hidden = !read.status || sortingRequested(ctx.params);
      shortcut.textContent = read.status?.nothingRecorded ? "Prompter script" : "Pickup script";
    };
    shortcut.addEventListener("click", () => {
      const status = read.status;
      if (!status || ctx.edits?.state()?.restoreLocked) return;
      const filters = { ...reader.filters };
      openRecordingPrompter(saved, view, status.nothingRecorded ? { mode: "full", filters } : {
        mode: "pickups", filters, entries: filterEntries(status.entries, filters).map(recordingRangeKey),
      });
    });
    labelShortcut();
    let title;

    /** r6.3 marks the words themselves only where the presenter's video is missing. */
    function mark() {
      boxes.remove();
      const entry = list.selected();
      const found = entry?.kind === "video_missing" && entryRange(document, current().document, entry);
      const cell = found && found.prose.parentElement;
      if (!cell) return;
      if (view.getComputedStyle(cell).position === "static") cell.style.position = "relative";
      const origin = cell.getBoundingClientRect(), zoom = cssZoom(cell, origin);
      boxes.replaceChildren(...lineBoxes(found.range).map(({ left, right, top, bottom }) => {
        const box = document.createElement("span");
        Object.assign(box.style, { left: `${(left - origin.left) / zoom - cell.clientLeft}px`, top: `${(top - origin.top) / zoom - cell.clientTop}px`,
          width: `${(right - left) / zoom}px`, height: `${(bottom - top) / zoom}px` });
        return box;
      }));
      cell.append(boxes);
    }
    function goTo(entry) {
      mark();
      const scroller = document.getElementById("next-page-scroller");
      const row = document.querySelector(`#z20-script [data-rowband="${CSS.escape(entry.rowId)}"]`);
      // Sorting hides the script and lists the same rows itself.
      if (!row?.getClientRects().length) {
        document.querySelector(`[data-orow="${CSS.escape(entry.rowId)}"]`)?.scrollIntoView({ block: "center" });
        return;
      }
      if (!scroller) return;
      const area = scroller.getBoundingClientRect();
      scroller.scrollTop += row.getBoundingClientRect().top - area.top - ROW_TOP;
      // In a row taller than the window, the words matter more than where the row begins.
      const words = entryRange(document, current().document, entry)?.range.getBoundingClientRect();
      if (words && words.bottom > area.bottom - ROW_TOP) scroller.scrollTop += words.top - area.top - area.height / 3;
    }
    const close = () => {
      const go = () => {
        // A Viewer's sidebar has no closed state, so theirs goes back to the Library.
        const destination = row2Selected(saved.headerContext?.role, "closed") === "closed" ?
          closeExtrasAddress(view.location.href) : tabAddress(view.location.href, "library");
        rememberArrival(view, "recording", destination);
        view.location.assign(destination);
      };
      if (sortingRequested(ctx.params)) requestSortExit(view, saved, go); else go();
    };
    const render = () => {
      const next = renderSidePanelHeader(document, ctx.viewport(), header, "Recording");
      const button = next.querySelectorAll("button")[0];
      button.setAttribute("aria-label", "Close the sidebar.");
      button.setAttribute("data-z40-side-close", "1");
      button.addEventListener("click", close);
      button.before(shortcut);
      title?.remove();
      title = next;
      const panel = ctx.requireSlot("sidePanel");
      // Marked here, not found with :has(), which would restyle the whole script on every change to the list.
      panel.setAttribute("data-z75-panel", "");
      ctx.frame.setAttribute("data-z75-open", "");
      panel.append(title, list.root);
      list.render({ moved: true });
      mark();
    };
    render();
    ctx.defer(() => {
      ctx.slots.get("sidePanel")?.removeAttribute("data-z75-panel");
      ctx.frame.removeAttribute("data-z75-open");
      list.dispose();
      title?.remove();
      boxes.remove();
    });
    ctx.onResize(render);
    ctx.defer(read.subscribe(() => { labelShortcut(); list.render(); mark(); }));
    ctx.onRedrawSettled?.(mark);
    // The words move with every edit above them and with the window.
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(mark));
    const sizes = new view.ResizeObserver(mark);
    sizes.observe(ctx.requireSlot("z20Root"));
    ctx.defer(() => sizes.disconnect());
    // Lines are measured in Inter, which can arrive after the list.
    let live = true;
    ctx.defer(() => { live = false; });
    void document.fonts.load("400 12.5px Inter").then(() => { if (live) list.remeasure(); }, () => {});
  },
};
