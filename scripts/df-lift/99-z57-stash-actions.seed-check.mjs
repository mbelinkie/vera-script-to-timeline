/* global document */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const frame = "#next-frame";

// Fixture creation and readback go through the enrolled seed page, never /next/.
export async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status + " " + JSON.stringify(result.body));
  return result.body;
}

const menuItems = next => next.locator("#next-page-scroller [data-cmt-rm] [data-cmt-rm-item]").evaluateAll(items =>
  items.map(item => [item.getAttribute("data-cmt-rm-item"), item.children[0].textContent, item.children[1].textContent,
    item.hasAttribute("data-z57-unwired")]));
const focused = next => next.evaluate(() => document.activeElement?.getAttribute("data-cmt-rm-item") ??
  document.activeElement?.id ?? document.activeElement?.getAttribute("data-undo"));
// Settled: the writer is idle on a saved revision newer than `from`.
export async function savedAfter(next, from) {
  await next.waitForFunction(from => {
    const state = globalThis.z57Edits();
    return state.message || state.save === "saved" && state.revision > from;
  }, from, { timeout: 15_000 });
  assert.equal(await next.evaluate(() => globalThis.z57Edits().message), "");
}

export default {
  id: "z57-stash-actions",
  async afterLoad({ next }) {
    // The seeded session is an enrolled local Producer: every row's ⋯ is wired, none is open.
    assert.equal(await next.locator("#z20-script [data-rowmenu][data-z20-unwired]").count(), 0);
    assert.ok(await next.locator('#z20-script [data-rowmenu][aria-expanded="false"]').count() > 0);
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
  },
  // Stashing writes, so it runs on a copy of the seeded script; the seed itself stays unchanged.
  async afterStates(ctx) {
    for (const [width, height] of [[1280, 800], [1024, 768]]) {
      await runSavedActions(ctx, { width, height });
    }
  },
};

export async function createSavedCopy(page, seed) {
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
      clientRequestId: randomUUID(), document: copy });
    const original = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(original.document.projectId, copyId);
    assert.notEqual(copyId, seed.document.projectId);
    return { copyId, original };
}

