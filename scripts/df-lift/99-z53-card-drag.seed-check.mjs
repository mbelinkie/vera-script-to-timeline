/* global document, NodeFilter */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspectDragGeometry } from "./z53-seed-origin.mjs";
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
// All readiness work is before pointerdown: even a nested scroll cancels the gesture.
const readinessTimeout = 8_000;
const stableFrames = 12;
const nextFrame = next => next.evaluate(() => new Promise(done => {
  const timeout = globalThis.setTimeout(() => { globalThis.cancelAnimationFrame(frame); done(false); }, 500);
  const frame = globalThis.requestAnimationFrame(() => { globalThis.clearTimeout(timeout); done(true); });
}));
const settle = next => next.evaluate(({ timeout, frames }) => new Promise((done, reject) => {
  const scroller = document.getElementById("next-page-scroller");
  let last = scroller?.scrollTop, still = 0, handle;
  const timer = globalThis.setTimeout(() => {
    globalThis.cancelAnimationFrame(handle);
    reject(Error("Script scroller did not settle"));
  }, timeout);
  const frame = () => {
    const now = scroller?.scrollTop;
    still = now === last ? still + 1 : 0;
    last = now;
    if (still >= frames) { globalThis.clearTimeout(timer); done(); }
    else handle = globalThis.requestAnimationFrame(frame);
  };
  handle = globalThis.requestAnimationFrame(frame);
}), { timeout: readinessTimeout, frames: stableFrames });

async function readyEndpoints(next, source, { expected, word, selected = false, hover = false, pointer = null } = {}) {
  const deadline = Date.now() + readinessTimeout;
  let last, still = 0, snapshot;
  while (Date.now() < deadline) {
    snapshot = await source.evaluate(inspectDragGeometry, { expected, word, selected, pointer },
      { timeout: Math.max(1, deadline - Date.now()) });
    // A hovered control may replace the previously legal hit. Re-acquire and move
    // only before pressing; the actual current pointer must be legal on the next frame.
    if (hover && !snapshot.pointerLegal && snapshot.point) {
      pointer = snapshot.point;
      await next.mouse.move(...pointer);
      last = undefined; still = 0;
    } else {
      const valid = (hover ? snapshot.pointerLegal : snapshot.point) &&
        (!word || snapshot.destination) && (!selected || snapshot.selectionMatches && snapshot.wordPoint);
      const signature = JSON.stringify([snapshot.viewport, snapshot.source, snapshot.destination, snapshot.point, snapshot.wordPoint]);
      still = valid && signature === last ? still + 1 : 0;
      last = valid ? signature : undefined;
      if (still >= stableFrames) return { pointer: hover ? pointer : snapshot.point, wordPoint: snapshot.wordPoint };
    }
    if (!await nextFrame(next)) { last = undefined; still = 0; }
  }
  throw Error("Drag endpoints did not settle (no legal origin or selected-word hit): " +
    JSON.stringify({ expected, word: word?.selector, pointer, snapshot }));
}

async function drag(next, source, point, { cancel = false, feedback = "[data-z53-line]", library } = {}) {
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
  const options = library ? { expected: library.expected, word: library.word } : {};
  if (library) {
    // The Library and script have different scroll ancestors. Complete both scrolls
    // (and the spacer layout change) before selecting any words.
    await library.prose.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }), undefined, { timeout: readinessTimeout });
    await source.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }), undefined, { timeout: readinessTimeout });
  } else await settle(next);
  // Focus before selecting: focusing a partly clipped card may otherwise scroll or
  // clear the selection. Hover before selecting too, so hover-only controls can settle.
  await source.evaluate(node => node.focus({ preventScroll: true }));
  const initial = await readyEndpoints(next, source, options);
  await next.mouse.move(...initial.pointer);
  const hovered = library ? await readyEndpoints(next, source, { ...options, hover: true, pointer: initial.pointer }) : initial;
  if (library) await selectWord(library.prose, library.word);
  const before = await state(next);
  // Re-read the live range, both endpoint rects and actual pointer hit after selection.
  // No scroll, focus or unchecked move follows this check; Library uses its live word point.
  const final = await readyEndpoints(next, source, { ...options, selected: Boolean(library), hover: true, pointer: hovered.pointer });
  if (library) point = final.wordPoint;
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
async function selectWord(prose, token) {
  await prose.evaluate((prose, token) => {
    if (prose.textContent !== token.text) throw Error("Committed prose changed before selection");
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
        return;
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
      // Prepared as the seed's own project: the host edits only a script the caller may edit, and the copy isn't saved yet.
      const copyId = randomUUID(), copy = { ...structuredClone(seed.document), id: randomUUID() };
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
      prepared = JSON.parse(JSON.stringify(prepared).replaceAll(seed.document.projectId, copyId));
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
      const unused = next.locator('[data-z53-library][data-z41-script-count="0"]').first();
      const expected = await unused.evaluate(node => Object.fromEntries(
        ["data-z53-library", "data-z41-card", "data-z41-project", "data-z41-version", "data-z41-script-count"]
          .map(name => [name, node.getAttribute(name)])));
      const clipId = expected["data-z41-card"], projectId = expected["data-z41-project"];
      assert.ok(clipId && projectId && expected["data-z41-version"]);
      const library = next.locator(Object.entries(expected).map(([name, value]) => {
        assert.notEqual(value, null, "Missing Library identity: " + name);
        return `[${name}=${JSON.stringify(value)}]`;
      }).join(""));
      const uses = doc => savedLibraryUses(doc).filter(use => use.clipId === clipId && use.projectId === projectId && use.surface === "script");
      const token = selected.tokens.find(t => t.spoken !== false);
      assert.ok(token);
      const word = { selector: `[data-prose="${selected.id}"]`, text: selected.text,
        startOffset: token.startOffset, endOffset: token.endOffset };
      await drag(next, library, null, { feedback: '[data-z53-words="on"]',
        library: { expected, word, prose: next.locator(word.selector) } });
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
