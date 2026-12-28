import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cuedPageGroups } from "../src/authoring-v2-page.js";
import { compileTimelineV2, planArticleShotsV2 } from "../src/compiler-core-v2.js";
import type { CompilerDependenciesV2, NarrationBlockV2, PageSpotlightInputV1, ScriptDocumentV2, StandaloneVisualPayloadV2 } from "../src/generated/contracts-v2.js";
import { applyPageEdit, pageHead, pinNewPlacement } from "../src/page-revision.js";
import { pageSpotlight, type PageSpotlightPlacement } from "../src/page-spotlight.js";
import { pageSource } from "../src/research-clip-client.js";
import { buildBaseHistory, ids } from "./page-revision-scenario.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const history = buildBaseHistory();
const revision = history.revisions.at(-1)!;
const PROJECT = id(900), WORDS = ["our", "sales", "grew", "fast"];
const row = {
  type: "narration", id: id(901), orderKey: "a0", version: 1, state: "active", text: WORDS.join(" "), overlayEvents: [],
  timingPolicy: "narration_spine", notes: [],
  tokens: WORDS.map((value, i) => { const startOffset = WORDS.slice(0, i).join(" ").length + (i ? 1 : 0);
    return { id: id(910 + i), value, startOffset, endOffset: startOffset + value.length }; }),
} as unknown as NarrationBlockV2;

type Change = [group: string, direction: "on" | "off"];
function placement(cues: [word: number, ...Change[]][], change: Partial<PageSpotlightPlacement> = {}): PageSpotlightPlacement {
  const pageCues = cues.map(([word, ...changes], i) => ({ id: id(950 + i),
    anchor: { blockId: row.id, tokenId: id(910 + word), affinity: "before", quotedWord: WORDS[word]!, anchorVersion: 1 },
    changes: changes.map(([groupId, direction]) => ({ groupId, direction })) }));
  const payload = { kind: "visual", payloadId: id(902), pictureKind: "capture", source: pageSource(PROJECT, revision),
    audioPolicy: "mute", pageFraming: { startPercent: 0, endPercent: 100, target: { kind: "auto" } }, pageCues,
    pagePin: pinNewPlacement(history, { placementId: id(902), cuedGroupIds: cuedPageGroups(pageCues as never) }),
  } as unknown as StandaloneVisualPayloadV2;
  return { payload, projectId: PROJECT, row, wordFrames: new Map([100, 112, 116, 180].map((frame, i) => [id(910 + i), frame])),
    pictures: [{ recordRange: { startFrame: 100, endFrame: 200 } }], frameRate: { numerator: 24000, denominator: 1001 }, ...change };
}
const input: PageSpotlightInputV1 = { payloadId: id(902), revision: { ...revision }, appearance: { dimPercent: 55, featherPageUnits: 5 } };
const { revenue, qualification } = ids;

