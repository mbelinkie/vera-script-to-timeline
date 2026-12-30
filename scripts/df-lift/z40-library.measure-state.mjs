/* global URL */
import assert from "node:assert/strict";
import { assertUnique, verifyTemplate } from "./measure-region.mjs";
import { fixtureRoutes, ready, receiptOf } from "./z43-library-fixtures.mjs";

// DF-40 measures its own share: the sidebar header and the filter block.
// The state book reaches Quotes and Footage by clicking the kind, so the app is
// reached the same way (pointer and focus rest on it in both). The other states
// change only cards (DF-41 to DF-43) or the editor, never the filter chrome, so
// the app's All filter block is measured against them. The whole-sidebar kind
// plans additionally prove that the actual catalog is shown/hidden correctly.
const kinds = { "s03.library-quotes": "quotes", "s03.library-footage": "footage" };
const catalogStates = { "s03.library-empty": "empty", "s03.library-unavailable": "media",
  "s03.research-none": "noClips" };
const filterStates = new Set(["s03.default", "s03.library-quotes", "s03.library-footage",
  "s03.library-unavailable", "s03.quote-caret", "s03.quote-select"]);
const header = '#next-side-panel > [data-df-lift="z40-library-header"]';
const shell = "#next-side-panel [data-fpanel]";
const kindButton = kind => '#next-side-panel [data-q30kind="' + kind + '"]';

// The product retries transient catalog failures before settling (#1755).
// Never reload during capture: it could conceal terminal failure or reset Show.
async function availableQuotes(page) {
  const list = page.locator('#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])');
  await list.waitFor({ state: "attached", timeout: 30_000 });
  assert.equal(await list.getAttribute("data-z42-state"), "available", "Z40 capture: quote catalog unavailable after product retry; must settle available");
}

async function libraryEvidence(args, region, kind, variant = null) {
  const { page } = args;
  await availableQuotes(page);
  await assertUnique(page, region.app.selector, "app");
  await verifyTemplate({ ...args, selector: shell, template: "z40-library-shell" });
  await verifyTemplate({ ...args, selector: shell + ' [data-df-family="z40-library-controls"]',
    template: "z40-library-controls-" + (kind === "all" ? "default" : kind) });
  const receipt = await receiptOf(page);
  const status = variant === "empty" || variant === "media" ? variant : null;
  assert.equal(receipt.libraryStatus, status, "wrong Library receipt status");
  if (args.saved !== undefined) assert.deepEqual(receipt.head, args.saved, "wrong saved head");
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
      footageListVisible: root.querySelector('[aria-label="Project footage"]').getClientRects().length > 0,
      controlsVisible: root.querySelector('[data-df-family="z40-library-controls"]').getClientRects().length > 0,
      countVisible: root.querySelector("[data-fp-count]").getClientRects().length > 0,
      count: root.querySelector("[data-fp-count]").textContent.trim(),
      statuses: [...root.querySelectorAll("[data-z43-status]")].map(node => ({
        status: node.getAttribute("data-z43-status"), visible: node.getClientRects().length > 0,
        first: node === root.firstElementChild, text: node.textContent.trim(),
      })),
      legacyCards: root.querySelectorAll("[data-fp-empty]").length,
    };
  });
  assert.deepEqual(lists.selected, [kind], "wrong selected Library kind");
  for (const name of ["footage", "quotes"]) {
    const cards = lists[name];
    const empty = variant === "empty" || (variant === "noClips" && name === "footage");
    if (empty) assert.equal(cards.length, 0, "expected empty " + name);
    else assert.ok(cards.length > 0, "seed must retain populated " + name);
    assert.ok(cards.every(card => card.id && card.text), "seed cards need identities and text");
    assert.equal(new Set(cards.map(card => card.id)).size, cards.length, "duplicate seed cards");
    assert.ok(cards.every(card => card.visible === (kind === "all" || kind === name)), "wrong visible " + name);
  }
  assert.equal(lists.quoteListVisible, variant !== "empty" && kind !== "footage");
  assert.equal(lists.footageListVisible, variant !== "empty");
  assert.equal(lists.controlsVisible, variant !== "empty");
  assert.equal(lists.countVisible, variant !== "empty");
  assert.equal(lists.legacyCards, 0, "no fabricated no-footage card");
  assert.deepEqual(lists.statuses.map(card => card.status), status ? [status] : [], "wrong rendered Library status");
  if (status) {
    const [card] = lists.statuses;
    assert.ok(card.visible && card.first && card.text, "status card must be visible, first and readable");
    await verifyTemplate({ ...args, selector: shell + ' > [data-z43-status]', template: "z43-" + status });
  }
  if (variant === "media" || variant === "noClips") {
    const quoteLabel = lists.quotes.length === 1 ? " quote " : " quotes ";
    assert.match(lists.count, new RegExp("^" + lists.quotes.length + quoteLabel + "(?:· \\d+ used )?· " +
      lists.footage.length + " clips · \\d+ used in the script\\. Click a clip to preview it\\.$", "u"),
      "catalog count must describe retained cards");
  }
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
      before = await libraryEvidence(args, region, "all");
      attempted = true;
      await args.page.locator(kindButton(kind)).click();
    },
    async verify(args) {
      assert.ok(before, "whole-sidebar kind setup required");
      assert.deepEqual(await libraryEvidence(args, region, kind), before, "kind selection changed saved head or catalog");
    },
    async restore(args) {
      if (!attempted) return;
      await args.page.locator(kindButton("all")).click();
      assert.deepEqual(await libraryEvidence(args, region, "all"), before, "All did not restore saved head and catalog");
      attempted = false;
    },
  };
}

