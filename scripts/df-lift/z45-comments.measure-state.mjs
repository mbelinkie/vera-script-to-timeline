import assert from "node:assert/strict";
import { verifySidePanelHeader } from "./z40-library.measure-state.mjs";
import { verifyTemplate } from "./measure-region.mjs";
export const stateHook = {
  matches: region => region.id === "s03.dfz-z45-comments.comments",
  plan() {
    return {query: {"z11-state": "comments"}, label: "saved project comments panel (local comment view unavailable)",
      async verify(args) {
        await verifySidePanelHeader({ ...args, title: "Comments", bodySelector: "[data-cmt-list]" });
        assert.equal(await args.page.locator('[data-cmt-view-btn]').getAttribute("aria-label"), "Comments, count unavailable. Closes the sidebar.");
        await verifyTemplate({...args, selector: '[data-z45-comments-panel] [data-cmt-list]', template: "z45-comments-list"});
      }};
  },
};
