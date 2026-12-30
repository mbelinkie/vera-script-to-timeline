/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { selectText } from "./select-text.mjs";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { waitForAsync } from "./wait-async.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";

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
  const saved = () => waitForAsync(next, async ({ id, text, revision }) => {
    const state = (await import("/next/app.js")).currentEdits();
    return state.save === "saved" && state.revision > revision &&
      state.document.activeDraft.blocks.find(b => b.id === id)?.text === text;
  }, { id: row.id, text: row.text + suffix, revision: before.revision }, { timeout: 15_000 });
  const bound = async () => {
    const block = (await head()).document.activeDraft.blocks.find(b => b.id === row.id);
    assert.equal(block.text, row.text + suffix);
    const last = block.tokens.at(-1);
    assert.equal(last.value, suffix.trim());
    await waitForAsync(next, async ({ id, last }) => {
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
    await waitForAsync(next, async id => {
      const app = await import("/next/app.js");
      return app.currentProject().head.document === app.currentEdits().document &&
        document.querySelector(`[data-prose="${id}"]`)?.textContent === app.currentEdits().document.activeDraft.blocks.find(b => b.id === id).text;
    }, row.id, { timeout: 15_000 });
    assert.deepEqual((await head()).document, before.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");
  } catch (error) {
    // A saved revision can precede the asynchronous region remount. Keep
    // enough synthetic state to distinguish lost focus/input from a save
    // refusal or a stale mounted receipt without dumping a document.
    const diagnostic = await next.evaluate(async ({ id, expected, original }) => {
      const app = await import("/next/app.js");
      const state = app.currentEdits();
      const mounted = document.querySelector(`[data-prose="${id}"]`);
      const savedRow = state?.document.activeDraft.blocks.find(b => b.id === id);
      const active = document.activeElement;
      return { revision: state?.revision, save: state?.save, message: state?.message,
        mountedRevision: app.currentProject()?.head.revision,
        mountedCurrent: app.currentProject()?.head.document === state?.document,
        frameState: document.querySelector("#next-frame")?.getAttribute("data-state"),
        reselectActive: !!document.querySelector("[data-z51-reselect-active]"),
        focusIsProse: active === mounted, focusTag: active?.tagName,
        editable: mounted?.isContentEditable,
        domOriginal: mounted?.textContent === original, domExpected: mounted?.textContent === expected,
        savedOriginal: savedRow?.text === original, savedExpected: savedRow?.text === expected };
    }, { id: row.id, original: row.text, expected: row.text + suffix }).catch(() => ({ unavailable: true }));
    console.error("Z51 typing-to-menu failure:", JSON.stringify({ label, timing, close, beforeRevision: before.revision, diagnostic }));
    throw error;
  } finally {
    allowSave();
    if (down) await next.mouse.up();
    if (delayed) await next.unroute(url, handler);
  }
}

// An actual Delete click occurs while the typing PUT is held. Dismissing the
// menu is not cancellation of that committed pick; the saved document is the oracle.
async function pickDuringSave(next, row, trigger, head, { dismiss, fail = false }) {
  const before = await head();
  const slotId = row.primaryVisualSequence.slots[0].id;
  const suffix = " z51slowpick";
  const url = `**/authoring/projects/${before.document.projectId}/document`;
  const prose = next.locator(`[data-prose="${row.id}"]`);
  const rowOf = doc => doc.activeDraft.blocks.find(b => b.id === row.id);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const puts = [], deletes = [];
  const handler = async route => {
    if (route.request().method() !== "PUT") return route.continue();
    puts.push(route.request().postDataJSON());
    if (puts.length === 1) {
      await gate;
      // A 4xx is not retried; a 5xx would trigger DF-50's one automatic retry and race the asserts.
      if (fail) return route.fulfill({ status: 400, contentType: "application/json", body: "{}" });
    }
    return route.continue();
  };
  const onRequest = request => {
    if (request.method() === "POST" && request.url().endsWith("/authoring/command") &&
        request.postDataJSON()?.command?.kind === "delete_visual") deletes.push(request.postDataJSON());
  };
  const state = () => next.evaluate(async () => (await import("/next/app.js")).currentEdits());
  const remounted = () => waitForAsync(next, async () => {
    const app = await import("/next/app.js");
    return app.currentProject()?.head.document === app.currentEdits().document;
  }, null, { timeout: 15_000 });
  await next.route(url, handler);
  next.on("request", onRequest);
  try {
    await trigger.scrollIntoViewIfNeeded();
    await prose.evaluate(async el => {
      el.focus({ preventScroll: true });
      (await import("/next/z50-typing.js")).placeCaret(el, el.textContent.length);
    });
    const pending = next.waitForRequest(req => req.method() === "PUT" &&
      req.url().endsWith(`/authoring/projects/${before.document.projectId}/document`), { timeout: 15_000 });
    await next.keyboard.insertText(suffix);
    const typed = (await pending).postDataJSON().document;
    assert.equal(rowOf(typed).text, row.text + suffix);
    await trigger.scrollIntoViewIfNeeded();
    const box = await trigger.boundingBox();
    assert.ok(box);
    await next.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await next.locator(menu).waitFor({ state: "visible" });
    assert.equal((await shown(next)).label, "Still Image actions");
    await next.locator(menu + ' [data-z51-action="delete"]').click();
    assert.equal((await state()).save, "saving");
    assert.equal(deletes.length, 0);
    assert.equal(await next.locator(menu).count(), 1);
    if (dismiss === "scroll") {
      await next.evaluate(() => {
        const scroller = document.getElementById("next-page-scroller");
        scroller.scrollTop += scroller.scrollTop > 40 ? -40 : 40;
      });
    } else await next.mouse.click(5, 5);
    await next.locator(menu).waitFor({ state: "detached" });
    assert.equal((await state()).save, "saving");
    assert.deepEqual((await head()).document, before.document);
    release();
    if (fail) {
      await next.waitForFunction(() => document.getElementById("next-frame").dataset.save === "failed");
      // Blur refresh completes only after the pick releases its own hold.
      await remounted();
      const failed = await state();
      assert.equal(failed.save, "failed");
      // The held save is answered 400, a refusal for good, so the page says to copy the words (#2033).
      assert.equal(failed.message, "VERA can’t save this script as it is. Your unsaved changes are only on this page. Copy anything you want to keep before you reload or close it.");
      assert.equal(await next.locator("#next-status").textContent(), failed.message);
      // The blur remount must also keep DF-61's header status and Try again, and
      // the unsaved narration, without replaying the canceled pick.
      const header = next.locator("#next-z10-header [data-topline1]");
      const sync = header.locator("[data-sync]");
      const retry = header.locator("[data-sync-retry]");
      assert.equal(await sync.textContent(), "Sync failed");
      assert.equal(await sync.getAttribute("role"), "status");
      assert.equal(await sync.isVisible(), true);
      assert.equal(await retry.textContent(), "Try again");
      assert.equal(await retry.isVisible(), true);
      assert.equal(await retry.isEnabled(), true);
      assert.equal(await prose.textContent(), row.text + suffix);
      assert.deepEqual(failed.document, typed);
      assert.deepEqual(failed.undo, [{ label: "Edit narration" }]);
      assert.equal(deletes.length, 0);
      assert.equal(puts.length, 1, "no implicit retry of the failed PUT");
      assert.equal(await next.locator('[data-cmt-toast]').count(), 0);
      assert.deepEqual(await head(), before);
    } else {
      await waitForAsync(next, async ({ rowId, slotId, text }) => {
        const state = (await import("/next/app.js")).currentEdits();
        const row = state.document.activeDraft.blocks.find(b => b.id === rowId);
        return state.save === "saved" && row.text === text &&
          !row.primaryVisualSequence.slots.some(slot => slot.id === slotId);
      }, { rowId: row.id, slotId, text: row.text + suffix }, { timeout: 15_000 });
      await remounted();
      assert.equal(deletes.length, 1);
      assert.deepEqual(deletes[0].command, { kind: "delete_visual", blockId: row.id, slotId });
      assert.equal(deletes[0].expectedSequenceVersion, rowOf(typed).primaryVisualSequence.version);
      assert.deepEqual(deletes[0].document, typed);
      const saved = await head();
      assert.equal(rowOf(saved.document).text, row.text + suffix);
      assert.ok(!rowOf(saved.document).primaryVisualSequence.slots.some(slot => slot.id === slotId));
      assert.deepEqual(saved.document, (await state()).document);
      assert.equal(puts.length, 2, "typing and exactly one Delete PUT");
      assert.deepEqual((await state()).undo, [{ label: "Edit narration" }, { label: "Delete Still Image" }]);
      assert.equal(await undoTitle(next), "Undo Delete Still Image (Cmd/Ctrl+Z)");
      await act(next, () => next.keyboard.press("ControlOrMeta+z"));
      await remounted();
      assert.deepEqual((await head()).document, typed);
      await act(next, () => next.keyboard.press("ControlOrMeta+z"));
      await remounted();
      assert.deepEqual((await head()).document, before.document);
      assert.equal(await undoTitle(next), "Nothing to undo in this session");
    }
  } finally {
    release();
    next.off("request", onRequest);
    await next.unroute(url, handler);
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
      if (kind) cards.push({ rowId: row.id, id: footage || graphic ? (index ? p.payloadId : row.id) : p.payloadId, kind,
        // The existing Trim controller addresses only the primary standalone Research clip.
        trim: !!(footage && index === 0 && item.researchClip?.researchProjectId && item.researchClip?.clipId),
        rename: ["clip", "image"].includes(p?.pictureKind),
        stash: index === 0 && !row.additionalVisuals?.length && !row.clearedNarration && kind !== "Visual Undefined" });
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
  assert.ok(!(await shown(next)).items.some(([label]) => label === "Visual Undefined" || label === "On Camera"));
  await act(next, () => next.locator(menu + ' [data-z51-action="change:needfind"]').click());
  const waitingPayload = (await head()).document.activeDraft.blocks.find(b => b.id === rowId).unattachedVisuals.find(v => v.slotId === waitingId).payload;
  assert.equal(waitingPayload.pictureKind, "unresolved_visual");
  await act(next, () => next.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await head()).document, saved.document);
  const standalone = standaloneCards(saved);
  assert.ok(standalone.length, "seed contains a supported standalone card");
  assert.ok(standalone.some(card => !card.trim), "seed contains a non-Trim standalone card");
  assert.ok(standalone.some(card => card.trim), "seed contains a Trim-eligible standalone clip");
  for (const { rowId, id, kind, trim, rename, stash } of standalone) {
    const expected = [...(rename ? [["Rename…", "rename"]] : []),
      ...(trim ? [["Trim", "trim"]] : []), ...(stash ? [["Stash", "stash"]] : [])];
    if (!expected.length) {
      const trigger = next.locator(`#z20-script [data-rowid="${rowId}"] [data-vmore="${id}"]`);
      assert.equal(await trigger.getAttribute("hidden"), "");
      assert.equal(await trigger.isVisible(), false);
      assert.equal(await trigger.getAttribute("aria-disabled"), "true");
      assert.equal(await trigger.getAttribute("aria-haspopup"), null);
      assert.equal(await trigger.getAttribute("aria-expanded"), null);
      await trigger.dispatchEvent("click");
      assert.equal(await next.locator(menu).count(), 0);
      continue;
    }
    const state = await check(rowId, id, kind);
    assert.deepEqual(state.items, expected);
    await next.keyboard.press("Escape");
  }
  assert.deepEqual((await head()).document, saved.document);

}

async function unavailableTrigger(next, trigger) {
  assert.equal(await trigger.getAttribute("aria-disabled"), "true");
  assert.equal(await trigger.getAttribute("aria-haspopup"), null);
  assert.equal(await trigger.getAttribute("aria-expanded"), null);
  assert.ok(await trigger.evaluate(button => [...button.attributes].some(a => /^data-z\d+-unwired$/u.test(a.name))));
  // A forced native click bypasses Playwright's aria-disabled wait so we also
  // exercise the actual click handler, not just the unavailable markup.
  await trigger.click({ force: true });
  assert.equal(await next.locator(menu).count(), 0);
}

async function excludedMenus(next, saved, excludedId, head) {
  assert.equal(saved.document.activeDraft.blocks.find(row => row.id === excludedId)?.state, "excluded");
  const controls = next.locator(`#z20-script [data-rowid="${excludedId}"] :is([data-vmore],[data-addvisual])`);
  // The renderer may omit excluded controls; every one it does render must be inert.
  for (const trigger of await controls.all()) await unavailableTrigger(next, trigger);
  assert.deepEqual(await head(), saved, "excluded controls do not change the saved head");
}

const toolbar = "[data-cmt-selbar]";
const proseOf = (page, row) => page.locator(`#z20-script [data-prose="${row.id}"]`);
const toolbarKeys = page => page.locator(toolbar + " [data-cmt-selbtn]").evaluateAll(nodes =>
  nodes.map(node => node.getAttribute("data-cmt-selbtn")));
const spoken = row => row.tokens.filter(token => token.spoken !== false);
async function selectWords(next, row, first, last) {
  const words = spoken(row);
  await selectText(next, proseOf(next, row), words[first].startOffset, words[last].endOffset);
  await next.locator(toolbar).waitFor();
}
// Native focus dismissal and the toolbar parent's hover/focus-only pseudo-note.
async function toolbarFocusAndNote(next, row) {
  const bar = next.locator(toolbar);
  const visual = bar.locator('[data-cmt-selbtn="visual"]');
  const comment = bar.locator('[data-cmt-selbtn="comment"]');
  const prose = proseOf(next, row);
  const note = () => bar.evaluate(el => {
    const style = getComputedStyle(el, "::after");
    return { content: style.content, display: style.display, visibility: style.visibility };
  });
  const hiddenNote = async () => {
    const state = await note();
    assert.ok(state.content === "none" || state.content === "normal" ||
      state.display === "none" || state.visibility === "hidden", JSON.stringify(state));
  };
  const shownNote = async () => {
    const state = await note();
    assert.equal(state.content, '"Not available yet"');
    assert.notEqual(state.display, "none");
    assert.equal(state.visibility, "visible");
  };
  const errors = [];
  const pageError = error => errors.push(error.message);
  next.on("pageerror", pageError);
  try {
    await selectWords(next, row, 1, 2);
    await next.mouse.move(0, 0);
    await hiddenNote();
    await comment.hover();
    await shownNote();
    await next.mouse.move(0, 0);
    await hiddenNote();
    await next.keyboard.press("Tab");
    assert.equal(await visual.evaluate(el => document.activeElement === el), true);
    await hiddenNote();
    await next.keyboard.press("Tab");
    assert.equal(await comment.evaluate(el => document.activeElement === el && el.matches(":focus-visible")), true);
    await shownNote();
    await next.keyboard.press("Escape");
    await bar.waitFor({ state: "detached" });
    assert.equal(await prose.evaluate(el => document.activeElement === el), true);
    assert.equal(await next.evaluate(() => document.getSelection().isCollapsed), true);

    await selectWords(next, row, 1, 2);
    await next.keyboard.press("Tab");
    assert.equal(await visual.evaluate(el => document.activeElement === el), true);
    const scroll = await next.evaluate(() => {
      const scroller = document.getElementById("next-page-scroller");
      const before = scroller.scrollTop;
      const max = scroller.scrollHeight - scroller.clientHeight;
      scroller.scrollTop = before + 40 <= max ? before + 40 : Math.max(0, before - 40);
      return { before, after: scroller.scrollTop };
    });
    assert.notEqual(scroll.after, scroll.before, "actual script scroll must occur");
    await bar.waitFor({ state: "detached" });
    assert.equal(await prose.evaluate(el => document.activeElement === el), true);
    assert.equal(await next.evaluate(() => document.getElementById("next-page-scroller").scrollTop), scroll.after,
      "restoring prose focus must not jump back");
    assert.deepEqual(errors, [], "no uncaught page errors during toolbar dismissal");
    await next.mouse.click(5, 5);
    await next.evaluate(() => document.getElementById("next-page-scroller").scrollTo(0, 0));
  } finally {
    next.off("pageerror", pageError);
  }
}

async function openSelectionMenu(next) {
  await next.locator(toolbar + ' [data-cmt-selbtn="visual"]').click();
  await next.locator(menu).waitFor();
  assert.equal(await next.locator(toolbar).count(), 0);
  assert.equal(await next.evaluate(() => document.getSelection().isCollapsed), true);
  assert.equal(await next.locator(menu).count(), 1);
}
function projectedCards(document, rowId) {
  const rows = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    console.log(JSON.stringify(projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8"))).rows));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(document), encoding: "utf8" }));
  return rows.find(row => row.blockId === rowId).cards;
}

// Dedicated disposable row with known parent, child, return and camera gap.
function nativeReselectFixture(payload) {
  const text = "mountains sunlight riverside woodland afternoon horizon evergreen coastline waterfall countryside meadowland cloudscape starlight shoreline wildflowers sandstone hilltops rainwater moonlight nightfall seascape daylight countryside woodland";
  const row = { id: randomUUID(), type: "narration", orderKey: "row-" + randomUUID(),
    version: 1, text, tokens: [...text.matchAll(/\S+/gu)].map(match => ({
      id: randomUUID(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
    })), overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] };
  const anchor = index => ({ blockId: row.id, tokenId: row.tokens[index].id, affinity: "before",
    quotedWord: row.tokens[index].value, anchorVersion: 1 });
  const content = (picture, index, relation) => ({ id: randomUUID(), version: 1, kind: "content",
    payload: picture, relation, boundaryBefore: index === 0 ? { kind: "row_start" } :
      { kind: "spoken_word", anchor: anchor(index) }, playoutPolicy: "match_structural_interval" });
  // Reuse only the seeded image reference and rendering policies, not
  // another row's optional cue/annotation identities.
  const picture = () => ({ kind: "visual", payloadId: randomUUID(), pictureKind: "image",
    source: payload.source, sourceUsage: null, audioPolicy: payload.audioPolicy, ...(payload.framingPolicy != null ? { framingPolicy: payload.framingPolicy } : {}) });
  const parent = content(picture(), 0, { kind: "base" });
  const child = content(picture(), 14, { kind: "cutaway", parentSlotId: parent.id });
  const resumed = { id: randomUUID(), version: 1, kind: "return", parentSlotId: parent.id, inpoint: anchor(16) };
  const camera = content({ kind: "on_camera", presenterChoiceId: null }, 20, { kind: "sequential" });
  row.primaryVisualSequence = { id: randomUUID(), version: 1, slots: [parent, child, resumed, camera] };
  return { row, parent, child };
}

async function assertNativeCoverage(next, saved, scenario, start, end) {
  const { row, parent, child, swap } = scenario;
  const savedRow = saved.document.activeDraft.blocks.find(b => b.id === row.id);
  const slots = savedRow.primaryVisualSequence.slots;
  assert.equal(slots.length, 4);
  const [first, cutaway, resumed, gap] = slots;
  assert.equal(first.id, parent.id);
  assert.deepEqual(first.boundaryBefore, { kind: "row_start" });
  assert.equal(cutaway.id, child.id);
  assert.deepEqual(cutaway.relation, { kind: "cutaway", parentSlotId: parent.id });
  assert.equal(cutaway.boundaryBefore.anchor.tokenId, row.tokens[start].id);
  assert.equal(cutaway.boundaryBefore.anchor.affinity, "before");
  assert.equal(cutaway.boundaryBefore.anchor.quotedWord, row.tokens[start].value);
  assert.equal(resumed.kind, "return");
  assert.equal(resumed.parentSlotId, parent.id);
  assert.equal(resumed.inpoint.tokenId, row.tokens[end].id);
  assert.equal(resumed.inpoint.affinity, "before");
  assert.equal(resumed.inpoint.quotedWord, row.tokens[end].value);
  assert.equal(gap.payload.kind, "on_camera");
  assert.equal(gap.boundaryBefore.anchor.tokenId, row.tokens[20].id);
  assert.equal(gap.boundaryBefore.anchor.affinity, "before");
  assert.equal(gap.boundaryBefore.anchor.quotedWord, row.tokens[20].value);
  assert.deepEqual(first.payload, swap ? child.payload : parent.payload);
  assert.deepEqual(cutaway.payload, swap ? parent.payload : child.payload);
  assert.deepEqual(savedRow.unattachedVisuals ?? [], []);
  const cards = projectedCards(saved.document, row.id);
  assert.deepEqual(cards.map(c => [c.kind, c.slotId, c.compact, c.startTokenIndex, c.endTokenIndexExclusive]), [
    ["visual", parent.id, false, 0, start], ["visual", child.id, false, start, end],
    ["visual", parent.id, true, end, 20], ["on_camera", gap.id, false, 20, row.tokens.length],
  ], "exact parent, cutaway, return and camera gap coverage");
  const right = next.locator(`#z20-script [data-rowid="${row.id}"]`);
  const mounted = await right.evaluate(el => [...el.children].filter(node => node.hasAttribute("data-next-card-slot"))
    .map(node => [node.getAttribute("data-next-card-slot"), node.getAttribute("data-next-card-start"),
      node.getAttribute("data-z35-slot")]));
  assert.deepEqual(mounted, [[parent.id, "0", null], [child.id, String(start), null],
    [resumed.id, String(end), parent.id], [gap.id, "20", null]], "exact mounted card order and return identity");
  console.log("Z51 native coverage:", JSON.stringify({ slots, cards, mounted }));
}

// Real input and the authoritative saved head, never synthetic browser state.
async function reselectRange(next, origin, head, row, slot, size, evidence, entry, scenario = null) {
  const panel = next.locator("[data-z51-reselect-panel]");
  const card = next.locator(`#z20-script [data-rowid="${row.id}"] [data-slot="${slot.id}"]`);
  const trigger = card.locator("[data-vmore]");
  const hover = card.locator("[data-reselect]");
  const prose = proseOf(next, row);
  const before = await head();
  const oldCards = projectedCards(before.document, row.id);
  const old = oldCards.find(c => c.slotId === slot.id && !c.compact);
  const words = spoken(row);
  const index = scenario?.start ?? words.findIndex((w, i) => i > 0 && i < words.length - 1 && w.value.length >= 3 &&
    (i !== old.startTokenIndex || i + 1 !== old.endTokenIndexExclusive));
  assert.ok(index >= 0, "synthetic row has a different interior spoken word");
  const word = words[index], last = words[scenario?.last ?? index];
  const confirm = panel.locator(scenario?.swap ? "[data-z51-reselect-swap]" : "[data-z51-reselect-set]");
  const writes = [];
  const track = req => {
    if (req.method() === "POST" && req.url() === origin + "/authoring/command") writes.push(req.postDataJSON());
    if (req.method() === "PUT" && req.url().endsWith("/document")) writes.push("PUT");
  };
  const open = async () => {
    await trigger.scrollIntoViewIfNeeded();
    await next.mouse.move(0, 0);
    await next.evaluate(() => document.activeElement?.blur());
    const geometry = await trigger.boundingBox();
    await card.focus();
    await hover.waitFor({ state: "visible" });
    assert.deepEqual(await trigger.boundingBox(), geometry, "Reselect does not move overflow header");
    if (entry === "hover") await hover.click();
    else {
      await trigger.click();
      await next.locator(menu + ' [data-z51-action="reselect"]').click();
    }
    await hover.waitFor({ state: "visible" });
    assert.equal(await hover.getAttribute("aria-pressed"), "true");
    await next.waitForFunction(id => document.activeElement?.getAttribute("data-prose") === id, row.id);
  };
  const select = async () => {
    if (scenario?.keyboard) {
      const from = word.startOffset + 1, to = last.endOffset - 1;
      // A pointer establishes only the caret; native keys extend the range.
      await selectText(next, prose, from, from);
      for (let i = from; i < to; i++) await next.keyboard.press("Shift+ArrowRight");
      const selection = await prose.evaluate(el => {
        const selected = el.ownerDocument.getSelection();
        return { text: selected.toString(), lines: new Set([...selected.getRangeAt(0).getClientRects()]
          .filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size };
      });
      assert.equal(selection.text, row.text.slice(from, to));
      assert.ok(selection.lines > 1, "native keyboard selection crosses a real line wrap");
      assert.equal(await confirm.isVisible(), false, "review waits for Enter");
      await next.keyboard.press("Enter");
    } else await selectText(next, prose, word.startOffset + 1, last.endOffset - 1);
    await confirm.waitFor({ state: "visible" });
    const count = (scenario?.last ?? index) - index + 1;
    assert.match(await panel.innerText(), new RegExp("New range highlighted in the script · " + count + (count === 1 ? " word" : " words"), "u"));
    if (scenario?.swap) assert.equal(await confirm.evaluate(el => el === el.ownerDocument.activeElement), true,
      "exact match defaults focus to Swap");
    assert.equal(await next.locator(toolbar).count(), 0);
    assert.ok(await next.locator("[data-z51-reselect-highlight]").count() > 0);
    const box = await panel.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height,
      "review panel stays within the actual viewport");
    assert.deepEqual(await head(), before, "preview leaves exact saved head unchanged");
    assert.deepEqual(writes, [], "review does not dispatch a mutation");
  };
  next.on("request", track);
  try {
    await open();
    await select();
    if (evidence) await next.screenshot({ path: path.join(evidence, `z51-reselect-${scenario?.name ?? entry}-${size.width}.png`) });
    await next.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    const opener = entry === "hover" ? hover : trigger;
    assert.equal(await opener.evaluate(el => document.activeElement === el), true, "Escape restores exact opener");
    assert.deepEqual(await head(), before);
    assert.deepEqual(writes, []);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");
    await open();
    await select();
    await act(next, () => confirm.click());
    await panel.waitFor({ state: "detached" });
    assert.equal(writes.length, 2, "one command and one saved PUT");
    assert.deepEqual(writes[0].command, scenario?.swap ?
      { kind: "swap_ranges", blockId: row.id, firstSlotId: slot.id, secondSlotId: scenario.child.id } :
      { kind: "set_visual_range", blockId: row.id, slotId: slot.id, startTokenId: word.id, endTokenId: last.id });
    assert.equal(writes[0].expectedSequenceVersion, row.primaryVisualSequence.version);
    assert.equal(writes[1], "PUT");
    const saved = await head();
    const savedRow = saved.document.activeDraft.blocks.find(b => b.id === row.id);
    const target = savedRow.primaryVisualSequence.slots.find(s => s.id === slot.id);
    const cards = projectedCards(saved.document, row.id);
    if (scenario) {
      await assertNativeCoverage(next, saved, scenario, index, (scenario.last ?? index) + 1);
      if (evidence) await next.screenshot({ path: path.join(evidence, `z51-reselect-${scenario.name}-saved-${size.width}.png`) });
    } else {
      assert.deepEqual(target.payload, slot.payload, "range edit preserves source, trim and exact payload");
      assert.equal(target.boundaryBefore.anchor?.tokenId, word.id);
      const current = cards.find(c => c.slotId === slot.id && !c.compact);
      assert.deepEqual([current.startTokenIndex, current.endTokenIndexExclusive], [index, index + 1]);
      assert.ok(cards.every(c => c.kind === "unattached_visual" || c.endTokenIndexExclusive > c.startTokenIndex),
        "no empty return or gap card");
    }
    assert.equal(await undoTitle(next), scenario?.swap ? "Undo Swap ranges (Cmd/Ctrl+Z)" : "Undo Reselect visual range (Cmd/Ctrl+Z)");
    const reopened = await next.context().newPage();
    try {
      await reopened.setViewportSize(size);
      await reopened.goto(next.url());
      await reopened.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
      assert.deepEqual(await reopened.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
      await reopened.locator(`[data-rowid="${row.id}"] [data-slot="${slot.id}"]`).waitFor();
      if (scenario) await assertNativeCoverage(reopened, saved, scenario, index, (scenario.last ?? index) + 1);
    } finally { await reopened.close(); }
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, before.document, "Undo restores the entire saved document");
    // act() observes the writer's save, not completion of its region remount.
    // Wait for the authoritative restored DOM before starting another native
    // gesture (particularly ordinary typing after the last Reselect).
    await waitForAsync(next, async ({ rowId, slotId, text, start, payloadId }) => {
      const app = await import("/next/app.js");
      const state = app.currentEdits();
      const mounted = document.querySelector(`[data-rowid="${rowId}"] [data-slot="${slotId}"]`);
      return app.currentProject()?.head.document === state.document &&
        document.querySelector(`[data-prose="${rowId}"]`)?.textContent === text &&
        mounted?.getAttribute("data-next-card-start") === String(start) &&
        mounted?.getAttribute("data-next-card-payload") === payloadId &&
        !document.querySelector("[data-z51-reselect-active], [data-z51-reselect-panel], [data-z51-reselect-overlay]");
    }, { rowId: row.id, slotId: slot.id, text: row.text, start: old.startTokenIndex,
      payloadId: slot.payload.payloadId }, { timeout: 15_000 });
    assert.equal(await undoTitle(next), "Nothing to undo in this session");
    console.log("Z51 native reselect:", JSON.stringify({ entry, size, rowId: row.id, slotId: slot.id,
      selected: word.id, oldCards, cards, revision: saved.revision }));
  } finally { next.off("request", track); }
}

export default {
  id: "z51-visual-menus",
  async afterLoad({ next, saved }) {
    const row = cameraRow(saved);
    const camera = row.primaryVisualSequence.slots.find(slot => slot.payload?.kind === "on_camera");
    const cameraTrigger = next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore="${camera.id}"]`);
    // This legacy synthetic Producer has no comment account, and On Camera cannot be
    // deleted, so its menu offers Change type only: nothing in it is inert.
    assert.deepEqual(await cameraTrigger.evaluate(button => [...button.attributes].map(a => a.name).filter(name => /unwired/u.test(name))), []);
    assert.equal(await cameraTrigger.getAttribute("hidden"), null);
    assert.equal(await cameraTrigger.getAttribute("aria-disabled"), null);
    assert.equal(await cameraTrigger.getAttribute("aria-haspopup"), "menu");
    assert.equal(await cameraTrigger.getAttribute("aria-expanded"), "false");
    assert.equal(await cameraTrigger.getAttribute("aria-label"), "Visual actions: Change type");
    const add = next.locator(`#z20-script [data-addvisual="${row.id}"]`);
    assert.equal(await add.getAttribute("data-z35-unwired"), null);
    // r36's + Visual carries no aria-expanded, closed or open (the locked Z35 add zone's markup).
    assert.equal(await add.getAttribute("aria-expanded"), null);

    const keyboardReceipt = () => next.evaluate(async () => {
      const { document, undo, revision, save } = (await import("/next/app.js")).currentEdits();
      return { document, undo, revision, save };
    });
    const beforeKeyboard = await keyboardReceipt();
    assert.equal(beforeKeyboard.save, "saved");
    await cameraTrigger.dispatchEvent("click");
    assert.deepEqual(await next.locator(menu + " [role=menuitem]").allInnerTexts(), ["Change type…"]);
    await next.keyboard.press("Escape");
    assert.equal(await next.locator(menu).count(), 0);
    assert.deepEqual(await keyboardReceipt(), beforeKeyboard);

    // Exercise real keyboard and pointer activation on the Still Image menu.
    // No unavailable actions are admitted, even by the synthetic account.
    const still = stillRow(saved);
    const stillTrigger = next.locator(`#z20-script [data-rowid="${still.id}"] [data-vmore]`).first();
    assert.equal(await stillTrigger.getAttribute("aria-expanded"), "false");
    const actionName = await stillTrigger.getAttribute("aria-label");
    await stillTrigger.scrollIntoViewIfNeeded();
    await stillTrigger.press("Enter");
    assert.equal(await stillTrigger.getAttribute("aria-expanded"), "true");
    const first = next.locator(menu + " [role=menuitem]").first();
    const last = next.locator(menu + " [role=menuitem]").last();
    assert.equal(await first.evaluate(el => document.activeElement === el), true);
    assert.match(await first.innerText(), /Rename/u);
    await next.keyboard.press("ArrowUp");
    assert.equal(await last.evaluate(el => document.activeElement === el), true);
    assert.equal(await last.getAttribute("data-z51-action"), "delete");
    await next.keyboard.press("Home");
    assert.equal(await first.evaluate(el => document.activeElement === el), true);
    await next.keyboard.press("Escape");
    await assertNamedFocus(next, { locator: stillTrigger, role: "button", name: actionName }, "Z51 card menu Escape");
    assert.equal(await stillTrigger.getAttribute("aria-expanded"), "false");
    assert.deepEqual(await keyboardReceipt(), beforeKeyboard);
    // Space opens the same menu, but no write is made by menu navigation.
    await stillTrigger.press("Space");
    assert.equal(await stillTrigger.getAttribute("aria-expanded"), "true");
    assert.equal(await first.evaluate(el => document.activeElement === el), true);
    await next.keyboard.press("Escape");
    assert.equal(await stillTrigger.getAttribute("aria-expanded"), "false");
    assert.deepEqual(await keyboardReceipt(), beforeKeyboard);

    // A pinned Research cutaway offers source-free replacements on its words.
    const clip = row.primaryVisualSequence.slots.find(slot => slot.payload?.researchClip);
    const clipTrigger = next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore="${clip.id}"]`);
    assert.equal(await clipTrigger.getAttribute("aria-expanded"), "false");
    await clipTrigger.click();
    assert.equal(await clipTrigger.getAttribute("aria-expanded"), "true");
    const range = clip.payload.selectedSourceRange;
    const stashable = range && Number.isSafeInteger(range.startFrame) && range.startFrame >= 0 &&
      Number.isSafeInteger(range.durationFrames) && range.durationFrames > 0 &&
      clip.payload.sourceUsage?.sourceInFrame === range.startFrame;
    assert.deepEqual((await shown(next)).items, [["Rename…", "rename"], ["Reselect range", "reselect"], ["Trim", "trim"], ["Change type…", "type"],
      ...(stashable ? [["Stash", "stash"]] : []), ["Delete", "delete"]]);
    await next.keyboard.press("Escape");
    assert.equal(await clipTrigger.getAttribute("aria-expanded"), "false");
    assert.equal(await clipTrigger.evaluate(button => document.activeElement === button), true);

    // A Research-pinned Still Image must not offer in-place type replacement.
    // Stash keeps that provenance (#2343), so it is offered.
    assert.ok(still.primaryVisualSequence.slots[0].payload.researchStill,
      "the original Harbor Lights Still Image is Research-pinned");
    await stillTrigger.click();
    const stillMenu = await shown(next);
    assert.equal(stillMenu.label, "Still Image actions");
    assert.equal(await stillTrigger.getAttribute("aria-label"),
      "Visual actions: " + stillMenu.items.map(([label]) => label.replace("…", "")).join(", "));
    assert.deepEqual(stillMenu.items, [["Rename…", "rename"], ["Reselect range", "reselect"], ["Stash", "stash"], ["Delete", "delete"]]);
    await next.keyboard.press("Escape");
    assert.deepEqual(await keyboardReceipt(), beforeKeyboard);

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
    await next.evaluate(() => document.getElementById("next-page-scroller").scrollTo(0, 0));
    await toolbarFocusAndNote(next, row);
    // Place a native caret, then select actual words with the keyboard.
    // The caret is at the start of the first spoken word; no Tab in unselected prose.
    const words = spoken(row);
    await selectText(next, proseOf(next, row), words[0].startOffset, words[0].startOffset);
    await next.keyboard.press("Shift+ArrowRight");
    const visual = next.locator(toolbar + ' [data-cmt-selbtn="visual"]');
    // The bad-selection status uses the same toolbar shell but has no button.
    // Do not send D114's write-capable Tab unless a valid selection owns it.
    await visual.waitFor();
    assert.equal(await proseOf(next, row).evaluate(el => {
      const selection = el.ownerDocument.getSelection();
      return el === el.ownerDocument.activeElement && !!selection && !selection.isCollapsed &&
        el.contains(selection.anchorNode) && el.contains(selection.focusNode);
    }), true, "native Tab is safe only while narration has a real noncollapsed selection");
    await next.keyboard.press("Tab");
    await assertNamedFocus(next, { locator: visual, role: "button", name: "Add visual" }, "Z51 native keyboard selection");
    await next.keyboard.press("Enter");
    await next.locator(menu).waitFor();
    assert.equal(await next.locator(menu + " [role=menuitem]").first().evaluate(el => document.activeElement === el), true);
    await next.keyboard.press("Escape");
    assert.equal(await proseOf(next, row).evaluate(el => document.activeElement === el), true);
    assert.deepEqual(await keyboardReceipt(), beforeKeyboard);
    console.log("DF-81 Z51: native Shift+Arrow selection, Tab, Enter, Escape to same prose");
    // The native gesture selects actual model words, not fabricated UI state.
    await selectWords(next, row, 1, 2);
    assert.deepEqual(await toolbarKeys(next), ["visual", "comment", "stash"]);
    assert.equal(await next.locator(toolbar).getAttribute("aria-label"), "Selected words");
    const inert = next.locator(toolbar + ' [data-cmt-selbtn="comment"]');
    await inert.click();
    assert.equal(await next.locator(toolbar).count(), 1);
    assert.equal(await next.locator(menu).count(), 0);
    await openSelectionMenu(next);
    assert.equal((await shown(next)).label, "Add a visual on “the” … “channel”");
    assert.deepEqual((await shown(next)).items, [
      ["Footage", "select:clip"], ["On Camera", "select:oc"], ["Still Image", "select:still"],
      ["Web Capture", "select:capture"], ["Graphic", "select:graphic"], ["Onscreen Placeholder", "select:placeholder"],
      ["Need to Find", "select:needfind"], ["Visual Undefined", "select:undefined"]]);
    await next.keyboard.press("Home");
    await next.keyboard.press("End");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Visual Undefined");
    await next.keyboard.press("Escape");
    assert.equal(await next.locator(menu).count(), 0);
    await selectWords(next, row, 1, 1);
    await next.keyboard.press("Tab");
    assert.equal(await next.evaluate(() => document.activeElement?.getAttribute("data-cmt-selbtn")), "visual");
    await next.keyboard.press("Enter");
    assert.equal((await shown(next)).label, "Add a visual on “the”");
    await next.keyboard.press("Tab");
    assert.equal(await next.locator(menu).count(), 0);
    await next.mouse.click(5, 795);

    await next.mouse.move(0, 0);
    await next.evaluate(() => document.getElementById("next-page-scroller").scrollTo(0, 0));
  },
  // Changing and deleting write, so they run on a copy of the seeded script.
  async afterStates({ next, page, origin, saved: seed, evidence }) {
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
    // A valid source-free waiting occurrence, added only to this disposable copy.
    const waitingRow = stillRow({ document: copy });
    const nativeScenario = nativeReselectFixture(waitingRow.primaryVisualSequence.slots[0].payload);
    // The design's original stills are pinned. Use the same source reference
    // and rendering policies as the independent native reselect fixture, but
    // make this occurrence explicitly unpinned *before creating the disposable
    // project*. Never strip provenance from an existing saved project.
    const editableSlot = waitingRow.primaryVisualSequence.slots[0];
    editableSlot.payload = { ...nativeScenario.parent.payload, payloadId: editableSlot.payload.payloadId };
    copy.activeDraft.blocks.push(nativeScenario.row);
    const waitingId = randomUUID();
    waitingRow.unattachedVisuals = [...(waitingRow.unattachedVisuals ?? []), {
      slotId: waitingId, version: 1, payload: { kind: "visual", payloadId: randomUUID(),
        pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Z51 waiting fixture" },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: waitingRow.primaryVisualSequence.slots[0].payload.framingPolicy ?? "contain" },
    }];
    // An independent excluded narration row exercises actual card rendering
    // without excluding a row with existing cues, pinned media or annotations.
    const excludedId = randomUUID();
    const text = "Z51 excluded fixture";
    const placeholder = () => ({ kind: "visual", payloadId: randomUUID(),
      pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Z51 unavailable fixture" },
      audioPolicy: "mute", framingPolicy: "contain" });
    copy.activeDraft.blocks.push({ id: excludedId, type: "narration", orderKey: "row-" + excludedId, version: 1,
      text, tokens: [...text.matchAll(/\S+/gu)].map(match => ({ id: randomUUID(), value: match[0],
        startOffset: match.index, endOffset: match.index + match[0].length })),
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
        id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, payload: { ...placeholder(), sourceUsage: null }, playoutPolicy: "match_structural_interval",
      }] }, overlayEvents: [], timingPolicy: "narration_spine", state: "excluded", notes: [] });
    if (!standaloneCards({ document: copy }).some(card => card.kind !== "Footage")) {
      const id = randomUUID();
      copy.activeDraft.blocks.push({ id, type: "visual_only", orderKey: "row-" + id, version: 1,
        payload: placeholder(), visualOnlyTiming: { kind: "visual_only" } });
    }
    // The standalone payload has a different schema from a narrated payload.
    // Fail with the real contract diagnostics rather than an opaque HTTP 400.
    const validation = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { readFileSync } from "node:fs";
      import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
      console.log(JSON.stringify(validateScriptDocumentV2(JSON.parse(readFileSync(0, "utf8")))));
    `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(copy), encoding: "utf8" }));
    assert.equal(validation.valid, true, JSON.stringify(validation.diagnostics));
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

    // The positive type menu keyboard journey uses the unpinned copy,
    // independently of the pinned-refusal journey on the original.
    assert.equal(still.payload.researchStill, undefined);
    await trigger.click();
    assert.equal((await shown(next)).label, "Still Image actions");
    await next.locator(menu + ' [data-z51-action="type"]').click();
    assert.deepEqual(await shown(next), { label: "Change type", role: "menu", template: "z51-menu", heading: "Change type",
      items: [["On Camera", "change:oc"], ["Web Capture", "change:capture"],
        ["Onscreen Placeholder", "change:placeholder"], ["Need to Find", "change:needfind"], ["Visual Undefined", "change:undefined"]] });
    await next.keyboard.press("Home");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "On Camera");
    await next.keyboard.press("ArrowDown");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Web Capture");
    await next.keyboard.press("End");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Visual Undefined");
    await next.keyboard.press("Escape");
    assert.deepEqual(await head(), original, "menu navigation must not save");
    await excludedMenus(next, original, excludedId, head);
    await occurrenceMenus(next, original, row.id, waitingId, head);
    await next.evaluate(async () => { globalThis.z51Edits = (await import("/next/app.js")).currentEdits; });
    const reselectCamera = cameraRow(original);
    const reselectClip = reselectCamera.primaryVisualSequence.slots.find(slot => slot.payload?.researchClip);
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await next.setViewportSize(size);
      await reselectRange(next, origin, head, row, still, size, evidence, "hover");
      await reselectRange(next, origin, head, reselectCamera, reselectClip, size, evidence, "menu");
      const { row: nativeRow, parent, child } = nativeScenario;
      await reselectRange(next, origin, head, nativeRow, child, size, evidence, "hover",
        { ...nativeScenario, name: "wrapped-keyboard", start: 3, last: 11, keyboard: true });
      await reselectRange(next, origin, head, nativeRow, child, size, evidence, "menu",
        { ...nativeScenario, name: "one-word-return", start: 5 });
      await reselectRange(next, origin, head, nativeRow, parent, size, evidence, "menu",
        { ...nativeScenario, name: "exact-swap", start: 14, last: 15, swap: true });
      assert.deepEqual((await head()).document, original.document);
    }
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
      await pickDuringSave(next, row, trigger, head, { dismiss: size.width === 1280 ? "outside" : "scroll" });
      await pickDuringSave(next, row, trigger, head, { dismiss: "outside", fail: true });
      // A failed PUT stays unsaved, by design. Reload only this disposable copy
      // after verifying no mutation reached the host.
      // Leaving the page blurs the prose, and blur flushes the unsaved edit
      // (edits.leave). Drop that flush so the disposable copy stays pristine.
      const discard = dialog => dialog.accept();
      const documentUrl = `**/authoring/projects/${copyId}/document`;
      const dropPut = route => route.request().method() === "PUT" ? route.abort() : route.continue();
      await next.route(documentUrl, dropPut);
      next.on("dialog", discard);
      try {
        await next.reload();
        await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
      } finally {
        next.off("dialog", discard);
        await next.unroute(documentUrl, dropPut);
      }
      assert.deepEqual((await head()).document, original.document);
      await next.evaluate(async () => { globalThis.z51Edits = (await import("/next/app.js")).currentEdits; });
    }
    await next.setViewportSize({ width: 1280, height: 800 });

    // A real selected range must not swallow a subsequent ordinary card Delete.
    // Keep this native sequence on the disposable copy and prove the exact Undo.
    const beforeSelectedDelete = await head();
    assert.deepEqual(beforeSelectedDelete.document, original.document);
    // The preceding slow-save probes leave the page scrolled to a different row
    // and resize it. Start this independent pointer scenario on a fresh, saved
    // page so no resize/redraw from those probes can cancel the selection.
    await next.goto(origin + "/next/?project=" + copyId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await next.evaluate(async () => { globalThis.z51Edits = (await import("/next/app.js")).currentEdits; });
    const selectedWords = spoken(row);
    assert.ok(selectedWords.length >= 3, "Still Image row has a middle word range");
    await trigger.scrollIntoViewIfNeeded();
    // As in the pinned-clip selection below, hit the interior carets rather
    // than the ambiguous shared boundary between adjacent rendered word runs.
    await selectText(next, proseOf(next, row), selectedWords[1].startOffset + 1, selectedWords[2].endOffset - 1);
    try {
      await next.locator(toolbar).waitFor();
    } catch (error) {
      const state = await next.evaluate(async () => {
        const { readSelection } = await import("/next/z51-selection-toolbar.js");
        const selection = document.getSelection();
        const live = readSelection(document.getElementById("z20-script"), selection);
        return { collapsed: selection.isCollapsed, target: live?.target, bad: live?.bad,
          activeProse: document.activeElement?.getAttribute("data-prose"),
          scrollTop: document.getElementById("next-page-scroller").scrollTop,
          save: globalThis.z51Edits().save };
      });
      throw Error("Selected-word card Delete setup did not show toolbar: " + JSON.stringify(state), { cause: error });
    }
    const selectedForDelete = await next.evaluate(async () => {
      const { readSelection } = await import("/next/z51-selection-toolbar.js");
      return readSelection(document.getElementById("z20-script"), document.getSelection())?.target;
    });
    assert.deepEqual(selectedForDelete, { rowId: row.id, text: row.text,
      selection: { start: selectedWords[1].startOffset, end: selectedWords[2].endOffset } });
    await trigger.click();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert.equal((await shown(next)).label, "Still Image actions");
    assert.equal(await next.locator(toolbar).count(), 0);
    const rangeSurvives = await next.evaluate(() => !document.getSelection().isCollapsed);
    const deleteItem = next.locator(menu + ' [data-z51-action="delete"]');
    const deleteBox = await deleteItem.boundingBox();
    assert.ok(deleteBox, "wired Delete has native pointer geometry");
    const deleteCommands = [];
    const trackDelete = request => {
      if (request.method() === "POST" && request.url() === origin + "/authoring/command") {
        deleteCommands.push(request.postDataJSON()?.command);
      }
    };
    next.on("request", trackDelete);
    try {
      await act(next, () => next.mouse.click(deleteBox.x + deleteBox.width / 2, deleteBox.y + deleteBox.height / 2));
    } catch (error) {
      throw Error("Native card Delete failed; selected range survived menu opening: " + rangeSurvives, { cause: error });
    } finally { next.off("request", trackDelete); }
    assert.deepEqual(deleteCommands.map(command => [command?.kind, command?.blockId, command?.slotId]),
      [["delete_visual", row.id, still.id]]);
    assert.equal(await slotOf(row.id, still.id), undefined);
    assert.equal(await undoTitle(next), "Undo Delete Still Image (Cmd/Ctrl+Z)");
    assert.equal(await next.evaluate(() => globalThis.z51Edits().undo.length), 1);
    await next.waitForFunction(id => document.activeElement?.getAttribute("data-addvisual") === id, row.id);
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, beforeSelectedDelete.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");
    await waitForAsync(next, async id => {
      const app = await import("/next/app.js");
      return app.currentProject().head.document === app.currentEdits().document &&
        !!document.querySelector(`#z20-script [data-vmore="${id}"]`);
    }, still.id, { timeout: 15_000 });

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

    // Add on real selected words and verify the canonical saved coverage,
    // including the return to the surrounding base; Undo restores all metadata.
    const words = spoken(camera);
    const first = 1, last = 2;
    const before = await head();
    // The saved revision advances before the asynchronous region redraw and focus
    // restoration finish. Do not start a native drag on the old prose. Delete and
    // Undo both return focus to this row's add button, so also require the restored
    // card. (The page's own head.revision stays at the pre-save value here.)
    await next.waitForFunction(({ rowId, slotId }) =>
      !!document.querySelector(`#z20-script [data-vmore="${slotId}"]`) &&
      document.activeElement?.getAttribute("data-addvisual") === rowId, { rowId: camera.id, slotId: clip.id });
    // Hit the interiors of the target words, not a shared caret boundary where
    // native hit-testing can choose the previous run. The product must snap the
    // partial selection to the exact whole words. afterLoad still tests edges.
    await selectText(next, proseOf(next, camera), words[first].startOffset + 1, words[last].endOffset - 1);
    await next.locator(toolbar).waitFor();
    const selected = await next.evaluate(async () => {
      const { readSelection } = await import("/next/z51-selection-toolbar.js");
      return readSelection(document.getElementById("z20-script"), document.getSelection())?.target;
    });
    assert.deepEqual(selected, { rowId: camera.id, text: camera.text,
      selection: { start: words[first].startOffset, end: words[last].endOffset } }, "native selection snapped to the exact intended words");
    await openSelectionMenu(next);
    assert.equal((await shown(next)).label, "Add a visual on “the” … “channel”");
    const [request] = await Promise.all([
      next.waitForRequest(request => request.method() === "POST" && request.url() === origin + "/authoring/command" &&
        request.postDataJSON()?.command?.kind === "add_visual_on_selection"),
      act(next, () => next.locator(menu + ' [data-z51-action="select:needfind"]').click()),
    ]);
    const sent = request.postDataJSON().command;
    assert.equal(sent.blockId, camera.id);
    assert.equal(sent.startTokenId, words[first].id, "command starts on the first selected word");
    assert.equal(sent.endTokenId, words[last].id, "command ends on the last selected word");
    const changed = await head();
    const beforeRow = before.document.activeDraft.blocks.find(block => block.id === camera.id);
    const afterRow = changed.document.activeDraft.blocks.find(block => block.id === camera.id);
    const oldIds = new Set(beforeRow.primaryVisualSequence.slots.map(slot => slot.id));
    const additions = afterRow.primaryVisualSequence.slots.filter(slot => !oldIds.has(slot.id) &&
      slot.kind === "content" && slot.payload.pictureKind === "unresolved_visual");
    assert.equal(additions.length, 1);
    assert.equal(additions[0].id, sent.slotId);
    assert.equal(additions[0].boundaryBefore.anchor?.tokenId, words[first].id, "saved slot starts on the selected token");
    const projected = projectedCards(changed.document, camera.id).find(card => card.slotId === additions[0].id);
    assert.ok(projected, "saved selection has canonical coverage");
    assert.equal(projected.startTokenIndex, first);
    assert.equal(projected.endTokenIndexExclusive, last + 1);
    assert.equal(spoken(afterRow)[projected.startTokenIndex].id, words[first].id);
    assert.equal(spoken(afterRow)[projected.endTokenIndexExclusive - 1].id, words[last].id);
    assert.equal(await undoTitle(next), "Undo Add Need to Find on selected words (Cmd/Ctrl+Z)");
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, before.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");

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
