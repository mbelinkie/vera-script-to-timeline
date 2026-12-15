import { assertUnique, verifyTemplate } from "./measure-region.mjs";
import { provisionZ68Fixture } from "./z68-extras-fixture.mjs";

export const stateHook = {
  matches: region => /^tl1107\.dfz-z68-extras\.(empty|few)$/u.test(region.id),
  plan(region) {
    // The manifest continues to refuse populated comparisons until phase 3
    // enables the real saved-project proof. The shared seed is always empty.
    if (region.app.unreachable !== undefined) return null;
    const few = region.id.endsWith(".few");
    const template = few ? "z68-extras-few" : "z68-extras-empty";
    return {
      query: { "z11-state": "stash", "stash-view": "script" },
      label: few ? "isolated saved Extras fixture" : "seeded Stash, From the script view",
      ...(few ? { provisionFixture: provisionZ68Fixture } : {}),
      async verify(args) {
        await verifyTemplate({ ...args, selector: `[data-df-lift="${template}"]`, template });
        await assertUnique(args.page, region.app.selector, "app");
      },
    };
  },
};
