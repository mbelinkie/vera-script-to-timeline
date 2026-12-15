/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// DF-51 (#1158): the visual menus on the seeded /next/ page, as an enrolled local Producer.
const frame = "#next-frame";
const menu = "#next-frame > [data-menu-pop]";

async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status + " " + JSON.stringify(result.body));
  return result.body;
}

const shown = next => next.locator(menu).evaluate(node => ({
  label: node.getAttribute("aria-label"), role: node.getAttribute("role"), template: node.getAttribute("data-df-lift"),
  heading: node.children[0].textContent,
  items: [...node.querySelectorAll("[role=menuitem]")].map(item => [item.children[0].children[0].textContent,
    item.getAttribute("data-z51-action") ?? (item.hasAttribute("data-z51-unwired") ? "unwired" : "?")]),
}));
const undoTitle = next => next.locator("#next-z11-row2 [data-undo]").getAttribute("title");
// One menu pick: wait for a new saved revision, failing with the writer's message if refused.
async function act(next, run) {
  await next.evaluate(async () => { globalThis.z51Edits = (await import("/next/app.js")).currentEdits; });
  const from = await next.evaluate(() => globalThis.z51Edits().revision);
  await run();
  await next.waitForFunction(from => {
    const state = globalThis.z51Edits();
    return state.message || state.save === "saved" && state.revision > from;
  }, from, { timeout: 15_000 });
  assert.equal(await next.evaluate(() => globalThis.z51Edits().message), "");
}

// The seed's first row (On Camera and a pinned Research footage cutaway) and the
// next row with a Still Image of its own, found by content, never by sample IDs.
const cameraRow = saved => saved.document.activeDraft.blocks.find(block => block.type === "narration" &&
  block.primaryVisualSequence?.slots.some(slot => slot.payload?.kind === "on_camera") &&
  block.primaryVisualSequence.slots.some(slot => slot.payload?.pictureKind === "clip" && slot.payload.researchClip));
const stillRow = saved => saved.document.activeDraft.blocks.find(block => block.type === "narration" &&
  block.primaryVisualSequence?.slots[0]?.payload?.pictureKind === "image" && !block.primaryVisualSequence.slots[0].payload.researchClip);

