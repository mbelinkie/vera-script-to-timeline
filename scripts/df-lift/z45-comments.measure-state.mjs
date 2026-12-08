import { verifyTemplate } from "./measure-region.mjs";
export const stateHook = {
  matches: region => region.id === "s03.dfz-z45-comments.comments",
  plan() {
    return {query: {"z11-state": "comments"}, label: "saved project comments panel (local comment view unavailable)",
      async verify(args) {
        await verifyTemplate({...args, selector: '[data-z45-comments-panel] [data-cmt-list]', template: "z45-comments-list"});
      }};
  },
};
