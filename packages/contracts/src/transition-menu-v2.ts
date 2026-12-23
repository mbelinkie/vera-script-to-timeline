import type { ScriptDocumentV2, ScriptSettings } from "./generated/contracts-v2.js";
import type { V2Rate, V2TransitionAlignment } from "./transition-boundary-v2.js";

/** Stable chooser keys, independent of localized labels and signed runtime fingerprints. */
export const CROSS_DISSOLVE_MENU_ID = "resolve/native/simple/cross-dissolve";
export const EDGE_WIPE_MENU_ID = "resolve/native/simple/13";

export interface TransitionMenuDescriptorV2 {
  readonly id: string;
  readonly effect: "Cross Dissolve" | "Edge Wipe";
  readonly category: "simple";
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
] as const satisfies readonly TransitionMenuDescriptorV2[];

/** Every transition VERA can offer. */
export function transitionCatalogIdsV2(): readonly string[] {
  return catalog.map((entry) => entry.id);
}

/** Resolve builds on which VERA's own Build route was measured for each effect.
 * A test on someone's computer proves that Resolve accepts an effect there; it
 * does not widen what Build can place. */
const buildRouteVersions: Readonly<Record<string, readonly string[]>> = {
  [CROSS_DISSOLVE_MENU_ID]: ["21.1.1.10", "21.2.0.6"],
  [EDGE_WIPE_MENU_ID]: ["21.2.0.6"],
};

/** Empty when Build cannot place this transition on any Resolve build. */
export function transitionBuildRouteVersionsV2(id: string): readonly string[] {
  return Object.hasOwn(buildRouteVersions, id) ? [...buildRouteVersions[id]!] : [];
}

/** Legacy documents did not curate the menu. Never persist this default on read. */
export function transitionMenuIdsV2(settings: ScriptSettings | undefined): string[] {
  return [...(settings?.transitionMenu ?? [CROSS_DISSOLVE_MENU_ID])];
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
  /** What the building computer's own Resolve check found (#1317). When present
   * it decides which transitions are offered, and only the exact ids it lists as
   * selectable pass. Absent means no check was supplied: the rules above alone apply. */
  readonly testedTransitions?: readonly TestedTransitionV2[];
}

/** One transition's test result on one computer, as the server judged it. */
export interface TestedTransitionV2 {
  readonly id: string;
  readonly selectable: boolean;
  /** Why it can't be selected. Present whenever selectable is false. */
  readonly reason?: string;
}

export type TransitionAvailabilityV2 =
  | { available: true }
  | { available: false; reason: string };

const available = (): TransitionAvailabilityV2 => ({ available: true });
const unavailable = (reason: string): TransitionAvailabilityV2 => ({ available: false, reason });

/** Why the test results refuse this transition. Undefined when no results were
 * supplied or they allow it; passing never widens what Build can place. */
export function transitionTestRefusalV2(id: string, tested: readonly TestedTransitionV2[] | undefined): string | undefined {
  if (!tested) return undefined;
  const found = tested.find((entry) => entry.id === id);
  if (!found) return "Not tested on this computer yet.";
  return found.selectable ? undefined : found.reason ?? "It didn't pass its test on this computer.";
}

/** Catalog-level support, not permission to apply any duration or geometry. */
export function transitionMenuAvailabilityV2(
  id: string, target?: TransitionBuildTargetV2,
): TransitionAvailabilityV2 {
  const descriptor = transitionMenuDescriptorV2(id);
  if (!descriptor) return unavailable("Unknown or ambiguous verified transition identity.");
  if (!target) return unavailable("Qualified Resolve Build target is not known.");
  if (target.edition !== "studio" || target.selectedIdentityVerified !== true ||
      target.scripting !== "Local" || target.route !== "qualified_external_cli" ||
      target.freshProject !== true || target.frameRate?.numerator !== 24 || target.frameRate?.denominator !== 1) {
    return unavailable("Requires a verified Studio target, fresh 24 fps Build and qualified Local CLI scripting.");
  }
  const refusal = transitionTestRefusalV2(id, target.testedTransitions);
  if (refusal !== undefined) return unavailable(refusal);
  const cleared = transitionBuildRouteVersionsV2(id).includes(target.build);
  if (id === EDGE_WIPE_MENU_ID) {
    if (!cleared || target.edgeWipeCompositionQualified !== true) {
      return unavailable("Edge Wipe requires Studio 21.2.0 build 6 and a qualified picture-and-narration OTIO Build without black-bar removal.");
    }
  } else if (!cleared || target.directCompositionQualified !== true) {
    return unavailable("Cross Dissolve requires a qualified Studio 21.1.1 build 10 or 21.2.0 build 6 direct Build.");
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
export function projectTransitionMenuV2(settings: ScriptSettings | undefined, target?: TransitionBuildTargetV2) {
  const ids = transitionMenuIdsV2(settings);
  const entry = (id: string): TransitionMenuProjectionEntryV2 => {
    const descriptor = transitionMenuDescriptorV2(id);
    return { id, ...(descriptor ? { descriptor } : {}), availability: transitionMenuAvailabilityV2(id, target) };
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
  retainedNativeAngle = false,
): TransitionAvailabilityV2 {
  const support = transitionMenuAvailabilityV2(id, target);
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
  if (angle !== undefined) return unavailable("Cross Dissolve does not support Angle.");
  if (placement === "opening") {
    return durationFrames === 24 && alignment === "right"
      ? available() : unavailable("Opening fade requires 24 frames aligned right from frame zero.");
  }
  if (target?.build === "21.2.0.6" && (durationFrames !== 24 || alignment !== "center")) {
    return unavailable("Studio 21.2.0 build 6 requires an explicit centered 24-frame Cross Dissolve; the logical default is not qualified.");
  }
  return available();
}
