import { createPageScroller } from "./page-scroller.js";
import { createBodyRow, showSidebar } from "./body-row.js";
import { createFooter, readRuntimePace, runtimeText } from "./footer.js";
import { applyThumbnailGeometry } from "./view-thumbnails.js";
import { sidebarClosed } from "./sidebar-navigation.js";
import { localFileStore } from "./z46-local-files-store.js";

export default {
  id: "z12-shell",
  // The side panel column stays in the page while the script beside it is redrawn, so
  // nothing in it is moved, blurred or closed. Only the script's own page is replaced.
  persistOnScriptRemount: true,
  styleOrder: 10,
  styles: [
    "dfz-body-row.generated.css",
    "dfz-side-divider.generated.css",
    "dfz-side-panel.generated.css",
    "dfz-page-scroller.generated.css",
    "dfz-change-shell.generated.css",
    "dfz-tabpanel-shell.generated.css",
    "dfz-page-shell.generated.css",
    "dfz-doc-body-shell.generated.css",
    "dfz-footer.generated.css",
    "footer.css",
    "view-preferences.css",
  ],
  async read(ctx, get) {
    const saved = ctx.savedProject;
    saved.runtimePace = await readRuntimePace(get, saved.project.projectId);
  },
  mount(ctx) {
    let mounted, saved = ctx.savedProject;
    const settings = saved.projectSettings;
    if (settings) settings.localFiles = () => localFileStore(saved);
    ctx.defer(() => {
      if (settings) delete settings.localFiles;
      mounted?.row.remove();
      mounted?.footer.remove();
      ctx.slots.delete("rowMount");
      ctx.slots.delete("sidePanel");
    });
    // ctx.savedProject is empty while the script beside the footer is being redrawn.
    const newFooter = viewport => createFooter(ctx.document, viewport,
      { ...saved, head: { document: ctx.edits?.state()?.document ?? saved.head.document } },
      () => (ctx.savedProject ?? saved).projectSettings);
    const applyScale = () => {
      if (!mounted || !ctx.viewPreferences) return;
      const { size, thumbs, stash } = ctx.viewPreferences.get();
      mounted.rowMount.style.zoom = size === 100 ? "" : String(size / 100);
      if (size > 100) mounted.rowMount.setAttribute("data-view-enlarged", "");
      else mounted.rowMount.removeAttribute("data-view-enlarged");
      mounted.rowMount.style.setProperty("--view-thumbnail-scale", String(thumbs / 100));
      applyThumbnailGeometry(mounted.rowMount, thumbs);
      mounted.panel.style.setProperty("--view-stash-scale", String(stash / 100));
      // The locked small-text fixture only zoomed the script. Live settings also zoom the sidebar.
      const scale = ctx.viewPreferences.fixture ? 1 : size / 100;
      mounted.panel.style.setProperty("--view-authoring-scale", String(scale));
      if (scale === 1) mounted.panel.removeAttribute("data-view-scaled");
      else mounted.panel.setAttribute("data-view-scaled", "");
    };
    const render = () => {
      const viewport = ctx.viewport();
      const { root, rowMount } = createPageScroller(ctx.document, viewport, saved, ctx.params, ctx.viewPreferences);
      const { row, splitter, panel } = createBodyRow(ctx.document, viewport,
        sidebarClosed(saved.headerContext?.role, ctx.params));
      row.append(root, splitter, panel);
      const footer = newFooter(viewport);
      if (mounted) {
        const scrollTop = mounted.root.scrollTop;
        // Moving a focused node blurs it. Put focus and the caret back at once, so a
        // script row being typed in keeps its place across a resize (and its pending
        // redraw sees focus still in the script).
        const focused = ctx.document.activeElement;
        const within = focused && mounted.row.contains(focused);
        // Text controls have their own selection; restoring a document Range
        // after moving them can collapse that selection (including Reply).
        const textCaret = within && typeof focused.selectionStart === "number" &&
          typeof focused.selectionEnd === "number"
          ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
        const selection = textCaret ? null : ctx.document.getSelection?.();
        const caret = within && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
        const overlays = [...mounted.row.children].filter(node => node.hasAttribute("data-preserve-on-resize"))
          .map(node => ({ node, scrollTop: node.scrollTop }));
        rowMount.append(...mounted.rowMount.childNodes);
        panel.append(...mounted.panel.childNodes);
        for (const { node } of overlays) row.append(node);
        mounted.row.replaceWith(row);
        mounted.footer.replaceWith(footer);
        root.scrollTop = scrollTop;
        for (const { node, scrollTop } of overlays) node.scrollTop = scrollTop;
        if (textCaret && focused.isConnected) {
          if (ctx.document.activeElement !== focused) focused.focus({ preventScroll: true });
          focused.setSelectionRange(...textCaret);
        } else if (within && overlays.some(({ node }) => node.contains(focused))) {
          focused.focus({ preventScroll: true });
        } else if (caret && focused.isConnected && ctx.document.activeElement !== focused) {
          focused.focus({ preventScroll: true });
          selection.removeAllRanges();
          selection.addRange(caret);
        }
      } else {
        ctx.frame.append(row, footer);
      }
      mounted = { row, root, rowMount, splitter, panel, footer };
      ctx.slots.set("rowMount", rowMount);
      ctx.slots.set("sidePanel", panel);
      applyScale();
    };
    render();
    if (ctx.viewPreferences) ctx.defer(ctx.viewPreferences.subscribe(applyScale));
    ctx.onResize(render);
    ctx.onScriptRedraw?.(() => {
      saved = ctx.savedProject;
      const viewport = ctx.viewport();
      const { root, rowMount } = createPageScroller(ctx.document, viewport, saved, ctx.params, ctx.viewPreferences);
      const footer = newFooter(viewport);
      // The column stays, but a view opened in place can close or open it (#1982).
      const closed = sidebarClosed(saved.headerContext?.role, ctx.params);
      if (closed !== mounted.panel.hasAttribute("hidden")) showSidebar([mounted.splitter, mounted.panel], !closed);
      mounted.root.replaceWith(root);
      mounted.footer.replaceWith(footer);
      mounted = { ...mounted, root, rowMount, footer };
      ctx.slots.set("rowMount", rowMount);
      applyScale();
    });
    const redrawRuntime = () => {
      const latest = ctx.edits?.state()?.document ?? saved.head.document;
      if (!latest || !mounted) return;
      const { main, sub, aria } = runtimeText(latest, saved.runtimePace, localFileStore(saved));
      const button = mounted.footer.querySelector("[data-r34rt]");
      const update = (selector, value) => {
        // Update only the inner span of each lifted text binding; keep the button,
        // focus, and surrounding status zone intact.
        const node = button.querySelector(selector).firstElementChild;
        if (node.textContent !== value) node.textContent = value;
      };
      update("[data-r34rt-main]", main);
      update("[data-r34rt-sub]", sub);
      button.setAttribute("aria-label", aria);
    };
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(redrawRuntime));
    // A saved narration pace changes the estimate at once.
    const paceSaved = event => {
      saved.runtimePace = event.detail;
      redrawRuntime();
    };
    ctx.frame.addEventListener?.("vera-narration-pace", paceSaved);
    ctx.defer(() => ctx.frame.removeEventListener?.("vera-narration-pace", paceSaved));
  },
};
