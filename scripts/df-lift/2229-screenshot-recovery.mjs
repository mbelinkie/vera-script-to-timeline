// Scoped, real synthetic browser capture for the #2229 screenshot verdict.
// Run on the exact retained SHA; no intercepted product routes or writes to the common seed.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { withSeed, enrolledContext, withViewerSession } from "./measure-seed.mjs";
import { createSavedCopy, fixture } from "./99-z57-stash-actions.seed-check.mjs";
import { polishedFewFixture, provision, z68FixtureDocument } from "./z68-extras-fixture.mjs";
import { LAUNCH_ARGS, startStaticServer, openDesign, captureState } from "../visual-fidelity-capture.mjs";
import { REPOSITORY_ROOT, VIEWPORTS, loadFidelityInputs, designSideOf, stageDesign } from "../visual-fidelity.mjs";

const out = process.env.VERA_2229_CAPTURE_DIR;
assert.ok(out && path.isAbsolute(out), "provide an absolute synthetic evidence directory");
const results = [];
async function attempt(size, name, run) {
  try {
    const file = path.join(out, size, name + ".png");
    await mkdir(path.dirname(file), { recursive: true });
    await run(file);
    results.push({ size, name, file, pass: true });
    console.log("CAPTURE", size, name, file);
  } catch (error) {
    results.push({ size, name, pass: false, error: String(error) });
    console.error("CAPTURE FAILED", size, name, error);
  }
}
const shot = (page, file) => page.screenshot({ path: file, animations: "disabled", caret: "hide", scale: "css" });
const ready = page => page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
const openPage = async (context, origin, id, size, query = "") => {
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(15_000);
    await page.setViewportSize(size);
    await page.goto(origin + "/next/?project=" + id + "&panel=stash" + query);
    await ready(page);
    return page;
  } catch (error) { await page.close(); throw error; }
};
await withSeed(async seed => {
  const { page, origin, saved } = seed;
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  const context = await enrolledContext(browser, page);
  try {
    const extrasFixture = polishedFewFixture();
    const extra = await provision(page, { baseProjectId: seed.projectId }, extrasFixture.document);
    const source = z68FixtureDocument();
    const gone = source.stash.at(-1).rows[0].id;
    const group = source.stashGroups[0].id;
    const groupFixture = await provision(page, { baseProjectId: seed.projectId }, source);
    const sourceRows = new Map(saved.document.stash.flatMap(bundle => bundle.rows).map(row => [row.id, row]));
    const parent = [...sourceRows.values()].find(row => row.attachedFootage?.clip);
    assert.ok(parent, "seed note with footage");
    const outline = saved.document.stashOutline;
    const child = outline.find(entry => entry.parentRowId === parent.id && entry.kind === "note");
    const grandchild = outline.find(entry => entry.parentRowId === child.rowId);
    const clip = outline.find(entry => entry.parentRowId === parent.id && entry.kind === "clip");
    for (const [name, size] of Object.entries(VIEWPORTS)) {
      const { copyId, original } = await createSavedCopy(page, saved);
      const stash = await openPage(context, origin, copyId, size);
      try {
        const menu = async (id, key) => {
          await stash.locator('[data-cmt-stash] [data-more="' + id + '"]').click();
          await stash.locator('[data-smenu] [data-sact="' + key + '"]').click();
        };
        for (const [state, id, key] of [
          ["move-to-section", parent.id, "move"], ["add-footage", grandchild.rowId, "footage"],
          ["replace-footage", parent.id, "replace"], ["detach", parent.id, "detach"], ["delete", parent.id, "delete"],
          ["clip-player", clip.rowId, "open"],
        ]) {
          await attempt(name, state, async file => {
            await menu(id, key);
            if (key === "open") {
              const player = stash.locator(".z55-player[data-z55-stash-player]");
              await player.waitFor();
              await player.getByRole("button", { name: "Play saved range", exact: true }).waitFor();
              assert.equal(await player.getByRole("button", { name: /close/i }).count(), 1);
              assert.equal(await player.getByRole("button", { name: "Set in", exact: true }).isDisabled(), true);
              assert.equal(await player.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(22, 25, 32)");
              await shot(stash, file);
              await player.getByRole("button", { name: "Close the clip player", exact: true }).click();
            } else {
              const dialog = stash.locator("dialog.z57-stash-dialog[open]");
              await dialog.waitFor();
              if (["footage", "replace"].includes(key)) assert.ok(await dialog.getByRole("radio").count() > 0, "actual listed clips");
              assert.equal(await dialog.locator(".z57-dialog-primary").count(), 1);
              assert.equal(await dialog.locator(".z57-dialog-primary").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(196, 155, 80)");
              await shot(stash, file);
              await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
            }
          });
          // Recover the capture page after an independently recorded failed state.
          if (await stash.locator("dialog[open], .z55-player[data-z55-stash-player], [data-smenu]").count()) {
            await stash.reload({ waitUntil: "commit" }); await ready(stash);
          }
        }
        assert.deepEqual(await fixture(page, "/authoring/projects/" + copyId + "/document"), original, "opening/cancelling is read-only");
        await attempt(name, "edit-row", async file => {
          const id = original.document.activeDraft.blocks.find(row => row.type === "narration").id;
          await stash.locator('#z20-script [data-rowmenu="' + id + '"]').click();
          await stash.locator('[data-cmt-rm-item="stash"]').click();
          await stash.locator('[data-cmt-stash] [data-more="' + id + '"]').waitFor();
          await menu(id, "edit");
          const dialog = stash.locator("dialog.stash-row-editor[open]");
          await dialog.locator("[data-narration-editor]").first().waitFor();
          await shot(stash, file);
          await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        });
      } finally { await stash.close(); }

      const extras = await openPage(context, origin, extra.projectId, size, "&stash-view=script");
      try {
        const rowId = extrasFixture.document.stash[2].rows[0].id;
        for (const [state, id] of [["from-script-row-menu", rowId], ["from-script-clip-menu", extrasFixture.clip.id]]) {
          await attempt(name, state, async file => {
            await extras.locator('[data-z68-menu][data-more="' + id + '"]').click();
            const menu = extras.locator('[data-smenu="' + id + '"]');
            await menu.waitFor();
            await shot(extras, file);
            await extras.keyboard.press("Escape");
            await menu.waitFor({ state: "detached" });
          });
        }
      } finally { await extras.close(); }

      const missing = await openPage(context, origin, groupFixture.projectId, size, "&stash-view=script");
      try {
        await attempt(name, "missing-place-reason", async file => {
          const why = missing.locator('[data-restorewhy="' + gone + '"]');
          await why.scrollIntoViewIfNeeded();
          assert.match(await why.innerText(), /gone|deleted|no longer|missing/i);
          await shot(missing, file);
        });
        await attempt(name, "sorting-choose-place", async file => {
          await missing.locator('[data-xrestore="' + gone + '"]').click();
          await missing.locator("[data-z56-dialog][open]").waitFor();
          await shot(missing, file);
          await missing.keyboard.press("Escape");
        });
      } finally { await missing.close(); }
      const grouped = await openPage(context, origin, groupFixture.projectId, size);
      try {
        await attempt(name, "folded-group", async file => {
          const fold = grouped.locator('[data-z44-group-fold="' + group + '"]');
          await fold.click();
          assert.equal(await fold.getAttribute("aria-expanded"), "false");
          assert.equal(await grouped.locator('[data-z44-group-id="' + group + '"]').count(), 1);
          await shot(grouped, file);
        });
      } finally { await grouped.close(); }
      await withViewerSession(browser, seed, async session => {
        for (const [state, query] of [["viewer-stash", ""], ["viewer-from-script", "&stash-view=script"]]) {
          await attempt(name, state, async file => {
            const viewer = await openPage(session.context, session.origin, seed.projectId, size, query);
            try {
              const current = await viewer.evaluate(async () => (await import("/next/app.js")).currentProject());
              assert.equal(current.headerContext.role, "viewer");
              assert.equal(await viewer.locator("[data-z68-menu], [data-xrestore], [data-smenu]").count(), 0);
              await shot(viewer, file);
            } finally { await viewer.close(); }
          });
        }
      });
    }
    // Compare menus alongside the actual interactive approved TL1107 r4, not a mock.
    const inputs = await loadFidelityInputs();
    const region = inputs.regions.regions.find(item => item.id === "tl1107.dfz-z68-extras.few");
    const design = inputs.references.designs.find(item => item.id === region.reference.design);
    const staged = new Map([[design.id, await stageDesign(design, { stagingRoot: path.join(REPOSITORY_ROOT, "out", "2229-r4") })]]);
    const server = await startStaticServer(REPOSITORY_ROOT);
    try {
      for (const size of Object.keys(VIEWPORTS)) for (const [state, id] of [["design-tl1107-row-menu", "x1"], ["design-tl1107-clip-menu", "x2"]]) {
        await attempt(size, state, async file => {
          const opened = await openDesign(browser, server, inputs.references, staged, designSideOf(region, inputs.states), size, "[data-frame]");
          try {
            await opened.page.locator('[data-more="' + id + '"]').click();
            await opened.page.locator('[data-smenu="' + id + '"]').waitFor();
            const image = await captureState(opened.page, "[data-frame]", []);
            await writeFile(file, image.screen.bytes);
          } finally { await opened.context.close(); }
        });
      }
    } finally { await server.close(); }
  } finally { await context.close(); await browser.close(); }
}, { viewer: true });
await writeFile(path.join(out, "capture-results.json"), JSON.stringify(results, null, 2) + "\n");
if (results.some(result => !result.pass)) process.exitCode = 1;
