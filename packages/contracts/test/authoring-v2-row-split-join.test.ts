// packages/contracts/test/authoring-v2-row-split-join.test.ts
// FIRST test written: immediate inverse, with direct low-level split inspection.
import { expect,it } from "vitest";
import { applySplitOrJoinV2, isSplitOrJoinCommandV2, joinReversesSplitV2,
  cutNarrationWordRangeV2, moveWordAnchoredEntitiesToStashV2,
  type SplitRowCommandV2, type JoinRowsCommandV2 } from "../src/authoring-v2-row-split-join.js";
import type { NarratedVisualPayloadV2, NarrationBlockV2, OverlayEventV2, RowAudioSpanIntentV2 } from "../src/generated/contracts-v2.js";
import { createRowEditSessionV2, applyRowEditV2 } from "../src/authoring-v2.js";
import { deserializeAuthoringDocumentV2, projectPrimarySequenceV2, serializeAuthoringDocumentV2 } from "../src/authoring-v2.js";
import { pageSource } from "../src/research-page-records.js";
import { pinNewPlacement } from "../src/page-revision.js";
import { buildBaseHistory, ids as pageIds } from "./page-revision-scenario.js";
import { id,rowOf,docOf,still,assertValid,assertTokens,ids,narration } from "./support/row-direction-examples-v2.js";
it("split and immediate inverse restore the clipped authored visual and all references",()=>{
  const row=rowOf(10,"one two three four");
  const visual=still(800001,"unique picture");
  row.primaryVisualSequence!.slots=[visual];
  const doc=docOf(row);
  const ref={id:id(800010),rowId:row.id,kind:"comment" as const,
    anchor:{kind:"text" as const,blockId:row.id,startTokenId:row.tokens[2]!.id,endTokenId:row.tokens[3]!.id}};
  doc.rowReferences=[ref];
  assertValid(doc);
  const before=structuredClone(doc);
  const split={kind:"split_row" as const,rowId:row.id,newRowId:id(800020),at:{beforeTokenId:row.tokens[2]!.id}};
  const join={kind:"join_rows" as const,rowId:split.newRowId,direction:"previous" as const,destinationRowId:row.id,words:null};
  expect(isSplitOrJoinCommandV2(split)).toBe(true);
  expect(isSplitOrJoinCommandV2(join)).toBe(true);
  const working=structuredClone(doc);
  expect(applySplitOrJoinV2(working,split)).toBeNull();
  assertValid(working);
  const [kept,made]=narration(working);
  expect([kept!.text,made!.text]).toEqual(["one two","three four"]);
  expect([...ids(kept!),...ids(made!)]).toEqual(ids(row));
  [kept!,made!].forEach(assertTokens);
  expect(kept!.primaryVisualSequence!.slots[0]).toMatchObject({id:visual.id,payload:visual.payload});
  expect(made!.primaryVisualSequence!.slots[0]).toMatchObject({payload:{kind:"on_camera"}});
  const cards=projectPrimarySequenceV2(working).rows;
  expect(cards[0]!.cards[0]).toMatchObject({slotId:visual.id,startTokenIndex:0,endTokenIndexExclusive:2});
  expect(working.rowReferences).toEqual([{...ref,rowId:made!.id,anchor:{...ref.anchor,blockId:made!.id}}]);
  expect(joinReversesSplitV2(working,join,[row.id,split.newRowId])).toBe(true);
  expect(joinReversesSplitV2(working,{...join,destinationRowId:id(999999)},[row.id,split.newRowId])).toBe(false);
  const session=createRowEditSessionV2(doc);
  const divided=session.apply(split);
  expect(divided.ok,JSON.stringify(divided.diagnostics)).toBe(true);
  assertValid(divided.document);
  const restored=session.apply(join);
  expect(restored.ok,JSON.stringify(restored.diagnostics)).toBe(true);
  assertValid(restored.document);
  expect(restored.document).toEqual({...before,rowEditRevision:(before.rowEditRevision??0)+2});
  expect(doc).toEqual(before);
});
it("ordinary join is not the session snapshot inverse",()=>{
  const a=rowOf(11,"one two"),b=rowOf(12,"three four");
  const first=still(810001,"first"),second=still(810003,"second");
  a.primaryVisualSequence!.slots=[first];b.primaryVisualSequence!.slots=[second];
  const doc=docOf(a,b);
  assertValid(doc);
  const working=structuredClone(doc);
  expect(applySplitOrJoinV2(working,{kind:"join_rows",rowId:b.id,direction:"previous",destinationRowId:a.id,words:null})).toBeNull();
  assertValid(working);
  const [joined]=narration(working);
  expect(narration(working)).toHaveLength(1);
  expect(joined!.id).toBe(a.id);
  expect(joined!.text).toBe("one two\nthree four");
  expect(ids(joined!)).toEqual([...ids(a),...ids(b)]);
  assertTokens(joined!);
  expect(joined!.primaryVisualSequence!.slots.filter(s=>s.kind==="content").map(s=>s.payload)).toEqual([first.payload,second.payload]);
  expect(joined!.primaryVisualSequence!.slots[1]).toMatchObject({boundaryBefore:{kind:"spoken_word",anchor:{blockId:a.id,tokenId:b.tokens[0]!.id}}});
});
function placedPage(row: NarrationBlockV2, cueIndex: number): NarratedVisualPayloadV2 {
  const history = buildBaseHistory();
  const payloadId = id(818001);
  const word = row.tokens[cueIndex]!;
  const payload: NarratedVisualPayloadV2 = {
    kind: "visual", payloadId, pictureKind: "capture",
    source: pageSource(id(818002), history.revisions.at(-1)!),
    sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
    pageFraming: { startPercent: 0, endPercent: 100, target: { kind: "auto" } },
    pagePin: pinNewPlacement(history, { placementId: payloadId, cuedGroupIds: [pageIds.revenue] }),
    pageCues: [{ id: id(818003), anchor: { blockId: row.id, tokenId: word.id,
      affinity: "before", quotedWord: word.value, anchorVersion: 1 },
      changes: [{ groupId: pageIds.revenue, direction: "on" }] }],
  };
  row.primaryVisualSequence!.slots = [{ ...still(818000, "Page"), payload }];
  return payload;
}

