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

// Library: empty is reached as DF-43's seed check reaches it: the same
// authorized catalog routes answer with an empty catalog, so the header is
// measured above the real empty Library rather than above the seeded cards
// (the design's header rasterizes differently once nothing scrolls below it).
const research = (url, suffix) => /^\/authoring\/research\/[^/]+\/projects\/[^/]+/u.test(url.pathname) && suffix(url);
const emptyRoutes = [
  [url => research(url, u => u.pathname.endsWith("/clips") && !u.search), { clips: [] }],
  // Z43 reads the first page bare and Z42 asks for it as ?offset=0; the empty
  // card shows only when both lists settle empty.
  [url => research(url, u => u.pathname.endsWith("/quotes") && ["", "?offset=0"].includes(u.search)),
    { quotes: [], nextOffset: null }],
];
const emptyHeader = {
  query: {},
  label: "seeded Library header above an empty catalog",
  async setup({ page }) {
    for (const [match, body] of emptyRoutes) {
      await page.route(match, route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }));
    }
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
    await page.locator('#next-side-panel [data-fpanel] > [data-z43-status="empty"]').waitFor({ timeout: 30_000 });
  },
  verify: args => verifyTemplate({ ...args, selector: header, template: "z40-library-header" }),
  async restore({ page }) {
    for (const [match] of emptyRoutes) await page.unroute(match);
  },
};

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
      if (region.state === "s03.library-empty") return emptyHeader;
      return {
        query: {},
        label: "seeded Library header",
        verify: args => verifyTemplate({ ...args, selector: header, template: "z40-library-header" }),
      };
    }
    if (!filterStates.has(region.state)) return null;
    const kind = kinds[region.state] ?? "all";
    const template = "z40-library-controls-" + (kind === "all" ? "default" : kind);
    const loaded = async page => {
      // Z42's authorized quote read settles after the frame is ready. On a
      // loaded CI runner the read can settle "unavailable" once, which drops
      // "4 quotes" from the count line; reload and read again (up to twice).
      const list = page.locator('#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])');
      if (!list.waitFor) return;
      for (let attempt = 0; ; attempt += 1) {
        await list.waitFor({ state: "attached", timeout: 30_000 });
        if (attempt >= 2 || typeof list.getAttribute !== "function" || typeof page.reload !== "function" ||
          await list.getAttribute("data-z42-state") === "available") return;
        await page.reload();
        await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
      }
    };
    const verify = async args => {
      await loaded(args.page);
      await verifyTemplate({ ...args, selector: region.app.selector, template });
    };
    if (kind === "all") return { query: {}, label: "seeded Library filters, Show all", verify };
    // Reached by clicking the kind, as the state book does; restore All after.
    return {
      query: {},
      label: "seeded Library filters, Show " + kind,
      async setup({ page }) {
        await loaded(page);
        await page.locator('#next-side-panel [data-q30kind="' + kind + '"]').click();
      },
      verify,
      async restore({ page }) {
        await page.locator('#next-side-panel [data-q30kind="all"]').click();
      },
    };
  },
};
