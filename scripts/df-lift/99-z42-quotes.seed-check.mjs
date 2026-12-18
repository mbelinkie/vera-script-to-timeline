import assert from "node:assert/strict";
import { URL } from "node:url";

const selector = "[data-z42-card]";
const list = '[role="list"][aria-label="Quotes"]';
const ready = next => next.locator(list + '[data-z42-state="available"], ' + list + '[data-z42-state="unavailable"]').waitFor({ state: "attached", timeout: 30_000 });

// Independent saved-use expectation (current seeded quotes have no legacy
// ambiguous placements). Count each placement once, not each word or box.
export function savedUses(saved, quote) {
  const uses = new Set();
  for (const row of saved.document.activeDraft.blocks) {
    if (row.type !== "narration") continue;
    for (const token of row.tokens ?? []) {
      const p = token.researchQuoteProvenance;
      if (p?.researchProjectId === quote.researchProjectId && p.researchQuoteId === quote.itemId) uses.add(p.useId);
    }
    for (const event of row.overlayEvents ?? []) {
      const box = event.quoteBox;
      if (box?.researchProjectId === quote.researchProjectId && box.researchQuoteId === quote.itemId) uses.add(box.researchQuoteUseId || row.id);
    }
  }
  return uses.size;
}

// Independently expected fixture identities and usage; no design ids in the DOM.
export function expectedQuoteStates(report) {
  const variant = report.quoteVariant ?? "default";
  assert.ok(["default", "quote-gazette", "library-unavailable"].includes(variant));
  const quotes = report.research.quotes;
  assert.deepEqual(Object.keys(quotes).sort(), ["Q-0031", "Q-0032", "Q-0033", "Q-0034"]);
  assert.equal(new Set(Object.values(quotes).map(q => q.id)).size, 4);
  assert.equal(quotes["Q-0031"].sourceId, quotes["Q-0032"].sourceId);
  assert.equal(new Set(Object.values(quotes).map(q => q.sourceId)).size, 3);
  return Object.entries(quotes).map(([key, q]) => ({ ...q,
    uses: variant === "quote-gazette" && ["Q-0031", "Q-0032"].includes(key) ? 1 : 0,
    picture: key === "Q-0034" ? "missing" : variant === "library-unavailable" ? "unavailable" : "available",
  }));
}

