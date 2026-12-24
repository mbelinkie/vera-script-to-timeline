// Every r14 example after C05, C07 and C09, as two saved scripts. Which side is newer, and the
// wording, follow r14. `badges`, `moved`, `crossing` and `dormant` stand for facts a saved
// script cannot hold; the review backend will have to supply them (#1814, #1815).
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { bank, base, camera, clip, cutaway, fifteen, follow, graphic, id, M2, narration, ORDER, overlay, rows, section, TEXT, two, type Row } from "./harbor.js";

type Badge = { slotId?: string; musicId?: string; text: string; tone: "note" | "warning" | "carried" };
export type Example = { older?: ScriptDocumentV2; newer?: ScriptDocumentV2; base?: ScriptDocumentV2; script?: ScriptDocumentV2; resolve?: ScriptDocumentV2; combined?: ScriptDocumentV2;
  /** Swapped in for `newer` once the named button is pressed. */ update?: { action: string; newer: ScriptDocumentV2 };
  badges?: Badge[]; moved?: string[]; crossing?: string[]; dormant?: boolean; rows?: string[] };
type Make = (state: string) => Example;
const quiet = (n: number, name: string) => ({ ...clip(n, name), audioPolicy: "quiet" });
const text = (n: 6 | 7 | 8 | 9 | 13) => (rows[n]() as unknown as { text: string }).text;
const offline = (when: boolean, slotId: string): Badge[] => when ? [{ slotId, text: "Visual offline", tone: "warning" }] : [];
const fixed = (n: number, name: string, startFrame: number, durationFrames: number) => ({ ...clip(n, name), sourceUsage: { sourceInFrame: startFrame }, selectedSourceRange: { startFrame, durationFrames } });

const six = (from = "The band", back = "When we", payload: object = clip(62, "Dark band below the high-water mark"), framing = "wide") => () =>
  narration(6, text(6), at => [base(61, camera(framing)), ...cutaway(62, 61, at(from), at(back), payload)]);
const seven = (payload: object | null = clip(72, "channel-light-dusk_0809.mov")) => () =>
  narration(7, text(7), at => [base(71, camera("tight")), ...(payload ? cutaway(72, 71, at("A ferry"), at("Then the"), payload) : [])]);
const eight = (edits: [string, string][] = []) => () => narration(8, text(8),
  at => [base(81, clip(81, "Western pier · buoy leans into current")), follow(82, at("At the exact"), clip(82, "Water climbing the sensor housing")), follow(83, at("A third"), clip(83, "Wake heading toward the channel light"))],
  at => [overlay(84, graphic(84), at("lean into"), at("climbing the sensor housing.", "after"))], edits);
const thirteen = (from: string) => () => { const row = rows[13]();
  const at = narration(13, text(13), () => [], find => [overlay(132, graphic(132), find(from), find("50,000 views.", "after"))]);
  return { ...row, overlayEvents: at.overlayEvents }; };
const eighteen = (framing: string) => () => narration(18, TEXT[18], () => [base(181, camera(framing))]);
const three = (payload: object) => () => narration(3, TEXT[3], () => [base(31, payload)]);

/** r8 and r9 joined, as VERA joins rows: every word and visual keeps its saved identity. */
function merged(): Row {
  const a = eight()() as Record<string, unknown>, b = rows[9]() as Record<string, unknown>;
  type Token = { id: string; value: string; startOffset: number; endOffset: number };
  const shift = (a.text as string).length + 1;
  const tokens = [...a.tokens as Token[], ...(b.tokens as Token[]).map(token => ({ ...token, startOffset: token.startOffset + shift, endOffset: token.endOffset + shift }))];
  const words = `${a.text as string} ${b.text as string}`;
  const at = (phrase: string, last: boolean) => { const start = words.indexOf(phrase), end = start + phrase.length;
    const token = last ? tokens.findLast(item => item.endOffset <= end)! : tokens.find(item => item.startOffset >= start)!;
    return { blockId: a.id, tokenId: token.id, affinity: last ? "after" : "before", quotedWord: token.value, anchorVersion: 1 }; };
  const sequence = a.primaryVisualSequence as { slots: object[] };
  return { ...a, text: words, tokens, primaryVisualSequence: { ...sequence, slots: [...sequence.slots, follow(91, at("The camera holds", false), clip(91, "Narrow opening at the housing"))] },
    overlayEvents: [...a.overlayEvents as object[], overlay(85, graphic(85), at("Taken together", false), at("change in the data.", true))] };
}
const without = (...gone: number[]) => ORDER.filter(n => !gone.includes(n));
const after = (place: number, ...moved: number[]) => without(...moved).flatMap(n => n === place ? [n, ...moved] : [n]);

