import { setImmediate } from "node:timers";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { URL, fileURLToPath } from "node:url";

import {
  CONSERVATIVE_SUITE_COST, MEASURED_SUITE_COSTS, declaredMaxWorkers, fastWorkspaces,
  planFastWorkspaces, scheduleFastWorkspaces, suiteCost,
} from "./fast-workspace-tests-lib.mjs";
import { GiB, normalizeStatus, runWeighted, schedulerBudget } from "./weighted-scheduler-lib.mjs";

test("selects exactly the existing fast workspace scripts and keeps all their original commands", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const selected = fastWorkspaces(root);
  const expected = [
    "contracts", "project-authorization", "project-builds", "project-collaboration", "project-documents",
    "project-service-host", "public-page-capture", "spotlight-evidence",
    "spotlight-matte", "tooling-smoke",
  ];
  assert.deepEqual(selected.map(({ path }) => path), expected.map((name) => `packages/${name}`));
  for (const { path } of selected) {
    const { scripts } = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
    assert.equal(typeof scripts["test:fast"], "string");
    assert.ok(scripts["test:fast"].length > 0);
  }
});

test("new test workspace without an explicit fast script fails closed", () => {
  const root = mkdtempSync(join(tmpdir(), "vera-fast-workspaces-"));
  try {
    mkdirSync(join(root, "packages", "new"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    writeFileSync(join(root, "packages", "new", "package.json"), JSON.stringify({
      name: "new", scripts: { test: "node --test" },
    }));
    assert.throws(() => fastWorkspaces(root), /has test but no test:fast/);
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["other/*"] }));
    assert.throws(() => fastWorkspaces(root), /selection audit/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("time-sensitive backup guard suite runs alone without dropping or duplicating fast workspaces", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const selected = fastWorkspaces(root);
  const { exclusive, parallel } = scheduleFastWorkspaces(selected);
  assert.deepEqual(exclusive.map(({ path }) => path), ["packages/project-service-host", "packages/public-page-capture"]);
  assert.deepEqual([...exclusive, ...parallel].map(({ path }) => path).sort(),
    selected.map(({ path }) => path).sort());
});

const REAL_ROOT = fileURLToPath(new URL("..", import.meta.url));
const validator = schedulerBudget({ cpus: 6, memoryBytes: 7.8 * GiB });
const mac = schedulerBudget({ cpus: 10, memoryBytes: 16 * GiB });
const quiet = () => {};

// Runs a plan against fake durations and reports peak usage and start order.
async function simulate(tasks, budget, { duration = () => 10, status = () => 0 } = {}) {
  let clock = 0;
  const events = [];
  const pending = [];
  const outcome = runWeighted(tasks, {
    budget,
    write: quiet,
    run: (task) => new Promise((resolve) => {
      events.push(["start", task.name]);
      pending.push({ task, resolve });
    }),
  });
  const finished = [];
  while (finished.length < tasks.length) {
    await new Promise((resolve) => setImmediate(resolve));
    if (pending.length === 0) break;
    pending.sort((a, b) => duration(a.task) - duration(b.task));
    const { task, resolve } = pending.shift();
    clock += duration(task);
    finished.push(task.name);
    resolve(status(task));
  }
  return { ...(await outcome), events, finished, clock };
}

test("budget formula: whole CPU count and memory minus a reserve, on the validator and the Mac", () => {
  assert.equal(validator.cpus, 6);
  assert.ok(Math.abs(validator.memoryBytes - (7.8 - 1.5) * GiB) < 1);
  assert.equal(mac.cpus, 10);
  assert.equal(mac.memoryBytes, 14.5 * GiB);
  assert.deepEqual(schedulerBudget({ cpus: NaN, memoryBytes: NaN }), { cpus: 1, memoryBytes: 0, maxConcurrent: Infinity });
  assert.equal(schedulerBudget({ cpus: 2, memoryBytes: 1 * GiB }).memoryBytes, 0);
  // Memory held by neighbouring containers (MemAvailable) caps the budget below totalmem.
  assert.equal(schedulerBudget({ cpus: 6, memoryBytes: 7.8 * GiB, availableBytes: 5 * GiB }).memoryBytes, 4.5 * GiB);
  assert.equal(schedulerBudget({ cpus: 6, memoryBytes: 7.8 * GiB, availableBytes: 16 * GiB }).memoryBytes, 6.3 * GiB);
  assert.equal(schedulerBudget({ cpus: 6, memoryBytes: 7.8 * GiB, availableBytes: NaN }).memoryBytes, 6.3 * GiB);
});

test("declared vitest maxWorkers is parsed from test:fast; absent or malformed is null", () => {
  assert.equal(declaredMaxWorkers("vitest run --maxWorkers=4 --exclude x"), 4);
  assert.equal(declaredMaxWorkers("vitest run --maxWorkers 2"), 2);
  assert.equal(declaredMaxWorkers("vitest run"), null);
  assert.equal(declaredMaxWorkers("vitest run --maxWorkers=0"), null);
  assert.equal(declaredMaxWorkers("vitest run --maxWorkersX=3"), null);
  assert.equal(declaredMaxWorkers(undefined), null);
});

test("unknown workspaces keep the conservative four-CPU/four-GiB reservation", () => {
  assert.deepEqual(suiteCost({ path: "packages/brand-new", script: "vitest run --maxWorkers=1" }), CONSERVATIVE_SUITE_COST);
  assert.deepEqual(CONSERVATIVE_SUITE_COST, { cpus: 4, memoryBytes: 4 * GiB });
});

test("every selected workspace has a measured cost, and declared workers set its CPU weight", () => {
  const selected = fastWorkspaces(REAL_ROOT);
  for (const workspace of selected) {
    assert.ok(MEASURED_SUITE_COSTS[workspace.path], `${workspace.path} needs a measured cost`);
    const workers = declaredMaxWorkers(workspace.script);
    const cost = suiteCost(workspace);
    assert.equal(cost.cpus, workers === null ? MEASURED_SUITE_COSTS[workspace.path].defaultCpus : workers + 1);
  }
});

test("plan runs every workspace once, service-host exclusive and first", () => {
  const selected = fastWorkspaces(REAL_ROOT);
  const plan = planFastWorkspaces(selected);
  assert.deepEqual(plan.map(({ path }) => path).sort(), selected.map(({ path }) => path).sort());
  assert.deepEqual(plan.filter(({ exclusive }) => exclusive).map(({ path }) => path), ["packages/project-service-host", "packages/public-page-capture"]);
  assert.equal(plan[0].path, "packages/project-service-host");
});

test("real plan on the 6-CPU validator never exceeds the budget, overlaps the long suite, and runs each suite once", async () => {
  const plan = planFastWorkspaces(fastWorkspaces(REAL_ROOT));
  const result = await simulate(plan, validator);
  assert.equal(result.exitCode, 0);
  assert.ok(result.peak.cpus <= validator.cpus, `cpus ${result.peak.cpus}`);
  assert.ok(result.peak.memoryBytes <= validator.memoryBytes);
  assert.ok(result.peak.concurrent > 1, "suites should overlap on the validator");
  assert.deepEqual([...result.started].sort(), plan.map(({ name }) => name).sort());
  // The exclusive suite starts and finishes before anything else starts.
  assert.equal(result.events[0][1], "@vera/project-service-host");
  assert.equal(result.finished[0], "@vera/project-service-host");
  // The browser suite also runs alone, before the parallel batch starts.
  assert.equal(result.events[1][1], "@vera/public-page-capture");
  assert.equal(result.finished[1], "@vera/public-page-capture");
});

test("real plan on the Mac budget also stays within it", async () => {
  const plan = planFastWorkspaces(fastWorkspaces(REAL_ROOT));
  const result = await simulate(plan, mac);
  assert.ok(result.peak.cpus <= mac.cpus);
  assert.ok(result.peak.memoryBytes <= mac.memoryBytes);
  assert.deepEqual([...result.started].sort(), plan.map(({ name }) => name).sort());
});

test("scheduler never exceeds CPU or memory budget and starts each task once", async () => {
  const tasks = Array.from({ length: 9 }, (_, index) => ({
    name: `t${index}`, cost: { cpus: 1 + (index % 3), memoryBytes: (1 + (index % 2)) * GiB },
  }));
  const budget = { cpus: 4, memoryBytes: 3 * GiB, maxConcurrent: Infinity };
  const result = await simulate(tasks, budget, { duration: (task) => 1 + Number(task.name.slice(1)) });
  assert.ok(result.peak.cpus <= 4);
  assert.ok(result.peak.memoryBytes <= 3 * GiB);
  assert.deepEqual([...result.started].sort(), tasks.map(({ name }) => name).sort());
  assert.equal(result.exitCode, 0);
});

test("an exclusive task waits for running work to drain and nothing starts behind it until it ends", async () => {
  const tasks = [
    { name: "a", cost: { cpus: 1, memoryBytes: 0 } },
    { name: "x", exclusive: true, cost: { cpus: 1, memoryBytes: 0 } },
    { name: "b", cost: { cpus: 1, memoryBytes: 0 } },
  ];
  const result = await simulate(tasks, { cpus: 8, memoryBytes: 8 * GiB });
  assert.deepEqual(result.events.map(([, name]) => name), ["a", "x", "b"]);
  assert.deepEqual(result.finished, ["a", "x", "b"]);
  assert.equal(result.peak.concurrent, 1);
});

test("a task bigger than the whole budget is clamped and runs alone instead of hanging", async () => {
  const tasks = [
    { name: "huge", cost: { cpus: 99, memoryBytes: 99 * GiB } },
    { name: "small", cost: { cpus: 1, memoryBytes: 0 } },
  ];
  const result = await simulate(tasks, { cpus: 2, memoryBytes: 2 * GiB });
  assert.equal(result.exitCode, 0);
  assert.deepEqual([...result.started].sort(), ["huge", "small"]);
  assert.ok(result.peak.cpus <= 2);
});

test("failure stops new suites, lets in-flight ones finish, and preserves the first nonzero status", async () => {
  const tasks = ["a", "b", "c", "d"].map((name) => ({ name, cost: { cpus: 1, memoryBytes: 0 } }));
  const result = await simulate(tasks, { cpus: 2, memoryBytes: GiB }, {
    status: (task) => (task.name === "a" ? 3 : 0),
  });
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.started, ["a", "b"]);
  assert.deepEqual(result.skipped, ["c", "d"]);
});

test("unexpected runner exception and invalid status both fail closed", async () => {
  const messages = [];
  const budget = { cpus: 2, memoryBytes: GiB };
  const thrown = await runWeighted([{ name: "a" }, { name: "b" }], {
    budget, run: () => { throw new Error("missing npm"); }, write: (message) => messages.push(message),
  });
  assert.equal(thrown.exitCode, 1);
  assert.match(messages[0], /missing npm/);
  for (const bad of [null, undefined, NaN, -1, "0"]) {
    assert.equal((await runWeighted([{ name: "a" }], { budget, run: () => bad, write: quiet })).exitCode, 1, String(bad));
  }
  assert.equal(normalizeStatus(null, "SIGKILL"), 137);
  assert.equal(normalizeStatus(null), 1);
  assert.equal(normalizeStatus(7), 7);
});