async function assertCards(next, viewport, expected) {
  const actual = await next.locator(selector).evaluateAll(async nodes => Promise.all(nodes.map(async node => ({
    id: node.getAttribute("data-z42-card"), project: node.getAttribute("data-z42-project"),
    source: node.getAttribute("data-z42-source"), version: Number(node.getAttribute("data-z42-version")),
    text: node.querySelector("[data-q30excerpt]").textContent,
    speaker: node.querySelector("[data-q30who]").textContent,
    citation: node.querySelector("[data-q30cite]").textContent,
    uses: Number(node.getAttribute("data-z42-use-count")),
    variant: node.getAttribute("data-df-variant"), picture: node.getAttribute("data-z42-picture"),
    owner: node.parentElement.getAttribute("aria-label"),
    controls: [...node.querySelectorAll("button")].every(b => !b.disabled && !b.draggable &&
      (b.hasAttribute("data-q30place") ? b.getAttribute("aria-disabled") === null && !b.hasAttribute("data-z42-unwired") :
        b.getAttribute("aria-disabled") === "true" && b.hasAttribute("data-z42-unwired"))),
    pictureDecoded: await (async () => {
      const span = node.querySelector("[data-q30cardpic]");
      const background = span.style.backgroundImage;
      if (!background) return false;
      const match = /^url\("(blob:[^"]+)"\)$/u.exec(background);
      const view = node.ownerDocument.defaultView;
      const style = view.getComputedStyle(span);
      const column = span.nextElementSibling;
      if (!match || node.querySelector("img") || style.backgroundImage !== background ||
          style.backgroundSize !== "cover" || !column ||
          view.getComputedStyle(column).display !== "grid" ||
          view.getComputedStyle(column).gap !== "3px") return false;
      const image = new node.ownerDocument.defaultView.Image();
      image.src = match[1];
      await image.decode();
      return image.naturalWidth > 0 && image.naturalHeight > 0;
    })(),
    extraImage: !!node.querySelector("img"),
    unsafe: !!node.querySelector("video, audio, iframe, a[href], [draggable=true]"),
  }))));
  assert.deepEqual(actual, expected.map(card => ({ ...card, variant: viewport,
    pictureDecoded: card.picture === "available", extraImage: false, owner: "Quotes", controls: true, unsafe: false })));
}
export default {
  id: "z42-quotes",
  setup({ report, inputs }) {
    assert.ok(report.research?.projectId);
    const identities = expectedQuoteStates(report);
    assert.equal(identities.length, 4);
    const regions = inputs.regions.regions.filter(r => r.id.startsWith("s03.dfz-z42-"));
    assert.equal(regions.length, 11);
    assert.ok(regions.every(r => ["pending", "locked"].includes(r.status)));
    return { project: report.research.projectId, identities };
  },
  async afterLoad({ next, saved, receipt, responses, requests, origin, projectId, viewport, reload }, state) {
    await ready(next);
    const base = origin + "/authoring/research/" + projectId + "/projects";
    const listState = await next.locator(list).getAttribute("data-z42-state");
    if (listState !== "available") {
      // Diagnose the real synthetic browser's catalog/thumbnail traffic without
      // logging identifiers, URLs, headers, bodies, or enrollment credentials.
      const category = url => {
        if (url === origin + "/authoring/account") return "account";
        if (url === base) return "projects";
        if (url.startsWith(base + "/") && url.includes("/thumbnail?")) return "thumbnail";
        if (url.startsWith(base + "/") && url.includes("/quotes?")) return "quotes";
        return null;
      };
      const traffic = Object.fromEntries(["account", "projects", "quotes", "thumbnail"].map(kind => [kind, {
        requests: requests.filter(r => category(r.url) === kind).length,
        statuses: responses.filter(r => category(r.url) === kind).map(r => r.status),
      }]));
      console.error("Z42 seeded catalog failure:", JSON.stringify({ viewport, reload, listState,
        renderedCards: await next.locator(selector).count(), traffic }));
    }
    assert.equal(listState, "available");
    const projectResponse = responses.find(r => r.url === base && r.status === 200);
    assert.ok(projectResponse, "authorized Research project list");
    assert.ok((await projectResponse.response.json()).projects.some(p => p.id === state.project));
    // Row 2 (Z11) reads the same catalog for the Library count: count each page once.
    const pages = [...new Map(responses.filter(r => r.url.startsWith(base + "/" + state.project + "/quotes?offset=") && r.status === 200)
      .map(r => [r.url, r])).values()];
    assert.ok(pages.length, "authorized quote catalog");
    const quotes = (await Promise.all(pages.map(r => r.response.json()))).flatMap(p => p.quotes);
    assert.deepEqual(new Set(quotes.map(q => q.itemId)), new Set(state.identities.map(q => q.id)));
    const ordered = [...quotes].sort((a, b) => (Number.isFinite(Date.parse(b.createdAt)) ? new Date(b.createdAt).toISOString() : "").localeCompare(Number.isFinite(Date.parse(a.createdAt)) ? new Date(a.createdAt).toISOString() : "") ||
      (a.sourceTitle || a.speakerName || "Research quote").localeCompare(b.sourceTitle || b.speakerName || "Research quote", undefined, { sensitivity: "base" }) ||
      a.itemId.localeCompare(b.itemId));
    state.expected = ordered.map(q => {
      const identity = state.identities.find(i => i.id === q.itemId);
      assert.equal(q.researchProjectId, state.project);
      assert.equal(q.sourceId, identity.sourceId);
      assert.equal(q.itemVersion, identity.version);
      assert.equal(savedUses(saved, q), identity.uses, "saved quote use, not inferred from the card");
      if (q.sourceKind === "offline" && q.sourceSubtype === "interview") {
        assert.equal(q.citationText, "Reyes, Tom. Personal interview. 12 Oct. 2026.",
          "the seeded interview includes both parts of the r36 citation");
      }
      return { id: q.itemId, project: q.researchProjectId, source: q.sourceId, version: q.itemVersion,
        text: q.displayText || q.text, speaker: [q.speakerName, q.speakerTitle].filter(Boolean).join(q.sourceKind === "offline" && q.sourceSubtype === "interview" ? ", " : " · "),
        citation: q.citationText || "", uses: identity.uses, picture: identity.picture };
    });
    assert.equal(new Set(state.expected.map(q => q.source)).size, 3, "two saved quotes share a source, not an identity");
    await assertCards(next, viewport, state.expected);
    for (const card of state.expected) {
      const pictureUrl = base + "/" + state.project + "/quotes/" + card.id + "/thumbnail?version=" + card.version;
      const status = card.picture === "available" ? 200 : card.picture === "missing" ? 404 : 403;
      assert.ok(responses.some(r => r.url === pictureUrl && r.status === status), "verified thumbnail response " + card.id);
    }
    const quotesFilter = next.locator('#next-side-panel [data-q30kind="quotes"]');
    const allFilter = next.locator('#next-side-panel [data-q30kind="all"]');
    await quotesFilter.click();
    assert.equal(await quotesFilter.getAttribute("aria-checked"), "true");
    assert.equal(await next.locator(selector + ":not([data-z40-hidden])").count(), 4);
    assert.equal(await next.locator("[data-z41-card]:not([data-z40-hidden])").count(), 0);
    const search = next.locator("#next-side-panel [data-fp-q]");
    await search.fill("Harbour office");
    assert.equal(await next.locator(selector + ":not([data-z40-hidden])").count(), 2);
    await search.fill("");
    assert.equal(await next.locator(selector + ":not([data-z40-hidden])").count(), 4);
    await allFilter.click();
    assert.equal(await allFilter.getAttribute("aria-checked"), "true");
    const before = requests.length, url = next.url();
    await next.locator(selector + " button:not([data-q30place])").evaluateAll(nodes => nodes.forEach(node => {
      node.click();
      const win = node.ownerDocument.defaultView;
      for (const key of ["Enter", " "]) node.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true }));
      node.dispatchEvent(new win.Event("dragstart", { bubbles: true, cancelable: true }));
    }));
    // The Place affordance is now intentionally wired; exercise cancellation,
    // not an actual write, in Z42's card-only check.
    await next.locator(selector + " [data-q30place]").first().click();
    const placement = next.locator("[data-q30dlg]");
    await placement.waitFor({ state: "visible" });
    await placement.locator("[data-q30cancel]").click();
    await placement.waitFor({ state: "detached" });
    assert.equal(next.url(), url);
    assert.equal(requests.length, before);
    assert.deepEqual(receipt.head, saved);
    assert.ok(requests.every(r => r.method === "GET" && new URL(r.url).origin === origin));
  },
  async resized({ next, viewport }, state) {
    await assertCards(next, viewport, state.expected);
  },
  async empty({ next }) {
    await ready(next);
    assert.equal(await next.locator(selector).count(), 0, "no arbitrary project selection in an empty Script");
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(selector).count(), 0);
  },
};