// Native pointer timing: no locator click retry on a detached trigger.
async function firstClickAfterTyping(next, row, trigger, head, { label, timing, close, action }) {
  const before = await head();
  const suffix = " z51probe";
  const prose = next.locator(`[data-prose="${row.id}"]`);
  const url = `**/authoring/projects/${before.document.projectId}/document`;
  let allowSave;
  const gate = new Promise(resolve => { allowSave = resolve; });
  const delayed = timing !== "settled";
  const handler = async route => {
    if (route.request().method() === "PUT") await gate;
    await route.continue();
  };
  if (delayed) await next.route(url, handler);
  const saved = () => next.waitForFunction(async ({ id, text, revision }) => {
    const state = (await import("/next/app.js")).currentEdits();
    return state.save === "saved" && state.revision > revision &&
      state.document.activeDraft.blocks.find(b => b.id === id)?.text === text;
  }, { id: row.id, text: row.text + suffix, revision: before.revision }, { timeout: 15_000 });
  const bound = async () => {
    const block = (await head()).document.activeDraft.blocks.find(b => b.id === row.id);
    assert.equal(block.text, row.text + suffix);
    const last = block.tokens.at(-1);
    assert.equal(last.value, suffix.trim());
    await next.waitForFunction(async ({ id, last }) => {
      const { locateWord } = await import("/next/narration-region.js");
      const point = locateWord(document.querySelector(`[data-prose="${id}"]`), last.id);
      return point?.node.data.slice(point.offset) === last.value;
    }, { id: row.id, last }, { timeout: 15_000 });
  };
  let down = false;
  try {
    await trigger.scrollIntoViewIfNeeded();
    await prose.evaluate(async el => {
      el.focus({ preventScroll: true });
      (await import("/next/z50-typing.js")).placeCaret(el, el.textContent.length);
    });
    const request = delayed ? next.waitForRequest(req => req.method() === "PUT" &&
      req.url().endsWith(`/authoring/projects/${before.document.projectId}/document`), { timeout: 15_000 }) : null;
    await next.keyboard.insertText(suffix);
    if (request) await request;
    else await saved(); // save already finished, but prose still owns focus
    assert.equal(await prose.evaluate(el => document.activeElement === el), true);
    // Typing may expand the row. Scroll while still editing, before the press.
    await trigger.scrollIntoViewIfNeeded();
    const box = await trigger.boundingBox();
    assert.ok(box, "menu trigger is visible before press");
    await trigger.evaluate(el => { globalThis.z51OriginalTrigger = el; });
    await next.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await next.mouse.down();
    down = true;
    assert.equal(await prose.evaluate(el => document.activeElement === el), false, "native pointerdown blurs the prose");
    if (timing === "held") {
      allowSave();
      await saved(); // pointerdown -> blur -> save -> pointerup -> click
      assert.equal(await trigger.evaluate(el => el === globalThis.z51OriginalTrigger), true);
    }
    if (close === "cancel") await next.mouse.move(5, 5);
    await next.mouse.up();
    down = false;
    if (close !== "cancel") {
      await next.locator(menu).waitFor({ state: "visible" });
      assert.equal((await shown(next)).label, label);
      assert.equal(await trigger.getAttribute("aria-expanded"), label === "Add a visual" ? null : "true");
    }
    allowSave();
    await saved(); // also covers click opening while PUT is still held
    assert.equal((await head()).document.activeDraft.blocks.find(b => b.id === row.id).text, row.text + suffix);
    if (close !== "cancel") {
      assert.equal((await shown(next)).label, label);
      assert.equal(await trigger.evaluate(el => el === globalThis.z51OriginalTrigger), true);
    }
    if (action) {
      await act(next, action);
      await next.locator(menu).waitFor({ state: "detached" });
      await bound();
      assert.equal(await next.evaluate(() => globalThis.z51Edits().undo.length), 2);
      const acted = (await head()).document;
      if (label === "Still Image actions") {
        assert.equal(acted.activeDraft.blocks.find(b => b.id === row.id).primaryVisualSequence.slots[0].payload.pictureKind,
          "unresolved_visual");
      } else {
        const addRowId = await trigger.getAttribute("data-addvisual");
        assert.notDeepEqual(acted.activeDraft.blocks.find(b => b.id === addRowId),
          before.document.activeDraft.blocks.find(b => b.id === addRowId));
      }
      await act(next, () => next.keyboard.press("ControlOrMeta+z"));
      await bound();
    } else if (close === "escape") {
      await next.keyboard.press("Escape");
      await bound();
      await next.waitForFunction(() => {
        const old = globalThis.z51OriginalTrigger;
        const attr = old.hasAttribute("data-vmore") ? "data-vmore" : "data-addvisual";
        return document.activeElement !== old && document.activeElement?.getAttribute(attr) === old.getAttribute(attr);
      });
      assert.equal(await trigger.evaluate(el => document.activeElement === el), true);
    } else if (close === "outside") {
      await next.mouse.click(5, 5);
      await bound();
      assert.equal(await trigger.evaluate(el => document.activeElement === el), false);
    } else {
      await bound(); // canceled gesture must not strand the dirty snapshot
    }
    assert.equal(await next.locator(menu).count(), 0);
    assert.equal(await next.evaluate(() => globalThis.z51Edits().undo.length), 1);
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    await next.waitForFunction(async id => {
      const app = await import("/next/app.js");
      return app.currentProject().head.document === app.currentEdits().document &&
        document.querySelector(`[data-prose="${id}"]`)?.textContent === app.currentEdits().document.activeDraft.blocks.find(b => b.id === id).text;
    }, row.id, { timeout: 15_000 });
    assert.deepEqual((await head()).document, before.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");
  } finally {
    allowSave();
    if (down) await next.mouse.up();
    if (delayed) await next.unroute(url, handler);
  }
}

function standaloneCards(saved) {
  const cards = [];
  for (const row of saved.document.activeDraft.blocks.filter(b => b.type === "visual_only" && b.state !== "excluded")) {
    [row, ...(row.additionalVisuals ?? [])].forEach((item, index) => {
      const p = item.payload;
      const pin = item.researchClip ?? p?.researchClip;
      const footage = p?.pictureKind === "clip" || p?.pictureKind === "unresolved_visual" && pin?.researchProjectId && pin?.clipId;
      const graphic = p?.pictureKind === "graphic";
      const kind = footage ? "Footage" : graphic ? "Graphic" : p?.kind === "undefined" ? "Visual Undefined" :
        p?.researchQuotePicture ? null : p?.pictureKind === "unresolved_visual" && p.source?.wantedPictureKind !== undefined
          ? { image: "Still Image", capture: "Web Capture" }[p.source.wantedPictureKind]
          : { image: "Still Image", capture: "Web Capture", intentional_placeholder: "Onscreen Placeholder",
            unresolved_visual: "Need to Find" }[p?.pictureKind];
      if (kind) cards.push({ rowId: row.id, id: footage || graphic ? (index ? p.payloadId : row.id) : p.payloadId, kind });
    });
  }
  return cards;
}

async function occurrenceMenus(next, saved, rowId, waitingId, head) {
  const check = async (rowId, id, kind) => {
    const trigger = next.locator(`#z20-script [data-rowid="${rowId}"] [data-vmore="${id}"]`);
    assert.deepEqual(await trigger.evaluate(button => [...button.attributes].map(a => a.name).filter(name => /unwired/u.test(name))), []);
    await trigger.click();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    const state = await shown(next);
    assert.equal(state.label, kind + " actions");
    assert.equal(state.heading, state.label);
    assert.ok(!state.items.some(([label]) => label === "Reselect range"));
    return state;
  };
  const waiting = await check(rowId, waitingId, "Onscreen Placeholder");
  assert.ok(waiting.items.some(([label, action]) => label === "Delete" && action === "delete"));
  await next.locator(menu + ' [data-z51-action="type"]').click();
  assert.ok((await shown(next)).items.some(([label, action]) => label === "Visual Undefined" && action === "unwired"));
  await act(next, () => next.locator(menu + ' [data-z51-action="change:needfind"]').click());
  const waitingPayload = (await head()).document.activeDraft.blocks.find(b => b.id === rowId).unattachedVisuals.find(v => v.slotId === waitingId).payload;
  assert.equal(waitingPayload.pictureKind, "unresolved_visual");
  await act(next, () => next.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await head()).document, saved.document);
  const standalone = standaloneCards(saved);
  assert.ok(standalone.length, "seed contains a supported standalone card");
  for (const { rowId, id, kind } of standalone) {
    const state = await check(rowId, id, kind);
    assert.ok(state.items.every(([, action]) => action === "unwired"));
    await next.keyboard.press("Escape");
  }
}

