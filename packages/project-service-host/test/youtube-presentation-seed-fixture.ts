// Separate, disposable fidelity host only. Reuse the same contract, media
// proof and raster helpers as the real-host presentation regression.
import { isDeepStrictEqual } from "node:util";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createResearchClient, type ResearchCutTranscriptClock } from "@vera/contracts/research-clip-client";
import { createResearchClipOccurrenceV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { ResearchFrameBindingV2, ScriptDocumentV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import { researchCandidate, researchId, researchNote, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import type { QaHostInfrastructure } from "../src/serve.js";
import { makeResearchBindingProofMedia } from "./research-binding-proof-media.js";
import { captureFixture } from "./youtube-presentation-capture-fixture.js";

const projectId = researchId(168300);
const rowId = researchId(168301);
const payloadId = researchId(168302);
const candidate = researchCandidate();
export const presentationSeedClock: Omit<ResearchCutTranscriptClock, "mediaSha256"> = {
  schemaVersion: 1, transcriptVersionId: researchId(168303),
  trackId: candidate.selection.trackId, trackVersion: 4,
  trackContentSha256: "b".repeat(64), alignmentFingerprint: "c".repeat(64),
  alignmentAudioSha256: "sha256:" + "d".repeat(64),
  firstFrame: { numerator: 2, denominator: 1 },
  frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8,
};
const clock = presentationSeedClock;
const tokenId = researchId(168304);
const lastTokenId = researchId(168308);

export function presentationSeedHighlights(): YouTubePresentationV2["groups"] {
  const { transcriptVersionId, trackId, trackVersion } = clock;
  const on = { ref: { transcriptVersionId, trackId, trackVersion, tokenId }, text: "Again", ordinal: 0 };
  const off = { ref: { transcriptVersionId, trackId, trackVersion, tokenId: lastTokenId }, text: "Today", ordinal: 1 };
  return [
    { id: researchId(168320), on, off, fadeInSeconds: 0.1, fadeOutSeconds: 0.1,
      boxes: [{ id: researchId(168321), x: 120, y: 280, width: 410, height: 260 }] },
    { id: researchId(168322), on, fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: researchId(168323), x: 680, y: 580, width: 430, height: 200 }] },
  ];
}

export function presentationSeedDocument(binding: ResearchFrameBindingV2, source = candidate, highlights = false): ScriptDocumentV2 {
  const row = createResearchClipOccurrenceV2({
    rowId, payloadId, orderKey: "clip", candidate: source, frameBinding: binding,
    selectedRange: { startFrame: 1, endFrame: highlights ? 7 : 3 },
  });
  row.payload.audioPolicy = "full";
  const narration = researchNote(168310);
  delete narration.plainDirection;
  narration.tokens.forEach(token => { token.spoken = true; });
  const document: ScriptDocumentV2 = {
    schemaVersion: "script-document/v2", id: researchId(168305), projectId,
    title: "Synthetic YouTube presentation", activeDraft: { blocks: [narration, row], supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "0".repeat(64),
  };
  const validation = validateScriptDocumentV2(document);
  if (!validation.valid) throw new Error("Invalid presentation seed: " + JSON.stringify(validation));
  return document;
}

export function presentationSeedCatalog(clips: { id: string }[] = [candidate], source = candidate, highlights = false): NonNullable<QaHostInfrastructure["researchCatalog"]> {
  const project = "/api/projects/" + candidate.projectId;
  // Use the real Research client and its clock/word matching, not a
  // precomputed presentation projection or browser-injected timing.
  const client = createResearchClient({ bearer: "synthetic-presentation-only", request: input => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    if (pathname === "/api/projects") return Promise.resolve(Response.json([{ id: candidate.projectId, name: "Synthetic Research" }]));
    if (pathname === "/api/authoring/projects/" + candidate.projectId + "/clip-catalog") {
      return Promise.resolve(Response.json({ projectId: candidate.projectId, clips, nextCursor: null, syncCursor: "123" }));
    }
    const clip = clips.find(({ id }) => pathname === project + "/clips/" + id);
    if (clip) return Promise.resolve(Response.json(clip));
    if (pathname === project + "/videos/" + candidate.catalogVideoId + "/transcript") {
      return Promise.resolve(Response.json({
        schemaVersion: 1, catalogState: "active_verified", transcriptVersionId: clock.transcriptVersionId,
        projectId: candidate.projectId, catalogVideoId: candidate.catalogVideoId, youtubeVideoId: source.video.youtubeVideoId,
        english: {
          track: { id: clock.trackId, version: clock.trackVersion, videoId: source.video.youtubeVideoId,
            contentSha256: clock.trackContentSha256, alignment: { fingerprint: clock.alignmentFingerprint,
              audio: { hash: clock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 64000 } } },
          segments: [
            { id: candidate.selection.firstSegmentId, trackId: clock.trackId, startMs: 1000, endMs: 2000, text: "First cue" },
            { id: candidate.selection.lastSegmentId, trackId: clock.trackId, startMs: 2000, endMs: 4000, text: "Second cue" },
          ],
          tokens: [
            { id: tokenId, segmentId: candidate.selection.lastSegmentId,
              startMs: 2010, endMs: 2040, text: "Again", alignmentStatus: "acoustic" },
            ...(highlights ? [{ id: lastTokenId, segmentId: candidate.selection.lastSegmentId,
              startMs: 2180, endMs: 2210, text: "Today", alignmentStatus: "acoustic" }] : []),
          ],
        },
      }));
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  } });
  return { ...client, quotePicture: () => Promise.resolve(null), quoteThumbnail: () => Promise.resolve(null), retainedQuotePicture: () => Promise.resolve(null) };
}

export function presentationSeedPorts(document: ScriptDocumentV2) {
  const raster = captureFixture({ captureId: researchId(168306), revisionId: researchId(168307), rasterDigest: "sha256:" + "a".repeat(64) });
  const pins = { capture: raster.pin, template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: "sha256:" + "a".repeat(64) } };
  const original = document.activeDraft.blocks.find(b => b.type === "visual_only");
  const owns = (doc: ScriptDocumentV2, row: string, payload: string) =>
    doc.projectId === projectId && doc.id === document.id && row === rowId && payload === payloadId &&
    doc.activeDraft.blocks.some(block => block.type === "visual_only" && block.id === row &&
      block.payload.payloadId === payload && isDeepStrictEqual(block.researchClip, original?.researchClip));
  const youtubePresentationSelection: NonNullable<QaHostInfrastructure["youtubePresentationSelection"]> =
    (doc, row, payload) => Promise.resolve(owns(doc, row, payload) ? pins : undefined);
  const youtubePresentationCapture: NonNullable<QaHostInfrastructure["youtubePresentationCapture"]> =
    (doc, row, payload, pin, signal) => Promise.resolve().then(() => {
      signal.throwIfAborted();
      return owns(doc, row, payload) && isDeepStrictEqual(pin, raster.pin) ? raster : undefined;
    });
  return { youtubePresentationSelection, youtubePresentationCapture };
}

export async function createPresentationSeed(root: string, source = candidate, highlights = false): Promise<{
  document: ScriptDocumentV2;
  infrastructure: Pick<QaHostInfrastructure, "researchMedia" | "researchCatalog" | "youtubePresentationSelection" | "youtubePresentationCapture">;
}> {
  const snapshot = { ...researchOccurrence(168301, false).researchClip!, video: source.video };
  const proof = await makeResearchBindingProofMedia(root, snapshot, rowId, payloadId, clock, { numerator: -1, denominator: 2 });
  const mediaRoot = join(root, "project");
  const version = join(mediaRoot, "Research Clips", candidate.id, String(candidate.version));
  await mkdir(version, { recursive: true });
  await rename(proof.folder, join(version, proof.digest.replace("sha256:", "")));
  const document = presentationSeedDocument(proof.binding, source, highlights);
  const researchMedia = { projectId, mediaRoot, python: proof.python,
    cwd: fileURLToPath(new URL("../../../", import.meta.url)), exportRoot: join(root, "unused-export") };
  return { document, infrastructure: {
    researchMedia, researchCatalog: presentationSeedCatalog([source], source, highlights), ...presentationSeedPorts(document),
  } };
}
