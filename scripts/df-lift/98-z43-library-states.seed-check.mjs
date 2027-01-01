/* global document, localStorage, sessionStorage */
import assert from "node:assert/strict";

// DF-43: independent authorized read variants; the populated default is unchanged.
import { fixtureRoutes, ready, receiptOf } from "./z43-library-fixtures.mjs";
import { assertShown, proveShownNegativeControl } from "./shown-control.mjs";
const card = "[data-z43-status]";
const copy = {
  empty: ["Nothing in the Library yet",
    "Clips and quotes appear here once they are logged in VERA Research. Log one there, then place it from here.",
    "Open in VERA Research"],
  media: ["Pictures can’t be loaded right now",
    "Quote text and citations still work. A quote placed now gets a Need to Find background you can replace later."],
};
const scenarios = [
  { name: "empty", expect: "empty" },
  { name: "media", expect: "media" },
  { name: "quoteFailed", expect: null },
  { name: "noQuotes", expect: null },
  { name: "missing", expect: null },
  { name: "clipsFailed", expect: null },
  { name: "partial", expect: null },
  { name: "denied", expect: null },
  { name: "pictureDenied", expect: null },
];

const quoteContents = next => next.locator("[data-z42-card]").evaluateAll(nodes => nodes.map(node => ({ text: node.getAttribute("data-z42-text"), citation: node.querySelector('[data-df-node="0.0.1.2"]')?.textContent })));
const storage = next => next.evaluate(() => JSON.stringify([localStorage, sessionStorage]));

async function neutral(page) {
  assert.equal(await page.locator(card).count(), 0, "no Library status without catalog evidence");
  assert.equal(await page.locator('[data-q30state="denied"]').count(), 0, "no access-denied state");
}

async function assertCard(next, viewport, status) {
  const root = next.locator("#next-side-panel [data-fpanel] > " + card);
  assert.equal(await next.locator(card).count(), 1);
  assert.equal(await root.count(), 1, "card sits in the Library interior");
  assert.equal(await root.evaluate(node => node.parentElement.firstElementChild === node), true, "card leads the Library");
  assert.equal(await root.getAttribute("data-z43-status"), status);
  assert.equal(await root.getAttribute("data-q30state"), status);
  assert.equal(await root.getAttribute("role"), "status");
  assert.equal(await root.getAttribute("data-df-lift"), "z43-" + status);
  assert.equal(await root.getAttribute("data-df-variant"), viewport);
  assert.deepEqual((await root.locator(":scope > *").allTextContents()).map(text => text.trim()), copy[status]);
  const box = await root.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, "card is laid out");
  assert.equal(await root.locator("button").count(), status === "empty" ? 1 : 0);
  if (status === "empty") await assertShown(root.locator("button"), "Open in VERA Research");
  assert.equal(await root.locator("a, input, form, img, [onclick], [href]").count(), 0);
  return root;
}

async function inertButton(next, root, requests, saved) {
  const button = root.locator("button");
  assert.equal(await button.getAttribute("type"), "button");
  assert.equal(await button.getAttribute("data-fp-research"), "1");
  assert.equal(await button.getAttribute("data-z40-note"), "");
  const url = next.url(), before = requests.length, kept = await storage(next);
  // The Z72 float can cover this button, so activate it from the keyboard (#1221 re-brief).
  await button.focus();
  assert.equal(await button.evaluate(node => node === document.activeElement), true);
  assert.equal(await button.evaluate(node => node.ownerDocument.defaultView.getComputedStyle(node, "::after").content), '"Not available yet"');
  await button.press("Enter");
  await button.press("Space");
  assert.equal(next.url(), url, "the Research button does not navigate");
  assert.equal(requests.length, before, "the Research button makes no request");
  assert.equal(await storage(next), kept);
  assert.deepEqual((await receiptOf(next)).head, saved);
}

