// The Harbor Lights sample rows r4 to r14, as saved script rows. Words, titles and order
// are r14's row bank. Each example takes the rows it needs and changes only what it names.
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { spliceNarrationTextV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export type Row = Record<string, unknown>;
type Anchor = (words: string, affinity?: "before" | "after") => object;

const visual = (n: number, pictureKind: string, displayName: string | undefined, source: object) => ({ kind: "visual",
  payloadId: id(n * 10), ...(displayName ? { displayName } : {}), pictureKind, source, sourceUsage: null as object | null,
  audioPolicy: "mute", framingPolicy: "contain" });
export const clip = (n: number, displayName: string) => ({ ...visual(n, "clip", displayName,
  { kind: "media_reference", mediaReferenceId: id(n * 10 + 1) }), sourceUsage: { sourceInFrame: 0 } });
// A graphic made elsewhere, and a captured page picture, are saved only as ids, so r14's titles have nowhere to go.
export const graphic = (n: number) => visual(n, "graphic", undefined,
  { kind: "graphic_revision", graphicId: id(n * 10 + 1), revisionId: id(n * 10 + 2) });
// A page saved by its address is named by it. r14 gives no address, so these two are made up for the sample.
const capture = (n: number, url: string) => visual(n, "capture", undefined, { kind: "url", url });
const request = (n: number, description: string) => visual(n, "unresolved_visual", undefined, { kind: "unresolved_visual", description });
const undecided = (n: number) => ({ kind: "undefined", payloadId: id(n * 10), description: "Visual Undefined" });
const hold = (n: number, text: string): Row => ({ type: "visual_only", id: id(n), orderKey: "a", version: 1,
  payload: { kind: "visual", payloadId: id(90000 + n), pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text }, audioPolicy: "mute", framingPolicy: "contain" },
  visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 3000 } });
const placeholder = (n: number, text: string) => visual(n, "intentional_placeholder", undefined, { kind: "intentional_placeholder", text });
export const camera = (framing: string) => ({ kind: "on_camera", presenterChoiceId: null, framing });

export const slot = (n: number, relation: object, boundaryBefore: object, payload: object) =>
  ({ id: id(n), kind: "content", relation, boundaryBefore, payload, playoutPolicy: "match_structural_interval", version: 1 });
export const base = (n: number, payload: object) => slot(n, { kind: "base" }, { kind: "row_start" }, payload);
export const follow = (n: number, anchor: object, payload: object) => slot(n, { kind: "sequential" }, { kind: "spoken_word", anchor }, payload);
export const cutaway = (n: number, parent: number, from: object, back: object, payload: object) => [
  slot(n, { kind: "cutaway", parentSlotId: id(parent) }, { kind: "spoken_word", anchor: from }, payload),
  { id: id(n + 5), kind: "return", parentSlotId: id(parent), inpoint: back, version: 1 }];
export const overlay = (n: number, payload: object, start: object, end: object, content: object = {}) => ({ id: id(n), payload, version: 1, ...content,
  timing: { kind: "timed", start: { kind: "word", anchor: start }, end: { kind: "audible_word_end", anchor: end } } });

