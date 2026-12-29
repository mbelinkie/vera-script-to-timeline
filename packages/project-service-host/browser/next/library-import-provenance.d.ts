export type ImportMark = {
  originProjectId: string;
  originProjectName: string;
  originItemId: string;
  originVersion: number;
  importedAt: string;
  importerName: string | null;
  text: string;
};
export function loggedDate(iso: unknown): string | null;
export function importMark(value: unknown, importerDisplayName: unknown, targetProjectId: string, targetItemId: string, now?: Date): ImportMark | null;