const c03b: Make = () => ({ older: bank({ change: { 13: thirteen("the video") } }), newer: bank({ change: { 13: thirteen("50,000") } }) });
const bridge = () => id(85);
export const examples: Record<string, Make> = {
  C01: () => ({ older: bank(), newer: bank({ change: { 18: eighteen("tight") } }) }),
  C02: state => ({ older: bank(), newer: bank({ change: { 8: eight([[" beneath the surface", ""]]) } }), badges: offline(state === "Visual offline", id(82)) }),
  C03a: () => ({ older: bank(), newer: bank({ change: { 6: six("The band", "sits just") } }) }),
  C03b: c03b,
  C04: () => ({ older: bank({ order: without(4) }), newer: bank() }),
  C06: () => ({ older: bank(), newer: bank({ order: after(16, 11, 12, 13) }), moved: [id(11), id(12), id(13)] }),
  C08: () => ({ older: bank({ change: { 3: three(clip(31, "harbour-mouth-wide_0812.mov")) } }), newer: bank({ change: { 3: three(quiet(32, "gull-liftoff_0731.mov")) } }) }),
  C10: () => ({ older: bank({ change: { 2: () => two(false) } }), newer: bank() }),
  C11: () => ({ older: bank({ change: { 7: seven() } }), newer: bank({ change: { 7: seven(null) } }) }),
  C12: state => ({ older: bank(), newer: bank({ order: without(9), change: { 8: merged } }), badges: offline(state !== "Default", bridge()) }),
  C13: () => ({ older: bank({ change: { 6: six(undefined, undefined, clip(62, "sensor-housing-cu_0812.mov")), 7: seven() } }),
    newer: bank({ change: { 6: six(undefined, undefined, clip(64, "channel-light-dusk_0809.mov")), 7: seven(clip(74, "sensor-housing-cu_0812.mov")) } }) }),
  C14: () => ({ older: bank({ change: { 21: () => narration(21, TEXT[21], at => [base(212, quiet(212, "maintenance-report_0921.mov")), follow(213, at("It confirmed"), quiet(213, "debris-at-opening_0922.mov"))]) } }),
    newer: bank({ change: { 21: () => narration(21, TEXT[21], () => [base(214, camera("wide"))]) } }) }),
  C15a: () => ({ older: bank({ m1: null }), newer: bank() }),
  C15b: () => ({ older: bank(), newer: bank({ m1: null }) }),
  C15c: () => ({ older: bank(), newer: bank({ m1: { from: [13, "The agency posted"], to: [15, "The tide did not."] } }) }),
  C16: state => ({ older: bank(), newer: bank({ m2: { ...M2, frames: [96, 480] } }), badges: state === "Audio offline" ? [{ musicId: id(2101), text: "Audio offline", tone: "warning" }] : [] }),
  C17a: () => { const words: [string, string][] = [["a phrase that is", "words that are"]]; return { base: bank(), script: bank({ change: { 15: () => fifteen({ edits: words }) } }),
    resolve: bank({ change: { 15: () => fifteen({ to: "all at once." }) } }), combined: bank({ change: { 15: () => fifteen({ to: "all at once.", edits: words }) } }) }; },
  C17b: () => ({ base: bank(), script: bank({ change: { 15: () => fifteen({ edits: [["slow, then sudden", "gradual, then abrupt"]] }) } }), resolve: bank({ change: { 15: () => fifteen({ from: "“slow, then" }) } }) }),
  C18: () => { const kept = () => fixed(62, "Dark band below the high-water mark", 77, 154); // 3.2 s to 9.6 s at 24 fps
    return { older: bank({ change: { 6: six("Watch the", "and the buildup", kept()) } }), newer: bank({ change: { 6: six("The band", "When we", kept()) } }) }; },
  I01: () => ({ older: bank(), crossing: [id(92), id(103)], newer: bank({ change: {
    9: () => narration(9, text(9), at => [base(91, clip(91, "Narrow opening at the housing")), follow(92, at("The shot"), quiet(92, "gauge-screen-flatline_0814.mov"))]),
    10: () => { const row = rows[10]() as { text: string; primaryVisualSequence: { slots: { payload: object }[] } };
      return narration(10, row.text, at => [base(103, quiet(103, "gauge-screen-flatline_0814.mov")), follow(101, at("For most"), row.primaryVisualSequence.slots[0]!.payload)]); } } }) }),
  I02: () => ({ older: bank(), dormant: true, newer: bank({ change: { 8: () => narration(8, text(8), () => [base(86, quiet(86, "wake-overview_0918.mov"))]) } }) }),
  I03: () => ({ older: bank(), newer: bank({ change: { 17: () => narration(17, TEXT[17], at => [base(173, quiet(173, "housing-waterline_0911.mov")), follow(172, at("For now"), camera("wide"))]) } }) }),
  I07: () => ({ older: bank(), newer: bank(), rows: [id(11)] }),
  I08: () => ({ ...c03b(""), badges: [{ slotId: id(132), text: "Deferred last review", tone: "carried" }] }),
  O01a: () => ({ newer: bank() }),
  O01b: () => ({ older: bank(), newer: bank() }),
  O03: () => ({ older: bank(), newer: bank({ change: { 15: () => fifteen({ edits: [["a phrase that is", "words that are"]] }) } }),
    update: { action: "Update row", newer: bank({ change: { 15: () => fifteen({ edits: [["a phrase that is", "plain words that are"]] }) } }) } }),
  O05: () => ({ older: bank({ order: without(21) }), newer: bank({ order: after(18, 21) }) }),
  O07a: () => ({ older: bank(), newer: bank({ order: without(3002) }) }),
  O07b: () => ({ older: bank({ change: { 3003: () => section(3003, "Conclusion") } }), newer: bank() }),
  O07c: () => ({ older: bank({ order: after(17, 3003) }), newer: bank() }),
  O08: () => ({}),
  O10: () => ({ older: bank(), newer: bank(), rows: [id(3), id(4), id(5)] }),
};
