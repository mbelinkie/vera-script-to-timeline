export interface BuildDisplay {
  projectId: string;
  jobId: string;
  leaseEpoch: number;
  revision: number;
  documentDigest: string;
  mode: string;
  status: string;
  stageKey: string | null;
  buildElapsedMs?: number | null;
  superseded?: true;
}
export interface SavedHead {
  projectId: string;
  revision: number;
  digest: string;
}
export interface OfferState {
  identity?: string;
  jobId: string | null;
  leaseEpoch?: number;
  since: number | null;
  offered: boolean;
}
export type StageDisplay = { ready: true; percent: 100 } |
  { ready: false; stageKey: string | null; percent: null } |
  { ready: false; stageKey: string; ordinal: number; total: number; percent: number };
export type ScriptKind = "vo" | "quote" | "gfx";
export interface ScriptSegment { kind: ScriptKind; text: string }
export type BrickKind = ScriptKind | "vera";
export interface Brick { id: string; kind: BrickKind; text: string; grow: number }
export interface Wall { kind: "empty" | "short" | "long"; rows: Brick[][]; levels: number }
export type Fits = (labels: readonly string[], kinds: readonly BrickKind[]) => boolean;
export interface Score { score: number; streak: number }
export type ScoreStorage = Pick<Storage, "getItem" | "setItem"> | null | undefined;

export const WAIT_MS: number;
export const CORE: readonly string[];
export const STUDIO: readonly string[];
export function matchingBuild(build: BuildDisplay | null | undefined, head: SavedHead | null | undefined): boolean;
export function verifiedReady(build: BuildDisplay | null | undefined): boolean;
export function formatBuildElapsed(ms: unknown): string | null;
export function formatScriptLength(script: { rows: number; total: number | null; untimed: number }): string;
export function stageDisplay(build: BuildDisplay | null | undefined): StageDisplay | null;
export function advanceOffer(previous: OfferState | null, build: BuildDisplay | null | undefined,
  head: SavedHead | null | undefined, now: number): OfferState;
export function makeWall(segments: readonly ScriptSegment[], level?: number, fits?: Fits): Wall;
export function readBest(storage: ScoreStorage): number;
export function saveBest(storage: ScoreStorage, score: number, prior?: number): number;
export function scoreHit(state: Score): Score;
export function scoreMiss(state: Score): Score;
