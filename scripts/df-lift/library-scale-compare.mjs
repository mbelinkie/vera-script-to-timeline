// Run the same tracked browser harness against both exact source revisions.
// Use the managed checkout's locked Playwright installation for both runs.
// A baseline failure is an acceptance failure, not a successful informational comparison.
// Usage: library-scale-compare.mjs [--size=100|1000|3000] [--opens=N] [--control]
//   --control measures the baseline against itself, to show how far two
//   identical versions differ on this machine. Smaller gaps prove nothing.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, loadavg, platform, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { medianGap } from "./library-scale-fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = fileURLToPath(new URL("./library-scale-browser.mjs", import.meta.url));
const git = args => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const candidate = git(["rev-parse", "HEAD"]);
const baseline = git(["merge-base", candidate, "refs/remotes/origin/main"]);
const control = process.argv.includes("--control");
const flags = process.argv.slice(2).filter(arg => arg !== "--control");
const scratch = mkdtempSync(join(tmpdir(), "vera-library-scale-"));
// Only production browser assets, from unchanged tracked source.
// No dependencies, credentials, generated native projects or real media.
function unpack(name, sha) {
  const directory = join(scratch, name), archive = join(scratch, name + ".tar");
  execFileSync("mkdir", [directory]);
  execFileSync("git", ["archive", "--format=tar", "--output=" + archive, sha,
    "packages/project-service-host/browser/next"], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", directory]);
  return directory;
}
try {
  const second = control ? baseline : candidate;
  console.log(JSON.stringify({ baseline, candidate: second, control, harnessSha: candidate, node: process.version,
    machine: `${platform()} ${release()}, ${cpus().length} x ${cpus()[0]?.model}, ${Math.round(totalmem() / 2 ** 30)} GB`,
    loadBefore: loadavg().map(n => Number(n.toFixed(2))) }));
  const output = execFileSync(process.execPath, [script, ...flags,
    "baseline=" + unpack("baseline", baseline), "candidate=" + unpack("candidate", second)],
  { cwd: root, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "inherit"] });
  const runs = output.trim().split("\n").map(line => JSON.parse(line));
  for (const before of runs.filter(run => run.label === "baseline")) {
    const after = runs.find(run => run.label === "candidate" && run.size === before.size);
    console.log(`\n${before.size} items, ${before.opens} opens each, Chromium ${before.chromium}\n`);
    console.log("| Step (samples each) | p50 before | p50 after | p95 before | p95 after | p50 change, 95% range |\n|---|---:|---:|---:|---:|---:|");
    for (const [step, a] of Object.entries(before.timingsMs)) {
      const b = after.timingsMs[step], gap = medianGap(before.samples[step], after.samples[step], before.opens);
      console.log(`| ${step} (${a.count}) | ${[a.p50, b.p50, a.p95, b.p95].map(n => n.toFixed(1)).join(" | ")} | ${gap.map(n => (n > 0 ? "+" : "") + n.toFixed(1)).join(" to ")} |`);
    }
    for (const run of [before, after]) {
      const tasks = run.observations.flatMap(o => o.longTasks.durationsMs);
      const [{ domNodes, mountAssetRequests, selectionRequests, interactionRequests }] = run.observations;
      console.log(JSON.stringify({ label: run.label, size: run.size, domNodes, requests: [mountAssetRequests, selectionRequests, interactionRequests],
        longTasksPerOpen: Number((tasks.length / run.opens).toFixed(1)), longTaskMsPerOpen: Math.round(tasks.reduce((sum, n) => sum + n, 0) / run.opens), longestTaskMs: Math.max(0, ...tasks) }));
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
