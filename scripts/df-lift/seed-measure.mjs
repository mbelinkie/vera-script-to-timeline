import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { compareRgba, compareStructure } from "../visual-fidelity.mjs";
import { collectStructure, screenshotRegion } from "../visual-fidelity-capture.mjs";

export async function measureRegions(designPage, next, regions, viewport, evidence, logLabel) {
  for (const region of regions) {
    const designSelector = region.design.selector;
    const appSelector = region.app.selector;
    assert.equal(await designPage.locator(designSelector).count(), 1);
    assert.equal(await next.locator(appSelector).count(), 1);
    const designStructure = await collectStructure(designPage, designSelector);
    const appStructure = await collectStructure(next, appSelector);
    assert.ok(designStructure?.length && appStructure?.length);
    const designShot = await screenshotRegion(designPage, designSelector);
    const appShot = await screenshotRegion(next, appSelector);
    const result = { region: region.id, viewport,
      structure: compareStructure(designStructure, appStructure),
      pixels: compareRgba(PNG.sync.read(designShot), PNG.sync.read(appShot)) };
    await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
    // Keep actual evidence in the managed checkout's durable log even after cleanup.
    // Geometry mismatch deliberately has no invented differing-pixel count.
    console.log(logLabel, JSON.stringify({
      region: result.region, viewport, pixels: result.pixels,
      differenceCount: result.structure.differenceCount,
      firstTenDifferences: result.structure.differences.slice(0, 10),
    }));
  }
}
