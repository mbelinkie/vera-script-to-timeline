/** Pure frame math for a declared picture transition; no Resolve or media I/O. */
export interface V2Rate {
  numerator: number;
  denominator: number;
}

export interface V2Seconds {
  numerator: number;
  denominator: number;
}

export type V2TransitionAlignment = "left" | "center" | "right";

export interface V2TransitionSettings {
  durationFrames?: number;
  durationSeconds?: V2Seconds;
  alignment?: V2TransitionAlignment;
}

function positiveInteger(value: unknown, label: string): bigint {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
  return BigInt(value);
}

/**
 * Durations are exact rational frame counts: never round a request before
 * attesting it or let Resolve silently shorten it. The measured native route
 * supports even frame durations only.
 */
export function requestedTransitionFrames(
  settings: V2TransitionSettings,
  rate: V2Rate,
): number {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new RangeError("transition settings must be an object");
  }
  if (Object.keys(settings).some((key) => !["durationFrames", "durationSeconds", "alignment"].includes(key))) {
    throw new RangeError("unknown transition setting");
  }
  if (settings.alignment !== undefined && !["left", "center", "right"].includes(settings.alignment)) {
    throw new RangeError("unknown transition alignment");
  }
  if ((settings.durationFrames === undefined) === (settings.durationSeconds === undefined)) {
    throw new RangeError("exactly one duration unit is required");
  }

  const rateNumerator = positiveInteger(rate?.numerator, "rate numerator");
  const rateDenominator = positiveInteger(rate?.denominator, "rate denominator");
  let frames: bigint;
  if (settings.durationFrames !== undefined) {
    frames = positiveInteger(settings.durationFrames, "durationFrames");
  } else {
    const seconds = settings.durationSeconds;
    if (!seconds || typeof seconds !== "object" || Array.isArray(seconds)) {
      throw new RangeError("durationSeconds must be a positive rational object");
    }
    if (Object.keys(seconds).some((key) => key !== "numerator" && key !== "denominator")) {
      throw new RangeError("unknown durationSeconds field");
    }
    const secondsNumerator = positiveInteger(seconds.numerator, "seconds numerator");
    const secondsDenominator = positiveInteger(seconds.denominator, "seconds denominator");
    const numerator = secondsNumerator * rateNumerator;
    const denominator = secondsDenominator * rateDenominator;
    if (numerator % denominator !== 0n) {
      throw new RangeError("transition seconds do not map to whole frames");
    }
    frames = numerator / denominator;
  }

  if (frames > BigInt(Number.MAX_SAFE_INTEGER) || frames % 2n !== 0n) {
    throw new RangeError("requested transition duration is not a supported even frame count");
  }
  return Number(frames);
}

/** Exact record-frame geometry. Logical preparation capacity is not delivered-media proof. */
export interface V2BoundaryGeometry {
  boundaryId: string;
  boundaryFrame: number;
  outgoingEndFrame: number;
  incomingStartFrame: number;
  outgoingDurationFrames: number;
  incomingDurationFrames: number;
  outgoingRightHandleFrames: number;
  incomingLeftHandleFrames: number;
}

export type V2BoundaryDecision =
  | { kind: "apply"; startFrame: number; endFrame: number; durationFrames: number }
  | { kind: "cut_insufficient_handles"; reason: string; durationFrames: number; shortfall?: V2HandleShortfall };

/** The first limiting source, for an accepted "needs N, M available" explanation. */
export interface V2HandleShortfall {
  readonly side: "outgoing_handle" | "incoming_handle" | "clip_duration" | "timeline_start";
  readonly neededFrames: number;
  readonly availableFrames: number;
}

