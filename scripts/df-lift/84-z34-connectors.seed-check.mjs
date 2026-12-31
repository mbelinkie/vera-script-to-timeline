/* global document, getComputedStyle, requestAnimationFrame */
import assert from "node:assert/strict";
import { URL } from "node:url";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { matchesZ34, z34Plan, z34Variant } from "./z34-connectors.measure-state.mjs";
import { typedViewports, readyFrame, openTypedCopy, typeInside } from "./typed-bracket-fixture.mjs";
import { savedConnectors } from "../../packages/project-service-host/browser/next/z34-connector-data.js";

function canonical(saved) {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    console.log(JSON.stringify(projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8"))).rows));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" });
  return JSON.parse(output);
}

function assertOracle(saved, projected, ranges) {
  const observed = ranges.filter(r => r.kind !== "overlay");
  const expected = projected.flatMap(row => row.brackets.map(b => [
    row.blockId, b.slotId, b.payloadId, b.startTokenIndex, b.endTokenIndexExclusive, b.startTokenId, b.lastTokenId,
  ]));
  assert.deepEqual(observed.map(r => [
    r.rowId, r.occurrenceId, r.payloadId, r.start, r.end, r.startTokenId, r.lastTokenId,
  ]).sort(), expected.sort(), "all saved primary brackets match canonical");
  for (const range of observed) {
    const row = projected.find(r => r.blockId === range.rowId);
    assert.equal(range.ordinal, row.slots.find(slot => slot.slotId === range.occurrenceId).humanOrdinal);
    assert.deepEqual(range.appearances.map(a => [a.start, a.end, a.startTokenId]),
      row.appearances.filter(a => a.slotId === range.occurrenceId).map(a =>
        [a.startTokenIndex, a.endTokenIndexExclusive, a.startTokenId]));
  }
  const overlays = projected.flatMap(row => row.overlays.flatMap(event => {
    if (event.startTokenIndex === null || event.endTokenIndex === null || event.humanOrdinal === null) return [];
    const start = event.timing.start.anchor, end = event.timing.end.anchor;
    const startOffset = event.startTokenIndex + Number(start.affinity === "after");
    const endOffset = event.endTokenIndex + Number(end.affinity === "after");
    if (endOffset <= startOffset) return [];
    return [[row.blockId, event.overlayEventId, event.payloadId, event.humanOrdinal, start.tokenId, end.tokenId]];
  }));
  assert.deepEqual(ranges.filter(r => r.kind === "overlay").map(r => [
    r.rowId, r.occurrenceId, r.payloadId, r.ordinal, r.startTokenId, r.lastTokenId,
  ]).sort(), overlays.sort(), "all exact saved overlay word ranges match canonical");
  for (const range of ranges) {
    const row = saved.document.activeDraft.blocks.find(row => row.id === range.rowId);
    assert.equal(row.type, "narration");
    assert.ok(row.tokens.some(token => token.id === range.startTokenId && token.spoken !== false));
    assert.ok(row.tokens.some(token => token.id === range.lastTokenId && token.spoken !== false));
  }
}

