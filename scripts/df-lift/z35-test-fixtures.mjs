import { readFileSync } from "node:fs";
export const fixture = () => JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url))).document;
const camera = framing => ({ kind: "on_camera", presenterChoiceId: null, ...(framing ? { framing } : {}) });
export const rowOf = document => document.activeDraft.blocks[0];
const slotsOf = document => rowOf(document).primaryVisualSequence.slots;
export const compactShape = cards => cards.filter(card => card.compact).map(card =>
  [card.slotId, card.kind, card.framing, card.startTokenIndex, card.endTokenIndexExclusive, card.humanOrdinal]);
const id = n => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const before = (row, index) => ({ blockId: row.id, tokenId: row.tokens[index].id,
  affinity: "before", quotedWord: row.tokens[index].value, anchorVersion: 1 });

// Saved-document-shaped cases using the repository's compiler golden, with
// independent canonical comparisons in z35-oracle.test.mjs.
export function cases() {
  const visual = fixture();
  const tight = fixture();
  const [root, child] = slotsOf(tight);
  [root.payload, child.payload] = [camera("tight"), root.payload];
  const terminal = structuredClone(tight);
  slotsOf(terminal)[2].inpoint.affinity = "after";
  const adjacent = structuredClone(tight);
  slotsOf(adjacent)[1].payload = camera("wide");
  const sequential = structuredClone(tight);
  const row = rowOf(sequential), slots = slotsOf(sequential);
  slots[1].relation = { kind: "sequential" };
  slots[2] = { ...structuredClone(slots[0]), id: id(300), relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: before(row, 2) } };
  const changed = structuredClone(sequential);
  slotsOf(changed)[2].payload = camera("wide");
  const repeated = structuredClone(sequential);
  const r = rowOf(repeated);
  r.text = "alpha beta gamma delta epsilon";
  r.tokens.push({ id: id(301), value: "delta", startOffset: 17, endOffset: 22 },
    { id: id(302), value: "epsilon", startOffset: 23, endOffset: 30 });
  const nextVisual = structuredClone(slotsOf(repeated)[1]);
  nextVisual.id = id(303);
  nextVisual.payload.payloadId = id(304);
  nextVisual.boundaryBefore.anchor = before(r, 3);
  slotsOf(repeated).push(nextVisual, { ...structuredClone(slotsOf(repeated)[2]), id: id(305),
    boundaryBefore: { kind: "spoken_word", anchor: before(r, 4) } });
  const stale = structuredClone(tight);
  slotsOf(stale)[2].inpoint.quotedWord = "stale";
  const unresolved = structuredClone(tight);
  slotsOf(unresolved)[2].inpoint = null;
  const badParent = structuredClone(tight);
  slotsOf(badParent)[1].relation.parentSlotId = id(999);
  const wordless = structuredClone(tight);
  rowOf(wordless).tokens = [];
  rowOf(wordless).text = "";
  rowOf(wordless).overlayEvents = [];
  slotsOf(wordless).splice(1);
  return { visual, tight, terminal, adjacent, sequential, changed, repeated, stale, unresolved, badParent, wordless };
}
