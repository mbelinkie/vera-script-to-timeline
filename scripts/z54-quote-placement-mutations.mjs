// DF-54 final acceptance: only in the owned, disposable Linux checkout.
// Reject unrelated setup failures; the actual computed-ring assertion must fail.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.equal(process.platform, "linux");
assert.ok(root.startsWith("/tmp/") && process.getuid() !== 0, "Use the unprivileged managed Linux checkout");
const clean = () => assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(), "");
clean();
const css = new URL("../packages/project-service-host/browser/next/z54-quote-placement.css", import.meta.url);
const original = readFileSync(css, "utf8");
const rule = "[data-z54-actions] button:focus { outline: 2px solid #16181c; outline-offset: 2px; }";
assert.equal(original.split(rule).length, 2, "Unique focus ring mutation target");
try {
  writeFileSync(css, original.replace(rule, ""));
  const result = spawnSync("npm", ["run", "df:next-acceptance:only", "--", "z54"],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  console.log(result.stdout, result.stderr);
  assert.equal(result.status, 1, "Removing the actual primary ring must fail seeded acceptance");
  assert.match(result.stdout + result.stderr, /AssertionError[^\n]*computed r36 primary focus ring/u,
    "Must fail the named computed focus-ring assertion, not browser setup");
  console.log("Detected DF-54 primary focus ring mutation");
} finally {
  writeFileSync(css, original);
  assert.equal(readFileSync(css, "utf8"), original);
  clean();
}
