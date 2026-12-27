import { writeFile } from "node:fs/promises";
import path from "node:path";
export async function measureRegions(capture, regions, viewport, evidence, logLabel) {
  for (const region of regions) {
    const result = await capture(region);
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
