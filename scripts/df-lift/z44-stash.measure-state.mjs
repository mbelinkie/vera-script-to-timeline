import { assertUnique, verifyTemplate } from "./measure-region.mjs";

const root = '[data-df-lift="z44-stash-populated"]';
const prefix = "s03.dfz-z44-stash.";
export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region) {
    // Shared measure uses the populated Harbor Lights saved receipt. Only the
    // separate seed acceptance empty hook visits a genuinely empty document.
    if (region.id === prefix + "empty") return null;
    if (!["controls", "unsectioned", "openings", "ending"].includes(region.id.slice(prefix.length))) return null;
    return {
      query: { "z11-state": "stash" },
      label: "seeded read-only Stash",
      async verify(args) {
        await verifyTemplate({ ...args, selector: root, template: "z44-stash-populated" });
        await assertUnique(args.page, region.app.selector, "app");
      },
    };
  },
};
