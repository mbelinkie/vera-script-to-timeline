export interface MusicWarningsReport {
  buildId: string;
  documentId: string;
  documentRevision: number;
  musicWarnings: { code: string; message: string }[];
}
export interface MusicWarningsView {
  status: string;
  warnings: { label: string; message: string }[];
}
export interface MusicWarningsSavedHead { documentId: string; revision: number }
export function parseMusicWarnings(body: unknown): MusicWarningsReport | null;
export function describeMusicWarnings(report: MusicWarningsReport | null, saved: MusicWarningsSavedHead | null): MusicWarningsView;
