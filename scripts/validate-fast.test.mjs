import { setImmediate } from "node:timers";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL, fileURLToPath } from "node:url";

import { FAST_PHASES, FAST_STAGES, phaseSteps, runFastPhases, stepCost, workspacesWithScript } from "./validate-fast-lib.mjs";
import { GiB, schedulerBudget } from "./weighted-scheduler-lib.mjs";

const expectedScripts = [
  "check:contracts-generated",
  "lint:typescript",
  "typecheck:typescript",
  "test:typescript:fast",
  "lint:python",
  "typecheck:python",
  "test:python:fast",
];

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BUDGET = schedulerBudget({ cpus: 6, memoryBytes: 7.8 * GiB });

// Fake runner on a fake clock: every step takes `ms`, steps overlap in virtual
// time, and the live CPU/memory use is tracked against the budget.
function harness({ status = () => 0, ms = 1000, output = () => undefined, budget = BUDGET, stages } = {}) {
  const calls = [];
  const lines = [];
  const live = new Set();
  const peak = { cpus: 0, memoryBytes: 0, concurrent: 0 };
  let clock = 0;
  const run = async (step, { solo }) => {
    calls.push({ step, solo, startedAt: clock, liveAtStart: [...live].map((item) => item.phase) });
    live.add(step);
    // Mirror the scheduler: an oversized lone step is clamped to the budget.
    const clamp = (cost) => ({ cpus: Math.min(cost.cpus, budget.cpus), memoryBytes: Math.min(cost.memoryBytes, budget.memoryBytes) });
    const used = [...live].reduce((sum, item) => ({
      cpus: sum.cpus + clamp(stepCost(item)).cpus, memoryBytes: sum.memoryBytes + clamp(stepCost(item)).memoryBytes,
    }), { cpus: 0, memoryBytes: 0 });
    peak.cpus = Math.max(peak.cpus, used.cpus);
    peak.memoryBytes = Math.max(peak.memoryBytes, used.memoryBytes);
    peak.concurrent = Math.max(peak.concurrent, live.size);
    await new Promise((resolve) => setImmediate(resolve));
    clock += ms;
    live.delete(step);
    return { status: status(step), output: output(step) };
  };
  const go = () => runFastPhases({ root: ROOT, run, now: () => clock, write: (line) => lines.push(line), budget, ...(stages ? { stages } : {}) });
  return { calls, lines, peak, go };
}

const argvKey = (step) => step.argv.join(" ");

test("every phase runs exactly once and the stage order is contracts, static checks, ts-tests, py-tests", async () => {
  const h = harness();
  const report = await h.go();
  assert.equal(report.exitCode, 0);
  assert.deepEqual(FAST_PHASES.map(([name]) => name), [
    "contracts", "ts-lint", "ts-types", "ts-tests", "py-lint", "py-types", "py-tests",
  ]);
  assert.deepEqual(FAST_STAGES.flat().sort(), FAST_PHASES.map(([name]) => name).sort());
  assert.deepEqual(report.phases.map(({ name }) => name), FAST_STAGES.flat());
  const keys = h.calls.map(({ step }) => argvKey(step));
  assert.equal(new Set(keys).size, keys.length, "no step runs twice");
  const expected = FAST_STAGES.flat().flatMap((phase) => phaseSteps(phase, ROOT).map(argvKey));
  assert.deepEqual([...keys].sort(), expected.sort());
  for (const [phase, script] of FAST_PHASES) {
    if (["ts-lint", "ts-types"].includes(phase)) continue;
    assert.deepEqual(h.calls.filter(({ step }) => step.phase === phase).map(({ step }) => step.argv), [["npm", "run", script]]);
  }
  assert.match(h.lines.find((line) => line.startsWith("[validate:fast] contracts:")), /contracts: 1\.000s PASS/);
  assert.match(h.lines.at(-1), /^\[validate:fast\] total: [\d.]+s; exit=0$/);
});

