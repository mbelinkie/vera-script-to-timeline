import { describe, expect, it } from "vitest";
import { deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2, validateScriptDocumentV2 } from "../src/authoring-v2.js";
import { boundPrimaryFixture, researchId, researchNestedNote, researchOccurrence, researchStashFixture } from "./issue-367-fixture.js";

const hash = `sha256:${"a".repeat(64)}`;
function word(index: number) {
  return { ref: { transcriptVersionId: "transcript-v4", trackId: researchId(710005), trackVersion: 4,
    tokenId: `token-${index}` }, text: "repeat", ordinal: index };
}
function presentation(n = 900000) {
  return {
    enabled: false,
    capture: { captureId: researchId(910001), revisionId: researchId(910002), rasterDigest: hash },
    template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash },
    frames: [{ id: researchId(n), first: word(0), last: word(1), crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" as const }],
    groups: [{ id: researchId(n + 1), on: word(0), off: word(2), fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: researchId(n + 2), x: 20, y: 50, width: 150, height: 70 }] }],
  };
}
function fixture() {
  const { doc } = researchStashFixture();
  const row = researchOccurrence(900100);
  doc.activeDraft.blocks = [row];
  const state = presentation();
  Object.assign(row.payload, { youtubePresentation: state });
  return { doc, row, state };
}
function expectRejected(doc: unknown) {
  expect(validateScriptDocumentV2(doc).valid).toBe(false);
  expect(deserializeAuthoringDocumentV2(JSON.stringify(doc)).ok).toBe(false);
}
describe("saved YouTube presentation per placement", () => {
  it("round trips disabled and enabled independent uses without a second trim; legacy absent stays absent", () => {
    const { doc, row, state } = fixture();
    const second = researchOccurrence(900200);
    const legacy = researchOccurrence(900300);
    Object.assign(second.payload, { youtubePresentation: { ...presentation(900010), enabled: true } });
    doc.activeDraft.blocks.push(second, legacy);
    second.visualOnlyTiming.selectedSourceRange = { startFrame: 36, durationFrames: 48 };
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    const saved = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc));
    expect(saved).toEqual({ ok: true, document: doc });
    expect(state.enabled).toBe(false);
    expect(row.visualOnlyTiming.selectedSourceRange).toEqual({ startFrame: 24, durationFrames: 36 });
    expect(legacy.payload).not.toHaveProperty("youtubePresentation");
  });
  it("accepts narrated primary and additional wordless payload ownership", () => {
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
    Object.assign(slot.payload, { youtubePresentation: presentation() });
    const standalone = researchOccurrence(900400);
    const additional = researchOccurrence(900500);
    Object.assign(additional.payload, { youtubePresentation: presentation(900010) });
    standalone.additionalVisuals = [{ payload: additional.payload, visualOnlyTiming: additional.visualOnlyTiming,
      researchClip: additional.researchClip!, frameBinding: additional.frameBinding! }];
    doc.activeDraft.blocks = [row, standalone];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc))).toEqual({ ok: true, document: doc });
  });
  it("accepts one-word and adjacent holds, absent fade-out and empty authored state", () => {
    const { doc, state } = fixture();
    state.frames[0]!.last = word(0);
    state.frames.push({ ...state.frames[0]!, id: researchId(900090), first: word(1), last: word(2) });
    Reflect.deleteProperty(state.groups[0]!, "off");
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc))).toEqual({ ok: true, document: doc });
    state.frames = [];
    state.groups = [];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
  });
  it.each([
    ["crop overflow", (s: ReturnType<typeof presentation>) => { s.frames[0]!.crop.x = 1000; }],
    ["crop vertical overflow", (s: ReturnType<typeof presentation>) => { s.frames[0]!.crop.y = 2800; }],
    ["crop min width", (s: ReturnType<typeof presentation>) => { s.frames[0]!.crop.width = 159; }],
    ["box overflow", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes[0]!.x = 1200; }],
    ["box zero width", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes[0]!.width = 0; }],
    ["fade too long", (s: ReturnType<typeof presentation>) => { s.groups[0]!.fadeOutSeconds = 2.1; }],
    ["duplicate ID", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes[0]!.id = s.frames[0]!.id; }],
    ["reversed hold", (s: ReturnType<typeof presentation>) => { s.frames[0]!.first = word(3); }],
    ["overlapping holds", (s: ReturnType<typeof presentation>) => { s.frames.push({ ...s.frames[0]!, id: researchId(900090), first: word(1), last: word(3) }); }],
    ["off before on", (s: ReturnType<typeof presentation>) => { s.groups[0]!.on = word(3); }],
    ["inconsistent witness", (s: ReturnType<typeof presentation>) => { s.groups[0]!.on.text = "rewritten"; }],
    ["duplicate order witness", (s: ReturnType<typeof presentation>) => { s.groups[0]!.off.ordinal = 1; }],
    ["mixed track", (s: ReturnType<typeof presentation>) => { s.groups[0]!.on.ref.trackVersion = 5; }],
    ["empty boxes", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes = []; }],
    ["missing capture digest", (s: ReturnType<typeof presentation>) => { Reflect.deleteProperty(s.capture, "rasterDigest"); }],
    ["missing template pin", (s: ReturnType<typeof presentation>) => { Reflect.deleteProperty(s, "template"); }],
    ["unbounded frames", (s: ReturnType<typeof presentation>) => { s.frames = Array.from({ length: 501 }, (_, i) => ({ ...s.frames[0]!, id: researchId(930000 + i) })); }],
    ["parallel trim", (s: ReturnType<typeof presentation>) => { Object.assign(s, { selectedSourceRange: { startFrame: 0, durationFrames: 30 } }); }],
  ] as const)("rejects %s even when disabled", (_label, corrupt) => {
    const { doc, state } = fixture();
    corrupt(state);
    expectRejected(doc);
  });
  it("rejects malformed parked geometry as fatal rather than a warning", () => {
    const { doc, clip } = researchStashFixture();
    const state = presentation();
    state.frames[0]!.crop.x = 1000;
    Object.assign(clip.payload, { youtubePresentation: state });
    expectRejected(doc);
  });
  it("rejects semantic corruption in waiting and overlay payloads", () => {
    const { doc, row } = boundPrimaryFixture();
    const broken = presentation();
    broken.frames[0]!.crop.x = 1000;
    Object.assign(row.unattachedVisuals![0]!.payload, { youtubePresentation: broken });
    expectRejected(doc);
    const overlayRow = researchNestedNote(900500);
    doc.activeDraft.blocks = [overlayRow];
    Object.assign(overlayRow.overlayEvents[0]!.payload, { youtubePresentation: broken });
    expectRejected(doc);
  });
  it("rejects duplicate authored IDs across placements", () => {
    const { doc } = fixture();
    const second = researchOccurrence(900600);
    Object.assign(second.payload, { youtubePresentation: presentation() });
    doc.activeDraft.blocks.push(second);
    expectRejected(doc);
  });
  it("rejects an ordinary non-Research clip owner", () => {
    const { doc, row } = fixture();
    delete row.researchClip;
    delete row.frameBinding;
    delete row.visualOnlyTiming.selectedSourceRange;
    expectRejected(doc);
  });
});
