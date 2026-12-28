// #2252: bounded negative controls in the owned disposable Linux checkout.
// Never edit the retained worktree or another worker's checkout.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { stripVTControlCharacters } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.equal(process.platform, "linux");
assert.ok(root.startsWith("/tmp/") && process.getuid() !== 0, "Use an unprivileged managed Linux checkout");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const clean = () => assert.equal(git("status", "--porcelain"), "");
const run = (file, filter, expectedFailure) => {
  const result = spawnSync("npm", ["run", "test", "--workspace", "@vera/project-service-host", "--", file, "-t", filter],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  console.log(result.stdout + result.stderr);
  // The managed runner enables color even when output is captured. Compare
  // the actual reporter text, not its terminal formatting.
  const output = stripVTControlCharacters(result.stdout + result.stderr);
  if (expectedFailure) {
    assert.equal(result.status, 1);
    assert.match(output, expectedFailure, "Must fail the named assertion, not setup");
  } else {
    assert.equal(result.status, 0);
    assert.match(output, /Tests\s+\d+ passed/u);
  }
};
const path = rel => new URL("../" + rel, import.meta.url);
const temporarily = (replacements, verify) => {
  const originals = replacements.map(([rel]) => [rel, readFileSync(path(rel))]);
  try {
    for (const [rel, content] of replacements) writeFileSync(path(rel), content);
    verify();
  } finally {
    for (const [rel, content] of originals) writeFileSync(path(rel), content);
    clean();
  }
};

clean();
const mode = process.argv[2];
if (mode === "authorization") {
  const test = "test/serve.test.ts", filter = "#2252 local authoring checks edit authorization";
  run(test, filter);
  const rel = "packages/project-service-host/src/authoring.ts";
  const original = readFileSync(path(rel), "utf8");
  const guard = 'CARD_STASH_KINDS.has(command.kind) || command.kind === "stash_selected_words"';
  assert.equal(original.split(guard).length, 2);
  temporarily([[rel, original.replace(guard, "CARD_STASH_KINDS.has(command.kind)")]], () =>
    run(test, filter, /AssertionError: local selected-word Stash edit authorization/u));
  console.log("#2252 direct host edit-authorization mutant detected");
} else if (mode === "browser-red-green") {
  const base = "bd901cfc55385d5297b6017f07c6fe7aa2ed8238";
  const sources = [
    "packages/project-service-host/browser/next/97-z51-visual-menus.region.js",
    "packages/project-service-host/browser/next/z50-script-writer.js",
    "packages/project-service-host/browser/next/z51-selection-model.js",
    "packages/project-service-host/browser/next/z51-selection-toolbar.js",
    "packages/project-service-host/src/authoring.ts",
  ];
  const testOnly = [
    "packages/project-service-host/test/next-live-stash.browser.test.ts",
    "packages/project-service-host/test/serve.test.ts",
    "scripts/df-lift/z50-script-writer.test.mjs",
    "scripts/df-lift/z51-selection-toolbar.test.mjs",
    "scripts/2252-stash-words-acceptance.mjs",
  ];
  assert.deepEqual(git("diff", "--name-only", base, "HEAD").split("\n").sort(), [...sources, ...testOnly].sort(),
    "Baseline overlay must contain only the #2252 tests and exact pinned main production source");
  const test = "test/next-live-stash.browser.test.ts";
  const baseline = sources.map(rel => [rel, execFileSync("git", ["show", base + ":" + rel], { cwd: root })]);
  temporarily(baseline, () => {
    assert.equal(git("diff", "--name-only", base, "--", ...sources), "");
    run(test, "#2252 stashes only the selected repeated word", /AssertionError: selected-word Stash is still unwired/u);
  });
  console.log("#2252 pinned main with test-only overlay: detected inert Stash");
  run(test, "#2252");
  console.log("#2252 candidate browser regressions passed");
} else {
  throw Error("Use authorization or browser-red-green");
}
clean();
