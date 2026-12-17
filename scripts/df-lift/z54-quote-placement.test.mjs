import assert from "node:assert/strict";
import { test } from "node:test";
import { captureQuoteTarget, resolveQuoteTarget, quoteIdentity } from "../../packages/project-service-host/browser/next/z54-quote-placement-model.js";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const row = { id: id(3), type: "narration", state: "active", text: "First line. Next line!",
  version: 3, primaryVisualSequence: { id: id(4), version: 5 },
  tokens: [[0,5],[6,11],[12,16],[17,22]].map(([startOffset,endOffset], i) =>
    ({ id: id(10+i), value: "First line. Next line!".slice(startOffset,endOffset), startOffset, endOffset })) };
const model = { projectId: id(1), id: id(2), activeDraft: { blocks: [row], supportingItems: [] } };
const at = (start,end=start) => ({ rowId: row.id, text: row.text, selection: { start,end } });

test("only exact sentence boundaries (including whitespace) are insertion targets", () => {
  for (const [offset, beforeTokenId] of [[0,id(10)],[11,id(12)],[12,id(12)],[22,null]]) {
    const snapshot = captureQuoteTarget(model, at(offset));
    assert.deepEqual(resolveQuoteTarget(model,snapshot), { kind:"insert", rowId:row.id,
      expectedRowVersion:3, expectedSequenceVersion:5, beforeTokenId });
  }
  for (const offset of [-1,1,5,6,15,16,17,23]) assert.equal(captureQuoteTarget(model,at(offset)),null);
  const direction = structuredClone(model);
  direction.activeDraft.blocks[0].tokens[2].spoken = false;
  assert.equal(captureQuoteTarget(direction,at(12)),null);
});

test("selected words retain exact spoken identities; stale scope, sequence or token refuses", () => {
  const snapshot = captureQuoteTarget(model, at(1,10));
  assert.deepEqual(resolveQuoteTarget(model,snapshot), { kind:"selected_words", rowId:row.id,
    expectedRowVersion:3, expectedSequenceVersion:5,startTokenId:id(10),endTokenId:id(11) });
  const caret = captureQuoteTarget(model,at(12));
  for (const mutate of [
    m => m.projectId=id(99), m => m.id=id(99), m => m.activeDraft.blocks[0].version++,
    m => m.activeDraft.blocks[0].primaryVisualSequence.version++,
    m => m.activeDraft.blocks[0].primaryVisualSequence.id=id(99),
    m => m.activeDraft.blocks[0].state="excluded", m => m.activeDraft.blocks[0].plainDirection=true,
    m => m.activeDraft.blocks[0].text="Changed", m => m.activeDraft.blocks[0].id=id(99),
  ]) {
    const changed=structuredClone(model); mutate(changed);
    assert.equal(resolveQuoteTarget(changed,snapshot),null);
    assert.equal(resolveQuoteTarget(changed,caret),null);
  }
  const changed=structuredClone(model);
  changed.activeDraft.blocks[0].tokens[0].id=id(98);
  changed.activeDraft.blocks[0].tokens[2].id=id(99);
  assert.equal(resolveQuoteTarget(changed,snapshot),null);
  assert.equal(resolveQuoteTarget(changed,caret),null);
});

test("gap targets require exact section and adjacent rows", () => {
  const target={kind:"gap",destination:{sectionId:null,afterRowId:row.id,beforeRowId:null}};
  const snapshot=captureQuoteTarget(model,target);
  assert.deepEqual(resolveQuoteTarget(model,snapshot),target);
  const changed=structuredClone(model);
  changed.activeDraft.blocks.push({...row,id:id(99)});
  assert.equal(resolveQuoteTarget(changed,snapshot),null);
  assert.equal(captureQuoteTarget(model,{...target,destination:{...target.destination,sectionId:id(99)}}),null);
});

test("card identity excludes preview text and requires exact positive version and UUIDs", () => {
  const card={projectId:id(6),itemId:id(7),sourceId:id(8),itemVersion:2,text:"Preview"};
  assert.deepEqual(quoteIdentity(card),{projectId:id(6),itemId:id(7),sourceId:id(8),itemVersion:2});
  assert.equal(quoteIdentity({...card,itemVersion:0}),null);
  assert.equal(quoteIdentity({...card,sourceId:"foreign"}),null);
});

test("prepared insertion must carry the exact quote provenance immediately before the captured word", async () => {
  const { matchesQuoteDestination } = await import("../../packages/project-service-host/browser/next/z54-quote-placement-model.js");
  const placement=resolveQuoteTarget(model,captureQuoteTarget(model,at(12)));
  const box={researchProjectId:id(6),researchQuoteId:id(7),researchSourceId:id(8),researchQuoteUseId:id(9)};
  const event={quoteBox:box,timing:{start:{anchor:{tokenId:id(20)}},end:{anchor:{tokenId:id(20)}}}};
  const inserted={id:id(20),value:"Quote",researchQuoteProvenance:{researchProjectId:id(6),
    researchQuoteId:id(7),researchSourceId:id(8),useId:id(9)}};
  const prepared={...row,tokens:[...row.tokens.slice(0,2),inserted,...row.tokens.slice(2)]};
  assert.equal(matchesQuoteDestination(model,placement,prepared,event),true);
  assert.equal(matchesQuoteDestination(model,placement,{...row,tokens:[...row.tokens,inserted]},event),false);
  assert.equal(matchesQuoteDestination(model,placement,{...prepared,tokens:prepared.tokens.map(t=>
    t.id===inserted.id?{...t,researchQuoteProvenance:{...inserted.researchQuoteProvenance,useId:id(99)}}:t)},event),false);
});