it("joins an independently placed Page with its exact Spotlight word and pin through save/reload", () => {
  const first = rowOf(11, "one harbor");
  const second = rowOf(12, "the harbor wakes");
  const payload = placedPage(second, 1);
  const doc = docOf(first, second);
  assertValid(doc);
  const before = structuredClone(doc);
  const result = applyRowEditV2(doc, 0, { kind: "join_rows", rowId: second.id,
    direction: "previous", destinationRowId: first.id, words: null });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  assertValid(result.document);
  const saved = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(result.document));
  expect(saved.ok).toBe(true);
  if (!saved.ok) throw new Error("Joined document did not reload");
  assertValid(saved.document);
  expect(saved.document).toEqual(result.document);
  const rows = narration(saved.document);
  expect(rows).toHaveLength(1);
  const joined = rows[0]!;
  expect(joined.id).toBe(first.id);
  expect(ids(joined)).toEqual([...ids(first), ...ids(second)]);
  assertTokens(joined);
  const slot = joined.primaryVisualSequence!.slots.find(item => item.id === id(818000));
  const cue = payload.pageCues![0]!;
  if (slot?.kind !== "content") throw new Error("Placed Page did not survive");
  expect(slot.payload).toEqual({
    ...payload, pageCues: [{ ...cue, anchor: { ...cue.anchor, blockId: first.id } }],
  });
  expect(doc).toEqual(before);
});

it("moves a later Page and its exact cue together when splitting a row", () => {
  const row = rowOf(11, "one harbor the harbor wakes");
  const camera = row.primaryVisualSequence!.slots[0]!;
  const payload = placedPage(row, 3);
  const page = row.primaryVisualSequence!.slots[0]!;
  if (page.kind !== "content") throw new Error("Expected placed Page");
  const start = row.tokens[2]!;
  row.primaryVisualSequence!.slots = [camera, { ...page, relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: start.id,
      affinity: "before", quotedWord: start.value, anchorVersion: 1 } } }];
  const doc = docOf(row);
  assertValid(doc);
  const newRowId = id(818005);
  const result = applyRowEditV2(doc, 0, { kind: "split_row", rowId: row.id,
    newRowId, at: { beforeTokenId: start.id } });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  assertValid(result.document);
  const [kept, moved] = narration(result.document);
  expect(kept!.primaryVisualSequence!.slots.some(slot => slot.id === page.id)).toBe(false);
  expect(moved!.id).toBe(newRowId);
  expect(ids(moved!)).toEqual(ids(row).slice(2));
  const movedPage = moved!.primaryVisualSequence!.slots.find(slot => slot.id === page.id);
  if (movedPage?.kind !== "content") throw new Error("Placed Page did not move");
  const cue = payload.pageCues![0]!;
  expect(movedPage.payload).toEqual({
    ...payload, pageCues: [{ ...cue, anchor: { ...cue.anchor, blockId: newRowId } }],
  });
});

it("refuses a split that would leave a Page and its cue in different rows", () => {
  const row = rowOf(11, "one two three four");
  placedPage(row, 3);
  const doc = docOf(row);
  assertValid(doc);
  const before = structuredClone(doc);
  const result = applyRowEditV2(doc, 0, { kind: "split_row", rowId: row.id,
    newRowId: id(818004), at: { beforeTokenId: row.tokens[2]!.id } });
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map(d => d.code)).toContain("PAGE_CUE_ANCHOR_INVALID");
  expect(result.document).toBe(doc);
  expect(doc).toEqual(before);
});

it("cursor at start refuses without touching the caller's document",()=>{
  const row=rowOf(13,"one two");const doc=docOf(row);const before=structuredClone(doc);
  const cmd={kind:"split_row" as const,rowId:row.id,newRowId:id(820001),at:{beforeTokenId:row.tokens[0]!.id}};
  expect(applySplitOrJoinV2(structuredClone(doc),cmd)).toMatchObject({code:"ROW_SPLIT_NO_WORDS"});
  const result=applyRowEditV2(doc,doc.rowEditRevision??0,cmd);
  expect(result.ok).toBe(false);expect(result.diagnostics.map(d=>d.code)).toEqual(["ROW_SPLIT_NO_WORDS"]);
  expect(result.document).toBe(doc);expect(doc).toEqual(before);
});

const NEW = id(900001);
const selection = (row: ReturnType<typeof rowOf>, first: number, last: number) => ({
  startTokenId: row.tokens[first]!.id, endTokenId: row.tokens[last]!.id,
});
const cursor = (row: ReturnType<typeof rowOf>, beforeTokenId: string | null): SplitRowCommandV2 => ({
  kind: "split_row", rowId: row.id, newRowId: NEW, at: { beforeTokenId },
});
const joinCommand = (row: ReturnType<typeof rowOf>, direction: "previous" | "next", words: JoinRowsCommandV2["words"] = null): JoinRowsCommandV2 => ({
  kind: "join_rows", rowId: row.id, direction, words,
});

function direct(doc: ReturnType<typeof docOf>, command: SplitRowCommandV2 | JoinRowsCommandV2) {
  assertValid(doc);
  const before = structuredClone(doc);
  const working = structuredClone(doc);
  expect(applySplitOrJoinV2(working, command)).toBeNull();
  assertValid(working);
  expect(doc).toEqual(before);
  const rows = narration(working);
  rows.forEach(assertTokens);
  expect(rows.flatMap(ids)).toEqual(narration(doc).flatMap(ids));
  return working;
}

function refused(doc: ReturnType<typeof docOf>, command: SplitRowCommandV2 | JoinRowsCommandV2, code: string, entityId?: string) {
  const before = structuredClone(doc);
  // Direct API consumes a disposable working copy, even when a late guard refuses.
  expect(applySplitOrJoinV2(structuredClone(doc), command)).toMatchObject({
    code, ...(entityId ? { entityId } : {}),
  });
  const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, command);
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map(d => d.code)).toEqual([code]);
  expect(result.document).toBe(doc);
  expect(doc).toEqual(before);
}

