// Run the same tracked browser harness against both exact source revisions.
// Use the managed checkout's locked Playwright installation for both runs.
// A baseline failure is an acceptance failure, not a successful informational comparison.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = fileURLToPath(new URL("./library-scale-browser.mjs", import.meta.url));
const git = args => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const candidate = git(["rev-parse", "HEAD"]);
const baseline = git(["merge-base", candidate, "refs/remotes/origin/main"]);
const scratch = mkdtempSync(join(tmpdir(), "vera-library-scale-"));
try {
  // Only production browser assets, from unchanged tracked baseline source.
  // No dependencies, credentials, generated native projects or real media.
  const archive = join(scratch, "baseline.tar");
  execFileSync("git", ["archive", "--format=tar", "--output=" + archive, baseline,
    "packages/project-service-host/browser/next"], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", scratch]);
  for (const [label, sha, source] of [["baseline", baseline, scratch], ["candidate", candidate, root]]) {
    console.log(JSON.stringify({ label, sourceSha: sha, harnessSha: candidate, node: process.version }));
    execFileSync(process.execPath, [script, source], { cwd: root, stdio: "inherit" });
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
