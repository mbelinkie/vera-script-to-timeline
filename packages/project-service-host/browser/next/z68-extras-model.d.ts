import type { ScriptDocumentV2 } from "@vera/contracts/v2";

export function matchesExtraCueRestore(
  before: ScriptDocumentV2,
  batch: { operations: readonly { command: unknown }[] },
  result: unknown,
): boolean;
