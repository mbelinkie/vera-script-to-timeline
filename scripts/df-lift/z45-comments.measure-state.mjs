import { verifyTemplate } from "./measure-region.mjs";
const list = "s03.dfz-z45-comments.comments";
export const stateHook = {
  matches: region => region.id === list || region.id === "s03.dfz-z45-comments.header",
  plan(region) {
    if (region.id === list) return {
      signedIn: true, query: { "z11-state": "comments" }, label: "saved project comments list",
      async verify({ page }) {
        // The approved difference covers text and width of these leaves.
        // Verify the complete saved count on each, including below the fold.
        const expected = [2, 3, 2, 1, 1, 1, 1, 2].map(n => n === 1 ? "1 comment" : n + " comments");
        const counts = await page.locator("[data-z45-comments-panel] [data-cmt-item] > span:nth-child(3)").allTextContents();
        if (counts.length !== expected.length || counts.some((value, i) => value !== expected[i])) {
          throw new Error("wrong seeded state: saved comment counts differ from the design");
        }
      },
    };
    return {query: {"z11-state": "comments"}, label: "saved project comments panel title row",
      async verify(args) {
        await verifyTemplate({...args, selector: "[data-z45-comments-panel] > [data-df-lift=\"z45-comments-header\"]", template: "z45-comments-header"});
      }};
  },
};
