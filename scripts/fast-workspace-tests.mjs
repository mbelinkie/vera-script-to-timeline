import { spawn } from "node:child_process";
import { availableParallelism, freemem, totalmem } from "node:os";
import { performance } from "node:perf_hooks";

import { fastWorkspaces, planFastWorkspaces } from "./fast-workspace-tests-lib.mjs";
import { normalizeStatus, runCaptured, runWeighted, schedulerBudget } from "./weighted-scheduler-lib.mjs";

const root = process.cwd();
const tasks = planFastWorkspaces(fastWorkspaces(root));
const argvFor = (workspace) => ["npm", "run", "test:fast", "--workspace", workspace.path];

const run = async (workspace) => {
  const start = performance.now();
  console.log(`[fast-workspaces] starting ${workspace.name}`);
  let status;
  let output;
  if (workspace.exclusive) {
    // Runs alone, so it can stream live.
    status = await new Promise((resolve) => {
      const argv = argvFor(workspace);
      const child = spawn(argv[0], argv.slice(1), { cwd: root, env: process.env, stdio: "inherit" });
      child.on("error", (error) => {
        console.error(`[fast-workspaces] ${workspace.name}: ${error}`);
        resolve(1);
      });
      child.on("close", (code, signal) => resolve(normalizeStatus(code, signal)));
    });
  } else {
    // Concurrent suites are captured and printed whole, never interleaved.
    const argv = argvFor(workspace);
    ({ status, output } = await runCaptured(argv[0], argv.slice(1), { cwd: root }));
  }
  const seconds = (performance.now() - start) / 1000;
  const code = normalizeStatus(status);
  console.log(`${output ? `${output.replace(/\n+$/, "")}\n` : ""}[fast-workspaces] ${workspace.name}: ${seconds.toFixed(3)}s ${code === 0 ? "PASS" : `FAIL (exit=${code})`}`);
  return code;
};

const budget = schedulerBudget({
  cpus: availableParallelism(),
  memoryBytes: Math.min(totalmem(), process.constrainedMemory() || Infinity),
  availableBytes: freemem(),
});
console.log(`[fast-workspaces] budget: ${budget.cpus} CPUs, ${(budget.memoryBytes / 1024 ** 3).toFixed(1)} GiB`);
const { exitCode } = await runWeighted(tasks, { budget, run, write: (line) => console.log(line) });
process.exitCode = exitCode;
