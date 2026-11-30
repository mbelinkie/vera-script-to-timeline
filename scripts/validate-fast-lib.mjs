import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { GiB, normalizeStatus, runWeighted } from "./weighted-scheduler-lib.mjs";

// Preserve the original validate:fast package.json && chain verbatim and in order.
export const FAST_PHASES = Object.freeze([
  Object.freeze(["contracts", "check:contracts-generated"]),
  Object.freeze(["ts-lint", "lint:typescript"]),
  Object.freeze(["ts-types", "typecheck:typescript"]),
  Object.freeze(["ts-tests", "test:typescript:fast"]),
  Object.freeze(["py-lint", "lint:python"]),
  Object.freeze(["py-types", "typecheck:python"]),
  Object.freeze(["py-tests", "test:python:fast"]),
]);

// Phases run as sequential stages, each fail-fast. Only the read-only static
// checks share a stage; both test phases run alone, so timing-sensitive suites
// never overlap with lint or typecheck load.
export const FAST_STAGES = Object.freeze([
  Object.freeze(["contracts"]),
  Object.freeze(["ts-lint", "ts-types", "py-lint", "py-types"]),
  Object.freeze(["ts-tests"]),
  Object.freeze(["py-tests"]),
]);

// Measured on the 6-CPU/7.8 GiB Linux validator at 4a0d52fd (issue #850); see
// the benchmark notes in the PR. Unknown step kinds fall back to CONSERVATIVE.
export const CONSERVATIVE_STEP_COST = Object.freeze({ cpus: 4, memoryBytes: 4 * GiB });
export const STEP_COSTS = Object.freeze({
  "eslint-root": Object.freeze({ cpus: 1, memoryBytes: 1.5 * GiB }),
  "workspace-lint": Object.freeze({ cpus: 1, memoryBytes: 1.5 * GiB }),
  "workspace-typecheck": Object.freeze({ cpus: 1, memoryBytes: 1 * GiB }),
  "python-lint": Object.freeze({ cpus: 1, memoryBytes: 0.5 * GiB }),
  "python-types": Object.freeze({ cpus: 1, memoryBytes: 1.5 * GiB }),
});

// Workspaces that declare a script, discovered the same way npm --workspaces
// would, so a new workspace cannot silently drop out of lint or typecheck.
export function workspacesWithScript(root, script) {
  const { workspaces } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (JSON.stringify(workspaces) !== JSON.stringify(["packages/*"])) {
    throw new Error("Fast validation needs an audit for changed workspaces");
  }
  const found = [];
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((item) => item.isDirectory()).map((item) => item.name).sort()) {
    const path = join("packages", entry);
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    if (pkg.scripts?.[script]) found.push({ name: pkg.name, path });
  }
  return found;
}

// The exact commands the lint:typescript and typecheck:typescript scripts run,
// split per workspace so they can overlap. Scripts are asserted equivalent in tests.
export function phaseSteps(phase, root) {
  const npm = (script, ...rest) => ["npm", "run", script, ...rest];
  const byScript = {
    "ts-lint": () => [
      {
        phase,
        name: "eslint scripts",
        kind: "eslint-root",
        argv: ["npm", "exec", "--", "eslint", ...readdirSync(join(root, "scripts"))
          .filter((file) => file.endsWith(".mjs") && !file.startsWith(".")).sort()
          .map((file) => `scripts/${file}`), "--max-warnings=0"],
      },
      ...workspacesWithScript(root, "lint").map(({ path }) => ({
        phase, name: `lint ${path}`, kind: "workspace-lint", argv: npm("lint", "--workspace", path),
      })),
    ],
    "ts-types": () => workspacesWithScript(root, "typecheck").map(({ path }) => ({
      phase, name: `typecheck ${path}`, kind: "workspace-typecheck", argv: npm("typecheck", "--workspace", path),
    })),
    "py-lint": () => [{ phase, name: "ruff", kind: "python-lint", argv: npm("lint:python") }],
    "py-types": () => [{ phase, name: "mypy", kind: "python-types", argv: npm("typecheck:python") }],
  };
  if (byScript[phase]) return byScript[phase]();
  const script = FAST_PHASES.find(([name]) => name === phase)?.[1];
  if (!script) throw new Error(`Unknown fast phase ${phase}`);
  return [{ phase, name: script, kind: "solo", argv: npm(script) }];
}

export function stepCost(step) {
  return STEP_COSTS[step.kind] ?? CONSERVATIVE_STEP_COST;
}

// run(step, { solo }) resolves to { status, output? }: output is printed whole
// when present, and omitted when the child already streamed to the terminal.
// Concurrent steps are captured separately, so lines are never interleaved.
export async function runFastPhases({ root = ".", run, now, write, budget, stages = FAST_STAGES }) {
  const started = now();
  const phases = [];
  let exitCode = 0;
  const stepsOf = (phase) => phaseSteps(phase, root);

  for (const stage of stages) {
    const steps = [];
    for (const phase of stage) {
      try {
        steps.push(...stepsOf(phase));
      } catch (error) {
        write(`[validate:fast] ${phase} could not run: ${String(error)}`);
        phases.push({ name: phase, script: phase, seconds: 0, exitCode: 1 });
        write(`[validate:fast] ${phase}: 0.000s FAIL (exit=1)`);
        exitCode = 1;
      }
    }
    if (exitCode !== 0) break;

    const solo = steps.length === 1;
    const result = new Map(stage.map((phase) => [phase, { first: null, last: null, exitCode: 0, total: 0, done: 0 }]));
    for (const step of steps) result.get(step.phase).total += 1;
    const outcome = await runWeighted(
      steps.map((step) => ({ ...step, cost: stepCost(step) })),
      {
        budget,
        write,
        run: async (step) => {
          const entry = result.get(step.phase);
          const began = now();
          entry.first ??= began;
          let status;
          let output;
          try {
            ({ status, output } = await run(step, { solo }));
          } catch (error) {
            write(`[validate:fast] ${step.phase} could not run: ${String(error)}`);
            status = 1;
          }
          const code = normalizeStatus(status);
          entry.last = now();
          entry.done += 1;
          if (code !== 0 && entry.exitCode === 0) entry.exitCode = code;
          if (output) write(output.replace(/\n+$/, ""));
          if (!solo) {
            write(`[validate:fast] ${step.phase} / ${step.name}: ${((entry.last - began) / 1000).toFixed(3)}s ${code === 0 ? "PASS" : `FAIL (exit=${code})`}`);
          }
          return code;
        },
      },
    );

    for (const phase of stage) {
      const entry = result.get(phase);
      // A phase whose steps never started (an earlier failure) is not reported as run.
      if (entry.first === null) continue;
      const seconds = (entry.last - entry.first) / 1000;
      // Started but cut short by another phase's failure: never a pass.
      const phaseExit = entry.exitCode || (entry.done < entry.total ? (outcome.exitCode || 1) : 0);
      phases.push({ name: phase, script: FAST_PHASES.find(([name]) => name === phase)[1], seconds, exitCode: phaseExit });
      write(`[validate:fast] ${phase}: ${seconds.toFixed(3)}s ${phaseExit === 0 ? "PASS" : `FAIL (exit=${phaseExit})`}`);
    }
    if (outcome.exitCode !== 0) {
      exitCode = outcome.exitCode;
      break;
    }
  }

  const totalSeconds = (now() - started) / 1000;
  write(`[validate:fast] total: ${totalSeconds.toFixed(3)}s; exit=${exitCode}`);
  return { phases, totalSeconds, exitCode };
}
