import type { NarratedVisualPayloadV2, StandaloneVisualPayloadV2, PageRasterRectV2, LocalPageCaptureIdentityV2, ResearchPageRevisionSourceV2 } from "./generated/contracts-v2.js";
import type { PagePlacementPin, PageRevision } from "./page-revision.js";
import type { SpotlightCue } from "./authoring-v2-spotlight-cues.js";

type Visual = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;

export function cuedPageGroups(cues: readonly SpotlightCue[]): string[] {
  return [...new Set(cues.flatMap(cue => cue.changes.map(change => change.groupId)))].sort();
}

/** After an actual validated cue edit, advance even if the group union is identical.
 * The service derives the old and new cues; a caller cannot choose this version.
 */
export function advancePageCuePin(pin: PagePlacementPin, revision: PageRevision, cues: readonly SpotlightCue[]): PagePlacementPin {
  if (pin.pageId !== revision.pageId || pin.revision !== revision.revision ||
      pin.revisionHash !== revision.revisionHash || pin.captureId !== revision.capture.captureId) {
    throw new Error("The pinned Page revision is unavailable.");
  }
  const cuedGroupIds = cuedPageGroups(cues);
  if (cuedGroupIds.some(id => !revision.groups.some(group => group.id === id))) {
    throw new Error("A cue references a group missing from the pinned Page revision.");
  }
  if (!Number.isSafeInteger(pin.placementVersion) || pin.placementVersion < 1 ||
      pin.placementVersion >= Number.MAX_SAFE_INTEGER) {
    throw new Error("Page placement version exhausted.");
  }
  return { ...pin, cuedGroupIds, placementVersion: pin.placementVersion + 1 };
}

function inside(rect: PageRasterRectV2, width: number, height: number): boolean {
  return rect.x <= width - rect.width && rect.y <= height - rect.height;
}

/** Structural consistency only. Authorization and exact raster/group verification are
 * server-side command/read responsibilities, never inferred from document fields.
 */
export function pagePlacementProblem(payload: Visual, projectId: string): string | undefined {
  const { source, pagePin, pageCues, pageFraming } = payload;
  const identity = source.kind === "capture_revision" ? source.identity : undefined;
  const research = source.kind === "research_page_revision" ? source : undefined;
  if (!identity && !research) {
    return pagePin || pageCues || pageFraming ? "Page intent needs an exact selected Page source." : undefined;
  }
  if (payload.pictureKind !== "capture" || !pageFraming) return "Selected Pages require capture visuals and explicit framing.";
  const raster = identity ?? research!;
  if (pageFraming.target.kind === "box" && !inside(pageFraming.target.rect, raster.width, raster.height)) {
    return "Page framing box must be inside the pinned raster.";
  }
  if (identity) {
    if (source.kind !== "capture_revision" || identity.projectId !== projectId ||
        identity.captureId !== source.captureId || identity.revisionId !== source.revisionId) {
      return "Local capture identity must match the selected project, capture and revision.";
    }
    if (pagePin || pageCues || pageFraming.target.kind === "group") return "Local captures do not carry Research group intent.";
    if (!inside(identity.region, identity.width, identity.height) ||
        identity.width > identity.viewportWidth * identity.deviceScaleFactor ||
        identity.height > identity.viewportHeight * identity.deviceScaleFactor) {
      return "Local capture region or raster exceeds its recorded viewport.";
    }
    if (identity.status === "review_required" && (!identity.useDecisionId || identity.warningCodes.length === 0) ||
        identity.status === "ready" && (identity.warningCodes.length > 0 || identity.useDecisionId !== undefined)) {
      return "Capture warnings require an exact reviewed-use decision.";
    }
    return undefined;
  }
  if (!research || !pagePin || pagePin.placementId !== payload.payloadId ||
      pagePin.pageId !== research.pageId || pagePin.captureId !== research.captureId ||
      pagePin.revision !== research.revision || pagePin.revisionHash !== research.revisionHash) {
    return "Research Page pin must identify this placement and its exact selected revision.";
  }
  const cues = pageCues ?? [];
  const union = cuedPageGroups(cues);
  if (union.length !== pagePin.cuedGroupIds.length || union.some(id => !pagePin.cuedGroupIds.includes(id))) {
    return "Research Page pin must include every saved cue group, including inactive changes.";
  }
  if (new Set(cues.map(cue => cue.id)).size !== cues.length ||
      new Set(cues.map(cue => cue.anchor.tokenId)).size !== cues.length ||
      cues.some(cue => new Set(cue.changes.map(change => change.groupId)).size !== cue.changes.length)) {
    return "Saved Page cues need distinct cue IDs, words and group changes.";
  }
  return undefined;
}

/** A legacy URL/capture has no explicit saved revision identity. */
export function selectedPageIdentity(payload: Visual): LocalPageCaptureIdentityV2 | ResearchPageRevisionSourceV2 | undefined {
  const source = payload.source;
  return source.kind === "research_page_revision" ? source : source.kind === "capture_revision" ? source.identity : undefined;
}