test("lint and typecheck decompositions cover exactly what the package scripts run", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(scripts["lint:typescript"], "eslint scripts/*.mjs --max-warnings=0 && npm run lint --workspaces --if-present");
  assert.equal(scripts["typecheck:typescript"], "npm run typecheck --workspaces --if-present");
  const lintPaths = workspacesWithScript(ROOT, "lint").map(({ path }) => path);
  const typePaths = workspacesWithScript(ROOT, "typecheck").map(({ path }) => path);
  assert.ok(lintPaths.length > 0 && typePaths.length > 0);
  assert.deepEqual(phaseSteps("ts-lint", ROOT).filter(({ kind }) => kind === "workspace-lint").map(({ argv }) => argv.at(-1)), lintPaths);
  assert.deepEqual(phaseSteps("ts-types", ROOT).map(({ argv }) => argv.at(-1)), typePaths);
  const rootLint = phaseSteps("ts-lint", ROOT).find(({ kind }) => kind === "eslint-root");
  assert.ok(rootLint.argv.includes("scripts/validate-fast.mjs"));
  assert.ok(rootLint.argv.includes("scripts/weighted-scheduler-lib.mjs"));
  assert.equal(rootLint.argv.at(-1), "--max-warnings=0");
});

test("test phases never overlap lint, typecheck, or each other; static checks do overlap", async () => {
  const h = harness();
  await h.go();
  for (const call of h.calls) {
    if (["ts-tests", "py-tests", "contracts"].includes(call.step.phase)) {
      assert.deepEqual(call.liveAtStart, [], `${call.step.phase} must run alone`);
      assert.equal(call.solo, true);
    }
  }
  const staticStart = h.calls.filter(({ step }) => ["ts-lint", "ts-types", "py-lint", "py-types"].includes(step.phase));
  assert.ok(staticStart.some(({ liveAtStart }) => liveAtStart.length > 0), "static checks should overlap");
  const order = h.calls.map(({ step }) => step.phase);
  const lastStatic = Math.max(...["ts-lint", "ts-types", "py-lint", "py-types"].map((phase) => order.lastIndexOf(phase)));
  assert.ok(order.indexOf("ts-tests") > lastStatic);
  assert.ok(order.indexOf("py-tests") > order.indexOf("ts-tests"));
  assert.ok(order.indexOf("contracts") === 0);
});

test("static checks never exceed the CPU or memory budget, on the validator or a small host", async () => {
  for (const budget of [BUDGET, schedulerBudget({ cpus: 2, memoryBytes: 4 * GiB }), schedulerBudget({ cpus: 16, memoryBytes: 32 * GiB })]) {
    const h = harness({ budget });
    const report = await h.go();
    assert.equal(report.exitCode, 0);
    assert.ok(h.peak.cpus <= budget.cpus, `cpus ${h.peak.cpus} > ${budget.cpus}`);
    assert.ok(h.peak.memoryBytes <= budget.memoryBytes || h.peak.concurrent === 1);
  }
});

test("a failing static step stops later stages, finishes in-flight steps, and preserves the exit status", async () => {
  const h = harness({ status: (step) => (step.phase === "ts-types" && step.argv.includes("packages/project-builds") ? 42 : 0) });
  const report = await h.go();
  assert.equal(report.exitCode, 42);
  const phases = new Set(h.calls.map(({ step }) => step.phase));
  assert.ok(!phases.has("ts-tests") && !phases.has("py-tests"));
  assert.equal(report.phases.find(({ name }) => name === "ts-types").exitCode, 42);
  assert.match(h.lines.find((line) => /ts-types: .*FAIL/.test(line)), /FAIL \(exit=42\)/);
  assert.equal(h.lines.at(-1).endsWith("exit=42"), true);
  // Every started step ran to completion (none abandoned).
  assert.equal(h.lines.filter((line) => / \/ /.test(line)).length, h.calls.filter(({ solo }) => !solo).length);
});