export default {
  id: "z43-library-states",
  setup({ inputs, report }) {
    assert.ok(report.research?.projectId, "seed has a Research Library");
    const regions = inputs.regions.regions.filter(region => region.id.includes("dfz-z43-"));
    assert.deepEqual(regions.map(region => region.state).sort(), ["s03.library-empty", "s03.library-unavailable"]);
    assert.ok(regions.every(region => region.status === "pending" && !region.app.unreachable));
    return { researchProjectId: report.research.projectId };
  },
  async afterLoad({ next, receipt, saved, responses, origin, projectId }, state) {
    assert.deepEqual(receipt.head, saved);
    assert.equal(receipt.libraryStatus, null, "a populated Library has no status card");
    assert.equal(receipt.libraryFootage.status, "available");
    assert.ok(receipt.libraryFootage.cards.length > 0, "seeded clips");
    const base = origin + "/authoring/research/" + projectId.toLowerCase() + "/projects/" + state.researchProjectId.toLowerCase() + "/quotes";
    const list = responses.find(response => response.url === base);
    assert.equal(list?.status, 200, "authorized quote list");
    const { quotes } = await list.response.json();
    assert.ok(quotes.length > 0, "seeded quotes");
    const picture = responses.find(response => response.url.startsWith(base + "/" + quotes[0].itemId.toLowerCase() + "/thumbnail?"));
    assert.ok(picture, "one quote picture read");
    assert.notEqual(picture.status, 503, "the seeded Research serves pictures");
    await neutral(next);
  },
  async perViewportStates({ next, url, viewport, size, requests, saved }) {
    await ready(next);
    const initial = await receiptOf(next);
    const origin = new URL(url).origin;
    const timelineId = initial.project.projectId, researchId = initial.libraryFootage.projectId;
    const quoteText = await quoteContents(next);
    assert.ok(quoteText.length && quoteText.every(q => q.text && q.citation), "authorized quote text and citations");
    const alternate = viewport === "1280x800" ? { name: "1024x768", width: 1024, height: 768 } : { name: "1280x800", width: 1280, height: 800 };
    for (const scenario of scenarios) {
      const routes = fixtureRoutes(origin, timelineId, researchId, scenario.name);
      for (const [match, handler] of routes) await next.route(match, handler);
      try {
        await next.goto(url);
        await ready(next);
        const receipt = await receiptOf(next);
        assert.deepEqual(receipt.head, saved);
        assert.equal(receipt.libraryStatus, scenario.expect, scenario.name);
        if (!scenario.expect) {
          await neutral(next);
          if (scenario.name === "denied") {
            assert.equal(await next.locator("[data-z41-card], [data-z42-card]").count(), 0, "denial exposes no catalog cards");
            assert.equal(receipt.libraryFootage.status, "unavailable");
            assert.equal(await next.locator("[data-z42-state]").getAttribute("data-z42-state"), "unavailable");
          }
          if (["missing", "pictureDenied"].includes(scenario.name)) {
            assert.deepEqual(await quoteContents(next), quoteText);
          }
          assert.equal(await next.locator("[data-fp-count]").isVisible(), true, "not a proven empty catalog");
        } else {
          const footage = await next.locator("[data-z41-card]").count();
          if (scenario.expect === "media") {
            assert.ok(footage > 0, "the banner keeps the Library's clips");
            assert.deepEqual(await quoteContents(next), quoteText);
          }
          let root = await assertCard(next, viewport, scenario.expect);
          const checkChrome = async () => {
            assert.equal(await next.locator("[data-fp-count]").isVisible(), scenario.expect !== "empty");
            if (scenario.expect === "empty") {
              assert.equal(await next.locator("[data-z41-card], [data-z42-card]").count(), 0);
              for (const label of ["Quotes", "Project footage"]) {
                assert.equal(await next.locator('#next-side-panel [data-fpanel] [aria-label="' + label + '"]').isVisible(), false);
              }
              await next.waitForFunction(() => document.querySelector("[data-foot-btn]")?.getAttribute("aria-label")?.startsWith("Library, empty."));
              assert.equal(await next.locator("[data-foot-btn] [data-fpcount]").textContent(), "0");
            }
          };
          await checkChrome();
          if (scenario.expect === "media") {
            await next.waitForFunction(() => /^Library, \d+ quotes and \d+ clips\./u.test(document.querySelector("[data-foot-btn]")?.getAttribute("aria-label") ?? ""));
          }
          if (scenario.expect === "empty") {
            await proveShownNegativeControl(root.locator("button"), "Open in VERA Research");
            await inertButton(next, root, requests, saved);
          }
          // The shell rebuilds the side panel at the breakpoint; the card follows with the right variant.
          const reads = requests.length;
          await next.setViewportSize({ width: alternate.width, height: alternate.height });
          await next.waitForFunction(v => document.querySelector("[data-z43-status]")?.getAttribute("data-df-variant") === v, alternate.name);
          await assertCard(next, alternate.name, scenario.expect);
          await checkChrome();
          await next.setViewportSize(size);
          await next.waitForFunction(v => document.querySelector("[data-z43-status]")?.getAttribute("data-df-variant") === v, viewport);
          root = await assertCard(next, viewport, scenario.expect);
          await checkChrome();
          assert.equal(await next.locator("[data-z41-card]").count(), footage);
          assert.equal(requests.length, reads, "resize makes no request");
          console.log("Z43 card rendered from catalog response:", scenario.name, "->", scenario.expect, viewport);
        }
      } finally {
        for (const [match, handler] of routes) await next.unroute(match, handler);
      }
      // Each variant starts from the same seed; explicitly demonstrate recovery after denial.
      await next.goto(url);
      await ready(next);
      const restored = await receiptOf(next);
      assert.deepEqual(restored.head, saved);
      assert.equal(restored.libraryStatus, null);
      await neutral(next);
      assert.deepEqual(await quoteContents(next), quoteText);
    }
    // Return to the seeded default page.
    await next.goto(url);
    await ready(next);
    assert.equal((await receiptOf(next)).libraryStatus, null);
    await neutral(next);
  },
  async empty({ next }) { await neutral(next); },
  async denied({ denied }) { await neutral(denied); },
};
