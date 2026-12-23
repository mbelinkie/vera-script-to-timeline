// #1984: which Research clips say their times are approximate, and what each surface makes of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { APPROXIMATE_TIMES, hasApproximateTimes, rowHasApproximateTimes } from "../../packages/project-service-host/browser/next/approximate-times.js";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { createFootageCard } from "../../packages/project-service-host/browser/next/z31-footage.js";
import { footageCatalogCards } from "../../packages/project-service-host/browser/next/z41-library-data.js";
import { clipPresentation } from "../../packages/project-service-host/browser/next/z44-stash-model.js";

const range = (timingPrecision, changes = {}) => ({ transcriptStartMs: 1000, transcriptEndMs: 3000,
  exportStartMs: 1000, exportEndMs: 3000, text: "Words", timingPrecision, ...changes });
const attachment = { selectionType: "transcript_range", ...range("cue") };
const cases = [
  ["cue", range("cue"), true],
  ["estimated", range("estimated"), true],
  ["cue, named as a transcript range", attachment, true],
  ["word", range("word"), false],
  ["cue, In set by hand", range("cue", { exportStartMs: 900 }), false],
  ["cue, Out set by hand", range("cue", { exportEndMs: 3100 }), false],
  ["estimated, both set by hand", range("estimated", { exportStartMs: 900, exportEndMs: 3100 }), false],
  ["player-marked", { selectionType: "player_time_range", sourceStartMs: 1000, sourceEndMs: 3000, exportStartMs: 1000,
    exportEndMs: 3000, origin: "manual_player", speechStatus: "speech", transcriptAttachment: attachment }, false],
  ["player-marked, with transcript fields", { ...attachment, selectionType: "player_time_range" }, false],
  ["an unknown precision", range("frame"), false],
  ["no transcript times", { exportStartMs: 1000, exportEndMs: 3000, timingPrecision: "cue" }, false],
  ["no selection", undefined, false],
];

class Node {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  append(...nodes) { this.children.push(...nodes); }
  insertBefore(node, reference) { this.children.splice(this.children.indexOf(reference), 0, node); }
  querySelectorAll(name) { return this.children.flatMap(child => [...(child.tag === name ? [child] : []), ...(child.querySelectorAll?.(name) ?? [])]); }
}
const dom = { createElementNS: (_, tag) => new Node(tag), createTextNode: text => ({ text, children: [], getAttribute: () => null }) };
const pin = loggedSelection => ({ researchProjectId: "rp", clipId: "clip", clipVersion: 1, video: { title: "Harbor" }, englishText: "Words", loggedSelection });
const payload = (payloadId, extra = {}) => ({ kind: "visual", pictureKind: "clip", payloadId,
  source: { kind: "media_reference", mediaReferenceId: "m" }, audioPolicy: "mute", ...extra });
// The four places a script keeps a clip: a visuals-only row and one added to it, narrated words, and a clip waiting for words.
const script = selection => ({ activeDraft: { blocks: [
  { id: "w", type: "visual_only", payload: payload("p-w"), researchClip: pin(selection),
    additionalVisuals: [{ payload: payload("p-w2"), researchClip: pin(selection) }] },
  { id: "n", type: "narration", text: "", tokens: [], primaryVisualSequence: { slots: [
    { kind: "content", id: "slot", boundaryBefore: { kind: "row_start" }, payload: payload("p-n", { researchClip: pin(selection) }) }] },
  overlayEvents: [{ id: "over", payload: payload("p-o", { researchClip: pin(selection) }) }],
  unattachedVisuals: [{ slotId: "wait", payload: payload("p-u", { researchClip: pin(selection) }) }] },
] } });
const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");

for (const [name, selection, expected] of cases) {
  test((expected ? "says" : "does not say") + " approximate times: " + name, () => {
    assert.equal(hasApproximateTimes(selection), expected);
    const cards = footageOccurrences(script(selection));
    assert.equal(cards.length, 5);
    // The same visuals-only row, stashed whole, by its own clip or by one added to it.
    const [row] = script(selection).activeDraft.blocks;
    assert.equal(rowHasApproximateTimes(row), expected);
    assert.equal(rowHasApproximateTimes({ ...row, researchClip: undefined }), expected);
    assert.equal(rowHasApproximateTimes({ ...row, type: "narration" }), false);
    for (const card of cards) assert.equal(card.approximateTimes, expected, card.kind);
    if (selection) {
      assert.equal(footageCatalogCards(uuid(1), [{ id: uuid(2), projectId: uuid(1), version: 1, selection }])[0].approximateTimes, expected);
      assert.equal(clipPresentation({ researchClip: pin(selection) }).approximateTimes, expected);
    }
  });
}

test("every Footage card shape puts one mark in its header, before the spacer, and says the sentence in its name", () => {
  for (const role of ["producer", "editor", "researcher", "viewer"]) for (const viewport of ["1280x800", "1024x768"]) for (const comments of [0, 2]) {
    for (const selection of [range("cue"), range("word")]) {
      const says = selection.timingPrecision === "cue", places = ["w", "wait", "slot", "over"];
      for (const card of footageOccurrences(script(selection)).filter(item => places.includes(item.placementId))) {
        const label = [role, viewport, comments, card.kind, says].join(" ");
        const node = createFootageCard(dom, { ...card, commentCount: comments }, viewport, role);
        const header = node.children.find(child => child.getAttribute("data-df-node") === "0.0");
        const at = header.children.findIndex(child => child.hasAttribute?.("data-approximate-times"));
        assert.equal(node.getAttribute("aria-label").split(APPROXIMATE_TIMES).length - 1, Number(says), label);
        assert.equal(at >= 0, says, label);
        if (!says) continue;
        const mark = header.children[at], spacer = header.children[at + 1];
        assert.deepEqual([mark.getAttribute("role"), mark.getAttribute("aria-label"), mark.getAttribute("tabindex")],
          ["img", APPROXIMATE_TIMES, "0"], label);
        // Only the empty spacer, and ⋯ for those who can edit, may follow.
        assert.equal(spacer.tag, "span", label);
        assert.equal(spacer.children.length, 0, label);
        assert.equal(header.children.length - at - 2, ["producer", "editor"].includes(role) ? 1 : 0, label);
      }
    }
  }
});