async function assertLive({ next, saved, viewport }, ranges, state = "default") {
  await next.locator('#next-doc-body[data-df-variant="' + viewport + '"]').waitFor();
  await next.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const actual = await next.evaluate(async ({ savedDocument, ranges }) => {
    const { savedConnectors } = await import("/next/z34-connector-data.js");
    const root = document.getElementById("z20-script");
    const row = id => [...root.children].find(el => el.getAttribute("data-z20-block") === id);
    // Measure effective zoom independently of the geometry oracle below. The
    // document body alone owns r36's zoom; neither the page nor its surrounding
    // chrome may inherit it, and both columns must inherit it exactly once.
    const docBody = document.getElementById("next-doc-body");
    const outside = ["html", "body", "#next-frame", '[data-product-nav="1"]',
      "#next-z10-header", "#next-z11-row2", "#next-body-row", "#next-page-scroller",
      "#next-script-change", "#next-script-panel", "#next-narration", "#next-side-panel",
      '[data-df-lift="z40-library-header"]', '[data-df-lift="z40-library-shell"]', "#next-footer"];
    const scale = {
      outside: outside.map(selector => ({
        selector, zooms: [...document.querySelectorAll(selector)].map(el => el.currentCSSZoom),
      })),
      body: docBody.currentCSSZoom,
      localBody: Number(getComputedStyle(docBody).zoom),
      root: root.currentCSSZoom,
      directMount: root.parentElement === docBody,
      rows: [...root.querySelectorAll("[data-z20-row-kind]")].map(el => ({
        id: el.getAttribute("data-z20-block"), zoom: el.currentCSSZoom,
        cells: [...el.children].filter(cell => cell.hasAttribute("data-z20-mount")).map(cell => ({
          side: cell.getAttribute("data-z20-mount"), zoom: cell.currentCSSZoom,
        })),
      })),
    };
    const cap = [...root.querySelectorAll("[data-z34-cap]")].map(el => ({
      id: el.getAttribute("data-z34-cap"), token: el.getAttribute("data-z34-token"),
      edge: el.getAttribute("data-overlay-cap"), row: el.closest("[data-leftcell]").getAttribute("data-leftcell"),
      size: el.getAttribute("data-df-variant"), tag: el.tagName, inProse: Boolean(el.closest("[data-prose]")),
      text: el.textContent, glyph: getComputedStyle(el.firstElementChild, "::after").content,
      visible: el.getBoundingClientRect().width > 0,
      zoom: el.currentCSSZoom,
    }));
    // r36 geometry: the pin sits 3px below the cap the lane starts from, and the
    // dot ends on the card's left edge; a card's slot (Z35's insertion gap and the
    // card, moved down by this region's offset) never sits higher than 14px above its cap.
    const geometry = [...root.querySelectorAll("[data-z34-lane]")].map(el => {
      const right = el.parentElement, cell = right.getBoundingClientRect();
      const id = el.getAttribute("data-z34-lane");
      const card = [...right.children].find(node => node.getAttribute("data-next-card-slot") === id);
      const gap = card.previousElementSibling, offset = gap?.previousElementSibling;
      const cap = document.getElementById("cap-" + id) ??
        root.querySelector('[data-z22-cap="start"][data-z22-slot="' + id + '"]');
      const capTop = cap.getBoundingClientRect().top - cell.top;
      const dot = el.children[5].getBoundingClientRect();
      const zoom = right.currentCSSZoom;
      return { id, pinTop: parseFloat(el.style.top), capTop: capTop / zoom,
        zone: gap?.getAttribute("data-z35-card-gap"), offset: offset?.getAttribute("data-z34-offset"),
        anchorTop: (gap.getBoundingClientRect().top - cell.top) / zoom,
        dotRight: Math.round((dot.right - card.getBoundingClientRect().left) / zoom) };
    });
    const endpoints = ranges.map(range => {
      const block = row(range.rowId);
      const left = [...block.children].find(el => el.getAttribute("data-z20-mount") === "left");
      const words = [...left.querySelectorAll("[data-prose] [data-w]")];
      return { id: range.occurrenceId,
        first: words.filter(word => word.getAttribute("data-w") === range.startTokenId).length,
        last: words.filter(word => word.getAttribute("data-w") === range.lastTokenId).length };
    });
    const expectedLanes = ranges.flatMap(range => {
      const block = row(range.rowId);
      const right = [...block.children].find(el => el.getAttribute("data-z20-mount") === "right");
      const cards = [...right.children].filter(el => el.getAttribute("data-slot") === range.occurrenceId);
      if (cards.length !== 1) return [];
      const cell = right.getBoundingClientRect(), card = cards[0].getBoundingClientRect();
      const scale = right.currentCSSZoom;
      return card.height > 0 && card.width > 0 && Math.round((card.left - cell.left) / scale) >= 25
        ? [range.occurrenceId] : [];
    });
    const lane = [...root.querySelectorAll("[data-z34-lane]")].map(el => ({
      id: el.getAttribute("data-z34-lane"), row: el.parentElement.getAttribute("data-rowid"),
      start: el.getAttribute("data-z34-start"), last: el.getAttribute("data-z34-last"),
      payload: el.getAttribute("data-z34-payload"), size: el.getAttribute("data-df-variant"),
      appearance: el.getAttribute("data-z34-appearance"),
      text: el.textContent, children: el.children.length, width: el.getBoundingClientRect().width,
      zoom: el.currentCSSZoom,
    }));
    return { projection: savedConnectors(savedDocument), cap, lane, expectedLanes, endpoints, geometry, scale };
  }, { savedDocument: saved.document, ranges });
  const expectedZoom = state === "text-small" ? 0.8 : 1;
  const assertZoom = (value, expected, label) => {
    assert.ok(Number.isFinite(value) && Math.abs(value - expected) < 1e-6,
      state + " " + viewport + ": " + label + " zoom expected " + expected + ", got " + value);
  };
  for (const { selector, zooms } of actual.scale.outside) {
    assert.equal(zooms.length, 1, "unique unscaled shell: " + selector);
    assertZoom(zooms[0], 1, selector);
  }
  assert.ok(actual.scale.directMount, "script remains a direct child of the document body");
  assertZoom(actual.scale.body, expectedZoom, "document body");
  assertZoom(actual.scale.localBody, expectedZoom, "document body computed CSS");
  assertZoom(actual.scale.root, expectedZoom, "script root");
  assert.ok(actual.scale.rows.length > 0, "real saved rows mounted");
  for (const row of actual.scale.rows) {
    assertZoom(row.zoom, expectedZoom, row.id);
    assert.deepEqual(row.cells.map(cell => cell.side), ["left", "right"], row.id);
    for (const cell of row.cells) assertZoom(cell.zoom, expectedZoom, row.id + " " + cell.side);
  }
  for (const lane of actual.lane) assertZoom(lane.zoom, expectedZoom, lane.id + " lane");
  assert.deepEqual(actual.projection, ranges, "real browser projection from all saved rows");
  assert.deepEqual(actual.endpoints, ranges.map(range => ({ id: range.occurrenceId, first: 1, last: 1 })),
    "all saved ranges resolve to unique real rendered words in the matching row");
  const expectedCaps = ranges.filter(r => r.kind === "overlay").flatMap(r => [
    { id: r.occurrenceId, token: r.startTokenId, edge: "open", row: r.rowId, size: viewport,
      tag: "SPAN", inProse: true, text: "", glyph: '"│' + r.ordinal + '"', visible: true },
    { id: r.occurrenceId, token: r.lastTokenId, edge: "close", row: r.rowId, size: viewport,
      tag: "SPAN", inProse: true, text: "", glyph: '"' + r.ordinal + '│"', visible: true },
  ]);
  const sortCaps = items => items.sort((a, b) => (a.id + a.edge).localeCompare(b.id + b.edge));
  const observedCaps = actual.cap.map(({ zoom, ...cap }) => {
    assertZoom(zoom, expectedZoom, cap.id + " " + cap.edge);
    return cap;
  });
  assert.deepEqual(sortCaps(observedCaps), sortCaps(expectedCaps),
    "actual saved overlay caps at " + viewport);
  assert.deepEqual(actual.lane.map(l => l.id).sort(), actual.expectedLanes.sort(),
    "lanes only for real uniquely mounted card targets");
  for (const lane of actual.lane) {
    const range = ranges.find(r => r.occurrenceId === lane.id);
    assert.deepEqual([lane.row, lane.start, lane.last, lane.payload, lane.appearance, lane.size, lane.text, lane.children],
      [range.rowId, range.startTokenId, range.lastTokenId, range.payloadId, String(range.start), viewport, String(range.ordinal), 6]);
    assert.ok(lane.width > 0);
  }
  for (const g of actual.geometry) {
    assert.equal(g.zone, g.id, "a lane's card opens with Z35's insertion gap");
    assert.equal(g.offset, g.id, "the alignment offset sits above that gap");
    assert.ok(Math.abs(g.pinTop - Math.round(g.capTop + 3)) <= 0, "pin 3px below its cap: " + JSON.stringify(g));
    assert.ok(g.anchorTop >= g.capTop - 14 - 0.5, "no card slot above its cap's line: " + JSON.stringify(g));
    assert.ok(g.dotRight >= 1, "the dot reaches the card: " + JSON.stringify(g));
  }
}

