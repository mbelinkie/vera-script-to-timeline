import { createPageScroller } from "./page-scroller.js";
import { createBodyRow } from "./body-row.js";
import { createFooter, readRuntimePace, runtimeText } from "./footer.js";

export default {
  id: "z12-shell",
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
  ],
  async read(ctx, get) {
    const saved = ctx.savedProject;
    saved.runtimePace = await readRuntimePace(get, saved.project.projectId);
  },
  mount(ctx) {
    let mounted;
    ctx.defer(() => {
      mounted?.row.remove();
      mounted?.footer.remove();
      ctx.slots.delete("rowMount");
      ctx.slots.delete("sidePanel");
    });
    const render = () => {
      const viewport = ctx.viewport();
      const { root, rowMount } = createPageScroller(ctx.document, viewport, ctx.savedProject, ctx.params);
      const { row, splitter, panel } = createBodyRow(ctx.document, viewport);
      row.append(root, splitter, panel);
      const latest = ctx.edits?.state()?.document ?? ctx.savedProject.head.document;
      const footer = createFooter(ctx.document, viewport, { ...ctx.savedProject, head: { document: latest } });
      if (mounted) {
        const scrollTop = mounted.root.scrollTop;
        // Moving a focused node blurs it. Put focus and the caret back at once, so a
        // script row being typed in keeps its place across a resize (and its pending
        // redraw sees focus still in the script).
        const focused = ctx.document.activeElement;
        const selection = ctx.document.getSelection?.();
        const caret = focused && mounted.row.contains(focused) && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
        rowMount.append(...mounted.rowMount.childNodes);
        panel.append(...mounted.panel.childNodes);
        mounted.row.replaceWith(row);
        mounted.footer.replaceWith(footer);
        root.scrollTop = scrollTop;
        if (caret && focused.isConnected && ctx.document.activeElement !== focused) {
          focused.focus({ preventScroll: true });
          selection.removeAllRanges();
          selection.addRange(caret);
        }
      } else {
        ctx.frame.append(row, footer);
      }
      mounted = { row, root, rowMount, panel, footer };
      ctx.slots.set("rowMount", rowMount);
      ctx.slots.set("sidePanel", panel);
    };
    render();
    ctx.onResize(render);
    if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(() => {
      const latest = ctx.edits.state()?.document;
      if (!latest || !mounted) return;
      const { main, sub, aria } = runtimeText(latest, ctx.savedProject.runtimePace);
      const button = mounted.footer.querySelector("[data-r34rt]");
      const update = (selector, value) => {
        const node = button.querySelector(selector);
        if (node.textContent !== value) {
          // Lifted templates retain their nested text styling.
          const walker = ctx.document.createTreeWalker(node, 4);
          const text = walker.nextNode();
          if (text) text.nodeValue = value;
        }
      };
      update("[data-r34rt-main]", main);
      update("[data-r34rt-sub]", sub);
      button.setAttribute("aria-label", aria);
    }));
  },
};
