import { assertUnique, verifyTemplate } from "./measure-region.mjs";

// DF-40 measures its own share: the sidebar header and the filter block.
// The state book reaches Quotes and Footage by clicking the kind, so the app is
// reached the same way (pointer and focus rest on it in both). The other states
// change only cards (DF-41 to DF-43) or the editor, never the filter chrome, so
// the app's All filter block is measured against them. The whole-sidebar Z40
// draft regions stay unmeasured except the seeded default.
const kinds = { "s03.library-quotes": "quotes", "s03.library-footage": "footage" };
const filterStates = new Set(["s03.default", "s03.library-quotes", "s03.library-footage",
  "s03.library-unavailable", "s03.quote-caret", "s03.quote-select"]);
const header = '#next-side-panel > [data-df-lift="z40-library-header"]';

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z40-library.") ||
    region.id.startsWith("s03.dfz-z40-filters.") || region.id.startsWith("s03.dfz-z40-header."),
  plan(region) {
    if (region.id.startsWith("s03.dfz-z40-library.")) {
      if (region.state !== "s03.default") return null;
      return {
        query: {},
        label: "live seeded Library default (whole sidebar, cards included)",
        async verify(args) {
          await assertUnique(args.page, region.app.selector, "app");
          await verifyTemplate({ ...args, selector: "#next-side-panel [data-fpanel]", template: "z40-library-shell" });
        },
      };
    }
    if (region.id.startsWith("s03.dfz-z40-header.")) {
      return {
        query: {},
        label: "seeded Library header",
        verify: args => verifyTemplate({ ...args, selector: header, template: "z40-library-header" }),
      };
    }
    if (!filterStates.has(region.state)) return null;
    const kind = kinds[region.state] ?? "all";
    const template = "z40-library-controls-" + (kind === "all" ? "default" : kind);
    return {
      query: {},
      label: "seeded Library filters, Show " + kind,
      async setup({ page }) {
        await page.locator('#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])')
          .waitFor({ state: "attached", timeout: 30_000 });
        if (kind !== "all") await page.locator('#next-side-panel [data-q30kind="' + kind + '"]').click();
      },
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template }),
      async restore({ page }) {
        if (kind !== "all") await page.locator('#next-side-panel [data-q30kind="all"]').click();
      },
    };
  },
};
