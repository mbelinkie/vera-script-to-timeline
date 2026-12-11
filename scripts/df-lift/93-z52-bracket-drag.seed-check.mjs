/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bracketEndpoints } from "../../packages/project-service-host/browser/next/z22-data.js";

// DF-52 (#1159): drag start, move, drop, Escape, the arrow keys and Undo, on a
// copy of the seeded script (the seed itself stays unchanged).
const frame = "#next-frame";

async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
  return result.body;
}

const undoTitle = next => next.locator("#next-z11-row2 [data-undo]").getAttribute("title");
const bracketOf = (head, rowId, slotId) => bracketEndpoints(head.document.activeDraft.blocks.find(block => block.id === rowId))
  .find(bracket => bracket.slotId === slotId);
// One saved action: a new revision with nothing refused.
async function saved(next, run) {
  await next.evaluate(async () => { globalThis.z52Edits = (await import("/next/app.js")).currentEdits; });
  const from = await next.evaluate(() => globalThis.z52Edits().revision);
  await run();
  await next.waitForFunction(from => {
    const state = globalThis.z52Edits();
    return state.message || state.save === "saved" && state.revision > from;
  }, from, { timeout: 15_000 });
  assert.equal(await next.evaluate(() => globalThis.z52Edits().message), "");
  await next.locator(frame + '[data-state="ready"]').waitFor();
}
const center = async locator => {
  const box = await locator.boundingBox();
  return [box.x + box.width / 2, box.y + box.height / 2];
};
// The word the start bracket stands before (Z22 puts ⟦ right before its word or its highlight).
const startWord = (next, cap) => next.locator(cap).evaluate(node => {
  let after = node.nextElementSibling;
  while (after && after.dataset.w === undefined) after = after.querySelector("[data-w]") ?? after.nextElementSibling;
  return after?.dataset.w ?? null;
});