it("recognises exact cursor, selection and pinned/unpinned join shapes", () => {
  const row = rowOf(20, "one two three");
  const split = cursor(row, row.tokens[1]!.id);
  const join = joinCommand(row, "previous");
  for (const valid of [split, cursor(row, null), { ...split, at: selection(row, 0, 1) }, join,
    { ...join, direction: "next", words: selection(row, 1, 2) }, { ...join, destinationRowId: NEW }]) {
    expect(isSplitOrJoinCommandV2(valid), JSON.stringify(valid)).toBe(true);
  }
  for (const invalid of [null, [], {}, 1, { ...split, kind: "other" }, { ...split, rowId: "" },
    { ...split, rowId: 2 }, { ...split, newRowId: "" }, { ...split, newRowId: row.id },
    { ...split, newRowId: null }, { ...split, extra: 1 }, { ...split, at: {} },
    { ...split, at: [] }, { ...split, at: { beforeTokenId: "" } }, { ...split, at: { beforeTokenId: 2 } },
    { ...split, at: { beforeTokenId: null, extra: true } }, { ...split, at: { startTokenId: "a" } },
    { ...split, at: { startTokenId: "", endTokenId: "b" } }, { ...split, at: { ...selection(row, 0, 1), extra: true } },
    { ...join, direction: "above" }, { kind: "join_rows", rowId: row.id, direction: "next" },
    { ...join, words: {} }, { ...join, words: undefined }, { ...join, words: [] }, { ...join, extra: 1 },
    { ...join, destinationRowId: row.id }, { ...join, destinationRowId: "" }, { ...join, destinationRowId: null },
  ]) expect(isSplitOrJoinCommandV2(invalid), JSON.stringify(invalid)).toBe(false);
});

it("inverse predicate requires the exact adjacent pair and whole source range", () => {
  const a = rowOf(21, "one two"), b = rowOf(22, "three four"), c = rowOf(23, "five six");
  const doc = docOf(a, b, c);
  const pair = [a.id, b.id] as const;
  for (const command of [joinCommand(b, "previous"), joinCommand(a, "next"),
    joinCommand(b, "previous", selection(b, 0, 1)), { ...joinCommand(a, "next"), destinationRowId: b.id }]) {
    expect(joinReversesSplitV2(doc, command, pair)).toBe(true);
  }
  for (const command of [joinCommand(a, "previous"), joinCommand(b, "next"), joinCommand(c, "previous"),
    { ...joinCommand(b, "previous"), rowId: NEW }, { ...joinCommand(b, "previous"), destinationRowId: c.id },
    joinCommand(b, "previous", selection(b, 0, 0)), joinCommand(b, "previous", selection(b, 1, 0))]) {
    expect(joinReversesSplitV2(doc, command, pair)).toBe(false);
  }
  expect(joinReversesSplitV2(doc, joinCommand(b, "previous"), [b.id, c.id])).toBe(false);
});

it("edge selections and cursor before last keep exact punctuation, repeated Unicode and final newline", () => {
  const row = rowOf(24, "écho,  écho last!\n");
  const doc = docOf(row);
  for (const [at, expected, order] of [
    [selection(row, 0, 0), ["écho,", "écho last!\n"], [NEW, row.id]],
    [selection(row, 2, 2), ["écho,  écho", "last!\n"], [row.id, NEW]],
    [{ beforeTokenId: row.tokens[2]!.id }, ["écho,  écho", "last!\n"], [row.id, NEW]],
  ] as const) {
    const result = direct(doc, { kind: "split_row", rowId: row.id, newRowId: NEW, at });
    expect(narration(result).map(r => r.text)).toEqual(expected);
    expect(narration(result).map(r => r.id)).toEqual(order);
  }
});

it("snaps a split inside a semantic direction to the end of the complete direction", () => {
  const row = rowOf(25, "go [slow now] again");
  const doc = docOf(row);
  const result = direct(doc, cursor(row, row.tokens[2]!.id));
  expect(narration(result).map(r => r.text)).toEqual(["go [slow now]", "again"]);
  expect(narration(result)[0]!.tokens.map(t => t.spoken)).toEqual([undefined, false, false]);
  refused(doc, { kind: "split_row", rowId: row.id, newRowId: NEW, at: selection(row, 2, 2) }, "ROW_SELECTION_INVALID");
});

it("selected joins use spaces and leave the source row alive in both directions", () => {
  const a = rowOf(26, "one two"), b = rowOf(27, "three four"), c = rowOf(28, "five six");
  const doc = docOf(a, b, c);
  const above = direct(doc, joinCommand(b, "previous", selection(b, 0, 0)));
  expect(narration(above).map(r => [r.id, r.text])).toEqual([[a.id, "one two three"], [b.id, "four"], [c.id, "five six"]]);
  const below = direct(doc, joinCommand(b, "next", selection(b, 1, 1)));
  expect(narration(below).map(r => [r.id, r.text])).toEqual([[a.id, "one two"], [b.id, "three"], [c.id, "four five six"]]);
});

it("refuses invalid split ranges, duplicate IDs, and missing rows", () => {
  const a = rowOf(29, "one two three four"), b = rowOf(30, "five six");
  const doc = docOf(a, b);
  const valid = cursor(a, a.tokens[2]!.id);
  const cases: [SplitRowCommandV2, string][] = [
    [cursor(a, null), "ROW_SPLIT_NO_WORDS"],
    [cursor(a, a.tokens[0]!.id), "ROW_SPLIT_NO_WORDS"],
    [cursor(a, NEW), "ROW_SELECTION_INVALID"],
    [{ ...valid, at: selection(a, 2, 1) }, "ROW_SELECTION_INVALID"],
    [{ ...valid, at: { startTokenId: NEW, endTokenId: a.tokens[2]!.id } }, "ROW_SELECTION_INVALID"],
    [{ ...valid, at: selection(a, 0, 3) }, "ROW_SPLIT_WHOLE_ROW"],
    [{ ...valid, at: selection(a, 1, 2) }, "ROW_SPLIT_MID_ROW"],
    [{ ...valid, newRowId: b.id }, "ROW_ID_DUPLICATE"],
    [{ ...valid, rowId: id(900002) }, "ROW_NOT_FOUND"],
  ];
  assertValid(doc);
  for (const [command, code] of cases) refused(doc, command, code);
});

it("refuses joins past edges, across sections, with stale pins or an interior selection", () => {
  const a = rowOf(31, "one two three"), b = rowOf(32, "four five six");
  const doc = docOf(a, b);
  assertValid(doc);
  refused(doc, joinCommand(a, "previous"), "ROW_JOIN_NO_NEIGHBOUR");
  refused(doc, joinCommand(b, "next"), "ROW_JOIN_NO_NEIGHBOUR");
  refused(doc, { ...joinCommand(a, "next"), destinationRowId: NEW }, "ROW_JOIN_TARGET_CHANGED");
  refused(doc, joinCommand(b, "previous", selection(b, 1, 2)), "ROW_JOIN_MID_ROW");
  refused(doc, joinCommand(a, "next", selection(a, 0, 1)), "ROW_JOIN_MID_ROW");
  const section = { type: "section" as const, id: id(900003), orderKey: "section", title: "Break", version: 1 };
  refused(docOf(a, section, b), joinCommand(b, "previous"), "ROW_JOIN_SECTION_BREAK");
  refused(docOf(a, section, b), { ...cursor(a, null), rowId: section.id }, "ROW_NOT_FOUND");
});

