import type { ScriptDocumentV2 } from "@vera/contracts/v2";

export function selectQuoteProject(projects: unknown, document: ScriptDocumentV2): string | null;
export function projectQuoteCards(quotes: unknown, document: ScriptDocumentV2, projectId: string, allowLegacy?: boolean): unknown[] | null;
