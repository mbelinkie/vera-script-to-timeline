import { verifyTemplate } from "./measure-region.mjs";

export const stateHook = {
  matches: region => /^s03\.dfz-z57-/u.test(region.id),
  plan(region) {
    if (region.app?.unreachable) return null;
    if (region.id === "s03.dfz-z57-row-menu.open") return { query: {}, label: "seeded default, first row's ⋯ open" };
    if (!region.id.startsWith("s03.dfz-z57-stash.")) return null;
    const template = region.id.endsWith("chooser") ? "z57-place-dialog" : "z57-stash-menu";
    return {
      query: { "z11-state": "stash" },
      label: "seeded Stash, " + region.id.split(".").at(-1),
      async verify(args) { await verifyTemplate({ ...args, selector: region.app.selector, template }); },
    };
  },
};