test("a failing solo phase stops the gate with its own status", async () => {
  const h = harness({ status: (step) => (step.phase === "contracts" ? 5 : 0) });
  const report = await h.go();
  assert.equal(report.exitCode, 5);
  assert.deepEqual(h.calls.map(({ step }) => step.phase), ["contracts"]);
  assert.match(h.lines[0], /contracts: 1\.000s FAIL \(exit=5\)/);
  assert.equal(h.lines.at(-1), "[validate:fast] total: 1.000s; exit=5");
});

test("ts-tests failure skips py-tests; py-tests failure is reported last", async () => {
  const tsFail = harness({ status: (step) => (step.phase === "ts-tests" ? 9 : 0) });
  assert.equal((await tsFail.go()).exitCode, 9);
  assert.ok(!tsFail.calls.some(({ step }) => step.phase === "py-tests"));
  const pyFail = harness({ status: (step) => (step.phase === "py-tests" ? 4 : 0) });
  const report = await pyFail.go();
  assert.equal(report.exitCode, 4);
  assert.equal(report.phases.at(-1).name, "py-tests");
});

test("a missing child command fails closed before the next phase", async () => {
  const lines = [];
  const calls = [];
  const report = await runFastPhases({
    root: ROOT, budget: BUDGET, now: () => 0, write: (line) => lines.push(line),
    run: async (step) => {
      calls.push(step.phase);
      throw Object.assign(new Error("spawn npm ENOENT"), { code: "ENOENT" });
    },
  });
  assert.deepEqual(calls, ["contracts"]);
  assert.equal(report.exitCode, 1);
  assert.match(lines[0], /could not run: Error: spawn npm ENOENT/);
  assert.match(lines[1], /contracts: 0\.000s FAIL \(exit=1\)/);
});

test("an unavailable child status cannot accidentally count as a pass", async () => {
  for (const bad of [null, undefined, NaN, -1]) {
    const calls = [];
    const report = await runFastPhases({
      root: ROOT, budget: BUDGET, now: () => 0, write: () => {},
      run: async (step) => { calls.push(step.phase); return { status: bad }; },
    });
    assert.deepEqual(calls, ["contracts"]);
    assert.equal(report.exitCode, 1);
  }
});

test("concurrent step output is printed whole, one write per step, never interleaved", async () => {
  const h = harness({ output: (step) => (step.phase === "contracts" ? undefined : `begin ${step.name}\nmiddle\nend ${step.name}\n\n`) });
  await h.go();
  const blocks = h.lines.filter((line) => line.startsWith("begin "));
  assert.ok(blocks.length > 5);
  for (const block of blocks) {
    const [first, middle, last] = block.split("\n");
    assert.equal(middle, "middle");
    assert.equal(first.slice("begin ".length), last.slice("end ".length));
  }
});

test("a step kind without a measured cost is scheduled conservatively", () => {
  assert.deepEqual(stepCost({ kind: "something-new" }), { cpus: 4, memoryBytes: 4 * GiB });
  assert.deepEqual(stepCost({ kind: "solo" }), { cpus: 4, memoryBytes: 4 * GiB });
});

test("package scripts include timer tests in both fast and full TS, without altering full validate", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(scripts["validate:fast"], 'npm exec --yes --package="node@$(cat .nvmrc)" -- node scripts/validate-fast.mjs');
  assert.equal(scripts.validate, "npm run check:contracts-generated && npm run check:typescript && npm run check:python");
  assert.equal(scripts["test:python:fast"], 'uv run --frozen pytest -m "(not slow) or fast" -n 8 --dist=worksteal');
  for (const name of ["test:typescript", "test:typescript:fast"]) {
    assert.match(scripts[name], /&& node --test scripts\/validate-fast\.test\.mjs$/);
  }
  for (const script of expectedScripts) assert.equal(typeof scripts[script], "string");
});
