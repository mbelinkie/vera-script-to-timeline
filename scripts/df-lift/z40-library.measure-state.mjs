import assert from "node:assert/strict";
import { assertUnique, verifyTemplate } from "./measure-region.mjs";
import { receiptOf } from "./z43-library-fixtures.mjs";

// DF-40 measures its own share: the sidebar header and the filter block.
// The state book reaches Quotes and Footage by clicking the kind, so the app is
// reached the same way (pointer and focus rest on it in both). The other states
// change only cards (DF-41 to DF-43) or the editor, never the filter chrome, so
// the app's All filter block is measured against them. The whole-sidebar kind
// plans additionally prove that the actual catalog is shown/hidden correctly.
const kinds = { "s03.library-quotes": "quotes", "s03.library-footage": "footage" };
const filterStates = new Set(["s03.default", "s03.library-quotes", "s03.library-footage",
  "s03.library-unavailable", "s03.quote-caret", "s03.quote-select"]);
const header = '#next-side-panel > [data-df-lift="z40-library-header"]';
const shell = "#next-side-panel [data-fpanel]";
const kindButton = kind => '#next-side-panel [data-q30kind="' + kind + '"]';

// Do not reload here: a reload after selecting a kind resets Show to All.
// #1755 moves transient retries into the real app reader; exhaustion must
// never be accepted as evidence of a selected populated catalog.
async function availableQuotes(page) {
  const list = page.locator('#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])');
  await list.waitFor({ state: "attached", timeout: 30_000 });
  assert.equal(await list.getAttribute("data-z42-state"), "available", "Z40 quote catalog must settle available");
}

async function kindEvidence(args, region, kind) {
  const { page } = args;
  await availableQuotes(page);
  await assertUnique(page, region.app.selector, "app");
  await verifyTemplate({ ...args, selector: shell, template: "z40-library-shell" });
  await verifyTemplate({ ...args, selector: shell + ' [data-df-family="z40-library-controls"]',
    template: "z40-library-controls-" + (kind === "all" ? "default" : kind) });
  const receipt = await receiptOf(page);
  assert.equal(receipt.libraryStatus, null, "kind capture needs a healthy catalog");
  assert.equal(receipt.libraryFootage.status, "available");
  const lists = await page.locator(shell).evaluate(root => {
    const cards = (selector, id, field) => [...root.querySelectorAll(selector)].map(node => ({
      id: node.getAttribute(id), text: node.getAttribute(field), visible: node.getClientRects().length > 0,
    }));
    return {
      selected: [...root.querySelectorAll('[data-q30kind][aria-checked="true"]')].map(node => node.getAttribute("data-q30kind")),
      footage: cards("[data-z41-card]", "data-z41-card", "data-z41-title"),
      quotes: cards("[data-z42-card]", "data-z42-card", "data-z42-text"),
      quoteListVisible: root.querySelector('[aria-label="Quotes"]').getClientRects().length > 0,
    };
  });
  assert.deepEqual(lists.selected, [kind], "wrong selected Library kind");
  for (const name of ["footage", "quotes"]) {
    const cards = lists[name];
    assert.ok(cards.length > 0, "seed must retain populated " + name);
    assert.ok(cards.every(card => card.id && card.text), "seed cards need identities and text");
    assert.equal(new Set(cards.map(card => card.id)).size, cards.length, "duplicate seed cards");
    assert.ok(cards.every(card => card.visible === (kind === "all" || kind === name)), "wrong visible " + name);
  }
  assert.equal(lists.quoteListVisible, kind !== "footage");
  assert.deepEqual(lists.footage.map(card => card.id).sort(),
    receipt.libraryFootage.cards.map(card => card.clipId).sort(), "footage cards must match authorized catalog");
  const identities = cards => cards.map(({ id, text }) => [id, text]);
  return { head: receipt.head, projectId: receipt.project.projectId, researchId: receipt.libraryFootage.projectId,
    footage: identities(lists.footage), quotes: identities(lists.quotes) };
}

function wholeKind(region, kind) {
  let before, attempted = false;
  return {
    query: {},
    label: "live seeded Library, Show " + kind + " (whole sidebar)",
    async setup(args) {
      before = await kindEvidence(args, region, "all");
      attempted = true;
      await args.page.locator(kindButton(kind)).click();
    },
    async verify(args) {
      assert.ok(before, "whole-sidebar kind setup required");
      assert.deepEqual(await kindEvidence(args, region, kind), before, "kind selection changed saved head or catalog");
    },
    async restore(args) {
      if (!attempted) return;
      await args.page.locator(kindButton("all")).click();
      assert.deepEqual(await kindEvidence(args, region, "all"), before, "All did not restore saved head and catalog");
      attempted = false;
    },
  };
}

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
      if (kinds[region.state] && region.id === "s03.dfz-z40-library." + region.state.slice(4)) {
        return wholeKind(region, kinds[region.state]);
      }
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
