import type { ScriptDocumentV2 } from "@vera/contracts/v2";

import type { ImportMark } from "./library-import-provenance.js";
export { loggedDate } from "./library-import-provenance.js";

type LibraryUse = { projectId: string; clipId: string; version: number; rowId: string; placementId: string; surface: "script" | "stash" };

export function savedLibraryUses(document: ScriptDocumentV2): LibraryUse[];
export function selectLibraryProject(projects: unknown, activeProjectIds: unknown, ownId?: string | null): string | null;
export function footageCatalogCards(projectId: string, clips: unknown, uses?: readonly LibraryUse[], plainClips?: unknown): (Record<string, unknown> & { importMark?: ImportMark })[] | null;
