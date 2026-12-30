import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileTimelineV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import type { CompilerDependenciesV2, LocalPageCaptureIdentityV2, NarratedVisualPayloadV2, ResearchPageRevisionSourceV2, ResearchSavedPageSourceV2, ScriptDocumentV2, StandaloneVisualPayloadV2 } from "../src/generated/contracts-v2.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const digest = (c: string) => `sha256:${c.repeat(64)}`;
type Input = { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
type Visual = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url), "utf8")) as Input;
const needs = (input: Input) => resolveMediaRequirementsV2(input.document, {
  timing: input.dependencies.narrationTimingMaps, defaults: input.dependencies.authoringDefaults,
  sourceDescriptors: input.dependencies.occurrenceResolutions, frameRate: input.dependencies.timeline.frameRate,
});
const refusal = (input: Input, code: string) => {
  const planned = needs(input);
  expect(planned.ok, JSON.stringify(planned)).toBe(false);
  if (!planned.ok) expect(planned.diagnostics.map(d => d.code)).toContain(code);
  const compiled = compileTimelineV2(input.document, input.dependencies);
  expect(compiled.ok ? compiled.report.status : "blocked").toBe("blocked");
  expect((compiled.ok ? compiled.report.diagnostics : compiled.diagnostics).map(d => d.code)).toContain(code);
};

function setup(owner: "standalone" | "primary" | "overlay", kind: "local" | "research") {
  const input = read(owner === "standalone" ? "visual-only-capture-still-25fps-default" : "narrated-image-still-holds");
  const { document, dependencies: deps } = input;
  const block = document.activeDraft.blocks[0]!;
  let payload: Visual;
  if (block.type === "visual_only") payload = block.payload;
  else if (block.type === "narration") {
    const slot = block.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture");
    payload = owner === "primary" ? slot.payload : block.overlayEvents[0]!.payload;
  } else throw new Error("fixture");
  const desc = deps.occurrenceResolutions.find(d => d.payloadId === payload.payloadId)!;
  const binding = deps.preparedMedia.find(b => b.requirementKey === desc.preparedMediaRequirementKey)!;
  const hash = desc.sourceSnapshot.contentHash;
  payload.pictureKind = "capture";
  payload.pageFraming = { startPercent: 0, endPercent: 100, target: { kind: "auto" } };
  const local: LocalPageCaptureIdentityV2 = {
    schema: "vera.local-page-capture.v1", projectId: document.projectId, captureId: id(100), revisionId: id(101),
    artifactId: id(102), rasterDigest: hash, byteLength: 100, provenanceId: id(103), provenanceDigest: digest("b"),
    profileId: id(104), profileVersion: 2, profileDigest: digest("c"), settingsDigest: digest("d"),
    width: 32, height: 24, viewportWidth: 32, viewportHeight: 24, deviceScaleFactor: 1,
    region: { x: 0, y: 0, width: 32, height: 24 }, committedAt: "2026-12-01T00:00:00.000Z",
    warningCodes: [], status: "ready",
  };
  const research: ResearchPageRevisionSourceV2 = {
    kind: "research_page_revision", researchProjectId: document.projectId, sourceId: id(105), pageId: id(106),
    revision: 1, revisionHash: digest("e"), captureId: id(107), rasterDigest: hash, width: 32, height: 24,
  };
  if (kind === "local") payload.source = { kind: "capture_revision", captureId: local.captureId, revisionId: local.revisionId, identity: local };
  else {
    payload.source = research;
    payload.pagePin = { schema: "vera.page-placement-pin.v1", placementId: payload.payloadId, pageId: research.pageId, revision: research.revision,
      revisionHash: research.revisionHash, captureId: research.captureId, placementVersion: 1, cuedGroupIds: [] };
  }
  const page = kind === "local" ? local : research;
  desc.selectedPage = structuredClone(page);
  binding.selectedPage = structuredClone(page);
  desc.logicalSourceBounds.endFrame = 1;
  desc.sourceFrameMap.decodedPackageFrameCount = 1;
  desc.occurrenceSourceInFrame = 0;
  binding.requestedRange.sourceInFrame = 0;
  binding.timeMapping.sourceOrigin = { numerator: 0, denominator: 1 };
  binding.timeMapping.sourceFrameMap = structuredClone(desc.sourceFrameMap);
  return { input, desc, binding, page };
}