it("refuses splitting a comment or a performance note across two rows", () => {
  const a = rowOf(33, "one two three four");
  const command = cursor(a, a.tokens[2]!.id);
  const range = selection(a, 1, 2);
  const comment = { id: id(900004), kind: "comment" as const, rowId: a.id,
    anchor: { kind: "text", blockId: a.id, ...range } };
  const doc = docOf(a);
  doc.rowReferences = [comment];
  assertValid(doc);
  refused(doc, command, "ROW_REFERENCE_REVIEW_REQUIRED", comment.id);
  delete doc.rowReferences;
  a.annotations = [{ id: id(900005), kind: "performance_note", range: {
    blockId: a.id, ...range, startAffinity: "before", endAffinity: "after", quotedText: "two three", anchorVersion: 1,
  }, value: "Emphasize", includeInPrompter: true, version: 1 }];
  assertValid(doc);
  refused(doc, command, "ROW_ANCHOR_STRADDLES_BOUNDARY", a.annotations[0]!.id);
});

it("moves a later visual and word-owned note, leaving earlier authored objects in their original row", () => {
  const row = rowOf(34, "one two three four five six");
  const first = still(910001, "first image");
  const second = still(910003, "second image");
  const anchor = (index: number) => ({
    blockId: row.id, tokenId: row.tokens[index]!.id, affinity: "before" as const,
    quotedWord: row.tokens[index]!.value, anchorVersion: 1,
  });
  row.primaryVisualSequence!.slots = [first, {
    ...second, relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: anchor(4) },
  }];
  const note = (n: number, i: number) => ({
    id: id(n), kind: "performance_note" as const, range: {
      blockId: row.id, ...selection(row, i, i), startAffinity: "before" as const,
      endAffinity: "after" as const, quotedText: row.tokens[i]!.value, anchorVersion: 1,
    }, value: "Emphasize", includeInPrompter: true, version: 1,
  });
  const kept = note(910005, 0);
  const moved = note(910006, 5);
  row.annotations = [kept, moved];
  const doc = docOf(row);
  const references = [0, 5].map(i => ({
    id: id(910010 + i), rowId: row.id, kind: "comment" as const,
    anchor: { kind: "text", blockId: row.id, ...selection(row, i, i) },
  }));
  doc.rowReferences = references;
  const result = direct(doc, cursor(row, row.tokens[2]!.id));
  const [left, right] = narration(result);
  expect(left!.annotations).toEqual([kept]);
  expect(right!.annotations).toEqual([{ ...moved, range: { ...moved.range, blockId: NEW } }]);
  expect(result.rowReferences).toEqual([references[0], {
    ...references[1], rowId: NEW, anchor: { ...references[1]!.anchor, blockId: NEW },
  }]);
  expect(left!.primaryVisualSequence!.slots).toHaveLength(1);
  expect(left!.primaryVisualSequence!.slots[0]).toMatchObject({ id: first.id, payload: first.payload });
  const movedSlots = right!.primaryVisualSequence!.slots;
  expect(movedSlots).toHaveLength(2);
  expect(movedSlots[0]).toMatchObject({ payload: { kind: "on_camera", presenterChoiceId: null } });
  expect(movedSlots[1]).toMatchObject({
    id: second.id, payload: second.payload,
    boundaryBefore: { kind: "spoken_word", anchor: {
      blockId: NEW, tokenId: row.tokens[4]!.id, quotedWord: "five",
    } },
  });
  const projected = projectPrimarySequenceV2(result).rows;
  expect(projected[0]!.cards[0]).toMatchObject({ slotId: first.id, startTokenIndex: 0, endTokenIndexExclusive: 2 });
  expect(projected[1]!.cards[1]).toMatchObject({ slotId: second.id, startTokenIndex: 2, endTokenIndexExclusive: 4 });
});

it("an intervening framing edit makes a matching pair an ordinary join rather than restoring old content", () => {
  const row = rowOf(35, "one two three four");
  row.primaryVisualSequence!.slots = [still(920001, "clipped image")];
  const initial = docOf(row);
  const session = createRowEditSessionV2(initial);
  const split = session.apply(cursor(row, row.tokens[2]!.id));
  expect(split.ok).toBe(true);
  assertValid(split.document);
  const made = narration(split.document)[1]!;
  const framed = session.applyVisualEdit({
    kind: "set_on_camera_framing", blockId: NEW, slotId: made.primaryVisualSequence!.slots[0]!.id, framing: "tight",
  });
  expect(framed.ok).toBe(true);
  assertValid(framed.document);
  const command = joinCommand(made, "previous");
  expect(joinReversesSplitV2(framed.document, command, [row.id, NEW])).toBe(true);
  const joined = session.apply(command);
  expect(joined.ok).toBe(true);
  assertValid(joined.document);
  const result = narration(joined.document)[0]!;
  expect(result.text).toBe("one two\nthree four");
  expect(ids(result)).toEqual(ids(row));
  expect(result.primaryVisualSequence!.slots[1]).toMatchObject({ payload: { kind: "on_camera", framing: "tight" } });
  expect(projectPrimarySequenceV2(joined.document).rows[0]!.cards[0]).toMatchObject({ endTokenIndexExclusive: 2 });
});

