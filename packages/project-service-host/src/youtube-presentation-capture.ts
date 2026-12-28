import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { YOUTUBE_TEMPLATE_PLAYER } from "@vera/contracts/youtube-page-composite";
import { PAGE_HEIGHT, PAGE_WIDTH } from "@vera/contracts/youtube-presentation-evaluator";
import { CaptureServiceError, sha256, type CaptureService } from "@vera/public-page-capture";
import type { YouTubePresentationHostPort } from "./authoring.js";
import { presentationOwner } from "./youtube-presentation-projection.js";

// Pin the built-in layout used by the editor's legacy player fallback.
const packageDigest = sha256({ layout: "youtube-watch/v1", width: PAGE_WIDTH, height: PAGE_HEIGHT, player: YOUTUBE_TEMPLATE_PLAYER });
const template = { projectRevisionId: `revision_${packageDigest.slice(7, 31)}`, packageDigest };

function occurrence(document: ScriptDocumentV2, payloadId: string): DraftOccurrenceReference {
  return { kind: "draft_occurrence", projectId: document.projectId, resourceId: document.id,
    resourceVersionDigest: document.liveContentHash, occurrenceId: payloadId };
}

async function optionalCapture<T>(read: () => Promise<T>) {
  try { return await read(); }
  catch (error) {
    if (error instanceof CaptureServiceError && error.code === "resource_not_found") return undefined;
    throw error;
  }
}

export function createYouTubePresentationCapturePorts(service: CaptureService,
  principal: () => Promise<PrincipalRef>): Omit<YouTubePresentationHostPort, "save"> {
  return {
    selectedPins: (document, rowId, payloadId) => optionalCapture(async () => {
      const owner = presentationOwner(document, rowId, payloadId);
      if (!owner) return undefined;
      const selection = await service.findYouTubeWatchSelection(occurrence(document, payloadId), await principal(),
        { videoId: owner.researchClip.video.youtubeVideoId });
      return selection && { capture: selection.pin, template };
    }),
    readCapture: (document, _rowId, payloadId, pin, signal) => optionalCapture(async () => {
      signal.throwIfAborted();
      const actor = await principal();
      const selection = await service.findYouTubeWatchSelection(occurrence(document, payloadId), actor, { pin });
      if (!selection) return undefined;
      const raster = await service.readRasterArtifact(document.projectId, pin.revisionId, selection.reference, actor);
      signal.throwIfAborted();
      return { pin, png: raster.bytes };
    }),
    readMeasurements: (document, payloadId, pin) => optionalCapture(async () => {
      const actor = await principal();
      const current = occurrence(document, payloadId);
      const selection = await service.findYouTubeWatchSelection(current, actor, { pin });
      return await service.readYouTubeWatchMeasurements(pin, selection?.reference ?? current, actor);
    }),
  };
}
