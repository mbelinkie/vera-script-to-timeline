import type { ProjectTransitionsV2, ScriptDocumentV2, ScriptSettings } from "./generated/contracts-v2.js";
import { rowTransitionDividerV2 } from "./authoring-v2-row-transitions.js";
import type { V2Rate, V2TransitionAlignment } from "./transition-boundary-v2.js";

/** Stable chooser keys, independent of localized labels and signed runtime fingerprints. */
export const CROSS_DISSOLVE_MENU_ID = "resolve/native/simple/cross-dissolve";
export const EDGE_WIPE_MENU_ID = "resolve/native/simple/13";
/** Resolve's own Pan Left. This is also its id in the Resolve check (resolve_inventory.py),
 * so a computer without it, or a passed test of it, is recognized. */
export const SWISH_MENU_ID = "resolve/fusion/transition/pan-left-26f060971b70";
/** Resolve placed exactly 6 and exactly 16 frames (#2557). Only even lengths between are offered. */
export const SWISH_FRAMES = { shortest: 6, longest: 16, default: 16 } as const;

export const TRANSITION_MENU_BUILDS_V2 = {
  crossDissolve: ["21.1.1.10", "21.2.0.6", "21.2.1.7"],
  openingFade: ["21.1.1.10", "21.2.0.6", "21.2.1.7"],
  edgeWipe: ["21.2.0.6", "21.2.1.7"],
  swish: ["21.2.1.7"],
  restrictedCrossDissolve: ["21.2.0.6", "21.2.1.7"],
} as const;

export interface TransitionMenuDescriptorV2 {
  readonly id: string;
  readonly effect: "Cross Dissolve" | "Edge Wipe" | "Swish";
  readonly category: "simple" | "fusion";
  readonly sourceIdentity: string;
  readonly fingerprint: string;
  readonly route: "direct_add_transition" | "seeded_native_otio";
}

const catalog = [
  {
    id: CROSS_DISSOLVE_MENU_ID, effect: "Cross Dissolve", category: "simple",
    sourceIdentity: "resolve/native/simple/Cross Dissolve",
    fingerprint: "issue-292/studio-21.1.1.10/native-simple-cross-dissolve",
    route: "direct_add_transition",
  },
  {
    id: EDGE_WIPE_MENU_ID, effect: "Edge Wipe", category: "simple",
    sourceIdentity: "resolve/native/simple/13",
    fingerprint: "issue-1034/studio-21.2.0.6/native-simple-edge-wipe",
    route: "seeded_native_otio",
  },
  {
    id: SWISH_MENU_ID, effect: "Swish", category: "fusion",
    sourceIdentity: "resolve/fusion/Pan Left",
    fingerprint: "issue-2557/studio-21.2.1.7/fusion-pan-left-motion-blur",
    route: "direct_add_transition",
  },
] as const satisfies readonly TransitionMenuDescriptorV2[];

/** The length a new use of an effect starts at, until the project saves its own. */
export function transitionStartingFramesV2(id: string): number {
  return id === EDGE_WIPE_MENU_ID ? 24 : id === SWISH_MENU_ID ? SWISH_FRAMES.default : 12;
}

/** Swish has one measured shape, whichever way the host learned what fits. */
export function swishSettingsProblemV2(request: TransitionMenuRequestV2): string | null {
  const { placement, durationFrames, alignment, angle } = request;
  return placement === "adjacent" && alignment === "center" && angle === undefined &&
    Number.isSafeInteger(durationFrames) && durationFrames % 2 === 0 &&
    durationFrames >= SWISH_FRAMES.shortest && durationFrames <= SWISH_FRAMES.longest ? null
    : `Swish needs an even length from ${SWISH_FRAMES.shortest} to ${SWISH_FRAMES.longest} frames, centered on a cut between two rows.`;
}

/** Legacy documents did not curate the menu. Never persist this default on read. */
export function transitionMenuIdsV2(settings: ScriptSettings | undefined): string[] {
  return [...(settings?.transitionMenu ?? [CROSS_DISSOLVE_MENU_ID])];
}

export const TRANSITION_DEFAULT_LABELS = {
  presenterToBroll: "Presenter to B-roll",
  brollToPresenter: "B-roll to Presenter",
  brollToBroll: "B-roll to B-roll",
} as const;
type TransitionDefault = keyof typeof TRANSITION_DEFAULT_LABELS;
type TransitionRow = NonNullable<ReturnType<typeof rowTransitionDividerV2>>["to"];

export function projectTransitionsV2(saved: ProjectTransitionsV2 | undefined, legacy?: ScriptSettings): ProjectTransitionsV2 {
  return saved ?? {
    entries: transitionMenuIdsV2(legacy).map(id => ({ id, startingDurationFrames: transitionStartingFramesV2(id) })),
    defaults: { presenterToBroll: null, brollToPresenter: null, brollToBroll: null },
  };
}

