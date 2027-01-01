// Transition cases T1 to T8, from the accepted #137 addendum. r14 draws none
// of them, so the wording is the review's own (browser/next/review-transitions.js), not read from r14. They use the
// sample's r3 to r7. A transition needs a whole, muted clip on each side, so r4 is muted here; nothing else differs.
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { bank, id, ORDER, rows, type Row } from "./harbor.js";

type Setting = { effect?: string; frames?: number; alignment?: string; angle?: number };
const quiet4 = () => { const row = rows[4]() as { payload: object }; return { ...row, payload: { ...row.payload, audioPolicy: "mute" } } as Row; };
const pair = (from: number | null, to: number, { effect = "Cross Dissolve", frames = 12, alignment = "center", angle }: Setting = {}, state = "active") =>
  ({ id: id(7000 + to), ...(from === null ? {} : { fromRowId: id(from) }), toRowId: id(to), effect, state,
    settings: { durationFrames: frames, alignment, ...(angle === undefined ? {} : { angle }) } });
/** The whole sample with these transitions. */
export const dissolved = (transitions: object[] = [], order = ORDER, change: Record<number, () => Row> = {}) =>
  ({ ...bank({ order, change: { 4: quiet4, ...change } }), ...(transitions.length ? { rowTransitions: transitions } : {}) }) as unknown as ScriptDocumentV2;
export { pair };
export const between = (from: number, to: number) => `${id(from)}|${id(to)}`;

const gone = ORDER.filter(n => n !== 4);
const moved = gone.flatMap(n => n === 6 ? [6, 4] : [n]);
type Case = { name: string; summary: string; states?: string[]; make: (state: string, direction: string) => object };
export const transitionCases: Record<string, Case> = {
  T1: { name: "Transition unchanged", summary: "The same Cross Dissolve on both sides",
    make: () => ({ older: dissolved([pair(3, 4)]), newer: dissolved([pair(3, 4)]), plain: true, rows: [id(3), id(4), id(5)] }) },
  T2: { name: "Transition added", summary: "Cross Dissolve added between two rows", make: () => ({ older: dissolved(), newer: dissolved([pair(3, 4)]) }) },
  T3: { name: "Transition removed", summary: "Cross Dissolve removed between two rows", make: () => ({ older: dissolved([pair(3, 4)]), newer: dissolved() }) },
  T4: { name: "Transition changed", summary: "Cross Dissolve is longer and starts at the cut", states: ["Duration and alignment", "Effect"],
    make: state => ({ ...(state === "Effect" ? { summary: "Cross Dissolve replaced by Edge Wipe" } : {}), older: dissolved([pair(3, 4)]),
      newer: dissolved([pair(3, 4, state === "Effect" ? { effect: "Edge Wipe", frames: 24, angle: 180 } : { frames: 24, alignment: "right" })]) }) },
  T5: { name: "Row beside a transition", summary: "Row removed beside a transition", states: ["Neighbor deleted", "Neighbor moved"],
    make: state => state === "Neighbor moved"
      ? { summary: "Row moved away from its transition", older: dissolved([pair(3, 4)]), newer: dissolved([pair(3, 4, {}, "needs_review")], moved), moved: [id(4)] }
      : { older: dissolved([pair(3, 4)]), newer: dissolved([], gone) } },
  T6: { name: "Transition doesn’t fit", summary: "Cross Dissolve added between two rows",
    make: () => ({ older: dissolved(), newer: dissolved([pair(3, 4, { frames: 24 })]), transitions: { wontFit: { [between(3, 4)]: { incoming: 8 } } } }) },
  T8: { name: "Unknown transition", summary: "A transition VERA can’t read",
    make: (_state, direction) => ({ older: dissolved(), newer: dissolved(direction === "inbound" ? [] : [pair(3, 4)]), transitions: { unreadable: [between(3, 4)] } }) },
};
export const T_KEYS = Object.keys(transitionCases);
export const transitionDirections = (key: string) => key === "T6" ? ["outbound"] : ["inbound", "outbound"];
export const transitionStates = (key: string) => transitionCases[key]?.states ?? [];
const PICTURE_ONLY = "Picture only · narration timing unchanged";

export function transitionReview(key: string, direction: string, state?: string) {
  const { name, summary, states, make } = transitionCases[key]!;
  const change = { id: key, name, summary, ...make(state ?? states?.[0] ?? "", direction) } as Record<string, unknown>;
  // T1 has nothing to decide, so it has no panel of its own: only the message above the rows.
  const panel = change.plain ? [{ type: "text", text: direction === "inbound" ? "The script and managed timeline already match." : "Timeline version 3 already matches the current script." },
    { type: "text", text: PICTURE_ONLY }] : undefined;
  return { direction, changes: [change], ...(panel ? { panel } : {}) };
}

export function combinedTransitions(direction: string) {
  return T_KEYS.filter(key => transitionDirections(key).includes(direction)).map(key => ({
    ...transitionReview(key, direction).changes[0], ...(key === "T1" ? { plainNote: PICTURE_ONLY } : {}),
  }));
}
