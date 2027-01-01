import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { isDeepStrictEqual } from "node:util";
import { differences, type Script } from "./model.js";

export function scriptOf(document: ScriptDocumentV2): Script {
  const spoken = (rows: ScriptDocumentV2["activeDraft"]["blocks"]) =>
    rows.flatMap(row => row.type === "narration" ? [{ id: row.id, text: row.text }] : []);
  return {
    draft: spoken(document.activeDraft.blocks),
    stash: spoken(document.stash?.flatMap(bundle => bundle.rows) ?? []),
  };
}

// Preserve the authored tree including non-narration blocks, scopes, slots,
// supporting items, attachments and Stash. Storage revision metadata can advance.
export function authoredScript(document: ScriptDocumentV2) {
  const script: Partial<ScriptDocumentV2> = { ...document };
  delete script.rowEditRevision;
  delete script.liveHeadSequence;
  delete script.liveStateVector;
  delete script.liveContentHash;
  return script;
}

export function matches(want: Script, got: Script) {
  const equal = (a: Script["draft"], b: Script["draft"], order: boolean) => {
    const diff = differences(a, b, order);
    return !diff.order && !diff.extraRows.length && !diff.mismatches.length;
  };
  return equal(want.draft, got.draft, true) && equal(want.stash, got.stash, false);
}

export type Snapshot = { script: Script; document: ReturnType<typeof authoredScript> | undefined };

export function sameSnapshot(a: Snapshot, b: Snapshot) {
  return matches(a.script, b.script) && isDeepStrictEqual(a.document, b.document);
}
