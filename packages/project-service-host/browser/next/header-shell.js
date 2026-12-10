import { instantiate } from "./z10-header-shell.generated.js";

// Both viewport captures contain the same shallow nav element. Keep the
// owner anchors as transparent DOM wrappers so the lifted rows themselves
// participate in the nav's wrapped flex layout.
export function mountHeaderShell(ctx) {
  const header = ctx.requireSlot("header");
  const row2 = ctx.requireSlot("row2");
  const shell = instantiate(ctx.document, ctx.viewport(), { "0:data-product-nav": "1" });
  const next = row2.nextSibling;
  ctx.defer(() => {
    // Restore the prepared anchors, empty after their owner cleanup.
    shell.before(header);
    ctx.frame.insertBefore(row2, next?.parentNode === ctx.frame ? next : null);
    shell.remove();
  });
  header.before(shell);
  shell.append(header, row2);
  ctx.onResize(() => shell.setAttribute("data-df-variant", ctx.viewport()));
  return shell;
}