it("refuses unsupported rows and different inclusion states", () => {
  const row = rowOf(36, "one two");
  const other = rowOf(37, "three four");
  other.state = "excluded";
  const mixed = docOf(row, other);
  assertValid(mixed);
  refused(mixed, joinCommand(other, "previous"), "ROW_SPLIT_JOIN_UNSUPPORTED");
  const direction = { type: "direction" as const, id: id(920003), orderKey: "direction",
    text: "Hold wide", buildBehavior: "timeline_marker" as const, version: 1 };
  refused(docOf(row, direction), { ...cursor(row, null), rowId: direction.id }, "ROW_SPLIT_JOIN_UNSUPPORTED");
  refused(docOf(row, direction), joinCommand(row, "next"), "ROW_SPLIT_JOIN_UNSUPPORTED");
  const plain = rowOf(38, "hold wide");
  plain.plainDirection = true;
  plain.tokens.forEach(t => { t.spoken = false; });
  assertValid(docOf(plain));
  refused(docOf(plain), cursor(plain, plain.tokens[1]!.id), "ROW_SPLIT_JOIN_UNSUPPORTED");
  // Deliberately malformed defensive working-copy inputs: neither a narration
  // with unattached direction brackets nor a spoken row owning a Stash clip
  // should be edited. Do not claim these are valid persisted active rows.
  const malformed = rowOf(39, "go [hold wide");
  expect(applySplitOrJoinV2(docOf(malformed), cursor(malformed, malformed.tokens[1]!.id))).toMatchObject({
    code: "ROW_SPLIT_JOIN_UNSUPPORTED", blockId: malformed.id,
  });
  const clip = { type: "visual_only" as const, id: id(920004), orderKey: "clip", version: 1,
    payload: { kind: "visual" as const, payloadId: id(920005), pictureKind: "clip" as const,
      source: { kind: "media_reference" as const, mediaReferenceId: id(920006) }, audioPolicy: "mute" as const },
    visualOnlyTiming: { kind: "visual_only" as const, selectedSourceRange: { startFrame: 0, durationFrames: 24 } } };
  row.attachedFootage = { clip };
  expect(applySplitOrJoinV2(docOf(row), cursor(row, row.tokens[1]!.id))).toMatchObject({
    code: "ROW_SPLIT_JOIN_UNSUPPORTED", blockId: row.id,
  });
});

it("refuses an ID already saved in Stash and a join across its return gap", () => {
  const a = rowOf(40, "one two");
  const b = rowOf(41, "three four");
  const c = rowOf(42, "five six");
  const initial = docOf(a, b, c);
  const parked = applyRowEditV2(initial, 0, { kind: "stash_rows", rowIds: [b.id], bundleId: id(930001) });
  expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
  assertValid(parked.document);
  expect(parked.document.stash?.[0]!.originalGap).toMatchObject({ afterRowId: a.id, beforeRowId: c.id });
  refused(parked.document, { ...cursor(a, a.tokens[1]!.id), newRowId: b.id }, "ROW_ID_DUPLICATE");
  refused(parked.document, joinCommand(c, "previous"), "ROW_REFERENCE_REVIEW_REQUIRED", id(930001));
});

it("refuses a wordless row's undefined picture or authored camera instead of dropping it", () => {
  const spoken = rowOf(43, "one two");
  for (const payload of [
    { kind: "undefined" as const, payloadId: id(940001), description: "Need a picture" },
    { kind: "on_camera" as const, presenterChoiceId: null, framing: "tight" as const },
  ]) {
    const note = rowOf(44, "[hold here]");
    const slot = note.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw new Error("Expected content slot");
    note.primaryVisualSequence!.slots = [{ ...slot, payload }];
    refused(docOf(spoken, note), joinCommand(note, "previous"), "ROW_SPLIT_JOIN_UNSUPPORTED", slot.id);
    refused(docOf(note, spoken), joinCommand(spoken, "previous"), "ROW_SPLIT_JOIN_UNSUPPORTED", slot.id);
  }
});

it("refuses a straddling beat and overlay with the exact entity ID", () => {
  const a = rowOf(45, "one two three four");
  const command = cursor(a, a.tokens[2]!.id);
  a.performanceBeats = [{ id: id(950001), range: {
    blockId: a.id, ...selection(a, 1, 2), startAffinity: "before", endAffinity: "after",
    quotedText: "two three", anchorVersion: 1,
  }, version: 1 }];
  const doc = docOf(a);
  assertValid(doc);
  refused(doc, command, "ROW_ANCHOR_STRADDLES_BOUNDARY", a.performanceBeats[0]!.id);
  delete a.performanceBeats;
  const point = (i: number) => ({ kind: "word" as const, anchor: { blockId: a.id,
    tokenId: a.tokens[i]!.id, affinity: "before" as const, quotedWord: a.tokens[i]!.value, anchorVersion: 1 } });
  a.overlayEvents = [{ id: id(950002), payload: {
    kind: "visual", payloadId: id(950003), pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id(950004) },
    sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
  }, timing: { kind: "timed", start: point(1), end: point(2) }, version: 1 }];
  assertValid(doc);
  refused(doc, command, "ROW_ANCHOR_STRADDLES_BOUNDARY", a.overlayEvents[0]!.id);
});

it("retargets trailing transition, music and supporting gap, but refuses a join that would erase a referenced boundary", () => {
  const a = rowOf(46, "one two"), b = rowOf(47, "three four"), c = rowOf(48, "five six");
  const doc = docOf(a, b, c);
  const transition = { id: id(960001), fromRowId: b.id, toRowId: c.id,
    effect: "crossfade", settings: { frames: 6 }, state: "active" as const };
  const cue = { id: id(960002), startRowId: a.id, endRowId: b.id, source: {
    mediaReferenceId: id(960003), artifactId: id(960004), artifactVersion: 1, contentHash: `sha256:${"b".repeat(64)}`,
  }, settings: { gainDb: -12 } };
  const supporting = { id: id(960005), version: 1, orderKey: "gap", role: "editor_note" as const, content: "Review",
    placement: { kind: "point" as const, anchor: { kind: "between_blocks" as const, beforeBlockId: b.id, afterBlockId: c.id } } };
  doc.rowTransitions = [transition];
  doc.rowAudioSpans = [cue];
  doc.activeDraft.supportingItems = [supporting];
  const split = direct(doc, cursor(b, b.tokens[1]!.id));
  expect(split.rowTransitions).toEqual([{ ...transition, fromRowId: NEW }]);
  expect(split.rowAudioSpans).toEqual([{ ...cue, endRowId: NEW }]);
  expect(split.activeDraft.supportingItems).toEqual([{ ...supporting, placement: {
    kind: "point", anchor: { ...supporting.placement.anchor, beforeBlockId: NEW },
  } }]);
  const rejoined = direct(split, joinCommand(narration(split)[2]!, "previous"));
  expect(rejoined.rowTransitions).toEqual([transition]);
  expect(rejoined.rowAudioSpans).toEqual([cue]);
  expect(rejoined.activeDraft.supportingItems).toEqual([supporting]);
  // Music only covers the first two rows: the ordinary join to the third is refused first.
  refused(doc, joinCommand(c, "previous"), "ROW_REFERENCE_REVIEW_REQUIRED", cue.id);
  delete doc.rowAudioSpans;
  refused(doc, joinCommand(c, "previous"), "ROW_REFERENCE_REVIEW_REQUIRED", transition.id);
  delete doc.rowTransitions;
  refused(doc, joinCommand(c, "previous"), "ROW_REFERENCE_REVIEW_REQUIRED", supporting.id);
});

