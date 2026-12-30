import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ARTICLE_WORDS_CHANGED, articleAnchorProblem, articleOnCurrentWords, articlePin, articlePresentationProblem } from "../src/article-presentation.js";
import { planArticleShot, sampleArticleShot, sampleArticleFrames } from "../src/article-presentation-timing.js";
import { validateArticlePresentationStructure } from "../src/authoring-v2-structure.js";
import type { ArticlePresentationV2, NarratedVisualPayloadV2, NarrationBlockV2, WordInpointAnchor } from "../src/generated/contracts-v2.js";

function fixture() {
  const row: NarrationBlockV2 = {
    type: "narration", id: randomUUID(), orderKey: "1", text: "The news is here", version: 1,
    tokens: [..."The news is here".matchAll(/\S+/gu)].map(m => ({ id: randomUUID(), value: m[0], startOffset: m.index, endOffset: m.index + m[0].length })),
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [],
  };
  const hash = "sha256:" + "a".repeat(64);
  const payload: NarratedVisualPayloadV2 = {
    kind: "visual", payloadId: randomUUID(), pictureKind: "capture", audioPolicy: "mute", sourceUsage: null,
    source: { kind: "research_page_revision", researchProjectId: randomUUID(), sourceId: randomUUID(),
      pageId: randomUUID(), revision: 1, revisionHash: hash, captureId: randomUUID(), rasterDigest: hash, width: 1280, height: 4800 },
  };
  const anchor = (i: number): WordInpointAnchor => ({ blockId: row.id, tokenId: row.tokens[i]!.id,
    quotedWord: row.tokens[i]!.value, affinity: "before", anchorVersion: row.version });
  const state: ArticlePresentationV2 = { ...articlePin(payload)!, frames: [
    { id: randomUUID(), first: anchor(0), last: anchor(1), crop: { x: -100, y: 0, width: 1480 }, outgoing: "ease" },
    { id: randomUUID(), first: anchor(2), last: anchor(3), crop: { x: 0, y: 4000, width: 960 }, outgoing: "ease" },
  ], groups: [{ id: randomUUID(), on: anchor(1), fadeInSeconds: .3, fadeOutSeconds: .3,
    boxes: [{ id: randomUUID(), x: 100, y: 4200, width: 150, height: 60 }] }] };
  payload.articlePresentation = state;
  return { row, payload, state, anchor };
}

describe("article presentation saved intent", () => {
  it("validates the exact capture, tall raster, and current narration range", () => {
    const { payload, state, row } = fixture();
    expect(validateArticlePresentationStructure(state)).toBe(true);
    expect(articlePresentationProblem(payload)).toBeUndefined();
    expect(articleAnchorProblem(state, row, 0, 4)).toBeUndefined();
    expect(articleAnchorProblem(state, row, 1, 4)).toBeTruthy();
  });
  it("refuses stale pins, geometry and duplicate IDs without removing retained intent", () => {
    const { payload, state } = fixture();
    state.captureVersion = "old";
    expect(articlePresentationProblem(payload)).toMatch(/exact saved capture/);
    state.captureVersion = articlePin(payload)!.captureVersion;
    state.groups[0]!.boxes[0].y = 4800;
    expect(articlePresentationProblem(payload)).toMatch(/inside/);
    state.groups[0]!.boxes[0].y = 4200;
    state.groups[0]!.boxes[0].id = state.frames[0]!.id;
    expect(articlePresentationProblem(payload)).toMatch(/distinct IDs/);
  });
  it("does not accept overlapping holds, changed words or unrecognized request fields", () => {
    const { row, state, anchor } = fixture();
    state.frames[1]!.first = anchor(1);
    expect(articleAnchorProblem(state, row, 0, 4)).toMatch(/distinct current words/);
    state.frames[1]!.first = anchor(2);
    state.groups[0]!.on.quotedWord = "different";
    expect(articleAnchorProblem(state, row, 0, 4)).toMatch(/current cue words/);
    expect(validateArticlePresentationStructure({ ...state, untrusted: true })).toBe(false);
  });
});

