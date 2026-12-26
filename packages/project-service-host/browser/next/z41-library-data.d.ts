import type { ScriptDocumentV2 } from "@vera/contracts/v2";

type LibraryUse = { projectId: string; clipId: string; version: number; rowId: string; placementId: string; surface: "script" | "stash" };

export function savedLibraryUses(document: ScriptDocumentV2): LibraryUse[];
export function selectLibraryProject(projects: unknown, activeProjectIds: unknown): string | null;
export function footageCatalogCards(projectId: string, clips: unknown, uses?: readonly LibraryUse[]): unknown[] | null;