async function runSavedActions({ next, page, origin, saved: seed }, size) {
    const { copyId, original } = await createSavedCopy(page, seed);
    const row = original.document.activeDraft.blocks.find(block => block.type === "narration" && !block.plainDirection && block.text.length > 20);
    await next.setViewportSize(size);
    await next.goto(origin + "/next/?project=" + copyId + "&z11-state=stash");
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await next.evaluate(async () => { globalThis.z57Edits = (await import("/next/app.js")).currentEdits; });
    const button = next.locator(`#z20-script [data-rowmenu="${row.id}"]`);
    const rowMenuId = "rm-" + row.id.replace(/[^A-Za-z0-9_-]/gu, "_");

    // The ⋯ opens r36's menu: Stash first and focused; the rest not wired yet.
    await button.focus();
    await next.keyboard.press("Enter");
    assert.equal(await button.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await menuItems(next), [
      ["stash", "Stash", "Leaves the script and build. Returns as a row (edited).", false],
      ["music", "Add audio bed starting in this row", "", true],
      ["delete", "Delete row", "Asks first.", true],
      ["range", "Select range", "This row starts the range; the next row you choose in this section ends it.", true],
    ]);
    assert.equal(await focused(next), "stash");
    await next.keyboard.press("ArrowUp");
    assert.equal(await focused(next), "range");
    await next.keyboard.press("ArrowDown");
    assert.equal(await focused(next), "stash");

    // An unwired action does nothing; Escape closes and puts focus back on the ⋯.
    await next.locator('[data-cmt-rm-item="delete"]').click();
    assert.equal(await next.locator("[data-cmt-rm]").count(), 1);
    await next.keyboard.press("Escape");
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
    assert.equal(await button.getAttribute("aria-expanded"), "false");
    assert.equal(await focused(next), rowMenuId);

    // Leaving the menu for editable prose must release the arrow keys.
    const prose = next.locator(`[data-prose="${row.id}"]`);
    await button.click();
    await prose.focus();
    await next.keyboard.press("ArrowDown");
    assert.ok(await prose.evaluate(element => element === document.activeElement));
    assert.equal(await button.getAttribute("aria-expanded"), "false");

    // Clicking the trigger a second time closes the menu without reopening it.
    await button.click();
    await button.click();
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);

    // A press outside closes it too.
    await button.click();
    assert.equal(await next.locator("[data-cmt-rm]").count(), 1);
    await next.mouse.click(600, 120);
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);

    // Stash: the row leaves the script for Stash, saved as one Undo step.
    const from = await next.evaluate(() => globalThis.z57Edits().revision);
    await button.click();
    await next.locator('[data-cmt-rm-item="stash"]').click();
    await savedAfter(next, from);
    const head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.ok(!head.document.activeDraft.blocks.some(block => block.id === row.id));
    assert.ok(head.document.stash.some(bundle => bundle.rows.some(saved => saved.id === row.id)));
    await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).waitFor({ state: "detached" });
    await next.locator(`[data-df-family="z44-stash"] [data-sitem="${row.id}"]`).waitFor();
    const title = await next.locator("#next-z11-row2 [data-undo]").getAttribute("title");
    assert.match(title, /^Undo Stash “.+” \(Cmd\/Ctrl\+Z\)$/u);
    await next.waitForFunction(() => document.activeElement?.hasAttribute("data-undo"));

    // All return actions use this synthetic copy, never the common seed.
    const trigger = next.locator(`[data-cmt-stash] [data-more="${row.id}"]`);
    const dialog = next.locator("[data-place]");
    const openChooser = async action => {
      await trigger.click();
      await next.locator(`[data-smenu] [data-sact="${action}"]`).click();
      await dialog.waitFor();
      assert.equal(await dialog.getAttribute("aria-modal"), "true");
    };
    await openChooser("place");
    await dialog.locator("[data-placeq]").fill("zzzz-no-such-destination-1164");
    assert.equal(await dialog.locator("[data-placenone]").count(), 1);
    assert.ok(await dialog.locator("[data-placego]").isDisabled());
    await next.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    assert.deepEqual((await fixture(page, `/authoring/projects/${copyId}/document`)).document, head.document);

    // Restore a saved row through a real selectable gap and undo the restore.
    await openChooser("place");
    await dialog.locator("[data-placego]").click();
    await savedAfter(next, head.revision);
    const placed = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.ok(placed.document.activeDraft.blocks.some(block => block.id === row.id));
    assert.ok(!placed.document.stash.some(bundle => bundle.rows.some(saved => saved.id === row.id)));
    await dialog.waitFor({ state: "detached" });
    await button.waitFor();
    await next.locator("#next-z11-row2 [data-undo]").click();
    await savedAfter(next, placed.revision);
    const restashed = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(restashed.document, head.document);
    await trigger.waitFor();

    // Copy into script creates a fresh row and leaves the original in Stash.
    await openChooser("copy");
    await dialog.locator("[data-placego]").click();
    await savedAfter(next, restashed.revision);
    const copied = await fixture(page, `/authoring/projects/${copyId}/document`);
    const oldIds = new Set(head.document.activeDraft.blocks.map(block => block.id));
    const added = copied.document.activeDraft.blocks.filter(block => !oldIds.has(block.id));
    assert.equal(added.length, 1);
    assert.notEqual(added[0].id, row.id);
    assert.equal(added[0].text, row.text);
    assert.deepEqual(copied.document.stash, head.document.stash);
    await dialog.waitFor({ state: "detached" });
    await next.locator("#next-z11-row2 [data-undo]").click();
    await savedAfter(next, copied.revision);
    const copyUndone = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(copyUndone.document, head.document);
    await trigger.waitFor();

    // Undo puts it back exactly, with focus on its ⋯ again.
    await next.keyboard.press("ControlOrMeta+z");
    await savedAfter(next, copyUndone.revision);
    const restored = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(restored.document, original.document);
    await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).waitFor();
    await next.waitForFunction(id => document.activeElement?.id === id, rowMenuId);

    // Crossing the breakpoint rebuilds the page scroller; every ⋯ still opens its menu there.
    const alternate = size.width === 1280 ? { width: 1024, height: 768 } : { width: 1280, height: 800 };
    await next.setViewportSize(alternate);
    await next.locator(`#z20-script [data-df-variant="${alternate.width}x${alternate.height}"]`).first().waitFor();
    await button.click();
    assert.equal(await next.locator("#next-page-scroller [data-cmt-rm]").count(), 1);
    assert.equal(await focused(next), "stash");
    await next.keyboard.press("Escape");
    // A menu open while the viewport changes closes rather than being left behind.
    await button.click();
    await next.setViewportSize(size);
    await next.locator(`#z20-script [data-df-variant="${size.width}x${size.height}"]`).first().waitFor();
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
    assert.equal(await button.getAttribute("aria-expanded"), "false");

    // Typing, then clicking a ⋯: leaving the prose redraws the page under the press,
    // and the menu still opens on the redrawn ⋯ with Stash focused.
    const typed = await next.evaluate(() => globalThis.z57Edits().revision);
    await prose.focus();
    await prose.evaluate(element => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      element.ownerDocument.getSelection().removeAllRanges();
      element.ownerDocument.getSelection().addRange(range);
    });
    await next.keyboard.type(" ahoy");
    await savedAfter(next, typed);
    await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).click();
    await next.locator("#next-page-scroller [data-cmt-rm]").waitFor({ timeout: 5_000 });
    await next.waitForFunction(() => document.activeElement?.getAttribute("data-cmt-rm-item") === "stash");
    assert.equal(await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).getAttribute("aria-expanded"), "true");
    await next.keyboard.press("Escape");

    // A fresh saved return must survive reload (Undo history is session-local).
    const preReturn = await fixture(page, `/authoring/projects/${copyId}/document`);
    const beforeBlocks = preReturn.document.activeDraft.blocks;
    const sourceIndex = beforeBlocks.findIndex(block => block.id === row.id);
    assert.ok(sourceIndex >= 0, "typed row is still in the saved Draft before Stash");
    assert.equal(beforeBlocks[sourceIndex].text, row.text + " ahoy", "all queued typing reached the saved GET");
    assert.equal(preReturn.revision, await next.evaluate(() => globalThis.z57Edits().revision), "saved GET matches the settled writer revision");
    const sourceSection = beforeBlocks.slice(0, sourceIndex).findLast(block => block.type === "section")?.id ?? null;
    const originalGap = { sectionId: sourceSection,
      afterRowId: beforeBlocks[sourceIndex - 1]?.type === "section" ? null : beforeBlocks[sourceIndex - 1]?.id ?? null,
      beforeRowId: beforeBlocks[sourceIndex + 1]?.type === "section" ? null : beforeBlocks[sourceIndex + 1]?.id ?? null };
    await button.click();
    await next.locator('[data-cmt-rm-item="stash"]').click();
    await savedAfter(next, preReturn.revision);
    const savedStash = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(savedStash.revision, preReturn.revision + 1, "second Stash has its own saved revision");
    assert.ok(!savedStash.document.activeDraft.blocks.some(block => block.id === row.id), "second Stash removed the typed row from saved Draft");
    const bundle = savedStash.document.stash.find(item => item.rows.some(saved => saved.id === row.id));
    assert.ok(bundle, "second Stash saved the typed row in a bundle");
    assert.deepEqual(bundle.originalGap, originalGap, "bundle records the real source gap");
    assert.equal(bundle.rows.find(saved => saved.id === row.id).text, beforeBlocks[sourceIndex].text);
    await trigger.waitFor();
    await openChooser("place");
    const gaps = await dialog.locator("[data-gap]").evaluateAll(nodes =>
      nodes.map(node => JSON.parse(node.getAttribute("data-gap"))));
    const selectedIndex = gaps.findIndex(([sectionId]) => sectionId !== sourceSection);
    assert.ok(selectedIndex >= 0, "fixture supplies a different destination section");
    await dialog.locator("[data-gap]").nth(selectedIndex).locator("input").check();
    const [sectionId, afterRowId, beforeRowId] = gaps[selectedIndex];
    await dialog.locator("[data-placego]").click();
    await savedAfter(next, savedStash.revision);
    const returned = await fixture(page, `/authoring/projects/${copyId}/document`);
    const blocks = returned.document.activeDraft.blocks;
    const index = blocks.findIndex(block => block.id === row.id);
    assert.ok(index >= 0);
    assert.equal(blocks.filter(block => block.id === row.id).length, 1);
    assert.equal(blocks[index].text, preReturn.document.activeDraft.blocks.find(block => block.id === row.id).text);
    const heading = blocks.slice(0, index).findLast(block => block.type === "section");
    assert.equal(heading?.id ?? null, sectionId);
    assert.equal(blocks[index - 1]?.type === "section" ? null : blocks[index - 1]?.id ?? null, afterRowId);
    assert.equal(blocks[index + 1]?.type === "section" ? null : blocks[index + 1]?.id ?? null, beforeRowId);
    assert.ok(!returned.document.stash.some(item => item.rows.some(saved => saved.id === row.id)));
    await next.reload();
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await button.waitFor();
    assert.equal(await trigger.count(), 0);
    const reloaded = await next.evaluate(async () => (await import("/next/app.js")).currentProject().head);
    assert.deepEqual(reloaded, returned);
    assert.deepEqual(await fixture(page, `/authoring/projects/${copyId}/document`), returned);
    console.log("Z57 saved return and reopen " + size.width + "x" + size.height + " revision " + returned.revision);

    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
}