export default {
  id: "z52-bracket-drag",
  async afterLoad({ next }) {
    // The seeded session is a writable local Producer: every bracket is a control.
    const caps = next.locator("#z20-script [data-z22-cap]");
    assert.ok(await caps.count() > 0);
    assert.equal(await next.locator("#z20-script [data-z22-cap]:not([data-z52-drag])").count(), 0);
    assert.deepEqual(await caps.first().evaluate(cap => [cap.getAttribute("tabindex"), cap.getAttribute("contenteditable"),
      getComputedStyle(cap).cursor, getComputedStyle(cap).pointerEvents]), ["0", "false", "ew-resize", "auto"]);
    assert.equal(await next.locator("[data-z52-wash]").count(), 0);
  },
  async afterStates({ next, page, origin, saved: seed }) {
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title, clientRequestId: randomUUID(), document: copy });
    const original = await fixture(page, `/authoring/projects/${copyId}/document`);
    // A still with at least three words, so its start can move in by one and two words.
    let row, bracket;
    for (const block of original.document.activeDraft.blocks) {
      if (block.type !== "narration") continue;
      const kinds = new Map((block.primaryVisualSequence?.slots ?? []).map(slot => [slot.id, slot.payload?.pictureKind]));
      // Its start is its own: a cutaway's parent can share a start with its first child.
      const all = bracketEndpoints(block);
      bracket = all.find(item => item.endTokenIndexExclusive - item.startTokenIndex >= 3 && kinds.get(item.slotId) !== "clip" &&
        all.every(other => other === item || (other.startTokenIndex !== item.startTokenIndex &&
          (other.startTokenIndex > item.startTokenIndex + 2 || other.endTokenIndexExclusive <= item.startTokenIndex))));
      if (bracket) { row = block; break; }
    }
    assert.ok(row, "the seed has a still bracket over three words");
    const spoken = row.tokens.filter(token => token.spoken !== false);
    const cap = `[data-prose="${row.id}"] [data-z22-cap="start"][data-z22-slot="${bracket.slotId}"]`;
    const word = i => next.locator(`[data-prose="${row.id}"] [data-w="${spoken[i].id}"]`);
    const wash = next.locator(`[data-z52-wash="${bracket.slotId}"]`);
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.goto(origin + "/next/?project=" + copyId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await next.locator(cap).scrollIntoViewIfNeeded();

    // Hover washes the range (r36 hoverSlot), and leaving clears it.
    await next.locator(cap).hover();
    assert.equal(await wash.count(), 1);
    assert.equal(await wash.evaluate(node => getComputedStyle(node).backgroundColor), "rgba(79, 154, 163, 0.2)");
    assert.ok(await wash.locator(cap.split(" ").at(-1)).count() === 1);
    await next.mouse.move(0, 0);
    assert.equal(await wash.count(), 0);

    // Hovering a bracket while typing in its row leaves the caret where it was (review of #1469).
    const caret = spoken[bracket.startTokenIndex + 1].endOffset;
    await next.locator(`[data-prose="${row.id}"]`).focus();
    await next.evaluate(async ([id, offset]) => {
      (await import("/next/z50-typing.js")).placeCaret(document.querySelector(`[data-prose="${id}"]`), offset);
    }, [row.id, caret]);
    await next.locator(cap).hover();
    await next.mouse.move(0, 0);
    await saved(next, () => next.keyboard.type("Q"));
    const typed = (await fixture(page, `/authoring/projects/${copyId}/document`)).document.activeDraft.blocks
      .find(block => block.id === row.id).text;
    assert.equal(typed, row.text.slice(0, caret) + "Q" + row.text.slice(caret));
    await saved(next, () => next.keyboard.press("ControlOrMeta+z"));
    await next.keyboard.press("Escape");
    await next.waitForFunction(id => !document.activeElement?.closest?.(`[data-prose="${id}"]`), row.id);
    assert.deepEqual((await fixture(page, `/authoring/projects/${copyId}/document`)).document, original.document);

    // Drag start and move: the bracket follows the word under the pointer; nothing is saved yet.
    const startAt = await center(next.locator(cap));
    await next.mouse.move(...startAt);
    await next.mouse.down();
    await next.mouse.move(...await center(word(bracket.startTokenIndex + 1)), { steps: 4 });
    const index = id => spoken.findIndex(token => token.id === id);
    assert.equal(index(await startWord(next, cap)), bracket.startTokenIndex + 1, JSON.stringify(bracket));
    assert.equal(await wash.count(), 1);
    // Escape cancels: the bracket goes back and Undo is still empty.
    await next.keyboard.press("Escape");
    await next.mouse.up();
    assert.equal(await startWord(next, cap), spoken[bracket.startTokenIndex].id);
    assert.deepEqual((await fixture(page, `/authoring/projects/${copyId}/document`)).document, original.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");

    // Drop: one saved set_visual_range, one Undo step.
    await saved(next, async () => {
      await next.mouse.move(...await center(next.locator(cap)));
      await next.mouse.down();
      await next.mouse.move(...await center(word(bracket.startTokenIndex + 2)), { steps: 4 });
      await next.mouse.up();
    });
    let head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(bracketOf(head, row.id, bracket.slotId).startTokenIndex, bracket.startTokenIndex + 2);
    assert.equal(bracketOf(head, row.id, bracket.slotId).endTokenIndexExclusive, bracket.endTokenIndexExclusive);
    assert.equal(await startWord(next, cap), spoken[bracket.startTokenIndex + 2].id);
    assert.equal(await undoTitle(next), "Undo Adjust visual range (Cmd/Ctrl+Z)");

    // Keyboard: a focused bracket draws r36's ring and washes its range; ← moves it one word and keeps focus.
    await next.locator(cap).focus();
    assert.deepEqual(await next.locator(cap).evaluate(node => {
      const style = getComputedStyle(node);
      return [style.outlineStyle, style.outlineWidth, style.outlineColor];
    }), ["solid", "2px", "rgb(184, 147, 63)"]);
    assert.equal(await wash.count(), 1);
    await saved(next, () => next.keyboard.press("ArrowLeft"));
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(bracketOf(head, row.id, bracket.slotId).startTokenIndex, bracket.startTokenIndex + 1);
    await next.waitForFunction(selector => document.activeElement?.matches(selector), cap);

    // Undo twice (keyboard) restores the exact saved original.
    await saved(next, () => next.keyboard.press("ControlOrMeta+z"));
    await saved(next, () => next.keyboard.press("ControlOrMeta+z"));
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(head.document, original.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");
    assert.equal(await startWord(next, cap), spoken[bracket.startTokenIndex].id);
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
};
