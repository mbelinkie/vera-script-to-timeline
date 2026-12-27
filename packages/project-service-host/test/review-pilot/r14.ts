// The approved r14's own wording for each example, read from the design file so none is retyped.
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const file = new URL("../../../../docs/prototypes/issue-137/Shared S03 Review Foundation - issue 137 r14.dc.html", import.meta.url);
export const r14Source = readFileSync(file, "utf8");

type Side = { cons?: string; consBy?: Record<string, string>; consAlways?: boolean; note?: string; options?: string[]; status?: string; action?: string; skipNote?: string;
  fixedBlocked?: string; blockedCons?: string; route?: string; lines?: string[]; after?: string[] };
type Effect = { lines?: string[]; blocked?: string; hideNote?: boolean };
type Case = { key?: string; title?: string; summary?: string; rel?: string; marker?: string; badge?: string; carried?: string; resolveLabel?: string; panel?: string[];
  detail?: { older: string[]; newer: string[]; both: string[] }; i123?: Side; s05?: Side; fx?: Record<string, { i123?: Effect; s05?: Effect }> };
type Scenario = { id: string; title: string; states: string[]; panel?: Record<string, string[]>; resolveLabel?: string; cases: Case[] };

const registry = (() => {
  const from = r14Source.indexOf("const LIBRARY = ["), to = r14Source.indexOf("// @reg-end");
  if (from < 0 || to < from) throw new Error("r14 has moved its list of examples");
  const context = createContext({ KIND_NAME: {}, SHORT_NAME: {}, TYPE_THEME: {} });
  return runInContext(r14Source.slice(from, to) + "\n;SCN;", context) as Scenario[];
})();

/** What r14 says for one example, direction and state, in the review screen's own terms. */
export function wording(key: string, direction: string, wanted?: string) {
  const scenario = registry.find(item => item.cases.some(one => (one.key ?? item.id) === key));
  const example = scenario?.cases.find(one => (one.key ?? scenario.id) === key);
  if (!scenario || !example) throw new Error("r14 has no example " + key);
  const state = wanted ?? scenario.states[0]!;
  if (!scenario.states.includes(state)) throw new Error(`${key} has no state "${state}". It has: ${scenario.states.join(", ")}`);
  const inbound = direction === "inbound", side = (inbound ? example.i123 : example.s05) ?? {};
  const effect = (inbound ? example.fx?.[state]?.i123 : example.fx?.[state]?.s05) ?? {};
  const name = example.title ?? scenario.title, label = example.resolveLabel ?? scenario.resolveLabel;
  const blocked = side.fixedBlocked ?? effect.blocked, detail = example.detail;
  const actions = (side.lines ?? []).filter(line => line.startsWith("@")).map(line => line.slice(1));
  return {
    name, summary: example.summary ?? name, state, version: Number(/v(\d+)/u.exec(label ?? "")?.[1] ?? 3),
    ...(label ? { resolveLabel: label } : {}),
    badges: [example.carried, inbound ? undefined : example.badge].filter(text => text !== undefined),
    lines: [example.rel, ...(detail ? [...detail.older.map((text, i) => `${text} → ${detail.newer[i]}`), ...detail.both] : []), example.marker,
      effect.hideNote ? undefined : side.note, ...(effect.lines ?? []), side.status].filter(text => text !== undefined),
    warnings: (side.lines ?? []).filter(line => line.startsWith("!")).map(line => line.slice(1)), actions,
    ...(blocked ? { blocked: { reason: blocked, after: side.blockedCons ?? (inbound ? "" : "Resolve stays unchanged — blocked. Difference stays outstanding."), route: side.route ?? "" } } : {}),
    ...(inbound ? { choices: side.options ?? ["Accept Resolve", "Keep current script", "Defer"], outcomes: side.consBy ?? (side.cons && !side.consAlways ? { "Accept Resolve": side.cons } : {}),
      ...(side.consAlways ? { always: side.cons } : {}) } : { plan: side.cons, skipped: side.skipNote, note: side.action }),
    panel: scenario.panel?.[state] ?? example.panel,
  };
}
/** What r14 says once a build or render left out a newer script version (O03). */
export const notIncluded = registry.find(item => item.id === "O03")!.cases[0]!.s05!.after!;
export const states = (key: string) => registry.find(item => item.cases.some(one => (one.key ?? item.id) === key))?.states ?? [];
