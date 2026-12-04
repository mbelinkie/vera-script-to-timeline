// DF-03 (#1111): the seed against the real app, in CI. Cuts the fixture media out of the
// locked design, makes the labelled stand-in footage and music (design/fidelity/seed/STANDINS.md),
// starts the test-only fidelity host with the real research-media worker, seeds the design's
// script on the timed path (F11) against the test-only Research stand-in
// (scripts/design-research-standin.mjs), opens the seeded script and checks the full plan 8.1
// inventory.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "./seed-design-script.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The only lines allowed to differ, each named in the PR, with the app's exact value.
const KNOWN_DIFFERENCES = {
  // s11's return to On Camera is a return slot in the app, not a third card.
  "Visual cards": 52,
  "Rendered cards": 52,
  "Rendered cards per row": [2, 3, 3, 1, 1, 3, 3, 1, 3, 1, 3, 1, 2, 2, 1, 3, 1, 3, 1, 3, 1, 3, 1, 1, 2, 1, 1, 1],
  // That, and the picture-less Still Image is a Need to Find until DF-32.
  "Cards per row, by kind": null,
  "Picture-less Still Image (Blank slate sign)": "need to find",
  // The design trims fpr1-fpr3 past the clip's logged interval; the app keeps the whole logged clip.
  "Footage row source ranges (fpr1-fpr3)": [[0, 4.8], [0, 4.8], [0, 4.8]],
};

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${args.join(" ")} exited ${code}`))));
  });
}

test("the seeded script matches the design's full inventory", { timeout: 900_000 }, async () => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), "vera-df03-ci-"));
  try {
    const media = path.join(scratch, "media");
    // Also proves the committed seed is still what the locked design shows.
    await run([path.join(ROOT, "scripts/design-seed-extract.mjs"), "--check", "--media", media]);
    const report = await main(["--start-host", "--research-standin", "--timed", "--media", media,
      "--standins", path.join(scratch, "standins"), "--run", `ci-${process.pid}`]);
    const unexpected = report.inventory.filter((line) => line.status !== "match" && !Object.hasOwn(KNOWN_DIFFERENCES, line.item));
    assert.deepEqual(unexpected.map((line) => `${line.item}: ${line.status}, design ${JSON.stringify(line.design)}, app ${JSON.stringify(line.app)}`), []);
    for (const [item, app] of Object.entries(KNOWN_DIFFERENCES)) {
      const line = report.inventory.find((candidate) => candidate.item === item);
      assert.equal(line?.status, "differs", `${item} is a known difference`);
      assert.ok(line.note, `${item} names its reason`);
      if (app !== null) assert.deepEqual(line.app, app, item);
    }
    const kinds = report.inventory.find((line) => line.item === "Cards per row, by kind");
    const changed = kinds.design.flatMap((value, index) => (value === kinds.app[index] ? [] : [[index, value, kinds.app[index]]]));
    assert.deepEqual(changed, [[12, "still still", "need to find still"], [13, "oc still oc", "oc still"]]);
    for (const item of ["Footage-only rows", "Music beds", "Music bed rows and track", "Contributions: author, time, kind",
      "Library clips", "Comment threads (open, resolved)", "Rendered rows", "Rendered section headings"]) {
      assert.equal(report.inventory.find((line) => line.item === item)?.status, "match", item);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
