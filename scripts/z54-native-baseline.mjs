// DF-54 #1748: prove the actual native regressions red on unfixed production.
// Run only in the unprivileged, disposable Linux validation checkout.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.equal(process.platform, "linux");
assert.ok(root.startsWith("/tmp/") && process.getuid() !== 0, "Use the managed Linux checkout");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const clean = () => assert.equal(git("status", "--porcelain").trim(), "");
clean();
const base = "747fcb144ffb08bb54a60c0f1d1dc4569f61b8ba";
assert.equal(git("merge-base", base, "HEAD").trim(), base);
const files = ["98-z54-quote-placement.region.js", "z54-quote-placement.js", "z54-quote-placement-model.js"]
  .map(name => "packages/project-service-host/browser/next/" + name)
  .map(path => ({ path, original: readFileSync(root + path), baseline: git("show", base + ":" + path) }));
try {
  for (const file of files) writeFileSync(root + file.path, file.baseline);
  console.log("Z54 native baseline:", base);
  const result = spawnSync("npm", ["run", "df:next-acceptance:only", "--", "z54"], {
    cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, VERA_Z54_NATIVE_RED: "1" },
  });
  console.log(result.stdout, result.stderr);
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, "All isolated native regressions must fail their named assertions on unfixed code");
  assert.equal((result.stdout.match(/Z54 baseline detected:/gu) ?? []).length, 8,
    "Header, description, wheel and edge must each fail for the intended reason at both sizes");
} finally {
  for (const file of files) writeFileSync(root + file.path, file.original);
  clean();
}