/** `edits` are typed after the row was first written, so every untouched word keeps its saved identity. */
export function narration(n: number, text: string, visuals: (at: Anchor) => object[], overlays: (at: Anchor) => object[] = () => [],
  edits: [from: string, to: string][] = []): Row {
  const empty = { type: "narration", id: id(n), orderKey: "a", text: "", tokens: [], overlayEvents: [],
    timingPolicy: "narration_spine", state: "active", notes: [], version: 1 } as unknown as NarrationBlockV2;
  const type = (target: NarrationBlockV2, edit: number, from: number, to: number, words: string) => {
    const result = spliceNarrationTextV2(target, { editId: id(n * 100 + edit), startOffset: from, endOffset: to, insertedText: words },
      { documentId: id(1), revision: 0, reservedIds: new Set() });
    if (!result.ok) throw new Error(result.message);
    return result.row;
  };
  let row = type(empty, 0, 0, 0, text);
  edits.forEach(([from, to], index) => {
    const start = text.indexOf(from);
    if (start < 0) throw new Error("No words to change: " + from);
    row = type(row, index + 1, start, start + from.length, to);
    text = row.text;
  });
  // Words inside [square brackets] are stage directions, saved as not spoken.
  for (const { index, 0: run } of text.matchAll(/\[[^\]]*\]/gu)) {
    for (const token of row.tokens) if (token.startOffset >= index && token.endOffset <= index + run.length) token.spoken = false;
  }
  // The first of these words, or with "after" the last one.
  const at: Anchor = (words, affinity = "before") => {
    const from = text.indexOf(words), to = from + words.length;
    const token = from < 0 ? undefined : affinity === "before" ? row.tokens.find(item => item.startOffset === from)
      : row.tokens.findLast(item => item.startOffset >= from && item.endOffset <= to);
    if (!token) throw new Error("No word at: " + words);
    return { blockId: row.id, tokenId: token.id, affinity, quotedWord: token.value, anchorVersion: 1 };
  };
  return Object.assign(row as unknown as Row, { primaryVisualSequence: { id: id(n < 4 ? 9000 + n * 10 : n * 10), version: 1, slots: visuals(at) }, overlayEvents: overlays(at) });
}

export const section = (n: number, title: string): Row => ({ type: "section", id: id(n), orderKey: "a", title, version: 1 });

const BUOY = "…and there is the marker buoy again, dead flat, the way it reads on a settled afternoon. The wake reaches the piling a few seconds later, and then the signal begins to move.";
function buoy(): Row {
  const payload: Row = clip(41, "Marker buoy · settled afternoon");
  delete payload.sourceUsage; // A visuals-only row is timed by its media.
  const pin = { clipId: id(412), clipVersion: 1 };
  return { type: "visual_only", id: id(4), orderKey: "a", version: 1, payload: { ...payload, audioPolicy: "full" },
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 12, durationFrames: 276 } },
    researchClip: { ...pin, researchProjectId: id(2004), catalogVideoId: id(413),
      video: { youtubeVideoId: "harborlight", canonicalUrl: "https://www.youtube.com/watch?v=harborlight", title: "Marker buoy · settled afternoon" },
      loggedSelection: { trackId: id(414), transcriptVersion: 1, firstSegmentId: id(415), lastSegmentId: id(416), transcriptStartMs: 0,
        transcriptEndMs: 14000, exportStartMs: 0, exportEndMs: 14000, text: BUOY, timingPrecision: "cue" }, englishText: BUOY },
    frameBinding: { ...pin, mediaReferenceId: id(411), loggedStartFrame: 0, loggedEndFrame: 420 } };
}

export const HOUSING = "Down at the piling, the sensor housing sits directly on the waterline. At high tide it disappears beneath the surface, but as the channel drains it is exposed again. Salt and algae build up around the opening, which changes how quickly the probe responds. [more quietly] A ferry wake can push water past the housing for only a few seconds. Once the wake passes, the reading settles back into the pattern we expect.";
export const housing = () => clip(51, "Sensor housing at the waterline"), ferry = () => clip(52, "Ferry wake crossing the piling");
/** r5, with its cut from the housing to the ferry at the given words. */
export const five = (cut = "A ferry wake") => narration(5, HOUSING, at => [base(51, housing()), follow(52, at(cut), ferry())]);

