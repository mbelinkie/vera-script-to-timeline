import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { sameSnapshot, scriptOf, type Snapshot } from "./projection.js";
import { people, type Person } from "./model.js";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { Action, HeavyUseReport, Resource } from "./report.js";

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

export function settleReload(read: () => Promise<Snapshot>, baseline: Snapshot, timeout: number, interval?: number) {
  return observe(read, actual => sameSnapshot(baseline, actual), timeout, interval);
}

/** Browser observers and the socket listener preserve their own observation times. */
export async function recordEdit(report: HeavyUseReport, action: Action, timeout: number,
  renders: { author: Promise<number | undefined> | undefined; peer: Promise<number | undefined> | undefined }, ack: () => number | undefined) {
  const began = action.dispatched!;
  const writeTiming = (stage: string, at: number | undefined) =>
    report.timing(action.kind + " / " + stage, action, began, at !== undefined, at);
  await Promise.all([
    renders.author?.then(at => writeTiming("author render", at)),
    renders.peer?.then(at => writeTiming("peer render", at)),
    observe(() => Promise.resolve(ack()), at => at !== undefined, Math.max(0, began + timeout - report.now()), 50)
      .then(({ value }) => writeTiming("durable ack", value)),
  ]);
}

export function recordSavedWords(report: HeavyUseReport, document: ScriptDocumentV2,
  typed: ReadonlyMap<string, Action>, seen: Set<number>) {
  const snapshot = scriptOf(document);
  for (const row of [...snapshot.draft, ...snapshot.stash]) {
    for (const word of row.text.split(/\s+/u)) {
      const action = typed.get(word);
      if (!action || action.row !== row.id || seen.has(action.id)) continue;
      seen.add(action.id);
      if ((action.dispatched ?? -1) > (report.savedWords[action.actor]?.action.dispatched ?? -1)) {
        report.savedWords[action.actor] = { action, ms: report.now() };
      }
    }
  }
}

export function missingAuthors(report: HeavyUseReport, since: number): Person[] {
  return people.filter(who => (report.savedWords[who]?.action.dispatched ?? -1) < since);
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

export async function sampleResources(ms: number, stateLength: () => Promise<number | null>, pgStats?: () => Promise<NonNullable<Resource["postgres"]>>): Promise<Resource> {
  const processList = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8", timeout: 2000 });
  const [liveStateBase64Length, postgres] = await Promise.all([stateLength(), pgStats?.()]);
  return {
    ms, liveStateBase64Length, hostRssMiB: Math.round(process.memoryUsage.rss() / 2 ** 20),
    browserRssMiB: Math.round(browserRss(processList, process.pid)),
    ...(postgres && { postgres }),
  };
}
