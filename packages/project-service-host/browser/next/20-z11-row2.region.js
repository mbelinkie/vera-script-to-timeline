import { mountRow2, row2StyleStates } from "./z11-row2.js";
import { row2Counts, row2Selected, tabAddress } from "./z11-row2-data.js";
import { authorizedQuoteCatalog } from "./z42-catalog.js";

const selected = ctx => row2Selected(ctx.savedProject.headerContext?.role, ctx.params.get("z11-state"));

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
    const row = mountRow2(host, selected(ctx), row2Counts(saved), ctx.compact,
      tab => view.location.assign(tabAddress(view.location.href, tab)));
    const controller = new AbortController();
    ctx.defer(() => { controller.abort(); row.stop(); });
    // The Library count needs the quote catalog too: the same authorized read
    // Z42 makes. Until it settles (or if it fails) the count is left out.
    let proof = "";
    try { proof = view.localStorage.getItem("vera.authoring.sessionProof") ?? ""; } catch { /* Account mode does not need local storage. */ }
    const current = () => !controller.signal.aborted && ctx.savedProject === saved;
    return authorizedQuoteCatalog(saved, (path, options) => view.fetch(path, options), proof, controller.signal, current)
      .then(quotes => { if (current()) row.update(row2Counts(saved, quotes)); });
  },
};
