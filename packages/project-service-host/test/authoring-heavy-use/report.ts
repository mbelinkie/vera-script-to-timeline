import { percentiles } from "../../../../scripts/long-script-network.mjs";
import { differences, type Intent, type Person, type Row } from "./model.js";
import type { OpeningFailure } from "./opening.js";

export type Mode = "postgres" | "memory";
export type Action = { id: number; kind: string; actor: Person; row?: string; ms: number; dispatched?: number; intents?: Intent[]; target?: string };
export type Timing = { kind: string; ms: number; elapsed: number; outcome: "observed" | "timeout"; action: Action };
export type Finding = { kind: "words" | "structure" | "error"; ms: number; action?: Action; surface: string; detail: string; row?: string };
export type Resource = { ms: number; hostRssMiB: number; browserRssMiB: number; liveStateBase64Length: number | null; postgres?: {
  connections: number; active: number; idle: number; idleInTransaction: number; locks: number; waitingLocks: number; deadlocks: number;
} };

const tenMinutes = 10 * 60_000;
const budgets: Readonly<Record<string, number>> = { typing: 1000, moving: 2000, undo: 1000, open: 2000, save: 2000 };
export type SortingRequest = { actor: Person; action?: Action; ms: number; operation: string; pendingMoves: number;
  bytes: number; durationMs?: number; status?: number };
export const requiredScenarios = ["different rows", "same row", "Sorting", "delete and Undo", "clip placement",
  "comments", "Stash and restore", "reload", "offline and reconnect"] as const;

export class HeavyUseReport {
  readonly started = performance.now();
  readonly startedAt = new Date().toISOString();
  readonly actions: Action[] = [];
  readonly findings: Finding[] = [];
  readonly expectedOfflineErrors: { actor: Person; where: string; ms: number; detail: string; action?: Action }[] = [];
  readonly timings: Timing[] = [];
  readonly resources: Resource[] = [];
  readonly openingFailures: OpeningFailure[] = [];
  readonly socketFrames: { actor: Person; direction: "sent" | "received"; ms: number; bytes: number; message: string; actionId?: number }[] = [];
  readonly longTasks: { actor: Person; ms: number; durationMs: number }[] = [];
  readonly sorting: SortingRequest[] = [];
  readonly scenarios: string[] = [];
  readonly savedWords: Partial<Record<Person, { action: Action; ms: number }>> = {};
  convergence?: Record<string, boolean | null>;
  private outstanding = new Map<string, string>();

  constructor(readonly seed: number, readonly minutes: number, readonly mode: Mode) {}

  now() { return Math.round(performance.now() - this.started); }

  fromBrowserTime(epoch: number) { return Math.round(epoch - performance.timeOrigin - this.started); }

  action(kind: string, actor: Person, row?: string): Action {
    const action = { id: this.actions.length + 1, kind, actor, ...(row !== undefined && { row }), ms: this.now() };
    this.actions.push(action);
    return action;
  }

  error(surface: string, error: unknown, action?: Action) {
    this.findings.push({ kind: "error", ms: this.now(), surface, detail: error instanceof Error ? error.message : String(error),
      ...(action && { action }) });
  }

  structure(surface: string, detail: string, action?: Action) {
    this.findings.push({ kind: "structure", surface, detail, ms: this.now(), ...(action && { action }) });
  }

  timing(kind: string, action: Action, began: number, observed: boolean, at = this.now()) {
    this.timings.push({ kind, action, elapsed: began, ms: Math.max(0, at - began), outcome: observed ? "observed" : "timeout" });
  }

