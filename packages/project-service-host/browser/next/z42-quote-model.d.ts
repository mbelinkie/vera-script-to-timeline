import type { ScriptDocumentV2 } from "@vera/contracts/v2";

import type { ImportMark } from "./library-import-provenance.js";

export function selectQuoteProject(projects: unknown, document: ScriptDocumentV2, ownId?: string | null): string | null;
export function projectQuoteCards(quotes: unknown, document: ScriptDocumentV2, projectId: string, allowLegacy?: boolean): (Record<string, unknown> & { importMark?: ImportMark })[] | null;
