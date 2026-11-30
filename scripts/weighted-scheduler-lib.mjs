import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { constants } from "node:os";

// Resource-weighted scheduling for the fast gate. Scheduling only: every task
// handed in runs exactly once, in a bounded order, and a failure stops new work.

export const GiB = 1024 ** 3;

// A positive exit status is preserved; null/NaN/negative/signal is never a pass.
export function normalizeStatus(status, signal) {
  if (Number.isInteger(status) && status >= 0) return status;
  if (status == null && signal && constants.signals[signal]) return 128 + constants.signals[signal];
  return 1;
}

// Budget = every CPU the process may use, and memory minus a reserve for the
// OS and unrelated neighbours. availableBytes (os.freemem(), i.e. MemAvailable
// on Linux) caps it further, because other containers sharing the VM (for
// example a local Supabase stack) hold memory that totalmem() still counts.
export function schedulerBudget({ cpus, memoryBytes, availableBytes, reserveBytes = 1.5 * GiB, availableReserveBytes = 0.5 * GiB, maxConcurrent = Infinity }) {
  const validCpus = Number.isFinite(cpus) && cpus >= 1 ? Math.floor(cpus) : 1;
  const validMem = Number.isFinite(memoryBytes) && memoryBytes > 0 ? memoryBytes : 0;
  const fromTotal = Math.max(0, validMem - reserveBytes);
  const fromAvailable = Number.isFinite(availableBytes) && availableBytes > 0 ? Math.max(0, availableBytes - availableReserveBytes) : Infinity;
  return {
    cpus: validCpus,
    memoryBytes: Math.min(fromTotal, fromAvailable),
    maxConcurrent,
  };
}

const clampCost = (cost, budget) => ({
  cpus: Math.min(Math.max(cost?.cpus ?? 0, 0), budget.cpus),
  memoryBytes: Math.min(Math.max(cost?.memoryBytes ?? 0, 0), budget.memoryBytes),
});

// tasks: [{ name, cost: { cpus, memoryBytes }, exclusive?: boolean }], started in
// array order with first-fit backfill. An exclusive task waits for running
// tasks to drain, runs alone, and nothing starts behind it until it ends. A task
// larger than the whole budget is clamped, so it runs alone rather than hanging.
// run(task) resolves to an exit status. Returns { exitCode, peak, started }.
export async function runWeighted(tasks, { budget, run, write }) {
  const pending = tasks.slice();
  const running = new Set();
  const used = { cpus: 0, memoryBytes: 0 };
  const peak = { cpus: 0, memoryBytes: 0, concurrent: 0 };
  const started = [];
  let exitCode = 0;
  let wake;

  const fits = (cost) =>
    used.cpus + cost.cpus <= budget.cpus &&
    used.memoryBytes + cost.memoryBytes <= budget.memoryBytes &&
    running.size < (budget.maxConcurrent ?? Infinity);

  const launch = (task, cost) => {
    started.push(task.name);
    used.cpus += cost.cpus;
    used.memoryBytes += cost.memoryBytes;
    peak.cpus = Math.max(peak.cpus, used.cpus);
    peak.memoryBytes = Math.max(peak.memoryBytes, used.memoryBytes);
    const entry = (async () => {
      let status;
      try {
        // Defer the call: a synchronous throw must not run before `entry` exists.
        status = await Promise.resolve().then(() => run(task));
      } catch (error) {
        write(`[scheduler] ${task.name}: ${String(error)}`);
        status = 1;
      }
      const code = normalizeStatus(status);
      if (code !== 0 && exitCode === 0) exitCode = code;
      used.cpus -= cost.cpus;
      used.memoryBytes -= cost.memoryBytes;
      running.delete(entry);
      wake?.();
    })();
    running.add(entry);
    peak.concurrent = Math.max(peak.concurrent, running.size);
  };

  while (pending.length > 0 && exitCode === 0) {
    const head = pending[0];
    if (head.exclusive) {
      if (running.size === 0) {
        pending.shift();
        launch(head, clampCost({ cpus: budget.cpus, memoryBytes: 0 }, budget));
      }
    } else {
      for (let index = 0; index < pending.length; index += 1) {
        const task = pending[index];
        if (task.exclusive) break; // Never backfill past an exclusive barrier.
        const cost = clampCost(task.cost, budget);
        // Nothing running: always make progress, even if the cost estimate is too big.
        if (running.size === 0 || fits(cost)) {
          pending.splice(index, 1);
          launch(task, cost);
          index -= 1;
        }
      }
    }
    if (running.size === 0) break;
    await new Promise((resolve) => { wake = resolve; });
    wake = undefined;
  }
  await Promise.all(running);
  return { exitCode, peak, started, skipped: pending.map(({ name }) => name) };
}

// Run a child with piped output, buffering it so concurrent children never
// interleave; the caller prints the whole captured output once.
export function runCaptured(command, args, { cwd = process.cwd(), env = process.env, shell = false } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let child;
    try {
      child = spawn(command, args, { cwd, env, shell, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ status: 1, output: `${command}: ${error}\n` });
      return;
    }
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => {
      chunks.push(Buffer.from(`${command}: ${error.message}\n`));
      resolve({ status: 1, output: Buffer.concat(chunks).toString("utf8") });
    });
    child.on("close", (code, signal) => {
      resolve({ status: normalizeStatus(code, signal), output: Buffer.concat(chunks).toString("utf8") });
    });
  });
}