async function typedResizeCases(context) {
  const { next, origin, saved: seed } = context;
  const errors = [], writes = [];
  const pageerror = error => errors.push(error.message);
  const request = req => { if (req.method() !== "GET") writes.push(req.url()); };
  next.on("pageerror", pageerror);
  next.on("request", request);
  try {
    for (const size of typedViewports) for (const kind of ["primary", "overlay"]) {
      for (const edge of ["startTokenId", "lastTokenId"]) {
        const copy = await openTypedCopy(context, size);
        const ranges = savedConnectors(copy.head.document);
        let chosen;
        for (const range of ranges) {
          if ((range.kind === "overlay") !== (kind === "overlay")) continue;
          const row = copy.head.document.activeDraft.blocks.find(block => block.id === range.rowId);
          const token = row.tokens.find(t => t.id === range[edge]);
          if (!token || !/^[a-z]{3,}[.,;:!?]?$/iu.test(token.value)) continue;
          const prose = next.locator(`[data-prose="${row.id}"][contenteditable=true]`);
          const lane = next.locator(`[data-z34-lane="${range.occurrenceId}"]`);
          if (await prose.count() !== 1 || await lane.count() !== 1) continue;
          chosen = { range, row, token, prose, lane }; break;
        }
        assert.ok(chosen, "seed has a visible writable " + kind + " lane with an editable " + edge);
        const { range, row, token, prose, lane } = chosen;
        const root = await next.locator("#z20-script").elementHandle();
        const originalProse = await prose.elementHandle();
        const typed = await typeInside(next, prose, row, token);
        const typedHead = await copy.read();
        const live = typedHead.document.activeDraft.blocks.find(block => block.id === row.id);
        assert.equal(live.text, typed);
        assert.ok(live.tokens.some(t => t.id === token.id && t.value !== token.value), "typed token kept its saved identity");
        const before = writes.length;
        const other = typedViewports.find(v => v.width !== size.width);
        for (const target of [other, size]) {
          await next.setViewportSize(target);
          const viewport = target.width + "x" + target.height;
          // Assert the exact same live mount, not a fresh page that would
          // conceal the pre-blur lane disappearance.
          await next.evaluate(async () => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          });
          assert.ok(await root.evaluate(el => el.isConnected && el === document.getElementById("z20-script")));
          assert.ok(await originalProse.evaluate(el => el.isConnected && el === document.activeElement));
          assert.equal(await lane.count(), 1, kind + " " + edge + " survives " + viewport);
          assert.deepEqual(await lane.evaluate(el => [el.dataset.z34Start, el.dataset.z34Last,
            el.dataset.z34Payload, el.dataset.dfVariant]),
          [range.startTokenId, range.lastTokenId, range.payloadId, viewport]);
          assert.equal(await next.locator(`[data-z34-offset="${range.occurrenceId}"]`).count(), 1);
          assert.equal(await prose.textContent(), typed);
          await assertLive({ next, saved: copy.head, viewport }, ranges);
          assert.equal(writes.length, before, "resize never saves");
        }
        assert.deepEqual((await copy.read()).document, typedHead.document);
        await next.reload();
        await next.locator(readyFrame).waitFor({ timeout: 30_000 });
        assert.equal(await prose.textContent(), typed);
        assert.equal(await lane.count(), 1, "saved lane remains after reload");
        await assertLive({ next, saved: typedHead, viewport: size.width + "x" + size.height },
          savedConnectors(typedHead.document));
        await originalProse.dispose();
        await root.dispose();
        assert.deepEqual(errors, [], kind + " " + edge + " page errors");
      }
    }
  } finally {
    next.off("pageerror", pageerror);
    next.off("request", request);
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(readyFrame).waitFor({ timeout: 30_000 });
  }
}