it("moves a card reference with its card and refuses when the card loses its words", () => {
  const a = rowOf(49, "one two");
  const b = rowOf(50, "three four five");
  const visual = still(970001, "Referenced picture");
  b.primaryVisualSequence!.slots = [visual];
  const reference = { id: id(970003), rowId: b.id, kind: "reference" as const,
    anchor: { kind: "card", blockId: b.id, cardId: visual.id } };
  const doc = docOf(a, b);
  doc.rowReferences = [reference];
  const result = direct(doc, joinCommand(b, "previous", selection(b, 0, 0)));
  expect(result.rowReferences).toEqual([{ ...reference, rowId: a.id, anchor: { ...reference.anchor, blockId: a.id } }]);
  const wordless = rowOf(51, "[hold here]");
  wordless.primaryVisualSequence!.slots = [visual];
  const lost = docOf(wordless, a);
  lost.rowReferences = [{ ...reference, rowId: wordless.id, anchor: { ...reference.anchor, blockId: wordless.id } }];
  refused(lost, joinCommand(a, "previous"), "ROW_REFERENCE_REVIEW_REQUIRED", reference.id);
});

it("refuses a supporting range spanning the cut but retargets a completely moved range", () => {
  const row = rowOf(52, "one two three four");
  const doc = docOf(row);
  const range = { blockId: row.id, ...selection(row, 1, 2),
    startAffinity: "before" as const, endAffinity: "after" as const,
    quotedText: "two three", anchorVersion: 1 };
  const item = { id: id(980001), orderKey: "support", version: 1, role: "citation" as const,
    content: "Review this range", placement: { kind: "range" as const, range } };
  doc.activeDraft.supportingItems = [item];
  assertValid(doc);
  refused(doc, cursor(row, row.tokens[2]!.id), "ROW_REFERENCE_REVIEW_REQUIRED", item.id);
  const moved = direct(doc, cursor(row, row.tokens[1]!.id));
  expect(moved.activeDraft.supportingItems).toEqual([{ ...item, placement: {
    kind: "range", range: { ...range, blockId: NEW },
  } }]);
});

it("forwards an unresolved source layout diagnostic from coverage instead of discarding pictures", () => {
  // The defensive working-copy branch is only reachable when a stored layout
  // cannot be resolved. This deliberately invalid word pin is not a valid
  // persisted edit input.
  const row = rowOf(53, "one two three");
  row.primaryVisualSequence!.slots.push({
    ...still(990001, "Unresolved visual"), relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: {
      blockId: row.id, tokenId: id(990005), quotedWord: "missing", affinity: "before", anchorVersion: 1,
    } },
  });
  const doc = docOf(row);
  expect(applySplitOrJoinV2(structuredClone(doc), cursor(row, row.tokens[1]!.id))).toMatchObject({
    code: "RANGE_SEQUENCE_UNRESOLVED",
  });
});

function cutRows(source: NarrationBlockV2, first: number, last: number) {
  const cut = cutNarrationWordRangeV2(source, selection(source, first, last));
  if ("code" in cut) throw new Error(JSON.stringify(cut));
  return {
    remaining: { ...structuredClone(source), ...cut.remaining },
    saved: { ...rowOf(62, cut.extracted.text), ...cut.extracted },
  };
}

it("cuts prefix, middle and suffix by identity, with exact UTF-16 offsets and newline ownership", () => {
  const source = rowOf(60, "😀é,  café café last!\n");
  const original = structuredClone(source);
  assertValid(docOf(source));
  const cases = [
    { first: 0, last: 0, remaining: "café café last!\n", extracted: "😀é,",
      kept: [1, 2, 3], moved: [0], keptOffsets: [[0,4],[5,9],[10,15]], movedOffsets: [[0,4]] },
    { first: 1, last: 1, remaining: "😀é, café last!\n", extracted: "café",
      kept: [0, 2, 3], moved: [1], keptOffsets: [[0,4],[5,9],[10,15]], movedOffsets: [[0,4]] },
    { first: 2, last: 3, remaining: "😀é,  café", extracted: "café last!\n",
      kept: [0, 1], moved: [2, 3], keptOffsets: [[0,4],[6,10]], movedOffsets: [[0,4],[5,10]] },
  ];
  for (const c of cases) {
    const { remaining, saved } = cutRows(source, c.first, c.last);
    expect([remaining.text, saved.text]).toEqual([c.remaining, c.extracted]);
    const expected = (indices: number[], offsets: number[][]) => indices.map((i, j) => ({
      ...source.tokens[i]!, startOffset: offsets[j]![0], endOffset: offsets[j]![1],
    }));
    expect(remaining.tokens).toEqual(expected(c.kept, c.keptOffsets));
    expect(saved.tokens).toEqual(expected(c.moved, c.movedOffsets));
    expect([...ids(remaining), ...ids(saved)].sort()).toEqual(ids(source).sort());
    assertValid(docOf(remaining, saved));
    expect(source).toEqual(original);
  }
});

