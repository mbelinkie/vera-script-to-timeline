import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { articleAnchorProblem, articlePin, articlePresentationProblem } from "../src/article-presentation.js";
import { validateArticlePresentationStructure } from "../src/authoring-v2-structure.js";
import type { ArticlePresentationV2, NarratedVisualPayloadV2, NarrationBlockV2, WordInpointAnchor } from "../src/generated/contracts-v2.js";

function fixture() {
  const row: NarrationBlockV2 = {
    type: "narration", id: randomUUID(), orderKey: "1", text: "The news is here", version: 1,
    tokens: [..."The news is here".matchAll(/\S+/gu)].map(m => ({ id: randomUUID(), value: m[0], startOffset: m.index!, endOffset: m.index! + m[0].length })),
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
    state.groups[0]!.boxes[0]!.y = 4800;
    expect(articlePresentationProblem(payload)).toMatch(/inside/);
    state.groups[0]!.boxes[0]!.y = 4200;
    state.groups[0]!.boxes[0]!.id = state.frames[0]!.id;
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