export function rowTransitionDefaultV2(document: ScriptDocumentV2, fromRowId: string | undefined, toRowId: string): TransitionDefault | undefined {
  const divider = rowTransitionDividerV2(document.activeDraft.blocks, fromRowId, toRowId);
  if (!divider?.from) return undefined;

  const edge = (row: TransitionRow, side: "start" | "end") => {
    if (row.type === "visual_only") return "broll";
    if (row.type !== "narration" || row.state !== "active" || row.plainDirection) return undefined;
    const slots = row.primaryVisualSequence?.slots;
    const slot = side === "start" ? slots?.[0] : slots?.at(-1);
    const content = slot?.kind === "return" ? slots?.find(candidate => candidate.id === slot.parentSlotId) : slot;
    if (content?.kind !== "content" || content.payload.kind === "undefined") return undefined;
    return content.payload.kind === "on_camera" ? "presenter" : "broll";
  };
  const outgoing = edge(divider.from, "end");
  const incoming = edge(divider.to, "start");
  if (outgoing === "presenter" && incoming === "broll") return "presenterToBroll";
  if (outgoing === "broll" && incoming === "presenter") return "brollToPresenter";
  if (outgoing === "broll" && incoming === "broll") return "brollToBroll";
  return undefined;
}

/** Called when the user opens Apply Transition. A plain boundary still starts as Cut. */
export function transitionPrefillV2(
  project: ProjectTransitionsV2,
  boundary: TransitionDefault | undefined,
) {
  const id = boundary === undefined ? null : project.defaults[boundary];
  return id === null ? null : project.entries.find(entry => entry.id === id) ?? null;
}

