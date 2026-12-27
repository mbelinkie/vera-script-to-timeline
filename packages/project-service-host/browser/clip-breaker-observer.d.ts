import type { BuildDisplay, OfferState, SavedHead, StageDisplay } from "./clip-breaker-model.js";
export interface Observation<T extends BuildDisplay = BuildDisplay> {
  build: T; identity: string; display: StageDisplay; offer: OfferState | undefined;
}
export function buildIdentity(build: BuildDisplay): string;
export function observeBuild<T extends BuildDisplay>(previous: Observation | null | undefined,
  build: T | null | undefined, head: SavedHead, now: number): Observation<T> | null;
