export type LibraryIdentity = { projectId: string; clipId: string; clipVersion: number };
export type FrameRange = { start: number; end: number };
export type Description = { mediaReferenceId: string; totalFrames: number; frameRate: { numerator: number; denominator: number };
  transcriptTiming: { precision: "word" | "cue"; entries: { startFrame: number; endFrame: number; text: string }[] } | null };
export function trimKey(actorId: string, timelineProjectId: string, card: LibraryIdentity): string | null;
export function verifiedDescription(card: LibraryIdentity, value: unknown): Description | null;
export function validRange(range: unknown, total: number): boolean;
export function createTrimModel(description: Description, key: string, storage?: Pick<Storage, "getItem" | "setItem"> | null): {
  range(): FrameRange; committed(): FrameRange; begin(): void; update(edge: "start" | "end", frame: number): void;
  cancel(): void; commit(): boolean;
};
export function commitVerifiedTrim(options: {
  read(action: "describe", fields: object, signal: AbortSignal): Promise<unknown>;
  card: LibraryIdentity; description: Description; model: ReturnType<typeof createTrimModel>;
  signal: AbortSignal; isCurrent(): boolean;
}): Promise<boolean>;