export function decideTransitionBoundary(
  geometry: V2BoundaryGeometry,
  frames: number,
  alignment: V2TransitionAlignment = "center",
): V2BoundaryDecision {
  if (
    !geometry || typeof geometry.boundaryId !== "string" || !geometry.boundaryId ||
    !Number.isSafeInteger(geometry.boundaryFrame) || geometry.boundaryFrame < 0 ||
    !Number.isSafeInteger(frames) || frames <= 0 || frames % 2 !== 0 ||
    !["left", "center", "right"].includes(alignment)
  ) {
    throw new RangeError("invalid transition boundary or requested duration");
  }
  if (
    geometry.outgoingEndFrame !== geometry.boundaryFrame ||
    geometry.incomingStartFrame !== geometry.boundaryFrame
  ) {
    throw new RangeError("transition boundary is not an exact adjacent cut");
  }
  const quantities = [
    geometry.outgoingDurationFrames,
    geometry.incomingDurationFrames,
    geometry.outgoingRightHandleFrames,
    geometry.incomingLeftHandleFrames,
  ];
  if (quantities.some((value) => !Number.isSafeInteger(value) || value < 0)) {
    throw new RangeError("transition geometry/handles are unknown or invalid");
  }

  const left = alignment === "left" ? frames : alignment === "center" ? frames / 2 : 0;
  const right = alignment === "right" ? frames : alignment === "center" ? frames / 2 : 0;
  const startFrame = geometry.boundaryFrame - left;
  const endFrame = geometry.boundaryFrame + right;
  if (!Number.isSafeInteger(endFrame)) {
    throw new RangeError("transition frame endpoint overflow");
  }
  if (
    geometry.outgoingDurationFrames < frames ||
    geometry.incomingDurationFrames < frames ||
    geometry.outgoingRightHandleFrames < right ||
    geometry.incomingLeftHandleFrames < left ||
    startFrame < 0
  ) {
    const limits: V2HandleShortfall[] = [
      { side: "incoming_handle", neededFrames: left, availableFrames: geometry.incomingLeftHandleFrames },
      { side: "outgoing_handle", neededFrames: right, availableFrames: geometry.outgoingRightHandleFrames },
      { side: "clip_duration", neededFrames: frames, availableFrames: Math.min(geometry.outgoingDurationFrames, geometry.incomingDurationFrames) },
      { side: "timeline_start", neededFrames: left, availableFrames: geometry.boundaryFrame },
    ];
    const shortfall = limits.find((item) => item.availableFrames < item.neededFrames);
    return {
      kind: "cut_insufficient_handles",
      reason: "delivered source handles or adjacent clip duration cannot cover exact effect",
      durationFrames: frames,
      ...(shortfall ? { shortfall } : {}),
    };
  }
  return { kind: "apply", startFrame, endFrame, durationFrames: frames };
}

/** Floor inspected source handle capacity into record frames without rounding up. */
export function sourceHandleRecordFramesV2(
  availableSourceFrames: number, sourceRate: V2Rate, recordRate: V2Rate,
): number {
  if (!Number.isSafeInteger(availableSourceFrames) || availableSourceFrames < 0) {
    throw new RangeError("unknown or invalid source handle");
  }
  const frames = BigInt(availableSourceFrames) *
    positiveInteger(sourceRate?.denominator, "source rate denominator") *
    positiveInteger(recordRate?.numerator, "record rate numerator") /
    (positiveInteger(sourceRate?.numerator, "source rate numerator") *
      positiveInteger(recordRate?.denominator, "record rate denominator"));
  return Number(frames > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : frames);
}

export type V2ExplicitTransitionSettings = { durationFrames: number; alignment: V2TransitionAlignment };
type AppliedBoundary = Extract<V2BoundaryDecision, { kind: "apply" }>;

/** Only the new default may shorten, and it must remain centered. */
export function defaultCrossDissolveV2(
  geometry: V2BoundaryGeometry, accepts: (decision: AppliedBoundary) => boolean = () => true,
): AppliedBoundary | null {
  for (let frames = 12; frames >= 2; frames -= 2) {
    const decision = decideTransitionBoundary(geometry, frames, "center");
    if (decision.kind === "apply" && accepts(decision)) return decision;
  }
  return null;
}

/** Explicit edits are exact: no implicit alignment or duration conversion. */
export function checkedCrossDissolveEditV2(
  geometry: V2BoundaryGeometry, settings: V2ExplicitTransitionSettings, rate: V2Rate,
): AppliedBoundary {
  if (!settings || Object.keys(settings).length !== 2 ||
      !Object.hasOwn(settings, "durationFrames") || !Object.hasOwn(settings, "alignment") ||
      !["left", "center", "right"].includes(settings.alignment)) {
    throw new RangeError("Choose explicit frames and left, center or right alignment.");
  }
  const frames = requestedTransitionFrames(settings, rate);
  const decision = decideTransitionBoundary(geometry, frames, settings.alignment);
  if (decision.kind !== "apply") throw new RangeError(transitionShortfallMessageV2(decision));
  return decision;
}

const SHORTFALL_PLACE: Record<V2HandleShortfall["side"], string> = {
  incoming_handle: "of incoming handle before the cut", outgoing_handle: "of outgoing handle after the cut",
  clip_duration: "of clip duration", timeline_start: "before the start of the timeline",
};
/** Needed and available frames, with only the recoveries the spec names: shorten, alignment or Cut. */
export function transitionShortfallMessageV2(decision: { shortfall?: V2HandleShortfall }): string {
  const item = decision.shortfall;
  const detail = item ? `The requested transition is too long for the adjacent clips or available handles. Needs ${item.neededFrames} frames ${SHORTFALL_PLACE[item.side]}; ${item.availableFrames} available. ` :
    "The requested transition is too long for the adjacent clips or available handles. ";
  return `${detail}Shorten the transition, change its alignment, or choose Cut.`;
}