function fixture(name: string) {
  const bytes = readFileSync(new URL(`../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url), "utf8");
  return JSON.parse(bytes) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
}

function pageInputs(scenario: "ready" | "colored background" | "several shots" | "without its own narration", article = false) {
  const still = fixture("narrated-image-still-holds");
  const { document, dependencies } = scenario === "several shots" ? fixture("root-child-overlay-return")
    : scenario === "without its own narration" ? fixture("visual-only-capture-still-25fps-default") : still;
  const block = document.activeDraft.blocks[0]!;
  const slot = block.type === "narration" ? block.primaryVisualSequence?.slots[0] : undefined;
  const payload = block.type === "visual_only" ? block.payload : slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload : undefined;
  if (!payload) throw new Error("Missing page placement");
  const saved = placement([[0, [revenue, "on"]]]).payload;
  const source = pageSource(document.projectId, revision);
  const word = block.type === "narration" ? block.tokens[0]! : row.tokens[0]!;
  const anchor = { ...saved.pageCues![0]!.anchor, blockId: block.type === "narration" ? block.id : row.id,
    tokenId: word.id, quotedWord: word.value };
  Object.assign(payload, { pictureKind: "capture", source, pageFraming: saved.pageFraming,
    pagePin: { ...saved.pagePin, placementId: payload.payloadId }, pageCues: [{ ...saved.pageCues![0], anchor }] });
  if (article) payload.articlePresentation = {
    captureId: source.captureId, captureVersion: source.revisionHash, rasterDigest: source.rasterDigest,
    frames: [{ id: id(987), first: anchor, last: anchor, crop: { x: 0, y: 0, width: 1280 }, outgoing: "ease" }],
    groups: [],
  };
  if ("sourceUsage" in payload) payload.sourceUsage = null;
  if (block.type === "narration") block.overlayEvents = [];
  const descriptor = { ...still.dependencies.occurrenceResolutions[0]!, owner: dependencies.occurrenceResolutions[0]!.owner,
    payloadId: payload.payloadId, selectedPage: source };
  descriptor.sourceSnapshot = { ...descriptor.sourceSnapshot, contentHash: source.rasterDigest };
  descriptor.logicalSourceBounds = { ...descriptor.logicalSourceBounds, endFrame: 1 };
  descriptor.sourceFrameMap = { ...descriptor.sourceFrameMap, decodedPackageFrameCount: 1 };
  const binding = structuredClone(still.dependencies.preparedMedia[0]!);
  if (block.type === "visual_only") {
    binding.targetRate = binding.timeMapping.deliveredRate = binding.verification.decodedFrameRate = dependencies.timeline.frameRate;
  }
  binding.selectedPage = source;
  binding.originalSource.contentHash = source.rasterDigest;
  if (binding.derivation) binding.derivation.sourceHash = source.rasterDigest;
  binding.timeMapping.sourceFrameMap = descriptor.sourceFrameMap;
  dependencies.occurrenceResolutions = [descriptor];
  dependencies.preparedMedia = [binding];
  dependencies.pageSpotlights = [{ ...input, payloadId: payload.payloadId }];
  if (scenario === "colored background") {
    const background = { mode: "solid", color: "#224466" } as const;
    dependencies.authoringDefaults.imageBackground = background;
    binding.stillBackground = { ...background, width: dependencies.timeline.width, height: dependencies.timeline.height };
  }
  return { document, dependencies };
}
function compilePage(scenario: Parameters<typeof pageInputs>[0], article = false) {
  const { document, dependencies } = pageInputs(scenario, article);
  return compileTimelineV2(document, dependencies);
}

describe("compiler Spotlight refusals", () => {
  it("plans the exact article shot after preparation but not a stale descriptor", () => {
    const { document, dependencies } = pageInputs("ready", true);
    const planned = planArticleShotsV2(document, dependencies);
    if (!planned.ok) throw new Error(JSON.stringify(planned.diagnostics));
    expect(planned.entries.length).toBe(1);
    const entry = planned.entries[0]!;
    expect(entry.mediaReferenceId).toBe(dependencies.occurrenceResolutions[0]!.mediaReferenceId);
    expect(entry.plan.pin.rasterDigest).toBe(dependencies.occurrenceResolutions[0]!.sourceSnapshot.contentHash);
    expect(entry.plan.recordRange.endFrame).toBeGreaterThan(entry.plan.recordRange.startFrame);
    expect(entry.plan.frameRate).toEqual(dependencies.timeline.frameRate);
    expect(entry.plan.input.frames.length).toBe(1);
    delete dependencies.occurrenceResolutions[0]!.selectedPage;
    expect(planArticleShotsV2(document, dependencies).ok).toBe(false);
  });
  it("does not plan legacy cues as article renders", () => {
    const { document, dependencies } = pageInputs("ready");
    expect(planArticleShotsV2(document, dependencies)).toEqual({ ok: true, entries: [] });
  });

  it("refuses a recorded article shot until its distinct rendered delivery is bound", () => {
    const result = compilePage("ready", true);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status).toBe("blocked");
    expect(result.report.diagnostics.find(item => item.code === "PAGE_SPOTLIGHT_UNAVAILABLE")?.message)
      .toMatch(/Build renderer is not available/);
  });

  it("keeps legacy cue data but does not apply legacy masks, motion or background to an article", () => {
    const { document, dependencies } = pageInputs("ready", true);
    const block = document.activeDraft.blocks[0]!;
    if (block.type !== "narration") throw new Error("Missing narration");
    const slot = block.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing article");
    slot.payload.framingPolicy = "cover";
    dependencies.authoringDefaults.imageBackground = { mode: "solid", color: "#224466" };
    const before = JSON.stringify(document);
    const result = compileTimelineV2(document, dependencies);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status).toBe("blocked");
    const event = result.manifest.events.find(event => event.provenance.payloadId === slot.payload.payloadId && event.kind === "primary_visual");
    expect(event?.pictureTreatment).toEqual({ kind: "still_frame", pictureKind: "capture", framingPolicy: "contain", imageMotion: { mode: "none" } });
    expect(event?.pageSpotlight).toBeUndefined();
    expect(JSON.stringify(document)).toBe(before);
    expect(result.report.diagnostics.some(item => /Build renderer is not available/u.test(item.message))).toBe(true);
  });

  it("binds an exact article inventory to its event, but does not admit a package", () => {
    const { document, dependencies } = pageInputs("ready", true);
    const planned = planArticleShotsV2(document, dependencies);
    if (!planned.ok) throw new Error(JSON.stringify(planned.diagnostics));
    const { payloadId, eventId, mediaReferenceId, plan } = planned.entries[0]!;
    const shot = { payloadId, eventId, mediaReferenceId, ...plan.pin,
      recordRange: plan.recordRange, frameRate: plan.frameRate,
      frameCount: plan.recordRange.endFrame - plan.recordRange.startFrame };
    const hash = "sha256:" + "a".repeat(64);
    dependencies.articleFrameDelivery = {
      inventoryHash: hash, baseDependenciesHash: hash, documentBytesHash: hash,
      width: dependencies.timeline.width, height: dependencies.timeline.height, shots: [shot],
    };
    const bound = compileTimelineV2(document, dependencies);
    if (!bound.ok) throw new Error(JSON.stringify(bound.diagnostics));
    expect(bound.report.status).toBe("blocked");
    expect(bound.manifest.events.find(event => event.eventId === eventId)?.articleFrameComposite)
      .toEqual({ inventoryHash: hash, shot });
    expect(bound.report.diagnostics.some(item => /package delivery is not available/u.test(item.message))).toBe(true);
    for (const bad of [{ ...shot, eventId: id(998) }, { ...shot, frameCount: shot.frameCount + 1 },
      { ...shot, captureVersion: "other" }, { ...shot, recordRange: { ...shot.recordRange, startFrame: shot.recordRange.startFrame + 1 } }]) {
      dependencies.articleFrameDelivery.shots = [bad];
      const refused = compileTimelineV2(document, dependencies);
      if (!refused.ok) throw new Error(JSON.stringify(refused.diagnostics));
      expect(refused.report.status).toBe("blocked");
      expect(refused.manifest.events.some(event => event.articleFrameComposite)).toBe(false);
      expect(refused.report.diagnostics.some(item => /differs from its exact capture or recorded shot/u.test(item.message))).toBe(true);
    }
    dependencies.articleFrameDelivery.shots = [shot, shot];
    const duplicate = compileTimelineV2(document, dependencies);
    if (!duplicate.ok) throw new Error(JSON.stringify(duplicate.diagnostics));
    expect(duplicate.manifest.events.some(event => event.articleFrameComposite)).toBe(false);
  });

  it("builds a single unpadded shot over its narration with the saved cues", () => {
    const result = compilePage("ready");
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status, JSON.stringify(result.report.diagnostics)).toBe("ready");
    expect(result.manifest.events.some(event => event.pageSpotlight?.cues.length === 1)).toBe(true);
  });

  it.each([
    ["colored background", /colored background/u],
    ["several shots", /one uninterrupted shot/u],
    ["without its own narration", /over its own narration/u],
  ] as const)("blocks an authored page (%s)", (scenario, reason) => {
    const result = compilePage(scenario);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status, JSON.stringify(result.report.diagnostics)).toBe("blocked");
    const refusal = result.report.diagnostics.find(item => item.code === "PAGE_SPOTLIGHT_UNAVAILABLE");
    expect(refusal?.message).toMatch(reason);
  });
});

describe("page highlights", () => {
  it("starts each fade on its word and names everything bright after it", () => {
    expect(pageSpotlight(placement([[0, [revenue, "on"]], [2, [revenue, "off"], [qualification, "on"]], [3, [qualification, "off"]]]), input))
      .toEqual({ version: 1, revisionHash: revision.revisionHash, appearance: input.appearance,
        fadeFrames: 8, // The length proved in Resolve.
        cues: [
          { cueId: id(950), frame: 0, groupIds: [revenue] },
          { cueId: id(951), frame: 16, groupIds: [qualification] },
          { cueId: id(952), frame: 80, groupIds: [] },
        ] });
  });

  it("keeps earlier groups bright until they are turned off, and skips a cue that changes nothing", () => {
    const result = pageSpotlight(placement([[0, [revenue, "on"]], [1, [revenue, "on"]], [2, [qualification, "on"]]]), input);
    expect(typeof result === "string" ? result : result.cues.map(({ frame, groupIds }) => [frame, groupIds]))
      .toEqual([[0, [revenue]], [16, [revenue, qualification]]]);
  });

  it("refuses missing, older or changed highlight geometry", () => {
    const saved = placement([[0, [revenue, "on"]]]);
    expect(pageSpotlight(saved, undefined)).toMatch(/not prepared/);
    expect(pageSpotlight(saved, { ...input, revision: { ...history.revisions.at(-2)! } })).toMatch(/not from the page version/);
    const later = applyPageEdit(history, pageHead(history), { kind: "rename_group", groupId: revenue, name: "New" }, "2026-12-02T10:00:00.000Z");
    if (!later.ok) throw new Error("fixture");
    expect(pageSpotlight(saved, { ...input, revision: { ...later.revision } })).toMatch(/not from the page version/);
    const moved = structuredClone(revision) as unknown as { groups: { regions: { box: { x: number } }[] }[] };
    moved.groups[0]!.regions[1]!.box.x += 1;
    expect(() => pageSpotlight(saved, { ...input, revision: moved })).toThrow("hash does not match");
  });

  it("refuses a colored background, multiple shots, or a page without its own narration", () => {
    const saved = placement([[0, [revenue, "on"]]]);
    expect(typeof pageSpotlight(saved, input)).toBe("object");
    expect(pageSpotlight({ ...saved, pictures: [{
      recordRange: { startFrame: 100, endFrame: 200 },
      pictureTreatment: { kind: "still_frame", pictureKind: "capture", framingPolicy: "contain",
        background: { mode: "solid", color: "#224466" } },
    }] }, input)).toMatch(/colored background/u);
    expect(pageSpotlight({ ...saved, pictures: [
      { recordRange: { startFrame: 100, endFrame: 140 } },
      { recordRange: { startFrame: 160, endFrame: 200 } },
    ] }, input)).toMatch(/one uninterrupted shot/u);
    expect(pageSpotlight({ ...saved, row: undefined }, input)).toMatch(/over its own narration/u);
  });

  it("refuses a cue whose word changed or is spoken while the page is away", () => {
    const cues: Parameters<typeof placement>[0] = [[3, [revenue, "on"]]];
    expect(pageSpotlight(placement(cues, { pictures: [{ recordRange: { startFrame: 100, endFrame: 180 } }] }), input)).toMatch(/not on screen/);
    expect(pageSpotlight(placement(cues, { pictures: [{ recordRange: { startFrame: 181, endFrame: 200 } }] }), input)).toMatch(/not on screen/);
    const reworded = { ...row, tokens: row.tokens.slice(0, 3) };
    expect(pageSpotlight(placement(cues, { row: reworded }), input)).toMatch(/no longer matches/);
  });
});
