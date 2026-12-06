import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { compareRgba, compareStructure, VIEWPORTS } from "../visual-fidelity.mjs";
import { collectStructure, screenshotRegion } from "../visual-fidelity-capture.mjs";

async function assertSavedBlocks(page, saved, viewport) {
  const expected = saved.document.activeDraft.blocks.map((block) => block.type === "section"
    ? { id: block.id, kind: "heading", title: block.title || "Untitled section" }
    : { id: block.id, kind: "row", type: block.type, left: block.id, right: block.id, strip: block.id });
  const actual = await page.locator("#z20-script > [data-z20-block]").evaluateAll((elements) => elements.map((element) => {
    const id = element.getAttribute("data-z20-block");
    const kind = element.getAttribute("data-z20-kind");
    if (kind === "heading") return { id, kind, title: element.querySelector("h2").textContent };
    return { id, kind, type: element.getAttribute("data-z20-row-kind"),
      left: element.querySelector(':scope > [data-z20-mount="left"]').getAttribute("data-leftcell"),
      right: element.querySelector(':scope > [data-z20-mount="right"]').getAttribute("data-rowid"),
      strip: element.querySelector("[data-rowstrip]").getAttribute("data-rowstrip") };
  }));
  assert.deepEqual(actual, expected, "all saved blocks and mounts in exact document order");
  assert.equal(new Set(actual.map((block) => block.id)).size, actual.length);
  assert.ok(actual.some((block) => block.kind === "heading") && actual.some((block) => block.kind === "row"));
  const variants = await page.locator("#z20-script [data-df-lift^='z20-']").evaluateAll(
    (elements) => elements.map((element) => element.getAttribute("data-df-variant")));
  assert.ok(variants.length > 0 && variants.every((variant) => variant === viewport));
}

export default {
  id: "z20-rows",
  async setup({ inputs, region }) {
    const z20Regions = inputs.regions.regions.filter((item) => item.id.startsWith("s03.dfz-z20-"));
    assert.deepEqual(z20Regions.map((item) => item.id).sort(),
      ["s03.dfz-z20-row-frame.default", "s03.dfz-z20-section.default"]);
    for (const item of z20Regions) {
      assert.equal(item.status, "pending");
      assert.equal(item.state, region.state);
      assert.deepEqual(item.reference, region.reference);
      assert.deepEqual(item.viewports, Object.keys(VIEWPORTS));
    }
    return { z20Regions };
  },
  async afterLoad({ next, saved, viewport, report }) {
    await assertSavedBlocks(next, saved, viewport);
    assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type').count(), 1);
    assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type + [data-z20-kind="row"]').getAttribute("data-z20-block"), report.allRows.nrq30);
    // The lifted menus must not mutate or open editing UI.
    await next.locator("#z20-script [data-rowmenu]").first().dispatchEvent("click");
    await next.locator("#z20-script [data-secmore]").first().dispatchEvent("click");
    assert.equal(await next.locator('#z20-script [aria-expanded="true"]').count(), 0);
  },

  async beforeResize({ next }) {
    return next.locator('#z20-script [data-z20-mount="left"]').first().elementHandle();
  },
  async resized({ next, saved, viewport }, _state, mount) {
    await next.locator('#z20-script > [data-z20-block]').first().and(next.locator('[data-df-variant="' + viewport + '"]')).waitFor();
    await assertSavedBlocks(next, saved, viewport);
    assert.ok(await mount.evaluate((element) => element.isConnected));
  },
  async afterResize(_context, _state, mount) {
    await mount.dispose();
  },
  async measureDefault({ opened, next, viewport, evidence }, { z20Regions }) {
    for (const item of z20Regions) {
      // Same settled reference state, real saved project and full
      // manifest selectors; no masks, ignores or geometry padding.
      const designSelector = item.design.selector;
      const appSelector = item.app.selector;
      assert.equal(await opened.page.locator(designSelector).count(), 1, item.id + " design selector");
      assert.equal(await next.locator(appSelector).count(), 1, item.id + " app selector");
      const structure = compareStructure(await collectStructure(opened.page, designSelector),
        await collectStructure(next, appSelector));
      const pixels = compareRgba(PNG.sync.read(await screenshotRegion(opened.page, designSelector)),
        PNG.sync.read(await screenshotRegion(next, appSelector)));
      const measurement = { region: item.id, state: item.state, viewport, structure, pixels };
      await writeFile(path.join(evidence, item.id + "-" + viewport + ".json"), JSON.stringify(measurement, null, 2) + "\n");
      console.log("Seeded Z20 region measurement:", JSON.stringify({ ...measurement,
        structure: { ...structure, differences: structure.differences.slice(0, 10) } }));
    }
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("#z20-script").count(), 0);
  },
};
