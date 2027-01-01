import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { selectText } from "./select-text.mjs";
import { waitForAsync } from "./wait-async.mjs";
import { savedUses } from "./99-z42-quotes.seed-check.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";

const dialog = "[data-q30dlg]";
const list = '[role="list"][aria-label="Quotes"][data-z42-state="available"]';
const card = id => '[data-z42-card="' + id + '"]';
const prose = id => '[data-prose="' + id + '"]';
const ready = page => page.locator(list).waitFor({ state: "attached", timeout: 30_000 });
const current = page => page.evaluate(async () => (await import("/next/app.js")).currentEdits());
const blocks = saved => saved.document.activeDraft.blocks;
const spoken = row => row.tokens.filter(token => token.spoken !== false);
export const findRow = saved => blocks(saved).find(row => row.type === "narration" && row.state === "active" &&
  row.text.startsWith("Across the channel") && !row.plainDirection && row.primaryVisualSequence && spoken(row).length > 3 &&
  spoken(row).some((token, index) => index > 0 && /[.!?][”"’)]*$/u.test(row.text.slice(0, token.startOffset).trimEnd())));
const boundary = row => spoken(row).find((token, index) => index > 0 && /[.!?][”"’)]*$/u.test(row.text.slice(0, token.startOffset).trimEnd()));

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

export async function openTarget(page, row, quoteId, kind, wholeSentence = false, activation = "pointer") {
  await ready(page);
  const place = page.locator(card(quoteId) + " [data-q30place]");
  await place.scrollIntoViewIfNeeded();
  const start = kind === "attach" ? spoken(row)[0].startOffset : kind === "invalid" ? spoken(row).find(t => t.value.length > 2).startOffset + 1 : boundary(row).startOffset;
  const end = kind === "attach" ? (wholeSentence ? spoken(row)[spoken(row).indexOf(boundary(row)) - 1] : spoken(row)[2]).endOffset : start;
  await selectText(page, page.locator(prose(row.id)), start, end);
  if (kind === "attach") {
    // #2476 makes ordinary selected-word placement a write, not a dialog.
    // The explicit EV24 Quote Box picker still opens the confirmation. Reach
    // that real UI before clicking Place so capture/cancel cannot write the seed.
    await page.locator('[data-cmt-selbtn="visual"]').click();
    await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
    await page.getByRole("menuitem", { name: /EV24 Quote Box/ }).click();
    await page.locator("[data-z51-quote-picker]").waitFor();
  }
  if (activation === "keyboard") {
    // Keep the actual native selection; move focus to the real card control,
    // then let the browser deliver Enter (not a synthetic click or state setter).
    await place.focus();
    assert.equal(await place.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press("Enter");
  } else {
    await place.click();
  }
  await page.locator(dialog).waitFor();
  if (kind === "invalid") {
    assert.equal(await page.locator(dialog + " [data-q30go]").count(), 0);
  } else {
    assert.equal(await page.locator(dialog + " [data-q30go]").textContent(), kind === "attach" ? "Attach quote" : "Insert quote");
    assert.equal(await page.locator("[data-cmt-selbar]").count(), 0);
    assert.ok(await page.locator(kind === "attach" ? "[data-z54-range]" : "[data-z54-caret]").count());
  }
}

// Inspect the live accessibility relationships, not just the presence of
// attributes or a snapshot of the prototype markup.
async function assertDialog(page, kind) {
  const root = page.locator(dialog);
  assert.equal(await root.count(), 1);
  assert.equal(await page.getByRole("dialog", { name: "Place in script", exact: true }).count(), 1);
  const semantics = await root.evaluate(node => {
    const resolve = attr => (node.getAttribute(attr) ?? "").trim().split(/\s+/u).filter(Boolean).map(id => {
      const matches = [...document.querySelectorAll("[id]")].filter(el => el.id === id);
      const target = document.getElementById(id);
      return { id, count: matches.length, owned: !!target && node.contains(target) && target !== node,
        visible: !!target?.getClientRects().length && getComputedStyle(target).visibility === "visible",
        text: target?.innerText.trim() ?? "" };
    });
    return { role: node.getAttribute("role"), modal: node.getAttribute("aria-modal"),
      label: node.getAttribute("aria-label"), heading: resolve("aria-labelledby"),
      description: resolve("aria-describedby") };
  });
  assert.equal(semantics.role, "dialog");
  assert.equal(semantics.modal, "false");
  assert.equal(semantics.label, null, "no overriding dialog aria-label");
  assert.equal(semantics.heading.length, 1);
  assert.equal(semantics.description.length, 1);
  for (const ref of [...semantics.heading, ...semantics.description]) {
    assert.equal(ref.count, 1, "unique live IDREF: " + ref.id);
    assert.ok(ref.owned && ref.visible && ref.text, "visible owned IDREF: " + JSON.stringify(ref));
  }
  assert.notEqual(semantics.heading[0].id, semantics.description[0].id);
  assert.equal(semantics.heading[0].text, "Place in script");
  const description = {
    insert: /Insert quote\s+Adds the quote before .+ as spoken words in quotation marks/su,
    attach: /Attach quote · narration unchanged\s+Adds .+ and a quote box on .+/su,
    invalid: /No place chosen in the script\s+The caret is inside a sentence or the selection is not available/u,
    none: /No place chosen in the script\s+Click a sentence boundary in the script to insert/u,
  }[kind];
  assert.match(semantics.description[0].text, description, "actual destination guidance: " + kind);
  const valid = kind === "insert" || kind === "attach";
  const action = valid ? (kind === "insert" ? "Insert quote" : "Attach quote") : "Close";
  const focused = root.locator(valid ? "[data-q30go]" : "[data-q30cancel]");
  assert.equal(await root.getByRole("button", { name: action, exact: true }).count(), 1);
  assert.equal(await focused.evaluate(node => document.activeElement === node), true,
    "initial dialog focus: " + kind);
  if (!valid) assert.equal(await root.locator("[data-q30go]").count(), 0);
  else {
    assert.equal(await root.getByRole("button", { name: "Cancel", exact: true }).count(), 1);
    const cue = page.locator("[data-z54-tag]");
    assert.equal(await cue.count(), 1);
    assert.equal(await cue.getAttribute("aria-hidden"), "true");
    assert.match(await cue.textContent(), kind === "insert" ? /^Insert quote · before “.+…”$/u :
      /^Attach quote · narration unchanged$/u);
  }
}

async function assertPrimaryRing(page, keyboard) {
  const primary = page.locator(dialog + " [data-q30go]");
  const ring = await primary.evaluate(node => {
    const css = getComputedStyle(node);
    return { focused: document.activeElement === node, keyboard: node.matches(":focus-visible"),
      style: css.outlineStyle, width: css.outlineWidth, offset: css.outlineOffset, color: css.outlineColor };
  });
  if (keyboard) assert.equal(ring.keyboard, true, "native keyboard focus-visible on primary");
  assert.deepEqual({ focused: ring.focused, style: ring.style, width: ring.width,
    offset: ring.offset, color: ring.color }, {
    focused: true, style: "solid", width: "2px", offset: "2px", color: "rgb(22, 24, 28)",
  }, "computed r36 primary focus ring");
}

async function assertKeyboardCancel(page, row, quoteId, kind) {
  await openTarget(page, row, quoteId, kind, true, "keyboard");
  await assertDialog(page, kind);
  // Native Tab traversal must work within the nonmodal dialog and paint the
  // real focus-visible primary, independently of its initial scripted focus.
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.locator(dialog + " [data-q30cancel]").evaluate(node =>
    document.activeElement === node), true, "Shift+Tab reaches Cancel");
  await page.keyboard.press("Tab");
  await assertPrimaryRing(page, true);
  await page.keyboard.press("Escape");
  await page.locator(dialog).waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-z54-tag], [data-z54-caret], [data-z54-range]").count(), 0);
  const place = page.locator(card(quoteId) + " [data-q30place]");
  assert.equal(await place.evaluate(node => document.activeElement === node), true,
    "Escape returns focus to the originating Place action");
}

async function savedAction(next, head, run) {
  const before = await head();
  await run();
  await waitForAsync(next, async revision => {
    const state = (await import("/next/app.js")).currentEdits();
    if (state?.message) throw Error(state.message);
    return state?.save === "saved" && state.revision > revision;
  }, before.revision, { timeout: 30_000 });
  return head();
}

function assertPlacement(saved, quote, { rowId, first, last, beforeId, unchanged, missing = false } = {}) {
  const matches = blocks(saved).flatMap(row => (row.overlayEvents ?? []).filter(event =>
    event.quoteBox?.researchQuoteId === quote.itemId).map(event => ({ row, event })));
  assert.equal(matches.length, 1);
  const { row, event } = matches[0], box = event.quoteBox;
  if (rowId) assert.equal(row.id, rowId);
  assert.equal(box.researchProjectId, quote.researchProjectId);
  assert.equal(box.researchSourceId, quote.sourceId);
  assert.equal(box.researchQuoteVersion, quote.itemVersion);
  for (const name of ["speakerName", "speakerTitle", "citationText", "italicSpan"]) {
    const empty = name.startsWith("speaker") ? "" : null;
    assert.deepEqual(box[name] ?? empty, quote[name] ?? empty, name);
  }
  assert.equal(box.displayText, quote.displayText);
  assert.ok(box.researchQuoteUseId);
  const background = row.primaryVisualSequence.slots.find(slot => slot.payload?.payloadId === box.backgroundPayloadId);
  assert.ok(background, "saved overlay links to a real background");
  assert.equal(background.payload.pictureKind, missing ? "unresolved_visual" : "image");
  const words = spoken(row), a = words.findIndex(t => t.id === event.timing.start.anchor.tokenId),
    b = words.findIndex(t => t.id === event.timing.end.anchor.tokenId);
  assert.ok(a >= 0 && b >= a);
  if (unchanged !== undefined) {
    assert.equal(row.text, unchanged);
    assert.equal(words[a].id, first);
    assert.equal(words[b].id, last);
  } else {
    if (beforeId !== undefined) assert.equal(words[b + 1]?.id ?? null, beforeId);
    const source = (quote.displayText.includes("[") || quote.displayText.includes("]")) ? quote.text : quote.displayText;
    const quoted = /^(?:“.*”|".*")$/su.test(source.trim()) ? source.trim() : "“" + source.trim() + "”";
    assert.equal(row.text.slice(words[a].startOffset, words[b].endOffset), quoted);
    for (const token of words.slice(a, b + 1)) assert.deepEqual(token.researchQuoteProvenance, {
      researchProjectId: quote.researchProjectId, researchQuoteId: quote.itemId,
      researchSourceId: quote.sourceId, useId: box.researchQuoteUseId,
    });
  }
  assert.equal(savedUses(saved, quote), 1);
  return row;
}

// Real pointer presses on static dialog chrome must not trigger focusout dismissal.
const chromeSelectors = ["[data-z54-header] > :first-child", "[data-z54-destination] > :last-child"];
async function pressDialogChrome(next, selectors = chromeSelectors) {
  const destination = await next.locator(dialog + " [data-z54-destination]").textContent();
  for (const selector of selectors) {
    await next.locator(dialog + " " + selector).click();
    assert.equal(await next.locator(dialog).count(), 1, "native chrome click keeps dialog open: " + selector);
    assert.equal(await next.locator(dialog + " [data-z54-destination]").textContent(), destination);
    assert.equal(await next.locator(dialog + " [data-q30go]").isEnabled(), true);
    assert.equal(await next.locator("[data-z54-caret]").count(), 1);
  }
}

// Use a fresh seeded copy for each real offscreen drag, so exact quote use and
// adjacency can be checked independently of the other placement scenarios.
async function offscreenDrag({ next, page, origin, seed, size, quote, mode }) {
  const copyId = randomUUID();
  const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
  copy.id = randomUUID();
  await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
    clientRequestId: randomUUID(), document: copy });
  const head = () => fixture(page, "/authoring/projects/" + copyId + "/document");
  const prior = await head();
  await next.setViewportSize(size);
  await next.goto(origin + "/next/?project=" + copyId);
  await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  await ready(next);
  const source = next.locator(card(quote.itemId) + " [data-q30excerpt]");
  await source.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  assert.ok(from);
  const scroller = next.locator("#next-page-scroller");
  const initial = await scroller.evaluate((el, ids) => {
    const r = el.getBoundingClientRect();
    const top = r.top + el.clientTop, bottom = top + el.clientHeight;
    const candidates = [...el.querySelectorAll("[data-rowband]")].filter(n => ids.includes(n.getAttribute("data-rowband")))
      .map(n => ({ id: n.getAttribute("data-rowband"), rect: n.getBoundingClientRect() }))
      .filter(({ rect }) => rect.top >= bottom && rect.height > 0 && rect.left + 12 < r.left + el.clientWidth)
      .sort((a, b) => a.rect.top - b.rect.top);
    const target = candidates[0];
    if (!target) return null;
    // Start away from any existing row gap, so the new gap at the same
    // stationary client point is distinguishable from the initial preview.
    const edges = [...el.querySelectorAll("[data-rowband]")].flatMap(n => {
      const rect = n.getBoundingClientRect(); return [rect.top, rect.bottom];
    });
    const center = Array.from({ length: Math.max(0, Math.floor(bottom - top - 128)) }, (_, i) => top + 64 + i)
      .sort((a, b) => Math.abs(a - (top + bottom) / 2) - Math.abs(b - (top + bottom) / 2))
      .find(y => edges.every(edge => Math.abs(y - edge) >= 16) &&
        target.rect.bottom - y - 2 <= el.scrollHeight - el.clientHeight - el.scrollTop);
    return { id: target.id, x: target.rect.left + 12, top, bottom, scrollTop: el.scrollTop,
      targetTop: target.rect.top, targetBottom: target.rect.bottom, center };
  }, blocks(prior).filter(row => row.type === "narration" && row.state === "active").map(row => row.id));
  assert.ok(initial, mode + " requires a row initially entirely below the script viewport");
  assert.ok(initial.targetTop >= initial.bottom);
  const band = next.locator('[data-rowband="' + initial.id + '"]');
  await savedAction(next, head, async () => {
    await next.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await next.mouse.down();
    try {
      const center = mode === "wheel" ? initial.center : (initial.top + initial.bottom) / 2;
      assert.ok(Number.isFinite(center), "wheel requires a reachable stationary point away from existing gaps");
      await next.mouse.move(initial.x, mode === "edge" ? initial.bottom - 8 : center, { steps: 15 });
      assert.equal(await next.locator("[data-z54-dragging]").count(), 1);
      // Capture the actual visible cue before scrolling, not merely the
      // presence of a ghost. Wheel must land on the new gap without another
      // pointermove. Edge scrolling is checked before moving to the target.
      const beforeCue = await next.locator("[data-z54-gap], [data-z54-caret], [data-z54-range], [data-z54-ghost]").evaluateAll(nodes =>
        nodes.map(n => [n.getAttributeNames().find(a => a.startsWith("data-z54-")), n.style.top, n.style.left, n.textContent]));
      if (mode === "wheel") await next.mouse.wheel(0, Math.ceil(initial.targetBottom - center - 2));
      // Observe the first real scroll independently of the target geometry.
      // On the unfixed code wheel scroll dismisses the drag; edge never moves.
      try {
        await next.waitForFunction(scrollTop =>
          globalThis.document.getElementById("next-page-scroller").scrollTop > scrollTop,
        initial.scrollTop, { timeout: 15_000 });
      } catch (error) {
        if (error.name !== "TimeoutError") throw error;
        assert.ok(await scroller.evaluate(el => el.scrollTop) > initial.scrollTop, "native " + mode + " scroll must move script");
        throw error;
      }
      assert.equal(await next.locator("[data-z54-dragging]").count(), 1, mode + " must not cancel active drag");
      await next.waitForFunction(({ id, scrollTop, mode, center }) => {
        const el = globalThis.document.getElementById("next-page-scroller");
        const target = [...el.querySelectorAll("[data-rowband]")].find(n => n.getAttribute("data-rowband") === id);
        const viewport = el.getBoundingClientRect(), rect = target.getBoundingClientRect();
        const top = viewport.top + el.clientTop, bottom = top + el.clientHeight;
        if (!(el.scrollTop > scrollTop && rect.bottom > top + 48 && rect.bottom < bottom - 48)) return false;
        if (mode === "wheel") {
          const gap = globalThis.document.querySelector("[data-z54-gap]");
          return Math.abs(rect.bottom - center) < 15 && !!gap &&
            Math.abs(parseFloat(gap.style.top) - rect.bottom) <= 1;
        }
        return true;
      }, { ...initial, mode, center }, { timeout: 15_000 });
      assert.equal(await next.locator("[data-z54-dragging]").count(), 1, mode + " must not cancel active drag");
      if (mode === "wheel") {
        const afterCue = await next.locator("[data-z54-gap], [data-z54-caret], [data-z54-range], [data-z54-ghost]").evaluateAll(nodes =>
          nodes.map(n => [n.getAttributeNames().find(a => a.startsWith("data-z54-")), n.style.top, n.style.left, n.textContent]));
        assert.notDeepEqual(afterCue, beforeCue, "wheel changes the displayed destination without pointer movement");
      } else {
        // Leave the edge zone first, then measure the now stationary band.
        await next.mouse.move(initial.x, center);
        const to = await band.boundingBox();
        assert.ok(to);
        await next.mouse.move(to.x + 12, to.y + to.height - 2);
        await next.waitForFunction(id => {
          const target = [...globalThis.document.querySelectorAll("[data-rowband]")].find(n => n.getAttribute("data-rowband") === id);
          const gap = globalThis.document.querySelector("[data-z54-gap]");
          return !!gap && Math.abs(parseFloat(gap.style.top) - target.getBoundingClientRect().bottom) <= 1;
        }, initial.id);
      }
    } catch (error) {
      // A failed assertion must never accidentally release onto an old target.
      await next.keyboard.press("Escape");
      throw error;
    } finally { await next.mouse.up(); }
  }).catch(async error => {
    assert.deepEqual(await head(), prior, "failed/cancelled native drag must not write");
    throw error;
  });
  const saved = await head();
  const added = assertPlacement(saved, quote, { beforeId: null });
  assert.equal(blocks(saved).findIndex(b => b.id === added.id), blocks(saved).findIndex(b => b.id === initial.id) + 1,
    mode + " drops after the initially offscreen row, not the old target");
  assert.equal((await current(next)).undo.length, 1);
  assert.equal(await next.locator("[data-z54-dragging], [data-z54-ghost], [data-z54-gap]").count(), 0);
  await next.reload();
  await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.deepEqual((await next.evaluate(async () => (await import("/next/app.js")).currentProject())).head, saved);
  console.log("Z54 native " + mode + " offscreen placement and reopen:", size.width + "x" + size.height);
}

export default {
  id: "z54-quote-placement",
  async afterLoad({ next, report }) {
    await ready(next);
    assert.equal(await next.locator(dialog).count(), 0);
    assert.ok(await next.locator(card(report.research.quotes["Q-0031"].id) + " [data-q30place]").isEnabled());
  },
  async afterStates({ next, page, origin, saved: seed, report }) {
    // Isolated saved copies leave the default seed and other owners unchanged.
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      const copyId = randomUUID();
      const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
      copy.id = randomUUID();
      await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
        clientRequestId: randomUUID(), document: copy });
      const head = () => fixture(page, "/authoring/projects/" + copyId + "/document");
      const original = await head();
      const row = findRow(original);
      assert.ok(row);
      await next.setViewportSize(size);
      await next.goto(origin + "/next/?project=" + copyId);
      await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
      await ready(next);
      const catalog = await fixture(page, "/authoring/research/" + copyId + "/projects/" + report.research.projectId + "/quotes?offset=0");
      const quote = key => {
        const q = catalog.quotes.find(q => q.itemId === report.research.quotes[key].id);
        assert.ok(q, "authorized quote " + key);
        return q;
      };
      const q1 = quote("Q-0031"), q4 = quote("Q-0034"), q2 = quote("Q-0032");
      // The separate disposable-checkout verifier restores the original
      // production files and runs only these same regressions on them.
      if (process.env.VERA_Z54_NATIVE_RED === "1") {
        const namedFailure = message => error => error.code === "ERR_ASSERTION" && error.message.includes(message);
        for (const selector of chromeSelectors) {
          await openTarget(next, row, q1.itemId, "insert");
          const message = "native chrome click keeps dialog open: " + selector;
          await assert.rejects(() => pressDialogChrome(next, [selector]), namedFailure(message));
          assert.equal(await next.locator(dialog).count(), 0);
          assert.deepEqual(await head(), original);
          console.log("Z54 baseline detected:", message, size.width + "x" + size.height);
        }
        for (const [mode, message] of [["wheel", "wheel must not cancel active drag"], ["edge", "native edge scroll must move script"]]) {
          await assert.rejects(() => offscreenDrag({ next, page, origin, seed, size, quote: q2, mode }), namedFailure(message));
          console.log("Z54 baseline detected:", message, size.width + "x" + size.height);
        }
        continue;
      }
      const place = next.locator(card(q1.itemId) + " [data-q30place]");
      // Preserve the pointer no-destination route independently of keyboard entry.
      await place.click();
      await next.locator(dialog).waitFor();
      await assertDialog(next, "none");
      await next.keyboard.press("Escape");
      await next.locator(dialog).waitFor({ state: "detached" });
      assert.deepEqual(await head(), original, "pointer closing without a destination must not write");
      await place.press("Enter");
      await next.locator(dialog).waitFor();
      assert.equal(await next.locator(dialog + " [data-q30go]").count(), 0);
      assert.equal(await next.locator(dialog).and(next.getByRole("dialog", { name: "Place in script", exact: true })).count(), 1);
      await assertNamedFocus(next, { locator: next.locator(dialog + " [data-q30cancel]"), role: "button", name: "Close" }, "Z54 no destination");
      await next.keyboard.press("Escape");
      await next.locator(dialog).waitFor({ state: "detached" });
      assert.equal(await place.evaluate(el => el.ownerDocument.activeElement === el), true);
      assert.deepEqual(await head(), original, "closing without a destination must not write");
      await openTarget(next, row, q1.itemId, "invalid");
      await assertDialog(next, "invalid");
      await next.locator(dialog + " [data-q30cancel]").click();
      assert.deepEqual(await head(), original, "closing an invalid destination must not write");
      for (const kind of ["insert", "attach"]) {
        await assertKeyboardCancel(next, row, q1.itemId, kind);
        assert.deepEqual(await head(), original, "keyboard cancellation must not write: " + kind);
        assert.equal((await current(next)).undo.length, 0);
      }
      await openTarget(next, row, q1.itemId, "insert");
      await assertDialog(next, "insert");
      await assertPrimaryRing(next, false);
      // The non-modal dialog starts on Insert, reverse Tab reaches Cancel,
      // and forward Tab returns to Insert. Never activate it on this route.
      const go = next.locator(dialog + " [data-q30go]");
      const cancel = next.locator(dialog + " [data-q30cancel]");
      await next.keyboard.press("Shift+Tab");
      await assertNamedFocus(next, { locator: cancel, role: "button", name: "Cancel" }, "Z54 reverse Tab");
      await next.keyboard.press("Tab");
      await assertNamedFocus(next, { locator: go, role: "button", name: "Insert quote" }, "Z54 forward Tab");
      await next.keyboard.press("Escape");
      await next.locator(dialog).waitFor({ state: "detached" });
      assert.equal(await place.evaluate(el => el.ownerDocument.activeElement === el), true);
      console.log("DF-81 Z54: Enter open, no-destination Close, Insert/Cancel focus order, Escape restore");
      assert.deepEqual(await head(), original, "keyboard cancellation must not write");
      assert.equal((await current(next)).undo.length, 0);
      await openTarget(next, row, q1.itemId, "insert");
      await assertDialog(next, "insert");
      await assertPrimaryRing(next, false);
      await pressDialogChrome(next);
      await next.locator(dialog + " [data-q30cancel]").click();
      assert.deepEqual(await head(), original);
      assert.equal((await current(next)).undo.length, 0);
      await openTarget(next, row, q1.itemId, "insert");
      await pressDialogChrome(next);
      const inserted = await savedAction(next, head, () => size.width === 1280 ?
        next.locator(dialog + " [data-q30go]").click() : next.keyboard.press("Enter"));
      await next.locator(dialog).waitFor({ state: "detached" });
      const insertedRow = assertPlacement(inserted, q1, { rowId: row.id, beforeId: boundary(row).id });
      const priorIds = new Set(row.tokens.map(token => token.id));
      const addedIds = insertedRow.tokens.filter(token => !priorIds.has(token.id)).map(token => token.id);
      assert.ok(addedIds.length > 0);
      assert.deepEqual(insertedRow.tokens.filter(token => priorIds.has(token.id)).map(token => [token.id, token.value]),
        row.tokens.map(token => [token.id, token.value]), "insertion preserves every original token in order");
      assert.equal((await current(next)).undo.length, 1);
      const undone = await savedAction(next, head, () => next.keyboard.press("ControlOrMeta+z"));
      assert.deepEqual(undone.document, original.document);
      const redone = await savedAction(next, head, () => next.keyboard.press("ControlOrMeta+Shift+z"));
      assert.deepEqual(redone.document, inserted.document);
      await next.reload();
      await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
      await ready(next);
      assert.deepEqual((await next.evaluate(async () => (await import("/next/app.js")).currentProject())).head, redone);
      assert.equal(await next.locator(card(q1.itemId)).getAttribute("data-z42-use-count"), "1");
      const marks = next.locator(prose(row.id) + " [data-z54-provenance]");
      assert.deepEqual(await marks.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-w"))), addedIds,
        "reopened inserted words, and only those words, retain their provenance marks");
      const edited = blocks(redone).find(b => b.id === row.id);
      await openTarget(next, edited, q4.itemId, "attach");
      await assertDialog(next, "attach");
      await assertPrimaryRing(next, false);
      assert.match(await next.locator(dialog).textContent(), /Need to Find/u);
      const attached = await savedAction(next, head, () => next.locator(dialog + " [data-q30go]").click());
      await next.locator(dialog).waitFor({ state: "detached" });
      assertPlacement(attached, q4, { rowId: row.id, first: spoken(edited)[0].id,
        last: spoken(edited)[2].id, unchanged: edited.text, missing: true });
      await next.reload();
      await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
      await ready(next);
      assert.deepEqual((await next.evaluate(async () => (await import("/next/app.js")).currentProject())).head, attached);
      // Drag a different quote to the exact visible row gap. Pointer input, not a direct POST.
      const source = next.locator(card(q2.itemId) + " [data-q30excerpt]");
      const band = next.locator('[data-rowband="' + row.id + '"]');
      await source.scrollIntoViewIfNeeded();
      // The edited narration band can be taller than the script viewport.
      // Scrolling the whole band into view does not guarantee its bottom
      // edge is visible. Center the exact drop edge before starting the
      // ordinary (non-scrolling) drag, outside the autoscroll zone.
      const target = await band.evaluate(async element => {
        const scroller = element.closest("#next-page-scroller");
        const bounds = scroller.getBoundingClientRect();
        const top = bounds.top + scroller.clientTop, bottom = top + scroller.clientHeight;
        scroller.scrollTop += element.getBoundingClientRect().bottom - (top + bottom) / 2;
        await new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)));
        const rect = element.getBoundingClientRect();
        const x = rect.left + 12, y = rect.bottom - 2;
        const under = globalThis.document.elementFromPoint(x, y);
        return { x, y, edge: rect.bottom, top, bottom, visible: scroller.contains(under),
          overProse: !!under?.closest("[data-prose]") };
      });
      assert.ok(target.edge > target.top + 48 && target.edge < target.bottom - 48 && target.visible && !target.overProse,
        "ordinary drag requires an exposed row gap away from scroll edges: " + JSON.stringify(target));
      const from = await source.boundingBox(), to = await band.boundingBox();
      assert.ok(from && to);
      await savedAction(next, head, async () => {
        await next.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await next.mouse.down();
        try {
          // Cross into the script at the target's central y, so this test
          // cannot accidentally exercise edge autoscroll en route.
          await next.mouse.move(from.x + from.width / 2, target.y);
          await next.mouse.move(target.x, target.y, { steps: 15 });
          await next.waitForFunction(id => {
            const row = [...globalThis.document.querySelectorAll("[data-rowband]")].find(n => n.getAttribute("data-rowband") === id);
            const gap = globalThis.document.querySelector("[data-z54-gap]");
            return !!gap && Math.abs(parseFloat(gap.style.top) - row.getBoundingClientRect().bottom) <= 1;
          }, row.id);
        } catch (error) {
          await next.keyboard.press("Escape");
          throw error;
        } finally { await next.mouse.up(); }
      });
      const gap = await head();
      const added = assertPlacement(gap, q2, { beforeId: null });
      assert.equal(blocks(gap).findIndex(b => b.id === added.id), blocks(gap).findIndex(b => b.id === row.id) + 1);
      await next.reload();
      await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
      assert.deepEqual((await next.evaluate(async () => (await import("/next/app.js")).currentProject())).head, gap);
      console.log("Z54 accessible dialog, keyboard/pointer focus rings, saved insertion, attachment, gap, cancellation, Undo/Redo, reopen:", size.width + "x" + size.height);
      for (const mode of ["wheel", "edge"]) {
        await offscreenDrag({ next, page, origin, seed, size, quote: q2, mode });
      }
    }
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(dialog).count(), 0);
  },
};
