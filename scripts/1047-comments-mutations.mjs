// Issue #1047 acceptance: run only in the managed disposable Linux checkout.
// Each mutation must fail the named browser assertion, not merely fail setup.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.equal(process.platform, "linux");
assert.ok(root.startsWith("/tmp/"), "Use a disposable Linux checkout");
const clean = () => assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(), "");
clean();
const scratch = mkdtempSync(join(tmpdir(), "vera-1047-mutations-"));
const cases = [
  {
    file: "comments-panel.js",
    before: "currentLabel(thread.attachment.anchor, thread.attachment)",
    after: "currentLabel(thread.attachment.anchor)",
    test: "test/comments-panel.test.ts",
    pattern: "#1047",
    failure: "mismatched discussion must not focus",
  },
  {
    file: "app.js",
    before: "  if (!comments?.canNavigate(threadId, anchor)) return;",
    after: "  // Disposable mutation: omit latest target validation.",
    test: "test/comments-authoring.browser.test.ts",
    pattern: "#1047.*1280 px",
    failure: "invalid deferred discussion must not scroll",
  },
];
try {
  for (const item of cases) {
    const file = join(root, "packages/project-service-host/browser", item.file);
    const original = readFileSync(file, "utf8");
    assert.equal(original.split(item.before).length, 2, "Unique mutation target");
    const report = join(scratch, item.file + ".json");
    const run = () => spawnSync("npm", ["run", "test", "-w", "@vera/project-service-host", "--",
      item.test, "-t", item.pattern, "--reporter=json", "--outputFile=" + report],
    { cwd: root, stdio: "inherit" });
    try {
      writeFileSync(file, original.replace(item.before, item.after));
      const result = run();
      assert.equal(result.status, 1, item.file + " mutant must fail");
      const failed = JSON.parse(readFileSync(report, "utf8")).testResults
        .flatMap(suite => suite.assertionResults)
        .filter(test => test.status === "failed");
      assert.equal(failed.length, 1);
      assert.ok(failed[0].fullName.includes("#1047"));
      assert.ok(failed[0].failureMessages.some(message => message.includes(item.failure)),
        item.file + " must fail the intended navigation assertion");
      console.log("Detected #1047 mutation:", item.file, item.failure);
    } finally {
      writeFileSync(file, original);
    }
    clean();
    assert.equal(run().status, 0, item.file + " restored browser test must pass");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
  clean();
}