describe("exact selected Page identity in compiler and media-needs", () => {
  for (const owner of ["standalone", "primary", "overlay"] as const) {
    for (const kind of ["local", "research"] as const) {
      it(`${owner} ${kind}: accepts exact revision and rejects same-byte substitutions, missing, wrong owner and digest`, () => {
        const { input, desc, binding, page } = setup(owner, kind);
        const planned = needs(input);
        expect(planned.ok, JSON.stringify(planned)).toBe(true);
        if (planned.ok) expect(planned.requirements.find(r => r.payloadId === desc.payloadId)?.selectedPage).toEqual(page);
        const compiled = compileTimelineV2(input.document, input.dependencies);
        expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
        if (compiled.ok) {
          expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
          const event = compiled.manifest.events.find(e => e.provenance.payloadId === desc.payloadId)!;
          expect(compiled.manifest.sources.find(s => s.id === event.provenance.sourceId)).toMatchObject({ selectedPage: page, originalHash: page.rasterDigest });
        }
        const wrong = "revisionId" in page ? { ...page, revisionId: id(108) } : { ...page, revision: 2 };
        desc.selectedPage = wrong;
        refusal(input, "MISSING_OCCURRENCE_BINDING");
        delete desc.selectedPage;
        refusal(input, "MISSING_OCCURRENCE_BINDING");
        desc.selectedPage = page;
        const correctOwner = desc.owner;
        desc.owner = { kind: "visual_only_block", blockId: id(109) };
        refusal(input, "MISSING_OCCURRENCE_BINDING");
        desc.owner = correctOwner;
        const correctHash = desc.sourceSnapshot.contentHash;
        desc.sourceSnapshot.contentHash = digest("f");
        refusal(input, "MISSING_OCCURRENCE_BINDING");
        desc.sourceSnapshot.contentHash = correctHash;
        binding.selectedPage = wrong;
        const rejected = compileTimelineV2(input.document, input.dependencies);
        expect(rejected.ok ? rejected.report.status : "blocked").toBe("blocked");
        expect((rejected.ok ? rejected.report.diagnostics : rejected.diagnostics).map(d => d.code)).toContain("PREPARATION_HASH_MISMATCH");
      });
    }
  }
});

it("plans a page saved in Research, but never builds its small overview in place of its strips", () => {
  const { input, desc, binding } = setup("standalone", "research");
  const block = input.document.activeDraft.blocks[0]!;
  if (block.type !== "visual_only") throw new Error("fixture");
  const page: ResearchSavedPageSourceV2 = { kind: "research_saved_page", researchProjectId: input.document.projectId, sourceId: id(105),
    savedPageId: id(106), savedPageDigest: digest("e"), pictureWidth: 2880, pictureHeight: 16_000,
    rasterDigest: desc.sourceSnapshot.contentHash, width: 32, height: 24 };
  delete block.payload.pagePin;
  block.payload.source = page;
  desc.selectedPage = page; binding.selectedPage = page;
  const planned = needs(input);
  expect(planned.ok, JSON.stringify(planned)).toBe(true);
  const compiled = compileTimelineV2(input.document, input.dependencies);
  expect(compiled.ok).toBe(false);
  expect(JSON.stringify(compiled)).toContain("needs its prepared pictures");
  // Framing is on the joined strips, not on the overview.
  const box = (y: number) => { block.payload.pageFraming = { startPercent: 0, endPercent: 100,
    target: { kind: "box", rect: { x: 100, y, width: 1920, height: 1080 } } }; };
  box(14_920); expect(needs(input).ok).toBe(true);
  box(14_921); expect(needs(input).ok).toBe(false);
});