describe("recorded article timing", () => {
  const setup = () => {
    const { payload, row, state, anchor } = fixture();
    state.frames[0]!.last = anchor(0);
    state.frames[1]!.first = anchor(3);
    state.groups[0]!.off = anchor(2);
    const picture = { startFrame: 100, endFrame: 160 };
    const wordFrames = new Map(row.tokens.map((token, i) => [token.id, [100, 108, 112, 148][i]!]));
    return { payload, row, state, anchor, picture, wordFrames, rowRange: picture,
      frameRate: { numerator: 24, denominator: 1 }, interrupted: false };
  };
  it("samples holds, eased motion, and early fade on the actual program-frame clock", () => {
    const input = setup();
    const plan = planArticleShot(input);
    if (typeof plan === "string") throw new Error(plan);
    expect(plan.pin).toEqual(articlePin(input.payload));
    expect(plan.input.frames[0]!.hold.endSeconds).toBe(8 / 24);
    expect(sampleArticleShot(plan, 107).crop.width).toBe(1480);
    expect(sampleArticleShot(plan, 128).crop.width).toBe(1220);
    expect(sampleArticleShot(plan, 148).crop.width).toBe(960);
    expect(sampleArticleShot(plan, 112).groups[0]!.opacity).toBeCloseTo(4 / 24 / .3);
    expect(sampleArticleShot(plan, 115).groups[0]!.opacity).toBeGreaterThan(0);
    expect(sampleArticleShot(plan, 120).groups[0]!.opacity).toBe(0);
    expect(() => sampleArticleShot(plan, 160)).toThrow(/outside/);
    input.state.frames[0]!.outgoing = "cut";
    const cut = planArticleShot(input);
    if (typeof cut === "string") throw new Error(cut);
    expect(sampleArticleShot(cut, 147).crop.width).toBe(1480);
    expect(sampleArticleShot(cut, 148).crop.width).toBe(960);
  });
  it("supplies exact adjacent renderer batches without repeating the Out frame", () => {
    const plan = planArticleShot(setup());
    if (typeof plan === "string") throw new Error(plan);
    expect(plan.raster).toEqual({ width: 1280, height: 4800 });
    const frames = sampleArticleFrames(plan, { startFrame: 107, endFrame: 113 });
    expect(frames.map(frame => frame.recordFrame)).toEqual([107, 108, 109, 110, 111, 112]);
    expect(frames.at(-1)!.crop).toEqual(sampleArticleShot(plan, 112).crop);
    expect(frames.at(-1)!.dimOpacity).toBe(sampleArticleShot(plan, 112).dimOpacity);
    expect(frames.at(-1)!.featherPageUnits).toBe(5);
    expect(sampleArticleFrames(plan, { startFrame: 113, endFrame: 114 })[0]!.recordFrame).toBe(113);
    expect(() => sampleArticleFrames(plan, { startFrame: 159, endFrame: 161 })).toThrow(/batch/);
    expect(() => sampleArticleFrames(plan, { startFrame: 100, endFrame: 100 })).toThrow(/batch/);
    const group = plan.input.groups[0]!;
    const dense = { ...plan, input: { ...plan.input,
      groups: [{ ...group, boxes: Array.from({ length: 2000 }, (_, i) => ({ ...group.boxes[0]!, id: String(i) })) }] } };
    expect(() => sampleArticleFrames(dense, { startFrame: 100, endFrame: 160 })).toThrow(/too much highlight geometry/);
  });
  it("refuses interruption, missing timing, stale capture, and off-shot cues", () => {
    const input = setup();
    expect(planArticleShot({ ...input, interrupted: true })).toMatch(/uninterrupted/);
    expect(planArticleShot({ ...input, picture: { startFrame: 101, endFrame: 160 } })).toMatch(/not on screen/);
    const missing = new Map(input.wordFrames);
    missing.delete(input.row.tokens[1]!.id);
    expect(planArticleShot({ ...input, wordFrames: missing })).toMatch(/verified recorded word/);
    input.state.captureVersion = "stale";
    expect(planArticleShot(input)).toMatch(/exact saved capture/);
  });
  it("keeps cues on a respelled word, and says what to do when a cue word was removed", () => {
    const input = setup();
    const saved = structuredClone(input.state);
    Object.assign(input.row, { text: "Teh news was here", version: 2 });
    input.row.tokens[0]!.value = "Teh"; input.row.tokens[2]!.value = "was"; input.row.tokens[2]!.endOffset += 1;
    Object.assign(input.row.tokens[3]!, { startOffset: 13, endOffset: 17 });
    expect(articleAnchorProblem(input.state, input.row, 0, 4)).toBeTruthy();
    const plan = planArticleShot(input);
    if (typeof plan === "string") throw new Error(plan);
    expect(plan.input.groups[0]).toMatchObject({ onSeconds: 8 / 24, offSeconds: 12 / 24 });
    // Remove "news", which starts the highlight.
    input.row.tokens.splice(1, 1);
    input.row.text = "Teh was here";
    Object.assign(input.row.tokens[1]!, { startOffset: 4, endOffset: 7 });
    Object.assign(input.row.tokens[2]!, { startOffset: 8, endOffset: 12 });
    expect(planArticleShot(input)).toBe(ARTICLE_WORDS_CHANGED);
    expect(input.state).toEqual(saved);
    const proposal = articleOnCurrentWords(input.state, input.row, 0, 3);
    expect(proposal.lost).toBe(true);
    expect(articleAnchorProblem(proposal.state, input.row, 0, 3)).toBeUndefined();
    expect(proposal.state.groups[0]).toMatchObject({ on: { quotedWord: "Teh" }, off: { quotedWord: "was" },
      boxes: saved.groups[0]!.boxes });
    expect(proposal.state.frames.map(frame => frame.crop)).toEqual(saved.frames.map(frame => frame.crop));
  });
  it("refuses a hold whose next verified onset collapses to the same output frame", () => {
    const input = setup();
    input.wordFrames.set(input.row.tokens[1]!.id, 100);
    expect(planArticleShot(input)).toMatch(/collapses/);
  });
});