export const rows = {
  4: buoy,
  6: () => narration(6, "From here, you can see how close the housing sits to the normal high-water mark. [gestures toward the piling behind her] Watch the dark band on the post behind me. The band is the line left by repeated tides, and the buildup around the sensor opening sits just below it. When we return to the wider view, compare that position with the keeper's written notes. Together, those details explain why the apparent spike is not a sudden change in the harbor.",
    at => [base(61, camera("wide")), ...cutaway(62, 61, at("The band"), at("When we"), clip(62, "Dark band below the high-water mark"))]),
  7: () => narration(7, "Across the channel, the keeper checks the same instrument against a second gauge. The comparison matters because a single bad reading can look convincing on its own. A ferry wake reaches the piling before the wider tide changes, and the sensor reacts first. For a moment, the two lines separate. Then the harbor calms, and both readings begin to agree again.",
    at => [base(71, camera("tight")), ...cutaway(72, 71, at("A ferry"), at("Then the"), clip(72, "Channel light · wake reaches the piling"))]),
  8: () => narration(8, "From the western pier, the first camera watches the marker buoy lean into the current. At the exact moment the wake reaches the piling, a second angle shows water climbing the sensor housing. That view holds until the top of the probe disappears beneath the surface. A third camera then follows the wake toward the channel light. Taken together, the three angles show the same event moving through the harbor.",
    at => [base(81, clip(81, "Western pier · buoy leans into current")), follow(82, at("At the exact"), clip(82, "Water climbing the sensor housing")),
      follow(83, at("A third"), clip(83, "Wake heading toward the channel light"))],
    at => [overlay(84, graphic(84), at("lean into"), at("climbing the sensor housing.", "after"))]),
  9: () => narration(9, "The camera holds on the narrow opening where water enters the sensor housing. At first, the flow looks steady enough to explain the normal readings. Small pieces of algae begin to bend across the opening as the level falls. The shot ends before we can see whether the passage clears completely. That missing moment is exactly what we need to compare with the sudden change in the data.",
    () => [base(91, clip(91, "Narrow opening at the housing"))]),
  10: () => narration(10, "The first line shows the water level predicted from the tide table. The second line shows what the sensor reported at the piling. For most of the morning, the two traces rise and fall together. The important moment comes when the sensor produces a sudden spike even though the expected water level continues to change gradually. That difference is the clue that sends us back to the footage.",
    () => [base(101, placeholder(101, "FUTURE LINE CHART — Title: Expected Tide vs. Sensor Reading. Show both data series. Not designed in S01–S03."))]),
  11: () => narration(11, "The harbor authority publishes a public status page for every monitoring station in the channel. On the morning of this reading, that page showed the sensor as active and reported no communications failure. It also listed the most recent maintenance visit and the time of the last successful upload. Those details do not explain the strange value by themselves, but they rule out several simpler failures. The page gives us a timestamped record to compare with the keeper's notes.",
    at => [base(111, capture(111, "https://www.harbor-authority.example/sensor-status")), follow(112, at("It also"), camera("wide"))]),
  12: () => narration(12, "An archival photograph shows the same piling before the current sensor was installed. The dark waterline is already visible on the timber, along with years of salt and algae. Near the center of the frame, the mounting bracket sits just above the ordinary low-tide level. A slow move from the full pier toward that bracket would help the audience understand exactly where the instrument sits. The photograph turns an abstract reading into a physical location.",
    () => [base(121, visual(121, "image", "Archival photo · piling before installation", { kind: "media_reference", mediaReferenceId: id(1211) }))]),
  13: () => narration(13, "The agency posted a behind-the-scenes video about maintaining the harbor sensor. In its first two months, the video attracted more than 50,000 views. Most viewers encountered the explanation on the original video page rather than through the agency's technical report. Showing the surrounding page lets the audience see both the maintenance footage and the scale of that public response. That context is why the view count belongs in the visual story.",
    () => [base(131, capture(131, "https://harbor-agency.example/video/maintenance"))],
    at => [overlay(132, graphic(132), at("the video attracted"), at("50,000 views.", "after"))]),
  14: () => narration(14, "An archival photograph shows the original sensor bracket before the current housing was installed. A supplied screenshot of the maintenance bulletin records the date the replacement was completed. Next, a screen recording of the monitoring dashboard shows the reading arriving in real time. Together, these sources connect the physical repair to the digital record. None of them changes the conclusion, but each explains a different part of the chain.",
    at => [base(141, placeholder(141, "FUTURE STILL IMAGE — archival photo provenance")),
      follow(142, at("A supplied"), placeholder(142, "FUTURE STILL IMAGE — supplied screenshot provenance")),
      follow(143, at("Next"), placeholder(143, "FUTURE LOGGED CLIP — screen-recording provenance"))]),
};
export const EVIDENCE = () => section(3001, "Following the Evidence");

