/* global document */
import assert from "node:assert/strict";

const selector = "[data-z42-card]";
const list = '[role="list"][aria-label="Quotes"]';
const ready = next => next.locator(list + '[data-z42-state="available"], ' + list + '[data-z42-state="unavailable"]').waitFor({ state: "attached", timeout: 30_000 });

// Independent saved-use expectation (current seeded quotes have no legacy
// ambiguous placements). Count each placement once, not each word or box.
function savedUses(saved, quote) {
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

async function assertCards(next, viewport, expected) {
  const actual = await next.locator(selector).evaluateAll(nodes => nodes.map(node => ({
    id: node.getAttribute("data-z42-card"), project: node.getAttribute("data-z42-project"),
    source: node.getAttribute("data-z42-source"), version: Number(node.getAttribute("data-z42-version")),
    text: node.querySelector("[data-q30excerpt]").textContent,
    speaker: node.querySelector("[data-q30who]").textContent,
    citation: node.querySelector("[data-q30cite]").textContent,
    uses: Number(node.getAttribute("data-z42-use-count")),
    variant: node.getAttribute("data-df-variant"), picture: node.getAttribute("data-z42-picture"),
    owner: node.parentElement.getAttribute("aria-label"),
    inert: [...node.querySelectorAll("button")].every(b => b.disabled && b.getAttribute("aria-disabled") === "true" && !b.draggable),
    unsafe: !!node.querySelector("img, video, audio, iframe, a[href], [draggable=true]"),
  })));
  assert.deepEqual(actual, expected.map(card => ({ ...card, variant: viewport, picture: "not-loaded",
    owner: "Quotes", inert: true, unsafe: false })));
}
export default {
  id: "z42-quotes",
  setup({ report, inputs }) {
    assert.ok(report.research?.projectId);
    const identities = Object.values(report.research.quotes);
    assert.equal(identities.length, 4);
    const regions = inputs.regions.regions.filter(r => r.id.startsWith("s03.dfz-z42-"));
    assert.equal(regions.length, 11);
    assert.ok(regions.every(r => r.status === "pending"));
    return { project: report.research.projectId, identities };
  },
  async afterLoad({ next, saved, receipt, responses, requests, origin, projectId, viewport }, state) {
    await ready(next);
    assert.equal(await next.locator(list).getAttribute("data-z42-state"), "available");
    const base = origin + "/authoring/research/" + projectId + "/projects";
    const projectResponse = responses.find(r => r.url === base && r.status === 200);
    assert.ok(projectResponse, "authorized Research project list");
    assert.ok((await projectResponse.response.json()).projects.some(p => p.id === state.project));
    const pages = responses.filter(r => r.url.startsWith(base + "/" + state.project + "/quotes?offset=") && r.status === 200);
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
      return { id: q.itemId, project: q.researchProjectId, source: q.sourceId, version: q.itemVersion,
        text: q.displayText || q.text, speaker: [q.speakerName, q.speakerTitle].filter(Boolean).join(" · "),
        citation: q.citationText || "", uses: savedUses(saved, q) };
    });
    assert.equal(new Set(state.expected.map(q => q.source)).size, 3, "two saved quotes share a source, not an identity");
    await assertCards(next, viewport, state.expected);
    const before = requests.length, url = next.url();
    await next.locator(selector + " button").evaluateAll(nodes => nodes.forEach(node => {
      node.click();
      const win = node.ownerDocument.defaultView;
      for (const key of ["Enter", " "]) node.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true }));
      node.dispatchEvent(new win.Event("dragstart", { bubbles: true, cancelable: true }));
    }));
    assert.equal(next.url(), url);
    assert.equal(requests.length, before);
    assert.deepEqual(receipt.head, saved);
    assert.ok(requests.every(r => r.method === "GET" && new URL(r.url).origin === origin));
  },
  // Earlier checks reload the page and wait only for the frame. Let the quote read
  // finish here, or the shell's resize check counts its requests as its own.
  async afterAllViewports({ next }) {
    await ready(next);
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
