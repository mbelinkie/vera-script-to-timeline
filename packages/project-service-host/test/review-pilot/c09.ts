// Example C09, "Opaque cutaway inserted", as two real script documents: the older side and
// the newer side. Words, titles and order are r14's Harbor Lights rows r4 to r6.
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { spliceNarrationTextV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const SLOTS = { housing: id(51), ferry: id(52), cutaway: id(53), buoy: id(4), band: id(62) };
export const ROW = id(5);

const clip = (n: number, displayName: string) => ({ kind: "visual", payloadId: id(n * 10), displayName, pictureKind: "clip",
  source: { kind: "media_reference", mediaReferenceId: id(n * 10 + 1) }, sourceUsage: { sourceInFrame: 0 },
  audioPolicy: "mute", framingPolicy: "contain" });

function narration(n: number, text: string) {
  const empty = { type: "narration", id: id(n), orderKey: `a${n}`, text: "", tokens: [], overlayEvents: [],
    timingPolicy: "narration_spine", state: "active", notes: [], version: 1 } as unknown as NarrationBlockV2;
  const result = spliceNarrationTextV2(empty, { editId: id(n * 100), startOffset: 0, endOffset: 0, insertedText: text },
    { documentId: id(1), revision: 0, reservedIds: new Set() });
  if (!result.ok) throw new Error(result.message);
  const row = result.row;
  // Words inside [square brackets] are stage directions, saved as not spoken.
  for (const { index, 0: run } of text.matchAll(/\[[^\]]*\]/gu)) {
    for (const token of row.tokens) if (token.startOffset >= index && token.endOffset <= index + run.length) token.spoken = false;
  }
  const at = (words: string) => {
    const token = row.tokens.find(item => item.startOffset === text.indexOf(words));
    if (!token) throw new Error("No word at: " + words);
    return { blockId: row.id, tokenId: token.id, affinity: "before", quotedWord: token.value, anchorVersion: 1 };
  };
  return { row, at };
}
const slot = (slotId: string, relation: object, boundaryBefore: object, payload: object) =>
  ({ id: slotId, kind: "content", relation, boundaryBefore, payload, playoutPolicy: "match_structural_interval", version: 1 });

function script(withCutaway: boolean): ScriptDocumentV2 {
  const standalone: Record<string, unknown> = clip(41, "Marker buoy · settled afternoon");
  delete standalone.sourceUsage; // A visuals-only row is timed by its media.
  const buoy = { type: "visual_only", id: id(4), orderKey: "a4", version: 1, payload: standalone,
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 12, durationFrames: 276 } } };
  const five = narration(5, "Down at the piling, the sensor housing sits directly on the waterline. At high tide it disappears beneath the surface, but as the channel drains it is exposed again. Salt and algae build up around the opening, which changes how quickly the probe responds. [more quietly] A ferry wake can push water past the housing for only a few seconds. Once the wake passes, the reading settles back into the pattern we expect.");
  const base = slot(SLOTS.housing, { kind: "base" }, { kind: "row_start" }, clip(51, "Sensor housing at the waterline"));
  const cutaway = [
    slot(SLOTS.cutaway, { kind: "cutaway", parentSlotId: SLOTS.housing }, { kind: "spoken_word", anchor: five.at("Salt and") }, clip(53, "salt-crystal-cu_0915.mov")),
    { id: id(54), kind: "return", parentSlotId: SLOTS.housing, inpoint: five.at("which changes"), version: 1 },
  ];
  const ferry = slot(SLOTS.ferry, { kind: "sequential" }, { kind: "spoken_word", anchor: five.at("A ferry") }, clip(52, "Ferry wake crossing the piling"));
  Object.assign(five.row, { primaryVisualSequence: { id: id(50), version: 1, slots: [base, ...(withCutaway ? cutaway : []), ferry] } });
  const six = narration(6, "From here, you can see how close the housing sits to the normal high-water mark. [gestures toward the piling behind her] Watch the dark band on the post behind me. The band is the line left by repeated tides, and the buildup around the sensor opening sits just below it. When we return to the wider view, compare that position with the keeper's written notes. Together, those details explain why the apparent spike is not a sudden change in the harbor.");
  Object.assign(six.row, { primaryVisualSequence: { id: id(60), version: 1, slots: [
    slot(id(61), { kind: "base" }, { kind: "row_start" }, { kind: "on_camera", presenterChoiceId: null, framing: "wide" }),
    slot(SLOTS.band, { kind: "cutaway", parentSlotId: id(61) }, { kind: "spoken_word", anchor: six.at("The band") }, clip(62, "Dark band below the high-water mark")),
    { id: id(63), kind: "return", parentSlotId: id(61), inpoint: six.at("When we"), version: 1 },
  ] } });
  const document = { schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Harbor Lights Explainer",
    activeDraft: { supportingItems: [], blocks: [buoy, five.row, six.row] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "a".repeat(64) };
  const checked = validateScriptDocumentV2(document);
  if (!checked.valid) throw new Error("C09 is not a valid script: " + JSON.stringify(checked.diagnostics));
  return document as unknown as ScriptDocumentV2;
}

export const c09 = () => ({
  id: "C09", rowId: ROW, name: "Opaque cutaway inserted", summary: "Opaque Footage cutaway added within existing Footage 1",
  accept: "Script records the cutaway and the Footage 1 return.",
  plan: "Planned for v4: add the cutaway while keeping Footage 1 underneath and resuming it. Verification is still required.",
  older: script(false), newer: script(true),
});