it("refuses whole-row, missing and reversed IDs, plain notes and every kind of direction overlap", () => {
  const row = rowOf(63, "go [hold here] then end");
  const plain = rowOf(64, "literal note");
  plain.plainDirection = true;
  plain.tokens.forEach(t => { t.spoken = false; });
  assertValid(docOf(row, plain));
  // Malformed delimiter fixture intentionally cannot pass strict validation.
  const malformed = rowOf(65, "go [hold here");
  const cases = [
    [row, selection(row, 0, 4), "ROW_STASH_WHOLE_ROW"],
    [row, { startTokenId: NEW, endTokenId: row.tokens[3]!.id }, "ROW_SELECTION_INVALID"],
    [row, { startTokenId: row.tokens[0]!.id, endTokenId: NEW }, "ROW_SELECTION_INVALID"],
    [row, selection(row, 4, 0), "ROW_SELECTION_INVALID"],
    [row, selection(row, 2, 2), "ROW_SELECTION_INVALID"],
    [row, selection(row, 1, 2), "ROW_STASH_DIRECTION_BOUNDARY"],
    [row, selection(row, 0, 1), "ROW_STASH_DIRECTION_BOUNDARY"],
    [row, selection(row, 2, 3), "ROW_STASH_DIRECTION_BOUNDARY"],
    [plain, selection(plain, 0, 0), "ROW_SELECTION_INVALID"],
    [malformed, selection(malformed, 0, 0), "ROW_STAGE_DIRECTION_INVALID"],
  ] as const;
  for (const [source, words, code] of cases) {
    const original = structuredClone(source);
    expect(cutNarrationWordRangeV2(source, words)).toMatchObject({
      code, blockId: source.id, jsonPath: "/activeDraft",
    });
    expect(source).toEqual(original);
  }
  const { remaining, saved } = cutRows(row, 3, 3);
  expect([remaining.text, saved.text]).toEqual(["go [hold here] end", "then"]);
  expect(remaining.tokens.map(t => t.spoken)).toEqual([undefined, false, false, undefined]);
  assertValid(docOf(remaining, saved));
});

function wordObjects() {
  const source = rowOf(61, "keep these move both last");
  const range = (i: number, j: number) => ({
    blockId: source.id, ...selection(source, i, j), startAffinity: "before" as const,
    endAffinity: "after" as const, quotedText: source.text.slice(source.tokens[i]!.startOffset, source.tokens[j]!.endOffset),
    anchorVersion: 1,
  });
  const point = (i: number) => ({
    kind: "word" as const, anchor: { blockId: source.id, tokenId: source.tokens[i]!.id,
      quotedWord: source.tokens[i]!.value, affinity: "before" as const, anchorVersion: 1 },
  });
  source.annotations = [0, 2].map((i) => ({
    id: id(1000010+i), kind: "performance_note", range: range(i,i+1), value: "Emphasize",
    includeInPrompter: true, version: 2,
  }));
  source.performanceBeats = [0, 2].map(i => ({
    id: id(1000020+i), range: range(i,i+1), version: 3,
  }));
  source.overlayEvents = [0, 2].map(i => ({
    id: id(1000030+i), payload: { kind: "visual", payloadId: id(1000040+i), pictureKind: "image",
      source: { kind: "media_reference", mediaReferenceId: id(1000050+i) }, sourceUsage: null,
      audioPolicy: "mute", framingPolicy: "contain" },
    timing: { kind: "timed", start: point(i), end: point(i+1) }, version: 4,
  }));
  source.notes = ["Keep this row note"];
  return { source, range, point };
}

function assertWordOwners(source: NarrationBlockV2, remaining: NarrationBlockV2, saved: NarrationBlockV2) {
  for (const key of ["annotations", "performanceBeats"] as const) {
    const [kept, moved] = source[key]!;
    expect(remaining[key]).toEqual([kept]);
    expect(saved[key]).toEqual([{ ...moved, range: { ...moved!.range, blockId: saved.id } }]);
  }
  const [kept, moved] = source.overlayEvents;
  const timing = moved!.timing;
  if (timing.start?.kind !== "word" || timing.end?.kind !== "word") throw new Error("Expected two word anchors");
  expect(remaining.overlayEvents).toEqual([kept]);
  expect(saved.overlayEvents).toEqual([{ ...moved, timing: { ...timing,
    start: { ...timing.start, anchor: { ...timing.start.anchor, blockId: saved.id } },
    end: { ...timing.end, anchor: { ...timing.end.anchor, blockId: saved.id } },
  } }]);
  expect(remaining.notes).toEqual(source.notes);
  expect(saved.notes).toEqual([]);
  expect(ids(remaining)).toEqual([source.tokens[0]!.id, source.tokens[1]!.id, source.tokens[4]!.id]);
  expect(ids(saved)).toEqual(ids(source).slice(2,4));
}

it("moves only wholly selected word objects, retaining row notes and orphan visuals", () => {
  const { source } = wordObjects();
  source.unattachedVisuals = [{ slotId: id(1000060), version: 2, payload: {
    kind: "visual", payloadId: id(1000061), pictureKind: "intentional_placeholder",
    source: { kind: "intentional_placeholder", text: "waiting picture" }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
  } }];
  const before = structuredClone(source);
  assertValid(docOf(source));
  const { remaining, saved } = cutRows(source, 2, 3);
  expect(moveWordAnchoredEntitiesToStashV2(source, remaining, saved)).toBeNull();
  assertWordOwners(source, remaining, saved);
  expect(remaining.unattachedVisuals).toEqual(source.unattachedVisuals);
  expect(saved.unattachedVisuals).toBeUndefined();
  expect(source).toEqual(before);
  assertValid(docOf(remaining, saved));
});

it.each(["annotations", "performanceBeats", "overlayEvents"] as const)("refuses a straddling %s before mutating either candidate", key => {
  const { source, range, point } = wordObjects();
  if (key === "overlayEvents") {
    source.overlayEvents[1]!.timing = { kind: "timed", start: point(1), end: point(2) };
  } else {
    source[key]![1]!.range = range(1,2);
  }
  const initial = docOf(source);
  assertValid(initial);
  const before = structuredClone(initial);
  const { remaining, saved } = cutRows(source, 2, 3);
  const candidates = structuredClone({ remaining, saved });
  const expected = { code: "ROW_ANCHOR_STRADDLES_BOUNDARY", entityId: source[key]![1]!.id,
    blockId: source.id, jsonPath: "/activeDraft" };
  expect(moveWordAnchoredEntitiesToStashV2(source, remaining, saved)).toMatchObject(expected);
  expect({ remaining, saved }).toEqual(candidates);
  const result = applyRowEditV2(initial, 0, { kind: "stash_selected_words",
    rowId: source.id, words: selection(source,2,3), bundleId: id(1000070), stashRowId: saved.id });
  expect(result.ok).toBe(false);
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toMatchObject(expected);
  expect(result.document).toBe(initial);
  expect(initial).toEqual(before);
});

