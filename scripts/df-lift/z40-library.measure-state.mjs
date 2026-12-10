import { assertUnique, verifyTemplate } from "./measure-region.mjs";

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z40-library."),
  plan(region) {
    if (region.state !== "s03.default") return null;
    return {
      query: {},
      label: "live seeded read-only Library default (catalog not loaded)",
      async verify(args) {
        await assertUnique(args.page, region.app.selector, "app");
        await verifyTemplate({
          ...args,
          selector: "#next-side-panel [data-fpanel]",
          template: "z40-library-shell",
        });
      },
    };
  },
};
