import { caretOffset, placeCaret } from "./z50-typing.js";
import { createPreviewPanel } from "./script-preview-panel.js";
import { showsPrompter } from "./sidebar-navigation.js";

// #1921: the script preview. ▶ Preview in the footer opens a panel under the sidebar's open tab, or in the page's corner
// while the sidebar is closed. Opening, playing and closing never change the script.
const SCROLLER = "next-page-scroller";
/** Press these in a row and only they act; anywhere else in it, a press moves the preview's start there. */
const controls = 'button, a, input, select, textarea, video, [role="button"], [role="menu"], [role="menuitem"], [role="slider"], [role="dialog"]';

export default {
  id: "z80-script-preview",
  styleOrder: 180,
  styles: ["script-preview.css"],
  // The panel, its sound and its place stay while the script beside it is redrawn.
  persistOnScriptRemount: true,
  mount(ctx) {
    if (ctx.isolated || !ctx.savedProject?.project?.projectId) return;
    const { document, frame } = ctx, view = document.defaultView;
    if (!view?.ResizeObserver) return;
    let saved = ctx.savedProject, panel = null, large = false;
    // The writer's row, and where the focus goes back to: the script text it last left, or else where it was on opening.
    let ownRow = null, lastEdited = null, before = null, shrinkTo = null;
    let shown = null, onButton = false;
    // Where the script was before following moved it, and where following left it.
    let scroll = null;

    const toggle = () => frame.querySelector("#next-footer [data-preview-toggle]");
    const scroller = () => document.getElementById(SCROLLER);
    const sidebar = () => document.getElementById("next-side-panel");
    const body = () => document.getElementById("next-body-row");
    const rowOf = target => target?.closest?.('#z20-script [data-z20-kind="row"]')?.getAttribute("data-z20-block") ?? null;
    const rowNode = id => id && document.querySelector(`#z20-script [data-z20-block="${view.CSS.escape(id)}"]`);
    const script = () => {
      const state = ctx.edits?.state();
      return state ? { document: state.document, revision: state.revision, digest: state.digest, gapPreparation: state.gapPreparation, saved: state.save === "saved" && state.settled !== false }
        : { ...saved.head, saved: true };
    };

    // ---- size and place

    const sizes = new view.ResizeObserver(() => place());
    function place() {
      if (!panel) return;
      const side = sidebar(), open = side && !side.hasAttribute("hidden");
      const width = open ? side.getBoundingClientRect().width : ctx.compact.matches ? 300 : 340;
      frame.style.setProperty("--preview-width", width + "px");
      frame.style.setProperty("--preview-room", (body()?.getBoundingClientRect().height ?? 0) + "px");
      frame.dataset.preview = large ? "large" : open ? "docked" : "floating";
      panel.root.dataset.youtubeWindow = String(large || !open);
      // What the enlarged picture covers cannot be reached by keyboard either.
      if (body()) body().inert = large;
    }
    function watch() {
      sizes.disconnect();
      for (const node of [sidebar(), body()]) if (node) sizes.observe(node);
      place();
    }
    function showToggle() {
      const button = toggle();
      button?.setAttribute("aria-expanded", String(!!panel));
      if (panel) button?.setAttribute("aria-controls", "next-preview");
      else button?.removeAttribute("aria-controls");
    }

    // ---- focus

    function remember(node) {
      if (!node || node === document.body || panel?.root.contains(node)) return null;
      const rowId = node.isContentEditable ? node.getAttribute("data-prose") : null;
      return { node, rowId, offset: rowId ? caretOffset(node, document.getSelection()) : null, preview: node === toggle() };
    }
    function giveBack(place) {
      const node = place?.preview ? toggle() : place?.node.isConnected ? place.node
        : place?.rowId ? document.querySelector(`[data-prose="${view.CSS.escape(place.rowId)}"]`) : null;
      (node ?? toggle())?.focus({ preventScroll: true });
      if (node?.isContentEditable && place.offset !== null) placeCaret(node, Math.min(place.offset, node.textContent.length));
    }
    const lost = () => !document.activeElement || document.activeElement === document.body || !!panel?.root.contains(document.activeElement);

    // ---- the current row

    function mark(rowId, playing) {
      const node = rowNode(rowId);
      if (shown !== node) shown?.removeAttribute("data-preview-row");
      node?.setAttribute("data-preview-row", "");
      const moved = shown !== node;
      shown = node ?? null;
      if (node && playing && moved && !large) follow(node);
    }
    function follow(node) {
      const page = scroller();
      if (!page) return;
      const view = page.getBoundingClientRect(), row = node.getBoundingClientRect();
      if (row.top >= view.top + 8 && row.bottom <= view.bottom - 8) return;
      const from = scroll?.from ?? page.scrollTop;
      page.scrollTop += row.top - view.top - Math.min(80, view.height / 6);
      scroll = { from, left: page.scrollTop };
    }

    // ---- open and close

    function open() {
      before = remember(document.activeElement);
      scroll = null;
      panel = createPreviewPanel({ document, projectId: saved.project.projectId, headers: () => saved.requestHeaders ?? {}, script,
        // With other people in the script, only the saved head says that the host has these words.
        settled: () => (ctx.edits?.live ? ctx.edits.settledHead() : ctx.edits?.settled?.()) ?? Promise.resolve(), onRow: mark, onEnlarge: enlarge, onClose: close });
      frame.querySelector(":scope > #next-footer")?.before(panel.root);
      watch();
      showToggle();
      const row = rowOf(document.activeElement) ?? (rowNode(lastEdited) ? lastEdited : rowNode(ownRow) ? ownRow : null);
      if (row) { ownRow = row; panel.choose(row); }
      panel.changedScript();
    }
    function close() {
      if (!panel) return;
      const back = lost(), focus = large ? shrinkTo ?? before : before;
      large = false;
      place();
      const closing = panel;
      panel = null;
      closing.dispose();
      sizes.disconnect();
      delete frame.dataset.preview;
      frame.style.removeProperty("--preview-width");
      frame.style.removeProperty("--preview-room");
      shown?.removeAttribute("data-preview-row");
      shown = null;
      showToggle();
      const page = scroller();
      if (page && scroll) page.scrollTop = scroll.from;
      scroll = null;
      if (back) giveBack(focus);
      before = shrinkTo = null;
    }
    function enlarge(on) {
      if (!panel || on === large) return;
      const active = document.activeElement;
      // Covering the script takes the focus out of it; shrinking gives it back.
      if (on) shrinkTo = body()?.contains(active) ? remember(active) : null;
      large = on;
      panel.setLarge(on);
      place();
      if (on) { if (lost()) panel.enlarge.focus({ preventScroll: true }); return; }
      if (shrinkTo && lost()) giveBack(shrinkTo);
      shrinkTo = null;
      if (shown && panel.playing()) follow(shown);
    }

    // ---- what the writer does

    const listen = (target, type, handler, options) => {
      target.addEventListener(type, handler, options);
      ctx.defer(() => target.removeEventListener(type, handler, options));
    };
    const onToggle = event => !!event.target.closest?.("[data-preview-toggle]");
    // A mouse press on ▶ Preview leaves the caret where it is.
    listen(document, "mousedown", () => { onButton = false; }, true);
    listen(frame, "mousedown", event => { if (onToggle(event)) event.preventDefault(); });
    listen(frame, "click", event => {
      if (event.target.closest?.("[data-takesbtn]")) { close(); return; }
      if (onToggle(event)) { if (panel) close(); else open(); return; }
      const row = rowOf(event.target);
      if (!row || event.target.closest(controls)) return;
      ownRow = row;
      if (!panel) return;
      scroll = null;
      panel.choose(row);
    });
    listen(document, "focusin", event => {
      onButton = onToggle(event);
      if (panel?.root.contains(event.target)) {
        const from = remember(event.relatedTarget);
        if (from?.rowId) before = from;
        return;
      }
      const row = rowOf(event.target);
      // A redraw gives the focus back to the same row; only another row moves the start.
      if (!row || row === ownRow || !event.target.isContentEditable) return;
      ownRow = row;
      // While something plays, moving the caret does not interrupt it; the next Play still starts here.
      if (panel?.playing()) panel.startFrom(row);
      else panel?.choose(row);
    });
    listen(document, "input", event => {
      if (event.target.closest?.("#next-doc-body")) lastEdited = rowOf(event.target) ?? lastEdited;
    }, true);
    listen(document, "beforeinput", event => {
      if (!panel || !event.target.closest?.("#next-doc-body")) return;
      const row = rowOf(event.target), playing = panel.playing();
      if (playing) panel.pause();
      scroll = null;
      if (row && (playing || row !== ownRow)) { ownRow = row; panel.choose(row); }
    }, true);
    listen(document, "scroll", event => {
      // The writer scrolled: that is now their place, and closing leaves it alone.
      if (scroll && event.target === scroller() && Math.abs(event.target.scrollTop - scroll.left) > 1) scroll = null;
    }, true);
    listen(document, "keydown", event => {
      if (event.key !== "Escape" || !large || event.defaultPrevented) return;
      const { target } = event;
      if (target !== document.body && !panel.root.contains(target) && !onToggle(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      enlarge(false);
    }, true);
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(() => panel?.changedScript()));
    for (const setting of ["vera-narration-pace", "vera-countdown"]) listen(frame, setting, () => panel?.refresh());

    // ---- redraws

    const redrawn = () => {
      showToggle();
      // The footer is drawn again with the script; whoever was on this button still is.
      if (onButton && (!document.activeElement || document.activeElement === document.body)) toggle()?.focus({ preventScroll: true });
      if (!panel) return;
      // Sorting and the Prompter page replace the script and hide the footer, so there is nothing to follow or to close it with.
      if (document.getElementById("next-sort-toolbar") || showsPrompter(ctx.params)) { close(); return; }
      watch();
      const row = shown?.getAttribute("data-z20-block");
      if (row && !shown.isConnected) { shown = rowNode(row) ?? null; shown?.setAttribute("data-preview-row", ""); }
      panel.changedScript();
    };
    ctx.onResize(redrawn);
    ctx.onScriptRedraw(() => { saved = ctx.savedProject; });
    ctx.onRedrawSettled(redrawn);
    showToggle();
    ctx.defer(close);
  },
};
