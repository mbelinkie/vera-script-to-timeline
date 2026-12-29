import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { Resource } from "./report.js";

export async function within<T>(task: Promise<T>, timeout: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new Error(`Observation did not respond in ${timeout} ms`)); }, timeout);
  });
  try { return await Promise.race([task, expired]); }
  finally { clearTimeout(timer); }
}

/** Keep the last observation for a useful failure report when the deadline expires. */
export async function observe<T>(read: () => Promise<T>, matches: (value: T) => boolean, timeout: number, interval = 150) {
  const deadline = performance.now() + timeout;
  for (;;) {
    const value = await within(read(), Math.max(1000, deadline - performance.now()));
    const matched = matches(value);
    const at = performance.now();
    if (matched || at >= deadline) return { value, matched, at };
    await delay(Math.min(interval, deadline - at));
  }
}

/** The host runs in the test worker. Chromium RSS sums its descendant processes. */
export function browserRss(processList: string, worker: number) {
  const processes = processList.trim().split("\n").map(line => {
    const [pid, parent, kib, name] = line.trim().split(/\s+/u);
    return { pid: Number(pid), parent: Number(parent), kib: Number(kib), name };
  });
  const descendants = new Set([worker]);
  for (;;) {
    const size = descendants.size;
    for (const proc of processes) if (descendants.has(proc.parent)) descendants.add(proc.pid);
    if (size === descendants.size) break;
  }
  return processes.filter(proc => descendants.has(proc.pid) && /^(?:chrom|headless)/u.test(proc.name ?? ""))
    .reduce((sum, proc) => sum + proc.kib / 1024, 0);
}

export async function sampleResources(ms: number, pgStats?: () => Promise<NonNullable<Resource["postgres"]>>): Promise<Resource> {
  const processList = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8", timeout: 2000 });
  return {
    ms, hostRssMiB: Math.round(process.memoryUsage.rss() / 2 ** 20),
    browserRssMiB: Math.round(browserRss(processList, process.pid)),
    ...(pgStats && { postgres: await pgStats() }),
  };
}
