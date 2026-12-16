import { expect } from "vitest";
import { applyRowEditV2, validateScriptDocumentV2 } from "../../src/authoring-v2.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../../src/generated/contracts-v2.js";

export const id = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12,"0")}`;
export function row(n: number, text: string): NarrationBlockV2 {
  return {
    type: "narration", id: id(n), orderKey: `row-${n}`, text,
    tokens: [...text.matchAll(/\S+/gu)].map((m, i) => ({
      id: id(n*100+i+1), value: m[0], startOffset: m.index,
      endOffset: m.index+m[0].length,
    })),
    primaryVisualSequence: { id: id(n*100+50), version: 1, slots: [{
      id: id(n*100+51), kind: "content", relation: {kind:"base"},
      boundaryBefore: {kind:"row_start"},
      payload: {kind:"on_camera", presenterChoiceId:null},
      playoutPolicy:"match_structural_interval", version:1,
    }] },
    overlayEvents:[], timingPolicy:"narration_spine", state:"active", notes:[], version:1,
  };
}
export function documentWith(...blocks: NarrationBlockV2[]): ScriptDocumentV2 {
  return {schemaVersion:"script-document/v2", id:id(1), projectId:id(2),
    title:"Stash examples", activeDraft:{blocks,supportingItems:[]},
    ideaOutline:[], extras:[], liveHeadSequence:0,liveStateVector:"",
    liveContentHash:`sha256:${"a".repeat(64)}`};
}
export function valid(doc: ScriptDocumentV2): void {
  const result = validateScriptDocumentV2(doc);
  expect(result.valid, JSON.stringify(result.diagnostics)).toBe(true);
}
export function edit(doc: ScriptDocumentV2, cmd: Parameters<typeof applyRowEditV2>[2]): ScriptDocumentV2 {
  const before=structuredClone(doc);
  const result=applyRowEditV2(doc,doc.rowEditRevision??0,cmd);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  expect(doc).toEqual(before);
  expect(result.document.rowEditRevision).toBe((doc.rowEditRevision??0)+1);
  valid(result.document);
  return result.document;
}
export function offsets(r: NarrationBlockV2): void {
  let end=0;
  for(const token of r.tokens){
    expect(token.startOffset).toBeGreaterThanOrEqual(end);
    expect(token.endOffset).toBeGreaterThan(token.startOffset);
    expect(r.text.slice(token.startOffset,token.endOffset)).toBe(token.value);
    end=token.endOffset;
  }
}