export default {
  id: "z51-visual-menus",
  async afterLoad({ next, saved }) {
    const row = cameraRow(saved);
    const camera = row.primaryVisualSequence.slots.find(slot => slot.payload?.kind === "on_camera");
    const trigger = next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore="${camera.id}"]`);
    // The card's ⋯ and + Visual are wired: no "Not available yet" marker.
    assert.deepEqual(await trigger.evaluate(button => [...button.attributes].map(a => a.name).filter(name => /unwired/u.test(name))), []);
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    const add = next.locator(`#z20-script [data-addvisual="${row.id}"]`);
    assert.equal(await add.getAttribute("data-z35-unwired"), null);
    // r36's + Visual carries no aria-expanded, closed or open (the locked Z35 add zone's markup).
    assert.equal(await add.getAttribute("aria-expanded"), null);

    // On Camera: the model neither changes nor deletes it, so r36's items are shown unwired.
    await trigger.click();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await shown(next), { label: "On Camera actions", role: "menu", template: "z51-menu",
      heading: "On Camera actions",
      items: [["Change type…", "unwired"], ["Comment", "unwired"], ["Delete", "unwired"]] });
    // Not wired yet: the note shows only on hover.
    const comment = next.locator(menu + " [data-z51-unwired]").nth(1);
    assert.equal(await comment.evaluate(item => getComputedStyle(item, "::after").display), "none");
    await comment.hover();
    assert.deepEqual(await comment.evaluate(item => [getComputedStyle(item, "::after").display, getComputedStyle(item, "::after").content]),
      ["block", '"Not available yet"']);
    await next.keyboard.press("Escape");
    assert.equal(await next.locator(menu).count(), 0);
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    assert.equal(await trigger.evaluate(button => document.activeElement === button), true);

    // A pinned Research clip can be deleted but not changed in place by a plain save.
    await next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore]`).nth(1).click();
    assert.deepEqual((await shown(next)).items, [["Rename…", "unwired"], ["Reselect range", "unwired"], ["Trim", "unwired"],
      ["Change type…", "unwired"], ["Stash", "unwired"], ["Comment", "unwired"], ["Delete", "delete"]]);
    await next.keyboard.press("Escape");

    // A Still Image: Change type… swaps in r36's type list without saving anything.
    const still = stillRow(saved);
    await next.locator(`#z20-script [data-rowid="${still.id}"] [data-vmore]`).first().click();
    assert.equal((await shown(next)).label, "Still Image actions");
    await next.locator(menu + ' [data-z51-action="type"]').click();
    assert.deepEqual(await shown(next), { label: "Change type", role: "menu", template: "z51-menu", heading: "Change type",
      items: [["Footage", "unwired"], ["On Camera", "unwired"], ["Web Capture", "unwired"], ["Graphic", "unwired"],
        ["Onscreen Placeholder", "change:placeholder"], ["Need to Find", "change:needfind"], ["Visual Undefined", "change:undefined"]] });
    // Keyboard: arrows move between items.
    await next.keyboard.press("ArrowDown");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Footage");
    await next.keyboard.press("End");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Visual Undefined");
    await next.keyboard.press("Escape");

    await add.hover();
    await add.click();
    const added = await shown(next);
    assert.equal(added.label, "Add a visual");
    assert.deepEqual(added.items.map(([label]) => label), ["Footage", "On Camera", "Still Image", "Web Capture", "Graphic",
      "Onscreen Placeholder", "Need to Find", "Visual Undefined"]);
    // A press outside closes it.
    await next.mouse.click(5, 795);
    assert.equal(await next.locator(menu).count(), 0);
    // So does scrolling the script (r36 onScroll), rather than leaving it floating.
    await add.click();
    assert.equal(await next.locator(menu).count(), 1);
    await next.evaluate(() => { const scroller = document.getElementById("next-page-scroller"); scroller.scrollTop += 40; });
    await next.waitForFunction(selector => !document.querySelector(selector), menu);
    await next.mouse.move(0, 0);
    await next.evaluate(() => document.getElementById("next-page-scroller").scrollTo(0, 0));
  },
  // Changing and deleting write, so they run on a copy of the seeded script.
  async afterStates({ next, page, origin, saved: seed }) {
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
    // A valid source-free waiting occurrence, added only to this disposable copy.
    const waitingRow = stillRow({ document: copy });
    const waitingId = randomUUID();
    waitingRow.unattachedVisuals = [...(waitingRow.unattachedVisuals ?? []), {
      slotId: waitingId, version: 1, payload: { kind: "visual", payloadId: randomUUID(),
        pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Z51 waiting fixture" },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: waitingRow.primaryVisualSequence.slots[0].payload.framingPolicy },
    }];
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
      clientRequestId: randomUUID(), document: copy });
    const original = await fixture(page, `/authoring/projects/${copyId}/document`);
    const row = stillRow(original);
    const still = row.primaryVisualSequence.slots[0];
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.goto(origin + "/next/?project=" + copyId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    const head = () => fixture(page, `/authoring/projects/${copyId}/document`);
    const slotOf = async (rowId, slotId) => (await head()).document.activeDraft.blocks.find(block => block.id === rowId)
      .primaryVisualSequence.slots.find(slot => slot.id === slotId);
    const trigger = next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore="${still.id}"]`);

    await occurrenceMenus(next, original, row.id, waitingId, head);
    await next.evaluate(async () => { globalThis.z51Edits = (await import("/next/app.js")).currentEdits; });
    const wordlessRow = original.document.activeDraft.blocks.find(block => block.type === "visual_only" && block.state !== "excluded");
    assert.ok(wordlessRow, "seed contains a wordless add zone");
    const wordlessAdd = next.locator(`#z20-script [data-addvisual="${wordlessRow.id}"]`);
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await next.setViewportSize(size);
      await firstClickAfterTyping(next, row, trigger, head, { label: "Still Image actions", timing: "settled", close: "escape" });
      await firstClickAfterTyping(next, row, trigger, head, { label: "Still Image actions", timing: "held", action: async () => {
        await next.locator(menu + ' [data-z51-action="type"]').click();
        await next.locator(menu + ' [data-z51-action="change:needfind"]').click();
      } });
      await firstClickAfterTyping(next, row, wordlessAdd, head, { label: "Add a visual", timing: "slow", close: "outside" });
      await firstClickAfterTyping(next, row, wordlessAdd, head, { label: "Add a visual", timing: "settled", close: "escape" });
      await firstClickAfterTyping(next, row, trigger, head, { label: "Still Image actions", timing: "slow", close: "outside" });
      await firstClickAfterTyping(next, row, wordlessAdd, head, { label: "Add a visual", timing: "held",
        action: () => next.locator(menu + ' [data-z51-action="add:placeholder"]').click() });
      await firstClickAfterTyping(next, row, trigger, head, { label: "Still Image actions", timing: "held", close: "cancel" });
      assert.deepEqual((await head()).document, original.document);
    }
    await next.setViewportSize({ width: 1280, height: 800 });

    // Still Image ⋯ → Change type… → Need to Find: the model keeps the slot and its words.
    await trigger.click();
    await next.locator(menu + ' [data-z51-action="type"]').click();
    await act(next, () => next.locator(menu + ' [data-z51-action="change:needfind"]').click());
    assert.equal((await slotOf(row.id, still.id)).payload.pictureKind, "unresolved_visual");
    assert.equal(await undoTitle(next), "Undo Change type to Need to Find (Cmd/Ctrl+Z)");
    await next.waitForFunction(id => document.activeElement?.getAttribute("data-vmore") === id, still.id);

    // Its ⋯ now names the new type; Delete removes it.
    await trigger.click();
    assert.equal((await shown(next)).label, "Need to Find actions");
    await act(next, () => next.locator(menu + ' [data-z51-action="delete"]').click());
    assert.equal(await slotOf(row.id, still.id), undefined);
    assert.equal(await undoTitle(next), "Undo Delete Need to Find (Cmd/Ctrl+Z)");
    assert.equal(await next.locator(`#z20-script [data-vmore="${still.id}"]`).count(), 0);
    await next.waitForFunction(id => document.activeElement?.getAttribute("data-addvisual") === id, row.id);

    // Undo twice puts the exact saved script back.
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, original.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");

    // A pinned Research clip deletes, and Undo brings it back. It was the row's last
    // visual, so the model leaves Visual Undefined on its words (D100).
    const camera = cameraRow(original);
    const clip = camera.primaryVisualSequence.slots.find(slot => slot.payload?.researchClip);
    await next.locator(`#z20-script [data-rowid="${camera.id}"] [data-vmore="${clip.id}"]`).click();
    await act(next, () => next.locator(menu + ' [data-z51-action="delete"]').click());
    assert.equal((await slotOf(camera.id, clip.id))?.payload.kind ?? "undefined", "undefined");
    assert.equal(await undoTitle(next), "Undo Delete Footage (Cmd/Ctrl+Z)");
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, original.document);

    // A row with no words adds a source-free visual from + Visual.
    const wordless = original.document.activeDraft.blocks.find(block => block.type === "visual_only" && block.state !== "excluded");
    assert.ok(wordless, "the seed has a visuals-only row");
    const add = next.locator(`#z20-script [data-addvisual="${wordless.id}"]`);
    await add.scrollIntoViewIfNeeded();
    await add.click();
    await act(next, () => next.locator(menu + ' [data-z51-action="add:placeholder"]').click());
    const after = (await head()).document.activeDraft.blocks.find(block => block.id === wordless.id);
    assert.notDeepEqual(after, wordless);
    assert.equal(await undoTitle(next), "Undo Add Placeholder (Cmd/Ctrl+Z)");
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
};
