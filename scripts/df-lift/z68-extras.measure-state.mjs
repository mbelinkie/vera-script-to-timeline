import { assertUnique, verifyTemplate } from "./measure-region.mjs";
import { provisionZ68Fixture, provisionZ68EmptyFixture } from "./z68-extras-fixture.mjs";

export const stateHook = {
  matches: region => /^tl1107\.dfz-z68-extras\.(empty|few)$/u.test(region.id),
  plan(region) {
    // Both TL1107 scenarios have their own exact saved project; the shared seed stays untouched.
    const few = region.id.endsWith(".few");
    const template = few ? "z68-extras-few" : "z68-extras-empty";
    return {
      query: { "z11-state": "stash", "stash-view": "script" },
      label: few ? "isolated saved Extras fixture" : "isolated saved empty-from-script fixture",
      provisionFixture: few ? provisionZ68Fixture : provisionZ68EmptyFixture,
      async verify(args) {
        await verifyTemplate({ ...args, selector: `[data-df-lift="${template}"]`, template });
        await assertUnique(args.page, region.app.selector, "app");
      },
    };
  },
};
