import { createPageScroller } from "./page-scroller.js";
import { createFooter } from "./footer.js";

export default {
  id: "z12-shell",
  styleOrder: 10,
  styles: [
    "dfz-page-scroller.generated.css",
    "dfz-change-shell.generated.css",
    "dfz-tabpanel-shell.generated.css",
    "dfz-page-shell.generated.css",
    "dfz-doc-body-shell.generated.css",
    "dfz-footer.generated.css",
  ],
  mount(ctx) {
    let mounted;
    ctx.defer(() => {
      mounted?.root.remove();
      mounted?.footer.remove();
      ctx.slots.delete("rowMount");
    });
    const render = () => {
      const viewport = ctx.viewport();
      const { root, rowMount } = createPageScroller(ctx.document, viewport, ctx.savedProject);
      const footer = createFooter(ctx.document, viewport, ctx.savedProject);
      if (mounted) {
        const scrollTop = mounted.root.scrollTop;
        rowMount.append(...mounted.rowMount.childNodes);
        mounted.root.replaceWith(root);
        mounted.footer.replaceWith(footer);
        root.scrollTop = scrollTop;
      } else {
        ctx.frame.append(root, footer);
      }
      mounted = { root, rowMount, footer };
      ctx.slots.set("rowMount", rowMount);
    };
    render();
    ctx.onResize(render);
  },
};
