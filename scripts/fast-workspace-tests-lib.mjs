import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { GiB } from "./weighted-scheduler-lib.mjs";

// npm --workspaces runs these independent fast suites serially. Keep the
// selection dynamic, so adding a workspace cannot silently lose coverage.
export function fastWorkspaces(root) {
  const { workspaces } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (JSON.stringify(workspaces) !== JSON.stringify(["packages/*"])) {
    throw new Error("Fast test runner needs a selection audit for changed workspaces");
  }

  const paths = readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const selected = [];
  for (const name of paths) {
    const path = join("packages", name);
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") continue; // Not an npm workspace.
      throw error;
    }
    if (pkg.scripts?.test && !pkg.scripts["test:fast"]) {
      throw new Error(`Workspace ${path} has test but no test:fast`);
    }
    if (pkg.scripts?.["test:fast"]) selected.push({ name: pkg.name, path, script: pkg.scripts["test:fast"] });
  }
  if (selected.length === 0) throw new Error("No fast workspace test scripts found");
  return selected;
}

// The development-QA backup guards invoke real subprocesses under 5-second
// assertions. Concurrent CPU-heavy suites make those guards time out on the
// reference Mac. Run this existing fast workspace before the parallel batch;
// do not omit or modify any tests or their timeouts.
// public-page-capture drives real Chromium under vitest's default 5 s timeout;
// passage.browser.test.ts timed out under CPU contention in unrelated final
// gates (#764, #788 on 2026-11-30), so it also runs alone, before the rest.
export const EXCLUSIVE_WORKSPACES = Object.freeze(["packages/project-service-host", "packages/public-page-capture"]);
export function scheduleFastWorkspaces(selected) {
  const exclusive = EXCLUSIVE_WORKSPACES.flatMap((path) => selected.filter((workspace) => workspace.path === path));
  const parallel = selected.filter(({ path }) => !EXCLUSIVE_WORKSPACES.includes(path));
  return { exclusive, parallel };
}

// Resource cost of each suite while it runs: CPUs and resident memory (all
// processes in the tree). Measured with scripts/../issue #850 benchmark on the
// 6-CPU/7.8 GiB Linux validator at 4a0d52fd (peak summed RSS of the npm/vitest
// process tree, rounded up with margin). CPUs come from the suite's declared
// vitest --maxWorkers (+1 for the vitest main process) when present; suites
// without a declared limit use the measured default below.
// A workspace missing from this table keeps the previous conservative budget
// (4 CPUs, 4 GiB), so a new suite is never packed alongside others unmeasured.
export const CONSERVATIVE_SUITE_COST = Object.freeze({ cpus: 4, memoryBytes: 4 * GiB });
export const MEASURED_SUITE_COSTS = Object.freeze({
  "packages/contracts": Object.freeze({ defaultCpus: 5, memoryBytes: 2 * GiB }),
  "packages/project-authorization": Object.freeze({ defaultCpus: 3, memoryBytes: 1.5 * GiB }),
  "packages/project-builds": Object.freeze({ defaultCpus: 2, memoryBytes: 1.5 * GiB }),
  "packages/project-collaboration": Object.freeze({ defaultCpus: 2, memoryBytes: 1.5 * GiB }),
  "packages/project-documents": Object.freeze({ defaultCpus: 2, memoryBytes: 1.5 * GiB }),
  "packages/project-service-host": Object.freeze({ defaultCpus: 2, memoryBytes: 1.5 * GiB }),
  "packages/public-page-capture": Object.freeze({ defaultCpus: 3, memoryBytes: 1.5 * GiB }),
  "packages/spotlight-evidence": Object.freeze({ defaultCpus: 3, memoryBytes: 1.5 * GiB }),
  "packages/spotlight-matte": Object.freeze({ defaultCpus: 3, memoryBytes: 1.5 * GiB }),
  "packages/tooling-smoke": Object.freeze({ defaultCpus: 2, memoryBytes: 1 * GiB }),
});

export function declaredMaxWorkers(script) {
  const match = /(?:^|\s)--maxWorkers(?:=|\s+)(\d+)(?=\s|$)/.exec(script ?? "");
  const value = match ? Number(match[1]) : NaN;
  return Number.isInteger(value) && value >= 1 ? value : null;
}

export function suiteCost(workspace) {
  const measured = MEASURED_SUITE_COSTS[workspace.path];
  if (!measured) return CONSERVATIVE_SUITE_COST;
  const workers = declaredMaxWorkers(workspace.script);
  return {
    cpus: workers === null ? measured.defaultCpus : workers + 1,
    memoryBytes: measured.memoryBytes,
  };
}

// project-service-host stays exclusive and first; the rest are ordered
// longest-first (measured wall time) so the long single-worker suite starts at once.
const LONGEST_FIRST = ["packages/project-documents", "packages/project-builds", "packages/project-authorization", "packages/contracts"];
export function planFastWorkspaces(selected) {
  const { exclusive, parallel } = scheduleFastWorkspaces(selected);
  const rank = (path) => { const index = LONGEST_FIRST.indexOf(path); return index === -1 ? LONGEST_FIRST.length : index; };
  const ordered = parallel.map((workspace, index) => ({ workspace, index }))
    .sort((a, b) => rank(a.workspace.path) - rank(b.workspace.path) || a.index - b.index)
    .map(({ workspace }) => workspace);
  return [
    ...exclusive.map((workspace) => ({ ...workspace, exclusive: true, cost: suiteCost(workspace) })),
    ...ordered.map((workspace) => ({ ...workspace, cost: suiteCost(workspace) })),
  ];
}
