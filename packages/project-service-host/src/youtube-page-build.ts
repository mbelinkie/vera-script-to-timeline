import { CaptureServiceError, prepareYouTubePageComposites, type CaptureService } from "@vera/public-page-capture";
import { findYouTubePresentationOwnerV2 } from "@vera/contracts/authoring-v2";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import { ProjectAuthError } from "@vera/project-authorization";
import type { PrepareFrozenPageInputs } from "@vera/project-builds";
import { effectiveSettings, ResearchReadDeniedError, videoFormatTimeline } from "@vera/project-documents";

import type { AuthoringResearchAccess } from "./authoring.js";
import { readYouTubePresentationEvidence, type ResearchMediaConfig } from "./research-media-authoring.js";
import type { PresentationReadPort } from "./youtube-presentation-projection.js";

type Input = Parameters<PrepareFrozenPageInputs>[0];
export type FrozenWatchPagePreparer = (input: Input, root: () => Promise<string>) => ReturnType<PrepareFrozenPageInputs>;

export function frozenWatchPagePreparer(ports: {
  researchFor: (principal: Input["principal"]) => Promise<AuthoringResearchAccess | undefined>;
  mediaFor: (projectId: string) => ResearchMediaConfig | undefined;
  capture?: CaptureService;
  readCapture?: NonNullable<PresentationReadPort["readCapture"]>;
}): FrozenWatchPagePreparer {
  return async ({ document, payloadId, projectId, principal, settings, signal }, root) => {
    const row = document.activeDraft.blocks.find(block =>
      (!("resolveCut" in block) || !block.resolveCut) && findYouTubePresentationOwnerV2(document, block.id, payloadId));
    const owner = row && findYouTubePresentationOwnerV2(document, row.id, payloadId);
    const state = owner?.payload.youtubePresentation;
    if (!row || !owner || !state?.enabled || owner.payload.pictureKind !== "clip") return undefined;
    const { frameRate } = videoFormatTimeline(effectiveSettings(settings).videoFormat);
    const projectRoot = await root();
    const evidence = async () => {
      const config = ports.mediaFor(projectId);
      if (!config) return undefined;
      try {
        const research = await ports.researchFor(principal);
        return research && await readYouTubePresentationEvidence(research, config, document, row.id, payloadId, signal,
          // Only grandfathered source cues need the Research word clock. The
          // frozen compiler derives narration cues from its own verified maps.
          { includeTiming: Boolean(state.frames.length || state.groups.length) });
      } catch (error) {
        signal.throwIfAborted();
        // A missing local cut makes the media worker exit with a numeric code.
        if (error instanceof ResearchReadError || error instanceof ResearchReadDeniedError ||
            error instanceof ProjectAuthError || (error instanceof Error && "code" in error && typeof error.code === "number"))
          return undefined;
        throw error;
      }
    };
    let checked: Awaited<ReturnType<typeof evidence>>;
    const result = await prepareYouTubePageComposites(document, {
      projectId, projectRoot, frameRate, signal, onlyPayloadId: payloadId,
      readClip: async () => {
        checked = await evidence();
        return checked?.clip ?? { size: null, frameRate };
      },
      readTiming: () => Promise.resolve(checked?.timing ?? { status: "unavailable", reason: "unbound_range" }),
      readCapture: async (script, rowId, id, pin, abort) => {
        try {
          if (ports.readCapture) return await ports.readCapture(script, rowId, id, pin, abort);
          const png = await ports.capture?.readSavedWatchPage({
            kind: "draft_occurrence", projectId, resourceId: script.id,
            resourceVersionDigest: script.liveContentHash, occurrenceId: id,
          }, principal, pin, owner.researchClip.video.youtubeVideoId);
          return png && { pin, png };
        } catch (error) {
          abort.throwIfAborted();
          if (error instanceof CaptureServiceError || error instanceof ProjectAuthError) return undefined;
          throw error;
        }
      },
    });
    const page = result.youtubePages[0];
    if (page) return { projectRoot, handoff: { youtubePage: page, rasterPath: result.pages[0]!.rasterPath } };
    // Carry only the prepared occurrence. The agent applies it to its frozen
    // copy without replacing other page occurrences already prepared there.
    const projected = result.document.activeDraft.blocks.find(block => block.id === row.id);
    if (projected?.type === "visual_only") {
      const visual = [projected, ...projected.additionalVisuals ?? []].find(item => item.payload.payloadId === payloadId)!;
      return { projectRoot, handoff: { youtubeSlate: {
        payload: visual.payload, timing: visual.visualOnlyTiming, sourceRateUnknown: !checked?.clip,
      } } };
    }
    const slot = projected?.type === "narration" && projected.primaryVisualSequence?.slots.find(item =>
      item.kind === "content" && item.payload.kind === "visual" && item.payload.payloadId === payloadId);
    if (slot && slot.kind === "content") return { projectRoot, handoff: { youtubeSlate: { payload: slot.payload } } };
    throw new Error("Prepared YouTube occurrence missing.");
  };
}
