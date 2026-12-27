import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { importPureTests, pureTestNames } from "./test-discovery.mjs";

test("pure discovery includes new owners and infrastructure in stable order, excluding separate runners", () => {
  const names = [
    "z21-prose.test.mjs", "lift.test.mjs", "seed-anchor.test.mjs", "z10-gate.test.mjs",
    "next-seed.test.mjs", "z20-row-frame.test.mjs", "region-runtime.test.mjs",
    "z99-new-region.test.mjs", "z99-new-region.seed-check.mjs", "README.md",
    "nested/z99.test.mjs", "z99-gate.test.mjs", "z12-shell.test.mjs",
  ];
  const expected = [
    "region-runtime.test.mjs", "z12-shell.test.mjs", "z20-row-frame.test.mjs",
    "z21-prose.test.mjs", "z99-new-region.test.mjs",
  ];
  assert.deepEqual(pureTestNames(names), expected);
  assert.deepEqual(pureTestNames([...names].reverse()), expected);
  assert.throws(() => pureTestNames([names[0], names[0]]), /Duplicate/);
});

test("pure discovery imports independent new files exactly once, not excluded diagnostics", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "df-pure-tests-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = pathToFileURL(directory + sep);
  for (const name of ["z99-new.test.mjs", "a-first.test.mjs"]) {
    await writeFile(new URL(name, url),
      'import { appendFile } from "node:fs/promises";\n' +
      'await appendFile(new URL("loaded.txt", import.meta.url), ' + JSON.stringify(name + "\n") + ');\n');
  }
  for (const name of ["lift.test.mjs", "next-seed.test.mjs", "seed-anchor.test.mjs", "z99-gate.test.mjs"]) {
    await writeFile(new URL(name, url), 'throw new Error("excluded module imported");\n');
  }
  await importPureTests(url);
  assert.equal(await readFile(new URL("loaded.txt", url), "utf8"),
    "a-first.test.mjs\nz99-new.test.mjs\n");
  await writeFile(new URL("b-broken.test.mjs", url), 'throw new Error("broken owner");\n');
  await assert.rejects(importPureTests(url), /broken owner/);
  await mkdir(new URL("c-directory.test.mjs", url));
  await assert.rejects(importPureTests(url), /Not a regular pure test file/);
});
