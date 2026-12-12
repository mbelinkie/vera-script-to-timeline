import { verifyTemplate } from "./measure-region.mjs";
const list = "s03.dfz-z45-comments.comments";
export const stateHook = {
  matches: region => region.id === list || region.id === "s03.dfz-z45-comments.header",
  plan(region) {
    if (region.id === list) return {
      signedIn: true, query: { "z11-state": "comments" }, label: "saved project comments list",
      async verify({ page }) {
        if (!await page.locator("[data-z45-comments-panel] [data-cmt-item]").count()) {
          throw new Error("The seeded Comments list needs saved threads");
        }
      },
    };
    return {query: {"z11-state": "comments"}, label: "saved project comments panel title row",
      async verify(args) {
        await verifyTemplate({...args, selector: "[data-z45-comments-panel] > [data-df-lift=\"z45-comments-header\"]", template: "z45-comments-header"});
      }};
  },
};