export const TEXT = {
  3: "The tide has just turned, and the water at the harbor mouth is already running the other way. You can watch it slide past the pilings if you stand at the end of the pier. Nothing about the harbor looks dramatic at this point in the cycle. That is exactly why the change in the sensor reading surprises people. The water is behaving normally, and the instrument is recording that change faithfully.",
  17: "We still need a closer view of the maintenance crew cleaning the sensor housing. That footage would show whether the opening was blocked before the reading changed. For now, the edit can continue with a clearly labeled request in its place. Anyone working in Research can eventually attach candidate clips to the request. When one is selected later, it should replace the stand-in without changing the surrounding narration.",
  18: "The keeper records every reading by hand before it enters the archive. Those notes tell us when the instrument was cleaned, moved, or exposed by the tide. [holds up the field notebook, page toward camera] This entry was written the morning the signal changed. The number alone looks alarming, but the note beside it explains exactly what happened. Once we compare the two, the pattern becomes ordinary again.",
  21: "The final maintenance report arrived two weeks after the sensor was cleaned. It confirmed that debris had collected around the opening during the falling tide. The next inspection found the housing clear and the readings back inside their expected range. That result supports the explanation we have followed through the harbor. One final piece of visual evidence still has to be chosen for this passage.",
};

/** r2. Its Graphic is VERA's own lower third, so its two typed lines are saved with it. */
export const two = (named = true) => narration(2, "Today we're at the mouth of Harbor Lights, where one small sensor has been producing a very strange-looking signal. I'm Wren Alvarez, and over the next few minutes we're going to compare that signal with what the water was actually doing. The surprising part is that the harbor itself was behaving normally. [turns toward the water behind her] The apparent anomaly came from the way the instrument met the changing tide. Once we line up the footage, the keeper's notes, and the readings, the pattern becomes much easier to understand.",
  () => [base(9021, camera("wide"))],
  at => named ? [overlay(9022, graphic(9022), at("I'm Wren"), at("actually doing.", "after"), { lowerThird: { templateRevision: "sha256:" + "c".repeat(64),
    values: { country: "otis", topLineOverride: "Wren Alvarez", bottomLineOverride: "Harbor Reporter", badgeOverrideAssetId: null } } })] : []);
/** r15, with the end or start of its first Graphic, and any words changed since. */
export const fifteen = ({ from = "The keeper", to = "the recorded signal.", edits = [] as [string, string][] } = {}) => narration(15, "The keeper described the change in a phrase that is easier to remember than the graph. She called it “slow, then sudden,” because the water moved steadily while the reported value jumped all at once. Her description captures the difference between the physical event and the recorded signal. The signal changed. The tide did not.",
  at => [base(153, camera("wide")), follow(152, at("The signal changed"), graphic(152))],
  at => [overlay(151, graphic(151), at(from), at(to, "after"))], edits);

const bankRows: Record<number, () => Row> = { ...rows, 5: () => five(),
  1: () => hold(1, "FUTURE OPENING GRAPHIC — “Why the Signal Changes” over a wide Harbor Lights image, with space for the series mark and episode title. Not designed in S01–S03."),
  2: () => two(),
  3: () => narration(3, TEXT[3], () => [base(31, clip(31, "Harbor mouth · tide running out"))]),
  15: () => fifteen(),
  16: () => narration(16, "Three stations recorded the tide during the same hour. The east station stayed close to its predicted range, and the north station showed only a small delay. The west station is the only one that produced the sharp temporary jump. That comparison makes a harbor-wide event much less likely. It points instead to a condition at one instrument.",
    () => [base(161, graphic(161))]),
  17: () => narration(17, TEXT[17], at => [base(171, request(171, "Technician cleaning algae from the sensor housing.")), follow(172, at("For now"), camera("wide"))]),
  18: () => narration(18, TEXT[18], () => [base(181, camera("wide"))]),
  19: () => narration(19, "The strange signal did not come from a sudden change in the harbor. It came from a familiar sensor meeting an ordinary tide in an unusual way. The footage, the public record, and the keeper's notes all point to the same explanation. [future Project Audio theme begins softly under narration] The lesson is simple: before treating a number as a discovery, look closely at how it was measured. That is where this story ends.",
    () => [base(191, camera("tight"))]),
  20: () => hold(20, "FUTURE ENDING GRAPHIC — Cut here when the future Project Audio theme reaches its named marker “END TITLE HIT”. Hold the Harbor Lights end card through the remaining theme tail."),
  21: () => narration(21, TEXT[21], () => [base(211, undecided(211))]),
  22: () => ({ type: "narration", id: id(22), orderKey: "a", text: "", tokens: [], overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
    primaryVisualSequence: { id: id(220), version: 1, slots: [base(221, undecided(221))] } }),
  3000: () => section(3000, "Opening the Harbor"), 3001: EVIDENCE, 3002: () => section(3002, "Why the Signal Changes"), 3003: () => section(3003, "Closing the Loop"),
};
export const ORDER = [3000, 1, 2, 3002, 3, 4, 5, 6, 7, 8, 9, 3001, 10, 11, 12, 13, 14, 15, 16, 17, 18, 3003, 19, 20, 21, 22];

