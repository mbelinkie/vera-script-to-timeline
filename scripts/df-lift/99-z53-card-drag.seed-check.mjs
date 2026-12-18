/* global document, NodeFilter */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { waitForAsync } from "./wait-async.mjs";
import { blankNarrationRow } from "../seed-design-script.mjs";
import { savedLibraryUses } from "../../packages/project-service-host/browser/next/z41-library-data.js";

const ready = '#next-frame[data-state="ready"]';
const transient = "[data-z53-ghost],[data-z53-line],[data-z53-words],[data-z53-source]";
const card = (row, payload) => `[data-rowid="${row}"] > [data-next-card-payload="${payload}"]`;
async function fixture(page, path, method = "GET", body) {
  const result = await page.evaluate(async ({ path, method, body }) => {
    const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { path, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + path + ": " + result.status);
  return result.body;
}
const state = next => next.evaluate(async () => (await import("/next/app.js")).currentEdits());
async function savedAfter(next, revision) {
  await waitForAsync(next, async revision => {
    const app = await import("/next/app.js"), state = app.currentEdits();
    // The redraw can capture the document before the save advances its revision.
    return state.message || state.save === "saved" && state.revision > revision &&
      app.currentProject()?.head.document === state.document;
  }, revision, { timeout: 15_000 });
  assert.equal((await state(next)).message, "");
}
async function originPoint(locator) {
  return locator.evaluate(node => {
    const r = node.getBoundingClientRect();
    for (const y of [.5, .25, .75, .1, .9]) for (const x of [.06, .15, .4, .8, .95]) {
      const left = r.left + r.width * x, top = r.top + r.height * y;
      const hit = document.elementFromPoint(left, top);
      const control = hit?.closest("button,a,input,select,textarea,[contenteditable=true],[role=button],[data-z52-drag]");
      if (hit && node.contains(hit) && (!control || control === node || node.hasAttribute("data-z41-card") &&
          control.matches("[data-ftitle],[data-fthumb]"))) return [left, top];
    }
    throw Error("No visible drag origin in real card " + node.outerHTML.slice(0, 150));
  });
}
// A scroll event cancels a drag, and the page scroller may scroll smoothly: wait until it stops.
const settle = next => next.evaluate(() => new Promise(done => {
  const scroller = document.getElementById("next-page-scroller");
  let last = scroller?.scrollTop, still = 0;
  const frame = () => {
    const now = scroller?.scrollTop;
    still = now === last ? still + 1 : 0;
    last = now;
    if (still >= 12) done(); else globalThis.requestAnimationFrame(frame);
  };
  globalThis.requestAnimationFrame(frame);
}));
async function drag(next, source, point, { cancel = false, feedback = "[data-z53-line]" } = {}) {
  // Any scroll cancels a drag, and holding the button near the scroller's top edge makes Chrome autoscroll, so
  // callers centre the destination. The script ends at the scroller's bottom, so a layout change of a few pixels
  // (hover controls, the dragged card's outline) can clamp the scroll position; leave room below the script.
  await next.evaluate(() => {
    const scroller = document.getElementById("next-page-scroller");
    if (!scroller.querySelector("[data-z53-check-spacer]")) {
      const spacer = document.createElement("div");
      spacer.setAttribute("data-z53-check-spacer", "");
      spacer.style.cssText = "height:600px;flex:none";
      scroller.append(spacer);
    }
    scroller.style.overflowAnchor = "none";
  });
  await settle(next);
  // Pressing a card focuses it, and focusing a partly clipped card scrolls, which cancels the drag.
  await source.evaluate(node => node.focus({ preventScroll: true }));
  // Hover first: the card reveals hover-only controls, so pick the drag origin from the hovered layout.
  await next.mouse.move(...await originPoint(source));
  const from = await originPoint(source), before = await state(next);
  await next.mouse.move(...from);
  await next.mouse.down();
  try {
    await next.mouse.move(...point, { steps: 8 });
    assert.equal(await next.locator("[data-z53-ghost]").count(), 1);
    assert.equal(await next.locator("[data-z53-source]").count(), 1);
    if (feedback) assert.ok(await next.locator(feedback).count() > 0);
    const during = await state(next);
    assert.equal(during.revision, before.revision);
    assert.deepEqual(during.undo, before.undo);
    if (cancel) await next.keyboard.press("Escape");
  } finally { await next.mouse.up(); }
  assert.equal(await next.locator(transient).count(), 0);
  if (cancel) {
    const after = await state(next);
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.document, before.document);
  } else {
    await savedAfter(next, before.revision);
    assert.equal((await state(next)).undo.length, before.undo.length + 1);
  }
}
// Scroll so the span between two elements is centred, keeping both away from the scroller's edges.
async function centreBetween(next, one, other) {
  const [a, b] = [await one.elementHandle(), await other.elementHandle()];
  await next.evaluate(([a, b]) => {
    const scroller = document.getElementById("next-page-scroller"), box = scroller.getBoundingClientRect();
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    scroller.scrollTop += (Math.min(ra.top, rb.top) + Math.max(ra.bottom, rb.bottom)) / 2 - (box.top + box.height / 2);
  }, [a, b]);
}
async function rowPoint(next, rowId) {
  await settle(next);
  return next.locator(`[data-rowid="${rowId}"]`).evaluate(node => {
    const r = node.getBoundingClientRect(), band = node.closest("[data-rowband]").getBoundingClientRect();
    // Inside the row and its band, and well inside the scroller: a button held near its edge autoscrolls.
    const view = document.getElementById("next-page-scroller").getBoundingClientRect();
    const x = r.left + r.width / 2, y = Math.max(band.top + 18, r.top + 18, view.top + 80);
    if (y > Math.min(r.bottom - 18, band.bottom - 18, view.bottom - 80) || !node.contains(document.elementFromPoint(x, y))) throw Error("Destination row not visible");
    return [x, y];
  });
}
async function selectWord(next, row) {
  const token = row.tokens.find(t => t.spoken !== false);
  assert.ok(token);
  return next.locator(`[data-prose="${row.id}"]`).evaluate((prose, token) => {
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
    let offset = 0;
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (token.startOffset >= offset && token.endOffset <= offset + text.length) {
        const range = document.createRange();
        range.setStart(text, token.startOffset - offset);
        range.setEnd(text, token.endOffset - offset);
        const selection = document.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
        const r = range.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      }
      offset += text.length;
    }
    throw Error("No committed spoken token range");
  }, token);
}
export default {
  id: "z53-card-drag",
  async afterLoad({ next }) {
    assert.ok(await next.locator("[data-z53-draggable]").count() > 0);
    assert.ok(await next.locator("[data-z53-library]").count() > 0);
    assert.equal(await next.locator(transient).count(), 0);
  },
  async afterStates({ next, page, origin, saved: seed, report }) {
    // Every mutation is on an independent saved fixture, never the shared seed.
    for (const [width, height] of [[1280, 800], [1024, 768]]) {
      const copyId = randomUUID(), copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
      copy.id = randomUUID();
      // The seed's only wordless rows are Research footage (cannot be saved by this host) and blank narration
      // rows holding one Research Still (cannot become wordless rows with several pictures). So add a blank
      // row before c3, the way the Add row control and "+ Visual" do, and give it three placeholder pictures.
      const blank = blankNarrationRow("z53-wordless-row");
      const command = async (document, body) => {
        const made = await fixture(page, "/authoring/command", "POST", { document, command: body, ...(body.kind === "create_row" ? {} : { expectedRowEditRevision: document.rowEditRevision ?? 0 }) });
        assert.equal(made.ok, true, body.kind + ": " + JSON.stringify(made.diagnostics ?? made));
        return made.document;
      };
      const blocks = copy.activeDraft.blocks, at = blocks.findIndex(b => b.id === report.allRows.c2);
      let prepared = await command(copy, { kind: "create_row", row: blank, destination: {
        sectionId: blocks.slice(0, at).reverse().find(b => b.type === "section")?.id ?? null,
        afterRowId: report.allRows.c2, beforeRowId: blocks[at + 1].id } });
      for (let i = 0; i < 3; i++) {
        prepared = await command(prepared, { kind: "add_visual_to_wordless_row", rowId: blank.id, payloadId: randomUUID(),
          slotId: randomUUID(), visualType: "onscreen_placeholder" });
      }
      await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: prepared.title, clientRequestId: randomUUID(), document: prepared });
      const path = `/authoring/projects/${copyId}/document`;
      const original = await fixture(page, path);
      await next.setViewportSize({ width, height });
      await next.goto(origin + "/next/?project=" + copyId);
      await next.locator(ready).waitFor({ timeout: 30_000 });
      const row = id => original.document.activeDraft.blocks.find(r => r.id === id);
      const blockOf = (doc, id) => doc.activeDraft.blocks.find(r => r.id === id);
      const wordlessPayloads = r => [r.payload, ...(r.additionalVisuals ?? []).map(v => v.payload)];
      // Real seed rows c1 and c3 are narrated rows; the row prepared above sits just before c3 and is wordless.
      const wordlessRow = row(blank.id), narrated = row(report.allRows.c3), selected = row(report.allRows.c1);
      assert.equal(wordlessRow.type, "visual_only"); assert.equal(narrated.type, "narration"); assert.equal(selected.type, "narration");
      const ids = wordlessPayloads(wordlessRow).map(p => p.payloadId);
      assert.equal(ids.length, 3);
      const last = ids[2];
      const lastCard = next.locator(card(wordlessRow.id, last));
      await lastCard.scrollIntoViewIfNeeded();
      await next.locator(`[data-rowid="${narrated.id}"]`).scrollIntoViewIfNeeded();
      const point = await rowPoint(next, narrated.id);
      // Cancel leaves the saved document untouched.
      await drag(next, lastCard, point, { cancel: true });
      assert.deepEqual((await fixture(page, path)).document, original.document);
      // Move a wordless card to a narrated row, where it is a real waiting occurrence.
      await drag(next, lastCard, point);
      let head = await fixture(page, path);
      const waiting = blockOf(head.document, narrated.id).unattachedVisuals.find(v => v.payload.payloadId === last);
      assert.ok(waiting, "the moved card waits on the narrated row");
      assert.deepEqual(wordlessPayloads(blockOf(head.document, wordlessRow.id)).map(p => p.payloadId), ids.slice(0, 2));
      const attach = next.locator(card(narrated.id, last) + " [data-z53-attach]");
      await attach.waitFor();
      assert.equal(await attach.and(next.getByRole("button", { name: "Attach to words", exact: true })).count(), 1);
      await attach.press("Enter");
      assert.equal(await attach.getAttribute("aria-pressed"), "true");
      assert.equal(await attach.textContent(), "Select words in this row");
      await next.keyboard.press("Escape");
      assert.equal(await attach.getAttribute("aria-pressed"), null);
      assert.equal(await attach.textContent(), "Attach to words");
      assert.equal(await attach.evaluate(node => document.activeElement === node), true);
      assert.deepEqual(await fixture(page, path), head, "keyboard arm and cancel do not change saved head");
      console.log("DF-81 Z53: waiting-card Attach to words, Enter arms, Escape cancels");
      // Same-row reorder from actual saved identities, not an ordinal or clip ID.
      const second = next.locator(card(wordlessRow.id, ids[1])), first = next.locator(card(wordlessRow.id, ids[0]));
      await first.evaluate(node => node.scrollIntoView({ block: "center" }));
      await settle(next);
      const firstBox = await first.boundingBox();
      await drag(next, second, [firstBox.x + firstBox.width / 2, firstBox.y + Math.min(16, firstBox.height / 4)]);
      head = await fixture(page, path);
      assert.deepEqual(wordlessPayloads(blockOf(head.document, wordlessRow.id)).map(p => p.payloadId), [ids[1], ids[0]]);
      // Move the waiting card from the narrated row back into the wordless row, the other supported direction.
      // (A saved Research Still cannot go there: wordless rows cannot keep its provenance, so the app refuses.)
      const waitingCard = next.locator(card(narrated.id, last));
      await centreBetween(next, waitingCard, next.locator(`[data-rowid="${wordlessRow.id}"]`));
      await drag(next, waitingCard, await rowPoint(next, wordlessRow.id));
      head = await fixture(page, path);
      const joined = wordlessPayloads(blockOf(head.document, wordlessRow.id));
      assert.equal(joined.length, 3);
      assert.deepEqual(joined.map(p => p.payloadId).sort(), [...ids].sort());
      assert.equal(blockOf(head.document, narrated.id).unattachedVisuals?.length ?? 0, 0);
      // Undo all three: exact saved fixture restored, including trims/coverage.
      for (let i = 0; i < 3; i++) {
        const before = await state(next);
        await next.keyboard.press("ControlOrMeta+z");
        await savedAfter(next, before.revision);
      }
      assert.deepEqual((await fixture(page, path)).document, original.document);
      // Authorized footage is copied onto an exact existing word selection.
      const library = next.locator('[data-z53-library][data-z41-script-count="0"]').first();
      // Centre the source inside the Library so its drag surface is clear of the panel controls.
      await next.locator(`[data-prose="${selected.id}"]`).evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
      await library.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
      const clipId = await library.getAttribute("data-z41-card"), projectId = await library.getAttribute("data-z41-project");
      const uses = doc => savedLibraryUses(doc).filter(use => use.clipId === clipId && use.projectId === projectId && use.surface === "script");
      const word = await selectWord(next, selected);
      await drag(next, library, word, { feedback: '[data-z53-words="on"]' });
      head = await fixture(page, path);
      assert.equal(uses(head.document).length, uses(original.document).length + 1);
      assert.equal(await next.locator(`[data-z41-card="${clipId}"]`).getAttribute("data-z41-script-count"), String(uses(head.document).length));
      await next.reload(); await next.locator(ready).waitFor({ timeout: 30_000 });
      assert.deepEqual((await state(next)).document, head.document);
    }
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(ready).waitFor({ timeout: 30_000 });
  },
  async empty({ next }) { assert.equal(await next.locator("[data-z53-draggable]").count(), 0); },
  async denied({ next }) { assert.equal(await next.locator("[data-z53-draggable],[data-z53-library]").count(), 0); },
};
