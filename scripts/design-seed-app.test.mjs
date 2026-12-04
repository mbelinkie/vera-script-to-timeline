// DF-03 (#1111): the seed against the real app, in CI. Starts the test-only fidelity host,
// seeds the design's script through the app's own paths, opens the seeded script and checks
// the plan 8.1 inventory. Research is a separate repository and is not in CI, so the layers
// that need it (Library, placements, Stash, comments, F11) must report "missing", never "match".
import assert from "node:assert/strict";
import { test } from "node:test";

import { main } from "./seed-design-script.mjs";

// Without Research the wordless rows (placed from the Library) are not created, so the
// script layer is the narration rows: their words are checked row by row below.
const SCRIPT_LAYER = ["Script title", "Sections", "Spoken words", "Row 1 On Camera framing",
  "s07 deleted (Dana)", "Rendered section headings"];

test("the seeded script matches the design's script layer, and Research layers report missing", { timeout: 300_000 }, async () => {
  const report = await main(["--start-host", "--run", `ci-${process.pid}`]);
  const byItem = Object.fromEntries(report.inventory.map((line) => [line.item, line]));
  for (const item of SCRIPT_LAYER) {
    assert.equal(byItem[item]?.status, "match", `${item}: design ${JSON.stringify(byItem[item]?.design)}, app ${JSON.stringify(byItem[item]?.app)}`);
  }
  const words = byItem["Words per row"];
  assert.deepEqual(words.app, words.design.filter((count) => count > 0), "words on each narration row, in order");
  assert.equal(byItem["Rendered rows"].app, words.app.length, "every narration row renders");
  for (const item of ["Music beds", "Comment threads", "People (members)", "Contributions (timed path F11)"]) {
    assert.equal(byItem[item]?.status, "missing", `${item} must not pass without its layer`);
  }
  assert.ok(report.inventory.every((line) => line.status !== "match" || line.app !== null), "nothing missing counts as a match");
});
