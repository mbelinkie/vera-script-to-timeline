export type CameraTransition = "ease" | "linear" | "cut";
export type CameraHoldEdge = "start" | "end";

/** Transient inclusive source-word positions, resolved by the caller. */
export interface CameraHold {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly outgoing: CameraTransition;
}

export interface CameraHoldRank {
  readonly id: string;
  readonly rank: number;
}

export interface CameraHoldPair {
  readonly from: string;
  readonly to: string;
  readonly gap: number;
  readonly canMove: boolean;
  readonly effective: CameraTransition;
}

export interface CameraHoldLayout {
  readonly ranks: readonly CameraHoldRank[];
  readonly pairs: readonly CameraHoldPair[];
}

export interface CameraHoldBounds {
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
}

/** Full authored sequence; throws for malformed or overlapping holds. */
export function layout(frames: readonly CameraHold[]): CameraHoldLayout;

/** Inclusive handle bounds from ordered immediate neighbors and source count. */
export function bounds(
  previous: CameraHold | null,
  current: CameraHold,
  next: CameraHold | null,
  count: number,
): CameraHoldBounds;

/** Clamps an integer proposal; returns null for an unchanged or missing hold. */
export function snap(
  frames: readonly CameraHold[],
  id: string,
  edge: CameraHoldEdge,
  position: number,
  count: number,
  options?: { readonly extendLastStart?: boolean },
): CameraHold | null;