// r36 enter and focusCard (#1529): the card reached last, by pointer or keyboard, is the lit one.
async function keyboardFocusCase({ next }) {
  const lit = () => next.evaluate(() =>
    [...document.querySelectorAll("[data-z34-lit]")].map(el => el.getAttribute("data-z34-lane")));
  // Two neighbouring cards with their own lanes, both in view once the first is scrolled up.
  const pairs = await next.evaluate(() => {
    const cards = [...document.querySelectorAll("#z20-script [data-next-card-slot]")]
      .filter(el => el.tabIndex === 0 && document.querySelector('[data-z34-lane="' + el.getAttribute("data-next-card-slot") + '"]'));
    return cards.slice(1).map((el, i) => [cards[i], el])
      .filter(([a, b]) => a.parentElement === b.parentElement &&
        b.getBoundingClientRect().bottom - a.getBoundingClientRect().top < 420)
      .map(pair => pair.map(el => el.getAttribute("data-next-card-slot")));
  });
  assert.ok(pairs.length > 0, "seed has two neighbouring cards with connectors");
  const [first, second] = pairs[0];
  const card = id => next.locator('#z20-script [data-next-card-slot="' + id + '"]');
  const at = id => card(id).evaluate(el => ({ hovered: el.matches(":hover"),
    focused: el === document.activeElement, within: el.contains(document.activeElement) }));
  await card(first).evaluate(el => el.scrollIntoView({ block: "start" }));
  await next.evaluate(() => document.getElementById("next-page-scroller").scrollBy(0, -60));
  await card(first).hover({ position: { x: 4, y: 4 } });
  assert.deepEqual(await lit(), [first], "the hovered card's connector");
  await card(first).focus();
  assert.deepEqual(await lit(), [first], "the hovered and focused card's connector");
  let reached = false;
  for (let i = 0; i < 20 && !reached; i++) {
    await next.keyboard.press("Tab");
    reached = (await at(second)).focused;
  }
  assert.ok(reached, "Tab reaches the next card");
  assert.equal((await at(first)).hovered, true, "the pointer still rests on the first card");
  assert.deepEqual(await lit(), [second], "keyboard focus moves the highlight off the hovered card");
  await next.keyboard.press("Tab");
  assert.equal((await at(second)).within, true, "the next Tab stop is inside the second card");
  assert.equal((await at(first)).hovered, true);
  assert.deepEqual(await lit(), [second], "a focused button keeps its own card lit");
  await next.mouse.move(0, 0);
  assert.deepEqual(await lit(), [second], "leaving the first card keeps the focused one");
  await card(first).hover({ position: { x: 4, y: 4 } });
  assert.deepEqual(await lit(), [first], "a card the pointer enters afterwards takes the highlight");
  await next.mouse.move(0, 0);
  await next.evaluate(() => document.activeElement?.blur());
  assert.deepEqual(await lit(), [], "nothing hovered or focused");
}

