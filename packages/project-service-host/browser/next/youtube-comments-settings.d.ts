export function createYouTubeCommentsSettings(options: {
  document: Document;
  actorId: string;
  current: () => boolean;
  onConfirmed: (enabled: boolean) => void;
  onDispose?: () => void;
  request?: typeof fetch;
}): {
  available(): boolean;
  open(trigger: () => HTMLElement | null | undefined): void;
  close(restore?: boolean): void;
  dispose(): void;
};