it("real Stash cut preserves word objects in a spoken saved row, not a compact note", () => {
  const { source } = wordObjects();
  const initial = docOf(source);
  const before = structuredClone(initial);
  assertValid(initial);
  const command = { kind: "stash_selected_words" as const, rowId: source.id, words: selection(source,2,3),
    bundleId: id(1000070), stashRowId: id(1000071) };
  const result = applyRowEditV2(initial, 0, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  assertValid(result.document);
  expect(result.document.stash).toHaveLength(1);
  const bundle = result.document.stash![0]!;
  expect(bundle.id).toBe(command.bundleId);
  expect(bundle.rows).toHaveLength(1);
  const saved = bundle.rows[0];
  if (saved.type !== "narration") throw new Error("Expected narration");
  const remaining = narration(result.document)[0]!;
  expect(saved.id).toBe(command.stashRowId);
  expect(saved.plainDirection).toBeUndefined();
  expect(result.document.stashOutline).toEqual([{ rowId: saved.id, kind: "row", sectionId: null, parentRowId: null }]);
  expect([remaining.text, saved.text]).toEqual(["keep these last", "move both"]);
  assertWordOwners(source, remaining, saved);
  [remaining,saved].forEach(assertTokens);
  expect(initial).toEqual(before);
  initial.rowReferences = [{ id: id(1000072), rowId: source.id, kind: "comment",
    anchor: { kind: "text", blockId: source.id, ...selection(source,2,3) } }];
  assertValid(initial);
  const withRef = structuredClone(initial);
  const refused = applyRowEditV2(initial,0,command);
  expect(refused.ok).toBe(false);
  expect(refused.diagnostics.map(d => d.code)).toEqual(["ROW_REFERENCE_REVIEW_REQUIRED"]);
  expect(refused.document).toBe(initial);
  expect(initial).toEqual(withRef);
});

it("an object-free selected range becomes a plain note and the prior-start picture remains once", () => {
  const source = rowOf(66, "keep take these last");
  const picture = still(1000080,"prior picture");
  source.primaryVisualSequence!.slots = [picture];
  const doc = docOf(source);
  assertValid(doc);
  const result = applyRowEditV2(doc,0,{ kind: "stash_selected_words", rowId: source.id,
    words: selection(source,1,2), bundleId: id(1000082), stashRowId: id(1000083) });
  expect(result.ok,JSON.stringify(result.diagnostics)).toBe(true);
  assertValid(result.document);
  const saved = result.document.stash![0]!.rows[0];
  if (saved.type !== "narration") throw new Error("Expected note");
  const retained = narration(result.document)[0]!;
  expect(saved.plainDirection).toBe(true);
  expect(saved.tokens.map(t => t.spoken)).toEqual([false,false]);
  expect(ids(saved)).toEqual(ids(source).slice(1,3));
  expect(ids(retained)).toEqual([source.tokens[0]!.id,source.tokens[3]!.id]);
  expect(retained.primaryVisualSequence!.slots).toHaveLength(2);
  expect(retained.primaryVisualSequence!.slots[0]).toEqual(picture);
  expect(retained.primaryVisualSequence!.slots[1]).toMatchObject({
    payload: { kind: "on_camera", presenterChoiceId: null },
    boundaryBefore: { kind: "spoken_word", anchor: { blockId: source.id, tokenId: source.tokens[3]!.id } },
  });
  expect(projectPrimarySequenceV2(result.document).rows[0]!.cards[0]).toMatchObject({
    slotId: picture.id, startTokenIndex: 0, endTokenIndexExclusive: 1,
  });
  expect(saved.primaryVisualSequence!.slots.map(s => s.kind === "content" && s.payload.kind)).toEqual(["on_camera"]);
});

it("refuses a music pin and historical review end that would disappear inside a joined row", () => {
  const a = rowOf(67,"one two"), b = rowOf(68,"three four"), c = rowOf(69,"five six");
  const doc = docOf(a,b,c);
  const cue: RowAudioSpanIntentV2 = { id: id(1000090), startRowId: a.id, endRowId: c.id,
    source: { mediaReferenceId: id(1000091), artifactId: id(1000092), artifactVersion: 1, contentHash: `sha256:${"b".repeat(64)}` },
    settings: { gainDb: -12 }, timing: { sourceInFrame: 0,
      timelineIn: { kind: "row_edge", blockId: b.id, edge: "start" },
      timelineOut: { kind: "row_edge", blockId: c.id, edge: "end" } } };
  doc.rowAudioSpans = [cue];
  assertValid(doc);
  const command = joinCommand(b,"previous");
  expect(applySplitOrJoinV2(structuredClone(doc),command)).toEqual({
    code: "ROW_REFERENCE_REVIEW_REQUIRED", blockId: b.id, entityId: cue.id, jsonPath: "/activeDraft",
    message: "A music cue is pinned to the edge between these rows. Move the pin before joining them.",
  });
  refused(doc,command,"ROW_REFERENCE_REVIEW_REQUIRED",cue.id);
  delete cue.timing;
  cue.review = { previousEndRowId: b.id, previousSettings: { gainDb: -12 }, alert: "Music shortened by this move" };
  assertValid(doc);
  const next = joinCommand(b,"next");
  refused(doc,next,"ROW_REFERENCE_REVIEW_REQUIRED",cue.id);
  const split = direct(doc,cursor(b,b.tokens[1]!.id));
  expect(split.rowAudioSpans).toEqual([{ ...cue, review: { ...cue.review, previousEndRowId: NEW } }]);
});

it("preserves unrelated historical parked overlay gaps but refuses the actual live joined gap", () => {
  const a = rowOf(70,"one two"), b = rowOf(71,"three four"), x = rowOf(72,"saved words");
  const event: OverlayEventV2 = { id: id(1000100), version: 1, payload: {
    kind: "visual", payloadId: id(1000101), pictureKind: "image",
    source: { kind: "media_reference", mediaReferenceId: id(1000102) }, sourceUsage: null, audioPolicy: "mute",
  }, timing: { kind: "timed", start: { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: x.id }, durationMs: 500 } };
  x.overlayEvents = [event];
  const doc = docOf(a,b);
  doc.stash = [{ id: id(1000103), rows: [x], supportingItems: [] }];
  assertValid(doc);
  const command = joinCommand(a,"next");
  const joined = direct(doc,command);
  expect(joined.stash).toEqual(doc.stash);
  event.timing.start = { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: b.id };
  assertValid(doc);
  expect(applySplitOrJoinV2(structuredClone(doc),command)).toEqual({
    code: "ROW_REFERENCE_REVIEW_REQUIRED", blockId: a.id, entityId: event.id, jsonPath: "/activeDraft",
    message: "A saved Stash row times an overlay at the gap between these two rows. Restore or delete it before joining them.",
  });
  refused(doc,command,"ROW_REFERENCE_REVIEW_REQUIRED",event.id);
});