async function assertState(context, ranges, state) {
  const { next, saved } = context;
  await assertLive(context, ranges, state);
  const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
  assert.deepEqual(receipt.head, saved);
  assert.ok(await next.locator('[data-prose][data-df-lift="z21-prose-' + state + '"]').count() > 0,
    "the real narration state, not merely a cap template");
}

export default {
  id: "z34-connectors",
  async setup({ saved, report }) {
    const ranges = savedConnectors(saved.document);
    assertOracle(saved, canonical(saved), ranges);
    assert.ok(ranges.some(r => r.rowId === report.allRows.c3 && r.kind === "overlay"), "seed has C3 overlay range");
    assert.ok(ranges.some(r => r.rowId === report.allRows.nrq30 && r.kind === "footage"), "seed has real cutaway range");
    return { ranges };
  },
  async afterLoad(context, { ranges }) { await assertLive(context, ranges); },
  async beforeResize({ next }) {
    return next.locator("#z20-script").elementHandle();
  },
  async resized(context, { ranges }, root) {
    assert.ok(await root.evaluate(node => node.isConnected && node === document.getElementById("z20-script")));
    await assertLive(context, ranges);
  },
  async afterResize(_context, _state, root) { await root.dispose(); },
  async perViewportStates(context, { ranges }) {
    const { next, inputs, viewport, size, url, frame, requests, frames, origin } = context;
    const owned = inputs.regions.regions.filter(region => matchesZ34(region));
    assert.equal(owned.length, 9, "complete Z34 cap/state matrix and the three lane pins");
    try {
      for (const state of ["default", "text-small", "thumbs-off"]) {
        const regions = owned.filter(region => z34Variant(region) === state);
        assert.equal(regions.length, state === "default" ? 5 : 2);
        const plan = z34Plan(regions[0]);
        assert.ok(plan);
        const target = new URL(url);
        for (const [key, value] of Object.entries(plan.query)) target.searchParams.set(key, value);
        requests.length = 0;
        for (const reload of [false, true]) {
          if (reload) await next.reload();
          else await next.goto(target.href);
          await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
          assert.equal(next.url(), target.href, "state query survives navigation and reload");
          await assertState(context, ranges, state);
          for (const region of regions) {
            // DF-34 lock (#1149): Text small waits on measured exact-size evidence (#1449).
            assert.equal(region.status, state === "text-small" ? "pending" : "locked");
            assert.equal(await next.locator(region.app.selector).count(), 1);
            await z34Plan(region).verify({ page: next, viewport });
          }
        }
        // In-place resize replaces the shell but must retain the saved script
        // mount and its state. A load-only zoom adapter would fail this check.
        const root = await next.locator("#z20-script").elementHandle();
        let body = await next.locator("#next-doc-body").elementHandle();
        const beforeResize = requests.length, beforeFrames = frames.length;
        try {
          const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
          for (const variant of [alternate, viewport]) {
            const [width, height] = variant.split("x").map(Number);
            const resizedContext = { ...context, viewport: variant, size: { width, height } };
            await next.setViewportSize(resizedContext.size);
            await assertState(resizedContext, ranges, state);
            assert.ok(await root.evaluate(node => node.isConnected && node === document.getElementById("z20-script")),
              "responsive shell preserves the real script root");
            assert.ok(await body.evaluate(node => !node.isConnected), "responsive shell was replaced");
            await body.dispose();
            body = await next.locator("#next-doc-body").elementHandle();
            assert.equal(next.url(), target.href);
          }
          assert.equal(requests.length, beforeResize, "state resize makes no project requests");
          assert.equal(frames.length, beforeFrames, "state resize makes no frame reads");
        } finally {
          await root.dispose();
          await body.dispose();
        }
        assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
      }
    } finally {
      await next.setViewportSize(size);
      await next.goto(url);
      await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    }
    assert.equal(next.url(), url);
    await assertState(context, ranges, "default");
    await keyboardFocusCase(context);
    await next.evaluate(() => document.getElementById("next-page-scroller").scrollTo(0, 0));
    assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
  },
  async afterStates(context) { await typedResizeCases(context); },
  async empty({ next }) { assert.equal(await next.locator("[data-z34-cap], [data-z34-lane], [data-z34-offset]").count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z34-cap], [data-z34-lane], [data-z34-offset]").count(), 0); },
};
