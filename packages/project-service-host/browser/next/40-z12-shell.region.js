import { createPageScroller } from "./page-scroller.js";
import { createBodyRow } from "./body-row.js";
import { createFooter } from "./footer.js";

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
      const footer = createFooter(ctx.document, viewport, ctx.savedProject);
      if (mounted) {
        const scrollTop = mounted.root.scrollTop;
        rowMount.append(...mounted.rowMount.childNodes);
        panel.append(...mounted.panel.childNodes);
        mounted.row.replaceWith(row);
        mounted.footer.replaceWith(footer);
        root.scrollTop = scrollTop;
      } else {
        ctx.frame.append(row, footer);
      }
      mounted = { row, root, rowMount, panel, footer };
      ctx.slots.set("rowMount", rowMount);
      ctx.slots.set("sidePanel", panel);
    };
    render();
    ctx.onResize(render);
  },
};