type Bed = { from: [number, string]; to: [number, string] | [number]; frames?: [number, number] };
export const M1: Bed = { from: [8, "From the western"], to: [10, "to the footage."] };
export const M2: Bed = { from: [19, "The lesson"], to: [20], frames: [96, 408] };
/** A music bed. One with `frames` plays that much of its file and ends by duration, not on a word. */
function bed(blocks: Row[], n: number, title: string, { from, to, frames }: Bed) {
  const word = (rowNumber: number, words: string, last: boolean) => {
    const row = blocks.find(item => item.id === id(rowNumber)) as unknown as NarrationBlockV2;
    const start = row.text.indexOf(words), end = start + words.length;
    const token = last ? row.tokens.findLast(item => item.endOffset <= end)! : row.tokens.find(item => item.startOffset >= start)!;
    return { kind: "word", anchor: { blockId: row.id, tokenId: token.id, affinity: last ? "after" : "before", quotedWord: token.value, anchorVersion: 1 } };
  };
  const hash = "sha256:" + "b".repeat(64);
  return { id: id(n), startRowId: id(from[0]), endRowId: id(to[0]), role: "music", settings: frames ? { fadeOutMs: 3000 } : {},
    source: { mediaReferenceId: id(n + 1), artifactId: id(n + 2), artifactVersion: 1, contentHash: hash,
      researchSelection: { researchProjectId: id(2004), sourceId: id(n + 4), sourceVersion: 1, itemId: id(n + 5), itemVersion: 1,
        title, startMs: 0, endMs: 160000, playbackHash: hash } },
    timing: { sourceInFrame: frames ? frames[0] : 0, ...(frames ? { sourceOutFrame: frames[1] } : {}), timelineIn: word(from[0], from[1], false),
      ...(to.length > 1 ? { timelineOut: word(to[0], to[1]!, true) } : {}) } };
}

/** The whole sample script r1 to r22, with only the named rows, order or music changed. */
export function bank({ change = {}, order = ORDER, m1 = M1, m2 = M2 }:
  { change?: Record<number, () => Row>; order?: number[]; m1?: Bed | null; m2?: Bed | null } = {}): ScriptDocumentV2 {
  const blocks = order.map(n => (change[n] ?? bankRows[n]!)());
  return script(blocks, { spans: [...(m1 ? [bed(blocks, 2001, "Harbor Tide Bed", m1)] : []), ...(m2 ? [bed(blocks, 2101, "Harbor Lights Theme", m2)] : [])] });
}

export function script(blocks: Row[], { music = false, spans = [] }: { music?: boolean; spans?: object[] } = {}): ScriptDocumentV2 {
  if (music) spans = [bed(blocks, 2001, "Harbor Tide Bed", M1)];
  const ordered = blocks.map((block, index) => ({ ...block, orderKey: `a${String(index).padStart(2, "0")}` }));
  const document = { schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Harbor Lights Explainer",
    activeDraft: { supportingItems: [], blocks: ordered }, ideaOutline: [], extras: [], ...(spans.length ? { rowAudioSpans: spans } : {}),
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "a".repeat(64) };
  const checked = validateScriptDocumentV2(document);
  if (!checked.valid) throw new Error("Not a valid script: " + JSON.stringify(checked.diagnostics));
  return document as unknown as ScriptDocumentV2;
}