  audit(surface: string, expected: readonly Row[], actual: readonly Row[], actions: readonly Action[], order = true, typed?: ReadonlyMap<string, Action>) {
    const diff = differences(expected, actual, order);
    const byRow = new Map(actions.map(action => [action.row, action]));
    const findings = new Map<string, Finding>();
    const add = (key: string, kind: Finding["kind"], row: string, detail: string, origin?: Action) => {
      const latest = byRow.get(row);
      const action = (latest?.kind === "typing" ? origin ?? latest : latest ?? origin) ?? actions[0];
      findings.set(surface + "/" + key, { kind, surface, row, detail, ms: this.now(), ...(action && { action }) });
    };
    for (const item of diff.mismatches) {
      const sources = [...new Set([...item.missing, ...item.extra].flatMap(word => {
        const action = typed?.get(word);
        return action ? [action] : [];
      }))];
      const provenance = sources.map(action => ` #${action.id} ${action.kind}/${action.actor} at ${action.dispatched ?? action.ms} ms`).join(",");
      add(item.row, item.missing.length || item.extra.length ? "words" : "structure", item.row,
        `Missing: ${JSON.stringify(item.missing)}. Extra: ${JSON.stringify(item.extra)}. Expected ${JSON.stringify(item.expected)}. Observed ${JSON.stringify(item.actual)}.${provenance && " Typed by:" + provenance + "."}`, sources[0]);
    }
    for (const row of diff.extraRows) add(row.id + "/extra", "structure", row.id, `Unexpected or duplicate row: ${row.text}`);
    if (diff.order) add("order", "structure", diff.order.expected,
      `At position ${diff.order.index + 1}, expected ${diff.order.expected}, observed ${String(diff.order.actual)}.`);
    for (const key of this.outstanding.keys()) {
      if (key.startsWith(surface + "/") && !findings.has(key)) this.outstanding.delete(key);
    }
    for (const [key, finding] of findings) {
      if (this.outstanding.get(key) === finding.detail) continue;
      this.outstanding.set(key, finding.detail);
      this.findings.push(finding);
    }
    return findings.size === 0;
  }

  slow() { return this.timings.filter(sample => sample.ms > (budgets[sample.kind.split(" / ")[0]!] ?? Infinity)); }

