import { verifyTemplate } from "./measure-region.mjs";
// Only the title row is reachable in the local seed; the whole sidebar's threads are declared unreachable in z45.json.
export const stateHook = {
  matches: region => region.id === "s03.dfz-z45-comments.header",
  plan() {
    return {query: {"z11-state": "comments"}, label: "saved project comments panel title row",
      async verify(args) {
        await verifyTemplate({...args, selector: "[data-z45-comments-panel] > [data-df-lift=\"z45-comments-header\"]", template: "z45-comments-header"});
      }};
  },
};
