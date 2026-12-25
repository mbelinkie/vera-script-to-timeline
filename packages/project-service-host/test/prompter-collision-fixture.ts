import { randomUUID } from "node:crypto";

import { exportPrompter } from "@vera/contracts/prompter-export";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";

/**
 * A script that can be saved but still can't be exported (TL#2009): a saved
 * recording passage has the identity the exporter gives the first row's words,
 * so a recorded take could match either one.
 */
export function withClashingPassage(document: ScriptDocumentV2): ScriptDocumentV2 {
  const result = exportPrompter(document, { includeSectionNavigation: false, includeBeatNumbers: false });
  const derived = result.ok ? result.sidecar.beats[0] : undefined;
  if (!derived) throw new Error("The script must have an exportable passage to clash with");
  const clashing = structuredClone(document);
  const rowId = randomUUID(), tokenId = randomUUID();
  clashing.activeDraft.blocks.push({
    type: "narration", id: rowId, orderKey: "zz-clash", text: "Clash.",
    tokens: [{ id: tokenId, value: "Clash.", startOffset: 0, endOffset: 6 }],
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] },
    performanceBeats: [{ id: derived.id, version: 1,
      range: { blockId: rowId, startTokenId: tokenId, endTokenId: tokenId,
        startAffinity: "before", endAffinity: "after", quotedText: "Clash.", anchorVersion: 1 } }],
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  });
  return clashing;
}