function wholeCatalog(region, variant) {
  let before, url, attempted = false;
  const installed = [];
  return {
    query: {},
    label: "authorized seeded Library catalog: " + variant + " (whole sidebar)",
    async setup(args) {
      const { page } = args;
      url = page.url();
      before = await libraryEvidence(args, region, "all");
      assert.ok(before.projectId && before.researchId, "fixture requires enrolled project pair");
      attempted = true;
      for (const pair of fixtureRoutes(new URL(url).origin, before.projectId, before.researchId, variant)) {
        await page.route(...pair);
        installed.push(pair);
      }
      await page.goto(url);
      await ready(page);
      if (variant !== "empty") await availableQuotes(page);
      if (variant !== "noClips") {
        await page.locator(shell + ' > [data-z43-status="' + variant + '"]').waitFor({ timeout: 30_000 });
      }
    },
    async verify(args) {
      assert.ok(before, "whole-sidebar catalog setup required");
      const expected = {
        ...before,
        footage: variant === "media" ? before.footage : [],
        quotes: variant === "empty" ? [] : before.quotes,
      };
      assert.deepEqual(await libraryEvidence(args, region, "all", variant), expected,
        "catalog variant changed saved head, project or retained cards");
    },
    async restore(args) {
      if (!attempted) return;
      const { page } = args;
      const errors = [];
      for (const pair of installed.splice(0).reverse()) {
        try { await page.unroute(...pair); }
        catch (error) { errors.push(error); }
      }
      try {
        await page.goto(url);
        await ready(page);
        assert.deepEqual(await libraryEvidence(args, region, "all"), before,
          "catalog restore changed saved head, project or cards");
      } catch (error) { errors.push(error); }
      attempted = false;
      if (errors.length) throw new AggregateError(errors, "Z40 fixture restoration failed");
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

// The filter lock is of a Library with nobody and nothing to filter by: its approved
// difference E1 (#1568) is that Logged by and Label offer only "Any", and the gate
// calls a filled dropdown a new state. #2227 fills both from Research, so the same
// catalog answers here without its people and labels. Nothing else in it changes.
// The filled dropdowns are checked by the Z40 seed check and the #2227 browser test.
const personal = { clips: ["createdByName", "tags"], quotes: ["loggerName", "topics"] };
const options = page => page.locator('#next-side-panel [data-fp-logger] > option, #next-side-panel [data-fp-label] > option').count();
const anyOnlyRoutes = Object.keys(personal).map(list => [
  url => research(url, u => u.pathname.endsWith("/" + list)),
  async route => {
    // The page's own request says this and the host requires it; Playwright's replay leaves it out.
    const response = await route.fetch({ headers: { ...route.request().headers(), "sec-fetch-site": "same-origin" } });
    if (!response.ok()) return route.fulfill({ response });
    const body = await response.json();
    for (const item of body[list]) for (const name of personal[list]) delete item[name];
    return route.fulfill({ response, json: body });
  },
]);
// The locked picture still covers the filled dropdowns: the block is drawn first from the catalog as
// served, and must be the same picture, pixel for pixel, as the one the lock then compares.
const picture = async (page, region) => {
  await page.evaluate(() => document.fonts.ready);
  return page.locator(region.app.selector).screenshot({ animations: "disabled" });
};
const anyOnly = {
  async setup({ page }, region, kind = "all") {
    const show = async name => { if (kind !== "all") await page.locator('#next-side-panel [data-q30kind="' + name + '"]').click(); };
    await availableQuotes(page);
    assert.ok(await options(page) > 2, "the seeded Library fills Logged by or Label");
    await show(kind);
    const filled = await picture(page, region);
    await show("all");
    for (const pair of anyOnlyRoutes) await page.route(...pair);
    await page.reload();
    await ready(page);
    await availableQuotes(page);
    await show(kind);
    assert.ok(filled.equals(await picture(page, region)), "filling Logged by and Label must not change the locked filter picture");
  },
  verify: async ({ page }) => assert.equal(await options(page), 2, "Logged by and Label offer only Any"),
  async restore({ page }) {
    for (const pair of anyOnlyRoutes) await page.unroute(...pair);
    await page.reload();
    await ready(page);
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
      if (catalogStates[region.state] && region.id === "s03.dfz-z40-library." + region.state.slice(4)) {
        return wholeCatalog(region, catalogStates[region.state]);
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
    const verify = async args => {
      await availableQuotes(args.page);
      await anyOnly.verify(args);
      await verifyTemplate({ ...args, selector: region.app.selector, template });
    };
    if (kind === "all") return { ...anyOnly, setup: args => anyOnly.setup(args, region), query: {}, label: "seeded Library filters, Show all, no people or labels", verify };
    // Reached by clicking the kind, as the state book does; restore All after.
    return {
      query: {},
      label: "seeded Library filters, Show " + kind + ", no people or labels",
      setup: args => anyOnly.setup(args, region, kind),
      verify,
      async restore({ page }) {
        await page.locator('#next-side-panel [data-q30kind="all"]').click();
        await anyOnly.restore({ page });
      },
    };
  },
};