/** Exact ordered basis for a stale confirmation; order is not set equality. */
export function sameTransitionMenuOrderV2(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/** Reorders may retain unavailable or unknown saved members, never introduce them. */
export function isTransitionMenuReorderV2(before: readonly string[], after: readonly string[]): boolean {
  const previous = new Set(before);
  return previous.size === before.length && after.length === before.length &&
    new Set(after).size === after.length && after.every((id) => previous.has(id));
}

export function transitionMenuDescriptorV2(id: string): TransitionMenuDescriptorV2 | undefined {
  const descriptor = catalog.find((entry) => entry.id === id);
  return descriptor && { ...descriptor };
}

/** An exact authored name is meaningful only within the existing native compiler contract. */
export function transitionMenuIdForEffectV2(effect: string): string | undefined {
  return catalog.find((entry) => entry.effect === effect)?.id;
}

export function transitionMenuUsesV2(document: ScriptDocumentV2, id: string) {
  const descriptor = transitionMenuDescriptorV2(id);
  // Include parked and needs_review occurrences, not just visible Draft dividers.
  return descriptor ? (document.rowTransitions ?? []).filter((pair) => pair.effect === descriptor.effect) : [];
}

/** Host-attested facts, never browser-supplied or inferred from an installed effect name.
 * Composition facts refer to the candidate Build, excluding transition mixing (checked
 * separately against candidate applied effects). Missing facts fail closed.
 */
export interface TransitionBuildTargetV2 {
  readonly edition: "studio" | "free";
  readonly build: string;
  readonly selectedIdentityVerified: boolean;
  readonly scripting: "Local" | "Network" | "unavailable";
  readonly route: "qualified_external_cli" | "other";
  readonly freshProject: boolean;
  readonly frameRate: V2Rate;
  /** No incompatible whole-timeline OTIO route for direct transitions. */
  readonly directCompositionQualified: boolean;
  /** Frame-zero picture/narration only, video/audio sources, mono narration,
   * no gain, bar removal, or other native OTIO treatment (workflow_v2.py). */
  readonly edgeWipeCompositionQualified: boolean;
}

export type TransitionAvailabilityV2 =
  | { available: true }
  | { available: false; reason: string };

const available = (): TransitionAvailabilityV2 => ({ available: true });
const unavailable = (reason: string): TransitionAvailabilityV2 => ({ available: false, reason });

/** Catalog-level support, not permission to apply any duration or geometry. */
export function transitionMenuAvailabilityV2(
  id: string, target?: TransitionBuildTargetV2, authoringWithoutTarget = false,
): TransitionAvailabilityV2 {
  return availabilityForPlacement(id, target, undefined, authoringWithoutTarget);
}

function availabilityForPlacement(
  id: string, target?: TransitionBuildTargetV2, placement?: TransitionMenuRequestV2["placement"], authoringWithoutTarget = false,
): TransitionAvailabilityV2 {
  const descriptor = transitionMenuDescriptorV2(id);
  if (!descriptor) return unavailable("Unknown or ambiguous verified transition identity.");
  if (!target) return authoringWithoutTarget ? available() : unavailable("Qualified Resolve Build target is not known.");
  if (target.edition !== "studio" || target.selectedIdentityVerified !== true ||
      target.scripting !== "Local" || target.route !== "qualified_external_cli" ||
      target.freshProject !== true || target.frameRate?.numerator !== 24 || target.frameRate?.denominator !== 1) {
    return unavailable("Requires a verified Studio target, fresh 24 fps Build and qualified Local CLI scripting.");
  }
  if (id === EDGE_WIPE_MENU_ID) {
    if (!TRANSITION_MENU_BUILDS_V2.edgeWipe.some(build => build === target.build) || target.edgeWipeCompositionQualified !== true) {
      return unavailable("Edge Wipe requires Studio 21.2.0 build 6 or 21.2.1 build 7 and a qualified picture-and-narration OTIO Build without black-bar removal.");
    }
  } else if (id === SWISH_MENU_ID) {
    if (!TRANSITION_MENU_BUILDS_V2.swish.some(build => build === target.build) || target.directCompositionQualified !== true) {
      return unavailable("Swish requires Studio 21.2.1 build 7 and a qualified direct Build.");
    }
  } else {
    const qualified =
      (placement !== "opening" && TRANSITION_MENU_BUILDS_V2.crossDissolve.some(build => build === target.build)) ||
      (placement !== "adjacent" && TRANSITION_MENU_BUILDS_V2.openingFade.some(build => build === target.build));
    if (!qualified || target.directCompositionQualified !== true) {
      return unavailable("Cross Dissolve requires a qualified Studio 21.1.1 build 10, 21.2.0 build 6, or 21.2.1 build 7 direct Build.");
    }
    if (target.build === "21.2.1.7" && target.edgeWipeCompositionQualified !== true) {
      return unavailable("Cross Dissolve on Studio 21.2.1 build 7 requires a plain picture-and-narration Build.");
    }
  }
  return available();
}

export interface TransitionMenuProjectionEntryV2 {
  id: string;
  descriptor?: TransitionMenuDescriptorV2;
  availability: TransitionAvailabilityV2;
}

/** Preserve saved order, including unknown future IDs; separately list known missing entries.
 * Cut is always a separate action, never saved as a menu member.
 */
export function projectTransitionMenuV2(settings: ScriptSettings | undefined, target?: TransitionBuildTargetV2, authoringWithoutTarget = false) {
  const ids = transitionMenuIdsV2(settings);
  const entry = (id: string): TransitionMenuProjectionEntryV2 => {
    const descriptor = transitionMenuDescriptorV2(id);
    return { id, ...(descriptor ? { descriptor } : {}), availability: transitionMenuAvailabilityV2(id, target, authoringWithoutTarget) };
  };
  return { inMenu: ids.map(entry), outsideMenu: catalog.filter((item) => !ids.includes(item.id)).map((item) => entry(item.id)) };
}

export interface TransitionMenuRequestV2 {
  readonly placement: "opening" | "adjacent";
  readonly durationFrames: number;
  readonly alignment: V2TransitionAlignment;
  readonly angle?: number;
}

/** Exact new-selection qualification. Geometry, handles and overlap must still be
 * checked by the trusted compiler resolver. otherAppliedEffects describes the
 * proposed Build excluding this occurrence, not the saved menu membership.
 */
export function transitionMenuRequestAvailabilityV2(
  id: string, target: TransitionBuildTargetV2 | undefined, request: TransitionMenuRequestV2,
  otherAppliedEffects: readonly string[],
  retainedNativeAngle = false, authoringWithoutTarget = false,
): TransitionAvailabilityV2 {
  const support = availabilityForPlacement(id, target, request.placement, authoringWithoutTarget);
  if (!support.available) return support;
  const descriptor = transitionMenuDescriptorV2(id)!;
  if (otherAppliedEffects.some((effect) => effect !== descriptor.effect && effect !== "cut")) {
    return unavailable("Mixed or unknown applied effects are not qualified on this Build route.");
  }
  const { placement, durationFrames, alignment, angle } = request;
  if (!Number.isSafeInteger(durationFrames) || durationFrames <= 0 || durationFrames % 2 !== 0 ||
      !["left", "center", "right"].includes(alignment) || !["opening", "adjacent"].includes(placement)) {
    return unavailable("Use positive even frame duration and a supported alignment and divider.");
  }
  if (id === EDGE_WIPE_MENU_ID) {
    return placement === "adjacent" && durationFrames === 24 && alignment === "center" && (angle === 180 || retainedNativeAngle && angle === 90)
      ? available() : unavailable("Edge Wipe requires an adjacent centered 24-frame cut with fixed Angle 180°.");
  }
  if (id === SWISH_MENU_ID) {
    const problem = swishSettingsProblemV2(request);
    return problem ? unavailable(problem) : available();
  }
  if (angle !== undefined) return unavailable("Cross Dissolve does not support Angle.");
  if (placement === "opening") {
    return durationFrames === 24 && alignment === "right"
      ? available() : unavailable("Opening fade requires 24 frames aligned right from frame zero.");
  }
  if (target && TRANSITION_MENU_BUILDS_V2.restrictedCrossDissolve.some(build => build === target.build) &&
      (durationFrames !== 24 || alignment !== "center")) {
    return unavailable("Studio 21.2.0 build 6 and 21.2.1 build 7 require an explicit centered 24-frame Cross Dissolve.");
  }
  return available();
}
