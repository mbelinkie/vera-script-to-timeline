// #1877: independent supplemental journey. Leave locked design checks, the
// existing seed, and other owners' implementation and fixture files unchanged.
import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { assertReceipt } from "./measure-seed.mjs";
import { provisionAtlasFixture } from "./panel-atlas-fixture.mjs";
import { readSeedComments } from "./98-z58-discussion.seed-check.mjs";
import { panelAtlas } from "./panel-atlas.mjs";

const stash = '[data-df-family="z44-stash"][data-cmt-stash]';
const extras = '[data-df-family="z68-extras"][data-cmt-stash]';
const comments = '[data-z45-comments-panel]';
const sizes = [...Object.values(VIEWPORTS), { width: 1152, height: 784 }, { width: 1100, height: 784 }];
const ready = page => page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 120_000 });
const countItems = "[data-sitem]";
const cmtItems = "[data-cmt-item]";
const capture = (page, evidence, state, selector, items, count, options = {}) =>
  panelAtlas(page, { evidence, state, selector, items, count,
    role: "local-enrolled", authority: "s03-r29 carried by s03-r36", ...options });
const focusIs = locator => locator.evaluate(node => node === node.ownerDocument.activeElement);

async function signedInAtlas({ browser, account, projectId, emptyCommentProjectId, evidence }) {
  const context = await browser.newContext({ storageState: account.storageState, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    const address = account.origin + "/next/?project=" + projectId + "&panel=comments";
    const read = () => page.evaluate(readSeedComments, "/authoring/projects/" + projectId + "/comments");
    for (const size of sizes) {
      await page.setViewportSize(size);
      // The private stress project was created by this synthetic owner and has no comment writes.
      await page.goto(account.origin + "/next/?project=" + emptyCommentProjectId + "&panel=comments");
      await ready(page);
      const empty = await page.evaluate(readSeedComments, "/authoring/projects/" + emptyCommentProjectId + "/comments");
      assert.equal(empty.threads.length, 0);
      await page.locator(comments).getByText(/No active discussions/u).waitFor();
      await capture(page, evidence, "comments-empty", comments, cmtItems, 0, { role: "account-editor" });
      await page.goto(address);
      await ready(page);
      const before = await read();
      const active = before.threads.filter(t => !t.resolved && t.attachment.status === "attached");
      assert.ok(active.length > 0, "signed-in seed has active threads");
      const panel = page.locator(comments);
      const first = panel.locator('[data-cmt-group="active"] ' + cmtItems).first();
      await first.waitFor();
      await capture(page, evidence, "comments-populated", comments, '[data-cmt-group="active"] ' + cmtItems, active.length,
        { role: "account-editor" });
      const id = await first.getAttribute("data-cmt-item");
      assert.ok(active.some(thread => thread.id === id));
      await first.focus();
      assert.ok(await focusIs(first), "thread is keyboard focusable");
      await page.keyboard.press("Enter");
      const composer = page.locator("[data-cmt-composer]");
      await composer.waitFor();
      assert.ok(await focusIs(composer), "opening discussion focuses composer");
      const draft = "Synthetic editorial context.\nA second line with enough words to wrap at the narrow viewport.\nA final line checks that the draft survives a close and reopen.";
      await composer.fill(draft);
      assert.equal(await composer.inputValue(), draft);
      await capture(page, evidence, "comments-multiline-draft", "#next-side-panel", "[data-cmt-composer]", 1,
        { role: "account-editor", authority: "s03-r36 discussion r32 supplement" });
      await page.locator("[data-cmt-close]").click();
      const item = panel.locator('[data-cmt-item="' + id + '"]');
      await item.waitFor();
      assert.ok(await focusIs(item), "closing discussion restores originating thread focus");
      await page.keyboard.press("Enter");
      await composer.waitFor();
      assert.equal(await composer.inputValue(), draft, "draft survives closing and reopening");
      await page.locator("[data-cmt-discard]").click();
      assert.equal(await composer.inputValue(), "", "discard clears synthetic draft");
      await page.locator("[data-cmt-close]").click();
      assert.deepEqual(await read(), before, "atlas never posts or alters saved comments");
    }
  } finally { await context.close(); }
}

export default {
  id: "panel-atlas",
  async afterLoad() {},
  async afterStates({ next, page, browser, account, projectId, saved, evidence, url }) {
    const originalSize = next.viewportSize();
    // An independently provisioned synthetic Extras project, not the shared seed.
    const fixture = await provisionAtlasFixture(page);
    assert.notEqual(fixture.projectId, projectId);
    const fixtureUrl = new URL(url);
    fixtureUrl.searchParams.set("project", fixture.projectId);
    fixtureUrl.searchParams.set("panel", "stash");
    fixtureUrl.searchParams.set("stash-view", "script");
    const expected = fixture.saved.document.stash.filter(bundle => bundle.originalGap).length;
    try {
      for (const size of sizes) {
        await next.setViewportSize(size);
        await next.goto(url);
        await ready(next);
        await next.locator("[data-stash-btn]").click();
        await next.locator(stash).waitFor();
        assert.equal(await next.locator("[data-stash-btn]").getAttribute("aria-pressed"), "true");
        await capture(next, evidence, "stash-populated", stash, countItems, saved.document.stashOutline.length,
          { negative: size.width === 1024 });
        const addNote = next.locator(stash + " [data-addnote]");
        const resting = await addNote.evaluate(node => ({ focused: node === document.activeElement,
          focusVisible: node.matches(":focus-visible") }));
        assert.equal(resting.focused, false, "Add note is not focused when Stash opens");
        await next.keyboard.press("Tab");
        await addNote.focus();
        assert.ok(await focusIs(addNote), "Add note can receive focus");
        await capture(next, evidence, "stash-add-note-focused", stash, countItems, saved.document.stashOutline.length);
        await next.locator("[data-cmt-view-btn]").click();
        await next.locator(comments).waitFor();
        assert.equal(await next.locator(stash).count(), 0);
        assert.equal(await next.locator("[data-cmt-view-btn]").getAttribute("aria-pressed"), "true");
        await capture(next, evidence, "comments-unavailable", comments, cmtItems, 0);
        await next.locator("[data-foot-btn]").click();
        await next.locator("#next-side-panel > [data-fpanel]").waitFor();
        assert.equal(await next.locator(comments).count(), 0);
        await assertReceipt(next, projectId, saved);

        const noteUrl = new URL(fixtureUrl);
        noteUrl.searchParams.delete("stash-view");
        await next.goto(noteUrl.href);
        await ready(next);
        await capture(next, evidence, "stash-long-content", stash, countItems, fixture.saved.document.stashOutline.length);
        await next.goto(fixtureUrl.href);
        await ready(next);
        await capture(next, evidence, "extras-populated", extras, countItems, expected,
          { authority: "tl1107-extras-r4" });
        const filter = next.locator(extras + " [data-xsec]");
        const section = fixture.saved.document.activeDraft.blocks[0].id;
        const sectionCount = fixture.saved.document.stash.filter(bundle => bundle.originalGap?.sectionId === section).length;
        await filter.selectOption(section);
        assert.ok(await focusIs(filter));
        await capture(next, evidence, "extras-filter-focused", extras, countItems, sectionCount,
          { authority: "tl1107-extras-r4" });
        await filter.selectOption("all");
        await assertReceipt(next, fixture.projectId, fixture.saved);
        assert.deepEqual(await fixture.readSaved(), fixture.saved);

        await next.goto(url + "&panel=stash&stash-view=script");
        await ready(next);
        await capture(next, evidence, "extras-empty", extras, countItems, 0,
          { authority: "tl1107-extras-r4" });
      }
      await signedInAtlas({ browser, account, projectId, emptyCommentProjectId: fixture.projectId, evidence });
    } finally {
      await next.setViewportSize(originalSize);
      await next.goto(url);
      await ready(next);
      await assertReceipt(next, projectId, saved);
    }
  },
  async empty({ next, origin, emptyId, emptySaved, evidence }) {
    const url = origin + "/next/?project=" + emptyId;
    try {
      await next.goto(url + "&panel=stash");
      await ready(next);
      await capture(next, evidence, "stash-empty", stash, countItems, 0);
      await assertReceipt(next, emptyId, emptySaved);
    } finally {
      await next.goto(url);
      await ready(next);
    }
  },
};
