import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadRegions, regionEntries } from "./region-index.mjs";

test("flat region entries are listed in prefix order", () => {
  const a = "10-z10-header.region.js", b = "50-z20-rows.region.js";
  assert.deepEqual(regionEntries([b, "app.js", a]), [a, b]);
});

test("reject malformed, duplicate and empty registrations", () => {
  for (const names of [[], ["bad.region.js"], ["10-../x.region.js"],
    ["10-z10-header.region.js", "10-z10-header.region.js"]]) {
    assert.throws(() => regionEntries(names));
  }
});

test("a new entry is picked up without an index file; a symlink is rejected", async () => {
  const directory = await mkdtemp(join(tmpdir(), "region-index-"));
  const url = pathToFileURL(directory + "/");
  try {
    await writeFile(join(directory, "package.json"), '{"type":"module"}');
    await writeFile(join(directory, "20-second.region.js"), 'export default "second";');
    await writeFile(join(directory, "10-first.region.js"), 'export default "first";');
    assert.deepEqual(await loadRegions(url), ["first", "second"]);
    await symlink(join(directory, "10-first.region.js"), join(directory, "30-link.region.js"));
    await assert.rejects(loadRegions(url), /Not a regular/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
