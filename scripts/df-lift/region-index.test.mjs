import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { regionEntries, renderRegionIndex, updateRegionIndex } from "./region-index.mjs";

test("flat region entries generate deterministic imports", () => {
  const a = "10-z10-header.region.js", b = "50-z20-rows.region.js";
  assert.deepEqual(regionEntries([b, "app.js", a]), [a, b]);
  assert.equal(renderRegionIndex([b, a]), renderRegionIndex([a, b]));
  assert.match(renderRegionIndex([a, b]), /import r0 from "\.\/10-z10-header\.region\.js";/u);
  assert.notEqual(renderRegionIndex([a, b]), renderRegionIndex([a]));
});

test("reject malformed, duplicate and empty registrations", () => {
  for (const names of [[], ["bad.region.js"], ["10-../x.region.js"],
    ["10-z10-header.region.js", "10-z10-header.region.js"]]) {
    assert.throws(() => regionEntries(names));
  }
});

test("real index is current", async () => {
  await updateRegionIndex(fileURLToPath(new URL("../../packages/project-service-host/browser/next/", import.meta.url)), true);
});

test("new entry makes index stale until regenerated; symlink is rejected", async () => {
  const directory = await mkdtemp(join(tmpdir(), "region-index-"));
  try {
    const a = "10-first.region.js", b = "20-second.region.js";
    await writeFile(join(directory, a), "");
    await assert.rejects(updateRegionIndex(directory, true), /Stale/);
    await updateRegionIndex(directory);
    const original = await readFile(join(directory, "regions-index.js"), "utf8");
    await writeFile(join(directory, b), "");
    await assert.rejects(updateRegionIndex(directory, true), /Stale/);
    assert.equal(await readFile(join(directory, "regions-index.js"), "utf8"), original);
    await updateRegionIndex(directory);
    await updateRegionIndex(directory, true);
    await symlink(join(directory, a), join(directory, "30-link.region.js"));
    await assert.rejects(updateRegionIndex(directory), /Not a regular/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
