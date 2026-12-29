import assert from "node:assert/strict";
import { assertUnique, verifyTemplate } from "./measure-region.mjs";
import { enrolledContext } from "./measure-seed.mjs";
import { createSavedCopy, fixture, savedAfter } from "./99-z57-stash-actions.seed-check.mjs";

const prefix = "s03.dfz-z57-stash.";
// The same seeded occurrence as the locked nrq30 row-menu region.
const rowId = "6935a008-6127-5892-81f6-f49e614efb86";
// These five pending states replay their real controls here, once, for both
// measurement and the standalone fidelity gate. Do not toggle them again in
// the region manifest after the hook has already verified the open state.
const note = '[data-cmt-stash] [data-more="e7b456bd-c0d9-5c72-bb0b-a31ee2a56d1d"]';
const noteWithFootage = '[data-cmt-stash] [data-more="94b44a74-c86f-5be3-8a5a-0dcaaea581c0"]';
const clip = '[data-cmt-stash] [data-sitem][data-kind="clip"] [data-more]';
const triggers = { "note-menu": note, "note-with-footage-menu": noteWithFootage, "clip-menu": clip,
  "note-with-descendants-chooser": noteWithFootage, "clip-chooser": clip };
const savedCases = new Set(["saved-row-menu", "saved-row-chooser", "copy-chooser", "saved-row-provenance"]);

export async function prepareSavedRow({ page, context, origin, saved, viewport }) {
  const { copyId, original } = await createSavedCopy(page, saved);
  const blocks = original.document.activeDraft.blocks;
  const index = blocks.findIndex(row => row.id === rowId);
  assert.ok(index >= 0, "locked row exists in synthetic copy");
  const section = blocks.slice(0, index).findLast(row => row.type === "section");
  assert.ok(section?.title, "saved-row provenance requires a real source section");
  const next = await context.newPage();
  try {
    await next.setViewportSize(viewport);
    await next.goto(origin + "/next/?project=" + copyId + "&panel=stash");
    await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
    await next.evaluate(async () => { globalThis.z57Edits = (await import("/next/app.js")).currentEdits; });
    await next.locator('#z20-script [data-rowmenu="' + rowId + '"]').click();
    await next.locator('[data-cmt-rm-item="stash"]').click();
    await savedAfter(next, original.revision);
    const head = await fixture(page, "/authoring/projects/" + copyId + "/document");
    assert.equal(head.document.projectId, copyId);
    assert.equal(head.revision, original.revision + 1);
    assert.ok(!head.document.activeDraft.blocks.some(row => row.id === rowId));
    const bundle = head.document.stash.find(item => item.rows.some(row => row.id === rowId));
    assert.equal(bundle?.originalGap?.sectionId, section.id);
    assert.deepEqual(bundle.rows.find(row => row.id === rowId), blocks[index]);
    await next.locator('[data-cmt-stash] [data-more="' + rowId + '"]').waitFor();
    return { projectId: copyId, saved: head,
      readSaved: () => fixture(page, "/authoring/projects/" + copyId + "/document") };
  } finally { await next.close(); }
}

// Both runners use the enrolled, receipt-checked fixture selector. The
// preparation is independent of the viewport subsequently being measured.
export async function provisionSavedRow(page, { baseProjectId }) {
  const saved = await fixture(page, "/authoring/projects/" + baseProjectId + "/document");
  // The seed page can be browser.newPage(), whose context only owns that page.
  // Copy its enrollment into a separately owned context for the real Stash action.
  const browser = page.context().browser();
  assert.ok(browser, "saved-row fixture requires a browser");
  const context = await enrolledContext(browser, page);
  try {
    return await prepareSavedRow({ page, context, origin: new URL(page.url()).origin, saved,
      viewport: { width: 1280, height: 800 } });
  } finally { await context.close(); }
}

export const stateHook = {
  matches: region => /^s03\.dfz-z57-/u.test(region.id),
  plan(region) {
    if (region.app?.unreachable) return null;
    if (region.id === "s03.dfz-z57-row-menu.open") return { query: {}, label: "seeded default, first row's ⋯ open" };
    if (!region.id.startsWith(prefix)) return null;
    const name = region.id.slice(prefix.length);
    const savedRow = savedCases.has(name);
    const chooser = name.endsWith("chooser");
    const provenance = name === "saved-row-provenance";
    const trigger = savedRow ? '[data-cmt-stash] [data-more="' + rowId + '"]'
      : triggers[name];
    assert.ok(trigger, "missing real Stash trigger: " + name);
    return {
      ...(savedRow ? { provisionFixture: provisionSavedRow } : {}),
      query: { panel: "stash" },
      label: (savedRow ? "isolated saved-row fixture, " : "seeded Stash, ") + name,
      async setup({ page }) {
        if (provenance) return;
        const control = page.locator(trigger).first();
        await control.focus();
        await page.keyboard.press("Enter");
        if (chooser) await page.locator('[data-smenu] [data-sact="' + (name === "copy-chooser" ? "copy" : "place") + '"]').click();
      },
      async verify(args) {
        if (provenance) {
          await assertUnique(args.page, region.app.selector, "app");
          assert.equal(await args.page.locator(region.app.selector).getAttribute("data-r32from"), rowId, "wrong seeded state: saved-row provenance");
          assert.ok((await args.page.locator(region.app.selector).innerText()).trim());
        } else {
          await verifyTemplate({ ...args, selector: region.app.selector,
            template: chooser ? "z57-place-dialog" : "z57-stash-menu" });
          if (!chooser && savedRow) assert.equal(await args.page.locator(region.app.selector).getAttribute("data-smenu"), rowId, "wrong seeded state: saved-row menu");
        }
      },
    };
  },
};
