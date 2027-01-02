import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { transcriptResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { defaultWordlessHoldV2, snapshotResearchCandidateV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { resolveAuthoringRecordGeometryV2, sourceDurationV2 } from "@vera/contracts/compiler-core-v2";
import { findFootageReplacementTargetV2, replaceResearchClipV2,
  type VerifiedFootageReplacementV2 } from "@vera/contracts/research-clip-replacement";
import type { CompilerDependenciesV2, RationalTime, ScriptDocumentV2 } from "@vera/contracts/v2";

import type { FootageReplacementRequest } from "@vera/project-documents";
import type { AuthoringResearchAccess } from "./authoring.js";
import { resolveResearchMedia, type ResearchMediaConfig } from "./research-media-authoring.js";

const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const refuse = (message: string, status = 422) => reply(status, { ok: false, diagnostics: [{ message }] });
const stale = () => refuse("The saved script changed. Reopen it before replacing footage.", 409);

export async function authorizedResearchClip(research: AuthoringResearchAccess, projectId: string, clipId: string) {
  const projects = await research.catalog.projects();
  if (!projects.some(({ id }) => id.toLowerCase() === projectId.toLowerCase())) return null;
  return research.catalog.clip(projectId, clipId);
}

async function verifyNarrationAudio(directory: string, dependencies: CompilerDependenciesV2, rowId: string) {
  const map = [...dependencies.narrationTimingMaps, ...dependencies.narrationBoundaryEvidence ?? []]
    .find((item) => item.blockId === rowId);
  if (!map) return false;
  const paths = JSON.parse(await readFile(join(directory, "media-paths.json"), "utf8")) as Record<string, unknown>;
  const audio = paths[`source:${map.narrationAssetId}`];
  if (typeof audio !== "string" || !isAbsolute(audio)) return false;
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(audio) as AsyncIterable<Buffer>) hash.update(bytes);
  return `sha256:${hash.digest("hex")}` === map.audioHash;
}

export async function prepareResearchReplacement(
  request: FootageReplacementRequest, media: ResearchMediaConfig, research: AuthoringResearchAccess,
  read: () => Promise<Response>, projectHoldMs: () => Promise<number>,
): Promise<Response | VerifiedFootageReplacementV2> {
  const saved = await read();
  if (!saved.ok) return saved;
  type Head = { document: ScriptDocumentV2; revision: number; digest: string };
  const matches = (head: Head) => head.revision === request.expectedRevision && head.digest === request.expectedDigest &&
    head.document.projectId === request.timelineProjectId && (head.document.rowEditRevision ?? 0) === request.expectedRowEditRevision;
  const head = await saved.json() as Head;
  if (!matches(head)) return stale();
  const target = findFootageReplacementTargetV2(head.document, request.target);
  if (!target) return refuse("This Footage card changed or has no replaceable placement.", 409);
  const candidate = await authorizedResearchClip(research, request.researchProjectId, request.clipId);
  if (!candidate) return refuse("You no longer have access to this Library project.", 403);
  const pin = snapshotResearchCandidateV2(candidate);
  if (pin.clipId !== request.clipId || pin.researchProjectId !== request.researchProjectId ||
      pin.clipVersion !== request.clipVersion) return refuse("The Library clip changed. Choose it again.", 409);

  let duration: RationalTime;
  let geometry: ReturnType<typeof resolveAuthoringRecordGeometryV2> = null;
  let defaultHoldMs: number | undefined;
  if (target.kind === "anchored") {
    const directory = media.preparedInputs;
    if (directory) {
      try {
        const [dependencies, basis] = await Promise.all([
          readFile(join(directory, "compiler-dependencies.json"), "utf8").then(JSON.parse) as Promise<unknown>,
          readFile(join(directory, "script.json"), "utf8").then(JSON.parse) as Promise<unknown>,
        ]);
        if (validateScriptDocumentV2(basis).valid) {
          geometry = resolveAuthoringRecordGeometryV2(head.document, dependencies, target.row.id, basis as ScriptDocumentV2);
        }
        if (geometry && !await verifyNarrationAudio(directory, geometry.dependencies, target.row.id)) geometry = null;
      } catch { geometry = null; }
    }
    const range = geometry?.ranges.get(target.slot.id);
    if (!geometry || !range) return refuse(directory
      ? "Current verified narration timing is required to replace this Footage card."
      : "This Footage card can't be swapped until the script has recorded narration. Remove the card, then place the new clip on the same words.");
    duration = sourceDurationV2(range.endFrame - range.startFrame, geometry.dependencies.timeline.frameRate);
  } else {
    const timing = target.visual.visualOnlyTiming;
    if (timing.placementDuration) duration = timing.placementDuration;
    else if (timing.selectedSourceRange) {
      const oldPin = transcriptResearchClipV2(target.visual.researchClip);
      if (!oldPin) return refuse("The original Footage card's exact duration is unavailable.");
      const old = await authorizedResearchClip(research, oldPin.researchProjectId, oldPin.clipId);
      if (!old || !isDeepStrictEqual(snapshotResearchCandidateV2(old), oldPin)) {
        return refuse("The original Footage card's exact duration is unavailable.");
      }
      const verified = await resolveResearchMedia(media, oldPin, target.row.id, request.target.payloadId, false);
      if (!isDeepStrictEqual(verified.binding, target.visual.frameBinding)) {
        return refuse("The original Footage card's exact duration is unavailable.");
      }
      duration = sourceDurationV2(timing.selectedSourceRange.durationFrames, verified.descriptor.logicalSourceBounds.frameRate);
    } else {
      const hold = timing.durationOverrideMs ?? (defaultHoldMs = defaultWordlessHoldV2(target.row, await projectHoldMs()));
      duration = sourceDurationV2(hold, { numerator: 1000, denominator: 1 });
    }
  }
  const incoming = await resolveResearchMedia(media, pin, target.row.id, request.target.payloadId, true);
  const result = replaceResearchClipV2(head.document, request.target, candidate, incoming.binding,
    incoming.descriptor.logicalSourceBounds.frameRate, duration);
  if (!result) return refuse("This Library clip is too short to cover the existing Footage placement.");
  if (!result.ok) return reply(422, result);
  if (target.kind === "anchored" && geometry) {
    const next = structuredClone(geometry.dependencies);
    const sourceFrames = findFootageReplacementTargetV2(result.document, {
      ...request.target, rowVersion: request.target.rowVersion + 1,
    });
    if (sourceFrames?.kind !== "anchored" || !sourceFrames.payload.selectedSourceRange) return stale();
    const selected = sourceFrames.payload.selectedSourceRange;
    next.occurrenceResolutions = next.occurrenceResolutions.filter((item) => item.payloadId !== request.target.payloadId);
    next.occurrenceResolutions.push({
      ...incoming.descriptor, owner: { kind: "primary_slot", sequenceId: target.sequence.id, slotId: target.slot.id },
      occurrenceSourceInFrame: selected.startFrame,
      selectedSourceRange: { startFrame: selected.startFrame, endFrame: selected.startFrame + selected.durationFrames },
    });
    const resolved = resolveAuthoringRecordGeometryV2(result.document, next, target.row.id, head.document);
    if (!resolved || !isDeepStrictEqual(resolved.ranges, geometry.ranges)) {
      return refuse("This clip would move an existing picture cut. The Footage card was kept.");
    }
  }
  const current = await authorizedResearchClip(research, request.researchProjectId, request.clipId);
  if (!current || !isDeepStrictEqual(snapshotResearchCandidateV2(current), pin)) {
    return refuse("The Library clip changed. Choose it again.", 409);
  }
  await research.authorizeTimelineProject(request.timelineProjectId, "edit_document");
  const latest = await read();
  if (!latest.ok) return latest;
  if (!matches(await latest.json() as Head)) return stale();
  if (target.kind === "wordless" && defaultHoldMs !== undefined &&
      defaultHoldMs !== defaultWordlessHoldV2(target.row, await projectHoldMs())) return stale();
  return { target: request.target, candidate, binding: incoming.binding,
    sourceRate: incoming.descriptor.logicalSourceBounds.frameRate, duration };
}
