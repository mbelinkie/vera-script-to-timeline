import { assertUnique, verifyTemplate } from "./measure-region.mjs";

// The seeded project stashes no script rows, so its Extras view is TL1107's empty
// state; the populated state is declared unreachable in design/fidelity/regions/z68.json.
export const stateHook = {
  matches: region => region.id === "tl1107.dfz-z68-extras.empty",
  plan(region) {
    return {
      query: { "z11-state": "stash", "stash-view": "script" },
      label: "seeded Stash, From the script view",
      async verify(args) {
        await verifyTemplate({ ...args, selector: '[data-df-lift="z68-extras-empty"]', template: "z68-extras-empty" });
        await assertUnique(args.page, region.app.selector, "app");
      },
    };
  },
};