  summary(load: { first: number; last: number }) {
    const lines = ["## Authoring heavy use", "",
      `Seed **${this.seed}** · ${this.mode} · ${this.minutes} min requested · ${Math.round((load.last - load.first) / 1000)} s under load`,
      "", "| Action | Observed | Timed out | All p50 / p95 / max ms | First 10 min | Last 10 min | Slow |",
      "| --- | ---: | ---: | --- | --- | --- | ---: |"];
    const stats = (samples: Timing[]) => {
      const values = samples.filter(sample => sample.outcome === "observed").map(sample => sample.ms);
      if (!values.length) return "—";
      const { p50, p95, max } = percentiles(values);
      return `${p50} / ${p95} / ${max}`;
    };
    const slow = this.slow();
    for (const kind of new Set(this.timings.map(sample => sample.kind))) {
      const all = this.timings.filter(sample => sample.kind === kind);
      const failed = all.filter(sample => sample.outcome === "timeout").length;
      const first = all.filter(sample => sample.elapsed >= load.first && sample.elapsed < Math.min(load.first + tenMinutes, load.last));
      const last = all.filter(sample => sample.elapsed >= Math.max(load.first, load.last - tenMinutes) && sample.elapsed <= load.last);
      lines.push(`| ${kind} | ${all.length - failed} | ${failed} | ${stats(all)} | ${stats(first)} | ${stats(last)} | ${slow.filter(sample => sample.kind === kind).length} |`);
    }
    const peak = (values: number[]) => values.length ? String(Math.max(...values)) : "—";
    const database = this.resources.flatMap(sample => sample.postgres ? [sample.postgres] : []);
    lines.push("", "| Resource | Peak |", "| --- | ---: |",
      `| Host and test worker RSS (MiB) | ${peak(this.resources.map(sample => sample.hostRssMiB))} |`,
      `| Chromium process RSS total (MiB) | ${peak(this.resources.map(sample => sample.browserRssMiB))} |`,
      ...(["connections", "active", "idle", "idleInTransaction", "locks", "waitingLocks", "deadlocks"] as const)
        .map(key => `| PostgreSQL ${key} | ${peak(database.map(sample => sample[key]))} |`));
    lines.push(`| Stored live state (base64 characters) | ${peak(this.resources.flatMap(sample =>
      sample.liveStateBase64Length === null ? [] : [sample.liveStateBase64Length]))} |`,
      "", "| Browser | Frames sent / bytes | Frames received / bytes | Long tasks / max ms |", "| --- | --- | --- | --- |");
    for (const actor of ["owner", "editor"] as const) {
      const traffic = (direction: "sent" | "received") => {
        const frames = this.socketFrames.filter(frame => frame.actor === actor && frame.direction === direction);
        return `${frames.length} / ${frames.reduce((total, frame) => total + frame.bytes, 0)}`;
      };
      const tasks = this.longTasks.filter(task => task.actor === actor);
      lines.push(`| ${actor} | ${traffic("sent")} | ${traffic("received")} | ${tasks.length} / ${peak(tasks.map(task => task.durationMs))} |`);
    }
    lines.push("", `Sorting requests **${this.sorting.length}** · maximum pending moves **${peak(this.sorting.map(item => item.pendingMoves))}**`,
      "", "**Scenarios reached** · " + this.scenarios.join(" · "),
      "**Scenarios missing** · " + (requiredScenarios.filter(name => !this.scenarios.includes(name)).join(" · ") || "none"),
      "**Actors with database-confirmed words** · " + (Object.keys(this.savedWords).join(" · ") || "none"));
    const workload = new Map<string, number>();
    for (const action of this.actions) workload.set(action.kind, (workload.get(action.kind) ?? 0) + 1);
    const dispatched = new Map<string, number>();
    for (const action of this.actions) {
      if (action.dispatched !== undefined) dispatched.set(action.kind, (dispatched.get(action.kind) ?? 0) + 1);
    }
    lines.push("", "| Action | Attempted | Dispatched |", "| --- | ---: | ---: |",
      ...[...workload].map(([kind, count]) => `| ${kind} | ${count} | ${dispatched.get(kind) ?? 0} |`));
    if (this.convergence) {
      lines.push("", "| Final script comparison | Match |", "| --- | --- |",
        ...Object.entries(this.convergence).map(([name, match]) =>
          `| ${name.replace(/[A-Z]/gu, letter => " " + letter.toLowerCase())} | ${match === null ? "unobserved" : match ? "yes" : "no"} |`));
    }
    const count = (kind: Finding["kind"]) => this.findings.filter(item => item.kind === kind).length;
    lines.push("", `**${count("words")} text discrepancies · ${count("structure")} structural discrepancies · ${count("error")} errors · ${slow.length} slow actions**`,
      "", "| Result | Elapsed ms | Action / actor | Row | Detail |", "| --- | ---: | --- | --- | --- |");
    const cell = (value: string) => value.slice(0, 500).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;").replaceAll("|", "&#124;").replace(/[\r\n]/gu, " ");
    for (const kind of ["words", "structure", "error"] as const) {
      for (const item of this.findings.filter(finding => finding.kind === kind).slice(0, 10)) {
        const action = item.action ? `#${item.action.id} ${item.action.kind} / ${item.action.actor}` : "—";
        lines.push(`| ${kind} | ${item.ms} | ${action} | ${item.row ?? item.action?.row ?? "—"} | ${cell(item.surface + ": " + item.detail)} |`);
      }
    }
    for (const item of slow.slice(0, 10)) lines.push(`| slow | ${item.elapsed} | #${item.action.id} ${item.kind} / ${item.action.actor} | ${item.action.row ?? "—"} | ${item.ms} ms (${item.outcome}) |`);
    lines.push("", "The JSON artifact contains all timings, errors (including planned disconnections), discrepancies, input intents and resource samples.",
      "Edit timings start at input dispatch. Render times come from each browser. Durable acknowledgements come from numbered live socket updates or a matching saved Extras receipt. Offline typing includes time spent disconnected.",
      "Frame bytes are WebSocket payload bytes. PostgreSQL sessions and locks are sampled for the server pool. Client-side pool queue depth is unavailable.", "");
    if (this.openingFailures.length) lines.push(
      `**${this.openingFailures.length} failed openings.** See \`openingFailures\` in \`results.json\` for each attempt and both pages' diagnostics and screenshot paths.`, "");
    return lines.join("\n");
  }
}
