/* global NodeFilter, document, getComputedStyle, URL, PointerEvent, requestAnimationFrame */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { typedViewports, readyFrame, openTypedCopy, typeInside, liveWordCenter } from "./typed-bracket-fixture.mjs";
import { bracketEndpoints } from "../../packages/project-service-host/browser/next/z22-data.js";

// DF-52 (#1159): drag start, move, drop, Escape, the arrow keys and Undo, on a
// copy of the seeded script (the seed itself stays unchanged).
const frame = "#next-frame";
// Wait for the next paint opportunity, not a hardware-dependent timeout.
const previewFrame = next => next.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));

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

// Read actual cap adjacency, not the original data-z22-token attribute,
// which deliberately remains the saved identity until the writer redraws.
const adjacentWord = (cap, edge) => cap.evaluate((el, edge) => {
  const step = edge === "start" ? "nextElementSibling" : "previousElementSibling";
  for (let node = el[step]; node; node = node[step]) {
    const word = node.dataset.w ?? node.querySelector("[data-w]")?.dataset.w;
    if (word !== undefined) return word;
  }
  return null;
}, edge);

async function typedDragCases(context) {
  const { next, origin, saved: seed } = context;
  const errors = [], commands = [];
  const pageerror = error => errors.push(error.message);
  const request = req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/authoring/command") {
      commands.push(req.postDataJSON().command);
    }
  };
  next.on("pageerror", pageerror);
  next.on("request", request);
  try {
    for (const size of typedViewports) for (const scenario of ["opening", "closing", "merged-target"]) {
      const copy = await openTypedCopy(context, size);
      let chosen;
      // Use a real still, with its own distinct endpoints and two ordinary
      // interior words. Prove the edited drop target is initially unsplit.
      for (const row of copy.head.document.activeDraft.blocks) {
        if (row.type !== "narration" || row.state !== "active" || row.plainDirection) continue;
        const spoken = row.tokens.filter(t => t.spoken !== false);
        const all = bracketEndpoints(row);
        for (const bracket of all) {
          const a = bracket.startTokenIndex, b = bracket.endTokenIndexExclusive;
          const slot = row.primaryVisualSequence.slots.find(s => s.id === bracket.slotId);
          if (slot?.payload?.pictureKind !== "image" || b - a < 4 ||
              all.some(other => other !== bracket && other.startTokenIndex < b && other.endTokenIndexExclusive > a) ||
              ![a, a + 1, a + 2, b - 1].every(i => /^[a-z]{3,}$/iu.test(spoken[i].value))) continue;
          const prose = next.locator(`[data-prose="${row.id}"][contenteditable=true]`);
          if (await prose.count() !== 1 || await prose.locator(`[data-w="${spoken[a + 1].id}"]`).count()) continue;
          chosen = { row, bracket, spoken, prose }; break;
        }
        if (chosen) break;
      }
      assert.ok(chosen, "synthetic seed has a unique still with an unsplit interior target");
      const { row, bracket, spoken, prose } = chosen;
      const a = bracket.startTokenIndex, b = bracket.endTokenIndexExclusive;
      const cap = edge => prose.locator(`[data-z22-cap="${edge}"][data-z22-slot="${bracket.slotId}"]`);
      const edge = scenario === "opening" ? "end" : "start";
      const edited = spoken[scenario === "opening" ? a : scenario === "closing" ? b - 1 : a + 1];
      const ownCap = await cap(edge === "start" ? "end" : "start").elementHandle();
      const root = await next.locator("#z20-script").elementHandle();
      const typed = await typeInside(next, prose, row, edited);
      const typedHead = await copy.read();
      const live = typedHead.document.activeDraft.blocks.find(block => block.id === row.id);
      assert.equal(live.text, typed);
      const words = live.tokens.filter(t => t.spoken !== false);
      assert.deepEqual(words.map(t => t.id), spoken.map(t => t.id), "interior insertion preserves token identities");
      assert.ok(await ownCap.evaluate(el => el.isConnected));
      assert.ok(await root.evaluate(el => el.isConnected && el === document.getElementById("z20-script")));
      const count = await prose.locator("span").count();
      const undo = await undoTitle(next);
      const commandCount = commands.length;
      const target = scenario === "opening" ? b - 2 : a + 1;
      await cap(edge).scrollIntoViewIfNeeded();
      await next.mouse.move(...await center(cap(edge)));
      await next.mouse.down();
      await next.mouse.move(...await liveWordCenter(prose, words[target]));
      await previewFrame(next);
      assert.equal(await adjacentWord(cap(edge), edge), words[target].id, scenario + " visible preview");
      assert.equal(await adjacentWord(cap(edge === "start" ? "end" : "start"), edge === "start" ? "end" : "start"),
        words[edge === "start" ? b - 1 : a].id, "opposite edited endpoint stays attached");
      const wash = prose.locator(`[data-z52-wash="${bracket.slotId}"]`);
      assert.equal(await wash.count(), 1);
      assert.equal(await wash.locator("[data-z22-cap]").count(), 2);
      assert.ok(await prose.evaluate(el => document.activeElement === el), "drag keeps typing focus");
      assert.equal(commands.length, commandCount, "preview does not write");
      if (scenario === "merged-target") {
        await next.mouse.move(...await liveWordCenter(prose, words[a + 2]));
        await previewFrame(next);
        assert.equal(await adjacentWord(cap(edge), edge), words[a + 2].id, "shifted neighbor");
        await next.mouse.move(...await liveWordCenter(prose, words[target]));
        await previewFrame(next);
        assert.equal(await adjacentWord(cap(edge), edge), edited.id, "return to edited merged word");
        await saved(next, () => next.mouse.up());
        await next.waitForFunction(el => !el.isConnected, root);
        const dropped = await copy.read();
        assert.equal(bracketOf(dropped, row.id, bracket.slotId).startTokenIndex, target);
        assert.equal(bracketOf(dropped, row.id, bracket.slotId).endTokenIndexExclusive, b);
        assert.deepEqual(commands.slice(commandCount).filter(c => c.kind === "set_visual_range"),
          [{ kind: "set_visual_range", blockId: row.id, slotId: bracket.slotId,
            startTokenId: edited.id, endTokenId: words[b - 1].id }]);
        assert.equal(await undoTitle(next), "Undo Adjust visual range (Cmd/Ctrl+Z)");
        await saved(next, () => next.keyboard.press("ControlOrMeta+z"));
        const undone = await copy.read();
        assert.deepEqual(undone.document, typedHead.document, "range Undo preserves the saved typing");
      } else {
        await next.keyboard.press("Escape");
        await next.mouse.up();
        await next.mouse.move(0, 0);
        assert.equal(await adjacentWord(cap("start"), "start"), spoken[a].id);
        assert.equal(await adjacentWord(cap("end"), "end"), spoken[b - 1].id);
        assert.equal(await prose.locator("span").count(), count, "cancel restores merged runs");
        assert.equal(await prose.textContent(), typed);
        assert.ok(await prose.evaluate(el => document.activeElement === el), "cancel retains typing focus");
        assert.equal(await undoTitle(next), undo);
        assert.deepEqual((await copy.read()).document, typedHead.document);
        assert.equal(commands.length, commandCount, "cancel makes no authoring command");
      }
      await next.reload();
      await next.locator(readyFrame).waitFor({ timeout: 30_000 });
      assert.equal(await prose.textContent(), typed, "typed edit survives reload");
      await root.dispose();
      await ownCap.dispose();
      assert.deepEqual(errors, [], scenario + " at " + size.width + " page errors");
    }
  } finally {
    next.off("pageerror", pageerror);
    next.off("request", request);
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(readyFrame).waitFor({ timeout: 30_000 });
  }
}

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
  async afterStates(context) {
    const { next, page, origin, saved: seed } = context;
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
    const wordCenter = i => next.locator(`[data-prose="${row.id}"]`).evaluate((prose,token) => {
      const walker = document.createTreeWalker(prose,NodeFilter.SHOW_TEXT);
      let start = token.startOffset;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (start >= node.length) { start -= node.length; continue; }
        const range = document.createRange();
        range.setStart(node,start);
        range.setEnd(node,start+token.value.length);
        if (range.toString() !== token.value) throw new Error("wrong drag target");
        const box = range.getClientRects()[0];
        return [box.x+box.width/2, box.y+box.height/2];
      }
      throw new Error("no drag target");
    }, spoken[i]);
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

    // Drag start and move: the bracket follows the word under the pointer; nothing is saved yet.
    const paragraph = next.locator(`[data-prose="${row.id}"]`);
    const beforeDrag = await paragraph.locator("span").count();
    const startAt = await center(next.locator(cap));
    await next.mouse.move(...startAt);
    await next.mouse.down();
    await next.mouse.move(...await wordCenter(bracket.startTokenIndex + 1), { steps: 4 });
    await previewFrame(next);
    const index = id => spoken.findIndex(token => token.id === id);
    assert.equal(index(await startWord(next, cap)), bracket.startTokenIndex + 1, JSON.stringify(bracket));
    assert.equal(await wash.count(), 1);
    // Escape cancels: the bracket goes back and Undo is still empty.
    await next.keyboard.press("Escape");
    await next.mouse.up();
    assert.equal(await startWord(next, cap), spoken[bracket.startTokenIndex].id);
    assert.deepEqual((await fixture(page, `/authoring/projects/${copyId}/document`)).document, original.document);
    assert.equal(await paragraph.locator("span").count(), beforeDrag, "Escape restores merged runs");
    assert.equal(await undoTitle(next), "Nothing to undo in this session");

    // Synchronous pointer burst in the real editor: no cap movement until
    // the frame, then only the newest sample. Cancel without persisting.
    const down = () => next.locator(cap).evaluate(node =>
      node.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 77, button: 0, bubbles: true, cancelable: true })));
    const burst = (points, release = false) => next.locator(cap).evaluate((node, { points, release }) => {
      for (const [clientX, clientY] of points) document.dispatchEvent(new PointerEvent("pointermove", {
        pointerId: 77, clientX, clientY, bubbles: true, cancelable: true }));
      let after = node.nextElementSibling;
      while (after && after.dataset.w === undefined) after = after.querySelector("[data-w]") ?? after.nextElementSibling;
      const beforeFrame = after?.dataset.w ?? null;
      if (release) document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 77, bubbles: true, cancelable: true }));
      return beforeFrame;
    }, { points, release });
    const initial = spoken[bracket.startTokenIndex].id;
    const first = bracket.startTokenIndex + 1, last = bracket.startTokenIndex + 2;
    await down();
    assert.equal(await burst([await wordCenter(first), await wordCenter(last)]), initial, "no synchronous preview in burst");
    await previewFrame(next);
    assert.equal(await startWord(next, cap), spoken[last].id, "latest sample wins");
    await next.keyboard.press("Escape");
    assert.equal(await startWord(next, cap), initial);
    assert.deepEqual((await fixture(page, `/authoring/projects/${copyId}/document`)).document, original.document);

    // Drop before the queued frame: flush the final sample and write exactly
    // one command with the actual latest saved IDs.
    const commands = [];
    const onCommand = request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/authoring/command") commands.push(request.postDataJSON().command);
    };
    next.on("request", onCommand);
    try {
      await saved(next, async () => {
        await down();
        assert.equal(await burst([await wordCenter(first), await wordCenter(last)], true), initial);
      });
      assert.deepEqual(commands, [{ kind: "set_visual_range", blockId: row.id, slotId: bracket.slotId,
        startTokenId: spoken[last].id, endTokenId: spoken[bracket.endTokenIndexExclusive - 1].id }]);
    } finally { next.off("request", onCommand); }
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
    assert.equal(await next.locator(cap).getAttribute("data-z52-focus"), "");
    const focusedStyles = await next.locator(cap).evaluate(node => [getComputedStyle(node),
      getComputedStyle(node, "::after")].map(style => [style.color, style.fontFamily, style.cursor, style.pointerEvents]));
    for (const [color, font, cursor, pointer] of focusedStyles) {
      assert.equal(color, "rgb(36, 79, 105)");
      assert.match(font, /monospace/iu);
      assert.equal(cursor, "ew-resize");
      assert.equal(pointer, "auto");
    }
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

    // Typed but not yet redrawn (DF-50 redraws when focus leaves the script): a drag
    // still lands on the word under the pointer, also past the typed letters in the same run.
    const typedAfter = spoken[bracket.startTokenIndex + 1];
    await paragraph.evaluate((prose,token) => {
      const walker = document.createTreeWalker(prose,NodeFilter.SHOW_TEXT);
      let at = token.endOffset;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (at > node.length) { at -= node.length; continue; }
        prose.focus();
        document.getSelection().collapse(node,at);
        return;
      }
      throw new Error("no caret target");
    }, typedAfter);
    await next.keyboard.type("zq");
    const typed = await paragraph.textContent();
    assert.ok(typed.includes(typedAfter.value + "zq"), typed);
    const shifted = await paragraph.evaluate((prose,value) => {
      const walker = document.createTreeWalker(prose,NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode, at = node.data.indexOf(value + "zq");
        if (at < 0) continue;
        // The next word after the typed letters and the space.
        const rest = node.data.slice(at + value.length + 2), skip = rest.length - rest.trimStart().length;
        const word = /^\S+/u.exec(rest.trimStart());
        if (!word) break;
        const range = document.createRange();
        range.setStart(node,at + value.length + 2 + skip);
        range.setEnd(node,at + value.length + 2 + skip + word[0].length);
        const box = range.getClientRects()[0];
        return [box.x+box.width/2, box.y+box.height/2];
      }
      return null;
    }, typedAfter.value);
    await next.mouse.move(...await center(next.locator(cap)));
    await next.mouse.down();
    await next.mouse.move(...await wordCenter(bracket.startTokenIndex + 1), { steps: 4 });
    await previewFrame(next);
    assert.equal(index(await startWord(next, cap)), bracket.startTokenIndex + 1, "drag after typing");
    if (shifted) {
      await next.mouse.move(...shifted, { steps: 4 });
      await previewFrame(next);
      assert.equal(index(await startWord(next, cap)), bracket.startTokenIndex + 2, "drag past typed letters");
    }
    await next.keyboard.press("Escape");
    await next.mouse.up();
    assert.equal(await startWord(next, cap), spoken[bracket.startTokenIndex].id);
    assert.equal(await paragraph.textContent(), typed, "Escape keeps the typed letters");
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await typedDragCases(context);
  },
};
