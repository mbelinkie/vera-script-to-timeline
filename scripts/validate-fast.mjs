import { spawn } from "node:child_process";
import { availableParallelism, freemem, totalmem } from "node:os";
import { performance } from "node:perf_hooks";

import { runFastPhases } from "./validate-fast-lib.mjs";
import { normalizeStatus, runCaptured, schedulerBudget } from "./weighted-scheduler-lib.mjs";

const budget = schedulerBudget({
  cpus: availableParallelism(),
  memoryBytes: Math.min(totalmem(), process.constrainedMemory() || Infinity),
  availableBytes: freemem(),
});
console.log(`[validate:fast] budget: ${budget.cpus} CPUs, ${(budget.memoryBytes / 1024 ** 3).toFixed(1)} GiB`);

// A lone step streams straight to the terminal; concurrent steps are captured
// and printed whole so their output never interleaves.
const streamed = (argv) => new Promise((resolve) => {
  const child = spawn(argv[0], argv.slice(1), { cwd: process.cwd(), env: process.env, stdio: "inherit" });
  child.on("error", (error) => {
    console.error(`[validate:fast] ${argv.join(" ")}: ${error.message}`);
    resolve({ status: 1 });
  });
  child.on("close", (code, signal) => resolve({ status: normalizeStatus(code, signal) }));
});

const report = await runFastPhases({
  root: process.cwd(),
  budget,
  run: (step, { solo }) => (solo ? streamed(step.argv) : runCaptured(step.argv[0], step.argv.slice(1))),
  now: () => performance.now(),
  write: (line) => console.log(line),
});

process.exitCode = report.exitCode;
