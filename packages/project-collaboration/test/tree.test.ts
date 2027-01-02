import { randomUUID } from "node:crypto";

import { applyRowEditV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { editIntroOutroV2 } from "@vera/contracts/authoring-v2-intro-outro";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  applyRootChange, characterKey, findDraftRowText, lostAppendAnchor, splitConflictsWithAccepted, prepareJoinCopies, positionBetween, readRoot, sameJson, seedRoot, upgradeRows, type JsonObject,
} from "../src/tree.js";
import { scriptFor } from "./helpers.js";

function shared(document: ScriptDocumentV2): Y.Doc {
  const doc = new Y.Doc();
  const ideas = { schemaVersion: "stt-idea-outline/v1", documentId: document.id, items: [] };
  doc.transact(() => { seedRoot(doc, { document, ideas } as unknown as JsonObject); });
  return doc;
}

function copy(doc: Y.Doc): Y.Doc {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  return other;
}

function edit(doc: Y.Doc, mutate: (document: ScriptDocumentV2) => void): void {
  const before = readRoot(doc);
  const after = structuredClone(before);
  mutate((after as unknown as { document: ScriptDocumentV2 }).document);
  doc.transact(() => { applyRootChange(doc, before, after); });
}

function merge(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
}

const draft = (doc: Y.Doc) => (readRoot(doc) as unknown as { document: ScriptDocumentV2 }).document;
const narration = (doc: Y.Doc, index: number) =>
  draft(doc).activeDraft.blocks.filter((block) => block.type === "narration")[index] as NarrationBlockV2;

// Exercise the same pre-merge proof and correction used under the server
// lock, with a disposable candidate (a refusal never commits the candidate).
function joinPrevious(doc: Y.Doc) {
  const before = readRoot(doc);
  const script = draft(doc);
  const result = applyRowEditV2(script, script.rowEditRevision ?? 0,
    { kind: "join_rows", rowId: narration(doc, 1).id, direction: "previous", words: null });
  expect(result.ok).toBe(true);
  doc.transact(() => applyRootChange(doc, before, { ...before, document: result.document as unknown as JsonObject }));
}

function applyJoinUpdate(head: Y.Doc, writer: Y.Doc) {
  const update = Y.encodeStateAsUpdate(writer, Y.encodeStateVector(head));
  const proof = prepareJoinCopies(head, Y.decodeUpdate(update), readRoot(head).document);
  try {
    Y.applyUpdate(head, update);
    head.transact(() => proof.correct());
  } finally { proof.close(); }
}

describe("#2524 Join copy identities", () => {
  it("keeps intentionally repeated words and the original moved tokens", () => {
    const head = shared(scriptFor(randomUUID(), ["same here", "same here"]));
    const left = copy(head), right = copy(head);
    const moved = narration(head, 1).tokens.map(token => token.id);
    const target = narration(head, 0).id;
    const original = findDraftRowText(head, target)!;
    const baseIds = Array.from({ length: original.length }, (_, i) => characterKey(original, i));
    joinPrevious(left); joinPrevious(right);
    applyJoinUpdate(head, left); applyJoinUpdate(head, right);
    expect(narration(head, 0).text).toBe("same here\nsame here");
    expect(narration(head, 0).tokens.slice(2).map(token => token.id)).toEqual(moved);
    expect(Array.from({ length: baseIds.length }, (_, i) => characterKey(original, i))).toEqual(baseIds);
  });

  it("does not treat a split recreating the same row ID as the previous move", () => {
    const head = shared(scriptFor(randomUUID(), ["first row", "second paragraph"]));
    const source = narration(head, 1).id, target = narration(head, 0).id;
    const first = copy(head);
    joinPrevious(first); applyJoinUpdate(head, first);
    const splitter = copy(head), before = readRoot(splitter), script = draft(splitter);
    const split = applyRowEditV2(script, script.rowEditRevision ?? 0, { kind: "split_row", rowId: target,
      newRowId: source, at: { beforeTokenId: narration(splitter, 0).tokens[2]!.id } });
    expect(split.ok).toBe(true);
    splitter.transact(() => applyRootChange(splitter, before, { ...before, document: split.document as unknown as JsonObject }));
    applyJoinUpdate(head, splitter);
    expect(narration(head, 1).id).toBe(source);
    const again = copy(head);
    joinPrevious(again); applyJoinUpdate(head, again);
    expect(narration(head, 0).text).toBe("first row\nsecond paragraph");
    expect(head.getMap("vera-join-accepted").size).toBe(2);
  });

  it.each([false, true])("refuses a repeated Join when a copy is missing (first missing: %s)", firstMissing => {
    const head = shared(scriptFor(randomUUID(), ["first row", "second paragraph"]));
    const left = copy(head), right = copy(head);
    joinPrevious(left); joinPrevious(right);
    applyJoinUpdate(head, left);
    if (firstMissing) {
      const editor = copy(head);
      edit(editor, doc => { (doc.activeDraft.blocks[1] as NarrationBlockV2).text = "first row"; });
      applyJoinUpdate(head, editor);
    } else {
      edit(right, doc => { (doc.activeDraft.blocks[1] as NarrationBlockV2).text = "first row"; });
    }
    const saved = narration(head, 0).text;
    const candidate = copy(head);
    expect(() => applyJoinUpdate(candidate, right)).toThrow("Ambiguous repeated Join");
    expect(narration(head, 0).text).toBe(saved);
    expect(saved).toBe(firstMissing ? "first row" : "first row\nsecond paragraph");
  });

  it("rejects a malformed move interval before accepting any copy", () => {
    const head = shared(scriptFor(randomUUID(), ["first row", "second paragraph"]));
    const writer = copy(head);
    joinPrevious(writer);
    const actions = writer.getMap<Record<string, unknown>>("vera-join-actions");
    const [key, value] = [...actions.entries()][0]!;
    actions.set(key, { ...value, length: -1 });
    expect(() => applyJoinUpdate(head, writer)).toThrow("Invalid Join copy identity");
    expect(narration(head, 1).text).toBe("second paragraph");
  });

  it("refuses a later deletion addressed to a discarded copy", () => {
    const head = shared(scriptFor(randomUUID(), ["first row", "second paragraph"]));
    const first = copy(head), late = copy(head);
    first.clientID = 100; late.clientID = 200;
    joinPrevious(first); joinPrevious(late);
    applyJoinUpdate(head, first); applyJoinUpdate(head, late);
    expect(narration(head, 0).text).toBe("first row\nsecond paragraph");
    edit(late, doc => { (doc.activeDraft.blocks[1] as NarrationBlockV2).text = "first row\nsecond paragrap"; });
    expect(() => applyJoinUpdate(head, late)).toThrow("Edit to a discarded Join copy");
    expect(narration(head, 0).text).toBe("first row\nsecond paragraph");
  });

  it("refuses a continuation that would precede the retained copy", () => {
    const head = shared(scriptFor(randomUUID(), ["first row", "second paragraph"]));
    const early = copy(head), edited = copy(head);
    early.clientID = 100; edited.clientID = 200;
    joinPrevious(early); joinPrevious(edited);
    edit(edited, doc => { (doc.activeDraft.blocks[1] as NarrationBlockV2).text = "first row\nsecond paragrap"; });
    applyJoinUpdate(head, early); applyJoinUpdate(head, edited);
    expect(narration(head, 0).text).toBe("first row\nsecond paragrap");
    edit(early, doc => { (doc.activeDraft.blocks[1] as NarrationBlockV2).text += " late"; });
    const candidate = copy(head);
    expect(() => applyJoinUpdate(candidate, early)).toThrow("Continuation of a discarded Join would move");
    expect(narration(head, 0).text).toBe("first row\nsecond paragrap");
  });
});

describe("#2524 split generation identities", () => {
  function splitAt(doc: Y.Doc, index: number) {
    const before = readRoot(doc), script = draft(doc);
    const row = narration(doc, 0);
    const result = applyRowEditV2(script, script.rowEditRevision ?? 0,
      { kind: "split_row", rowId: row.id, newRowId: randomUUID(), at: { beforeTokenId: row.tokens[index]!.id } });
    expect(result.ok).toBe(true);
    doc.transact(() => applyRootChange(doc, before, { ...before, document: result.document as unknown as JsonObject }));
  }

  it("covers the earlier terminal origin, not just the peer's new end, in both directions", () => {
    const base = shared(scriptFor(randomUUID(), ["same same end"]));
    const alice = copy(base), bob = copy(base);
    const state = Y.encodeStateVector(base);
    edit(alice, next => { (next.activeDraft.blocks[1] as NarrationBlockV2).text += " ALICE"; });
    edit(bob, next => { (next.activeDraft.blocks[1] as NarrationBlockV2).text += " BOB"; });
    const bobAppend = Y.encodeStateAsUpdate(bob, state);
    Y.applyUpdate(base, bobAppend);
    const beforeSplit = Y.encodeStateVector(base);
    const oldOrigin = characterKey(findDraftRowText(base, narration(base, 0).id)!, "same same end".length - 1);
    const headIds = Array.from({ length: 4 }, (_, i) => characterKey(findDraftRowText(base, narration(base, 0).id)!, i));
    splitAt(bob, 1);
    const splitBytes = Y.encodeStateAsUpdate(bob, beforeSplit);
    const appendBytes = Y.encodeStateAsUpdate(alice, state);
    const split = Y.decodeUpdate(splitBytes), append = Y.decodeUpdate(appendBytes);
    expect(bob.getMap("vera-splits").has(oldOrigin!)).toBe(false);
    expect(lostAppendAnchor(alice, append, split)).toBe(true);
    const splitFirst = copy(base);
    Y.applyUpdate(splitFirst, splitBytes);
    expect(lostAppendAnchor(splitFirst, append)).toBe(true);
    expect(Array.from({ length: 4 }, (_, i) => characterKey(findDraftRowText(splitFirst, narration(base, 0).id)!, i))).toEqual(headIds);
    Y.applyUpdate(base, appendBytes);
    expect(splitConflictsWithAccepted(base, split)).toBe(true);
    expect(narration(base, 0).text).toMatch(/^same same end (ALICE BOB|BOB ALICE)$/u);
  });

  it("allows deliberate typing after a known split, but not a later unseen generation on the same origin", () => {
    const base = shared(scriptFor(randomUUID(), ["one two three four"]));
    splitAt(base, 2);
    const alice = copy(base), bob = copy(base);
    const state = Y.encodeStateVector(base);
    edit(alice, next => { (next.activeDraft.blocks[1] as NarrationBlockV2).text += " ALICE"; });
    const append = Y.decodeUpdate(Y.encodeStateAsUpdate(alice, state));
    expect(alice.getMap("vera-after-split").size).toBe(1);
    expect(alice.getMap("vera-append-basis").size).toBe(1);
    expect(lostAppendAnchor(base, append)).toBe(false);
    edit(bob, next => { (next.activeDraft.blocks[1] as NarrationBlockV2).text += " BOB"; });
    splitAt(bob, 1);
    const splitBytes = Y.encodeStateAsUpdate(bob, state);
    expect(lostAppendAnchor(alice, append, Y.decodeUpdate(splitBytes))).toBe(true);
    expect(lostAppendAnchor(bob, append)).toBe(true);
  });
});

describe("shared document mapping", () => {
  it("hands back exactly the script it was given, and the script is valid", () => {
    const document = scriptFor(randomUUID(), ["hello world", "Take a breath [pause here] and go on."]);
    expect(validateScriptDocumentV2(document).diagnostics).toEqual([]);
    const doc = shared(document);
    expect(sameJson(draft(doc), document)).toBe(true);
    expect(sameJson(draft(copy(doc)), document)).toBe(true);
  });

  it("retains compact Research Stash snapshots through materialization and unrelated narration edits", () => {
    const document = scriptFor(randomUUID(), ["hello world"]);
    document.stashResearchItems = [{
      id: randomUUID(), sectionId: null, noteRowId: null, kind: "quote",
      quote: {
        researchQuoteId: randomUUID(), researchProjectId: randomUUID(), researchSourceId: randomUUID(),
        researchQuoteVersion: 2, spokenText: "Original words", displayText: "Edited words",
        speakerName: "Synthetic speaker", speakerTitle: "", citationText: "Synthetic citation",
        italicSpan: null, templateRevision: "template-v1",
      },
      background: null,
    }];
    const doc = shared(document);
    expect(sameJson(draft(copy(doc)), document)).toBe(true);
    edit(doc, (next) => { (next.activeDraft.blocks[1] as NarrationBlockV2).text = "hello brave world"; });
    expect(draft(doc).stashResearchItems).toEqual(document.stashResearchItems);
    expect(validateScriptDocumentV2(draft(doc)).diagnostics).toEqual([]);
  });

  it("merges two people's changes to one Intro, and their Intros added at once (#2558)", () => {
    const document = scriptFor(randomUUID(), ["", "Welcome back."]);
    const row = document.activeDraft.blocks[1]!, id = randomUUID(), version = { id: "made-up-show-1", name: "Made-up Show" };
    const placement = { size: 100, x: 0, y: 0, rotation: 0, photoBoost: 100 };
    const add = (next: ScriptDocumentV2) => { next.introOutro = [{ id, kind: "intro", rowId: row.id, version, placement }]; };
    const mine = shared(document), theirs = copy(mine);
    edit(mine, add);
    edit(theirs, add);
    merge(mine, theirs);
    expect(draft(mine).introOutro).toEqual([{ id, kind: "intro", rowId: row.id, version, placement }]);
    edit(mine, (next) => { (next.introOutro![0] as { placement: unknown }).placement = { ...placement, size: 120 }; });
    edit(theirs, (next) => { (next.introOutro![0] as { version: unknown }).version = { ...version, name: "Renamed" }; });
    merge(mine, theirs);
    expect(draft(mine).introOutro).toMatchObject([{ version: { name: "Renamed" }, placement: { size: 120 } }]);
    expect(sameJson(draft(theirs), draft(mine))).toBe(true);
    expect(validateScriptDocumentV2(draft(mine)).diagnostics).toEqual([]);
  });

  it("keeps the first Intro and the first Outro added at once, and two settings of one picture (#2558)", () => {
    const document = scriptFor(randomUUID(), ["Hello there.", "Goodbye."]);
    const [first, last] = document.activeDraft.blocks.filter(block => block.type === "narration");
    const version = { id: "made-up-show-1", name: "Made-up Show" };
    const placement = { size: 100, x: 0, y: 0, rotation: 0, photoBoost: 100 };
    const intro = { id: randomUUID(), kind: "intro" as const, rowId: first!.id, version, placement };
    const outro = { id: randomUUID(), kind: "outro" as const, rowId: last!.id, version, musicStart: { blockId: first!.id,
      tokenId: first!.tokens[0]!.id, quotedWord: "Hello", wordsBefore: 0, followingTokenIds: [], nextBlockId: null } };
    const mine = shared(document), theirs = copy(mine);
    edit(mine, (next) => { next.introOutro = [intro]; });
    edit(theirs, (next) => { next.introOutro = [outro]; });
    merge(mine, theirs);
    expect(draft(mine).introOutro?.map(({ kind }) => kind).sort()).toEqual(["intro", "outro"]);
    expect(sameJson(draft(theirs), draft(mine))).toBe(true);
    expect(validateScriptDocumentV2(draft(mine)).diagnostics).toEqual([]);
    const place = (change: object) => (next: ScriptDocumentV2) => {
      const item = next.introOutro!.find(({ kind }) => kind === "intro") as typeof intro;
      item.placement = { ...item.placement, ...change };
    };
    edit(mine, place({ size: 130 }));
    edit(theirs, place({ x: 12, y: -3 }));
    merge(mine, theirs);
    expect(draft(mine).introOutro).toContainEqual({ ...intro, placement: { ...placement, size: 130, x: 12, y: -3 } });
    edit(mine, (next) => { delete next.introOutro; });
    merge(mine, theirs);
    expect(draft(theirs).introOutro).toBeUndefined();
  });

  it.each([false, true])("keeps one Intro and one Swish when two people add it at once (another transition saved: %s) (#2558)", (another) => {
    const document = scriptFor(randomUUID(), ["", "Welcome back.", "And on.", "The end."]);
    // The fixture's first block is a section heading.
    const rows = document.activeDraft.blocks.filter(block => block.type === "narration");
    const slot = rows[0]!.primaryVisualSequence!.slots[0]!;
    if (slot.kind === "content") slot.payload = { kind: "on_camera", presenterChoiceId: null };
    if (another) document.rowTransitions = [{ id: randomUUID(), fromRowId: rows[2]!.id, toRowId: rows[3]!.id, effect: "Cross Dissolve",
      settings: { durationFrames: 24, alignment: "center" }, state: "active" }];
    const add = (next: ScriptDocumentV2) => {
      const added = editIntroOutroV2(next, { kind: "edit_intro_outro", edit: { action: "add_intro", rowId: rows[0]!.id,
        version: { id: "made-up-show-1", name: "Made-up Show" } } });
      if (!added.ok) throw new Error(added.message);
      Object.assign(next, added.document);
    };
    const mine = shared(document), theirs = copy(mine);
    edit(mine, add);
    edit(theirs, add);
    merge(mine, theirs);
    expect(draft(mine).introOutro).toHaveLength(1);
    expect(draft(mine).rowTransitions?.filter(({ effect }) => effect === "Swish")).toHaveLength(1);
    expect(draft(mine).rowTransitions).toHaveLength(another ? 2 : 1);
    expect(sameJson(draft(theirs), draft(mine))).toBe(true);
    expect(validateScriptDocumentV2(draft(mine)).diagnostics).toEqual([]);
  });

  it("keeps tokens it would not have produced itself until the text changes", () => {
    const document = scriptFor(randomUUID(), ["hello, world"]);
    const row = document.activeDraft.blocks[1] as NarrationBlockV2;
    row.tokens = [
      { id: randomUUID(), value: "hello", startOffset: 0, endOffset: 5 },
      { id: randomUUID(), value: "world", startOffset: 7, endOffset: 12 },
    ];
    const doc = shared(document);
    expect(sameJson(draft(doc), document)).toBe(true);
  });

  it("keeps word IDs through an edit and gives a new word a new ID", () => {
    const document = scriptFor(randomUUID(), ["hello world"]);
    const original = (document.activeDraft.blocks[1] as NarrationBlockV2).tokens;
    const doc = shared(document);
    edit(doc, (next) => { (next.activeDraft.blocks[1] as NarrationBlockV2).text = "hello brave world"; });
    const tokens = narration(doc, 0).tokens;
    expect(tokens.map((token) => token.value)).toEqual(["hello", "brave", "world"]);
    expect([tokens[0]!.id, tokens[2]!.id]).toEqual([original[0]!.id, original[1]!.id]);
    expect(validateScriptDocumentV2(draft(doc)).diagnostics).toEqual([]);
  });

  it("merges two people typing in the same paragraph without losing a character", () => {
    const a = shared(scriptFor(randomUUID(), ["hello world"]));
    const b = copy(a);
    edit(a, (next) => { (next.activeDraft.blocks[1] as NarrationBlockV2).text = "hello big world"; });
    edit(b, (next) => { (next.activeDraft.blocks[1] as NarrationBlockV2).text = "hello world today"; });
    merge(a, b);
    expect(narration(a, 0).text).toBe("hello big world today");
    expect(sameJson(readRoot(a), readRoot(b))).toBe(true);
    expect(validateScriptDocumentV2(draft(a)).diagnostics).toEqual([]);
  });

  it("keeps concurrent typing when a row moves from Draft to Extras (#539)", () => {
    const document = scriptFor(randomUUID(), ["hello world"]);
    const rowId = document.activeDraft.blocks[1]!.id;
    const mover = shared(document);
    const writer = copy(mover);
    const before = readRoot(mover);
    const parked = applyRowEditV2(draft(mover), 0, {
      kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID(),
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    mover.transact(() => {
      applyRootChange(mover, before, { ...before, document: parked.document as unknown as JsonObject });
    });
    edit(writer, (next) => { (next.activeDraft.blocks[1] as NarrationBlockV2).text = "hello brave world"; });

    merge(mover, writer);

    expect(sameJson(readRoot(mover), readRoot(writer))).toBe(true);
    expect(draft(mover).activeDraft.blocks.some((block) => block.id === rowId)).toBe(false);
    expect(draft(mover).stash?.flatMap((bundle) => bundle.rows)).toEqual([
      expect.objectContaining({ id: rowId, text: "hello brave world" }),
    ]);
    expect(findDraftRowText(mover, rowId)).toBeUndefined();
  });

  it("keeps concurrent typing and the original word IDs when an Extras row returns to Draft", () => {
    const document = scriptFor(randomUUID(), ["hello world"]);
    const row = document.activeDraft.blocks[1] as NarrationBlockV2;
    const section = document.activeDraft.blocks[0]!;
    const bundleId = randomUUID();
    const parked = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [row.id], bundleId });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    const mover = shared(parked.document);
    const writer = copy(mover);

    const before = readRoot(mover);
    const restored = applyRowEditV2(draft(mover), 1, {
      kind: "restore_stash", bundleId,
      destination: { sectionId: section.id, afterRowId: null, beforeRowId: null },
    });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    mover.transact(() => {
      applyRootChange(mover, before, { ...before, document: restored.document as unknown as JsonObject });
    });
    edit(writer, (next) => { (next.stash![0]!.rows[0] as NarrationBlockV2).text = "hello brave world"; });

    merge(mover, writer);

    expect(sameJson(readRoot(mover), readRoot(writer))).toBe(true);
    expect(draft(mover).stash).toEqual([]);
    const returned = narration(mover, 0);
    expect(returned).toMatchObject({ id: row.id, text: "hello brave world" });
    expect([returned.tokens[0]!.id, returned.tokens[2]!.id]).toEqual(row.tokens.map((token) => token.id));
    expect(findDraftRowText(mover, row.id)?.toJSON()).toBe("hello brave world");
  });

  it("upgrades a previously saved tree without replacing its Draft text", () => {
    const document = scriptFor(randomUUID(), ["hello world", "stored in Extras"]);
    const draftId = document.activeDraft.blocks[1]!.id;
    const stashId = document.activeDraft.blocks[2]!.id;
    const parked = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [stashId], bundleId: randomUUID() });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);

    const legacy = shared({ ...parked.document, stash: [] });
    // The original mapping kept Draft rows as entities and stored bundle rows as JSON.
    const stored = legacy.getMap<Y.Map<unknown>>("vera").get("document")!;
    const bundles = stored.get("stash") as Y.Map<Y.Map<unknown>>;
    const bundle = parked.document.stash![0]!;
    stored.delete("\u0000stashPresent");
    const legacyBundle = new Y.Map<unknown>();
    bundles.set(bundle.id, legacyBundle);
    for (const [key, value] of Object.entries(bundle)) legacyBundle.set(key, value as unknown);

    const doc = copy(legacy);
    const before = readRoot(doc);
    expect(draft(doc)).toEqual(parked.document);
    const originalText = findDraftRowText(doc, draftId);
    expect(originalText).toBeDefined();
    expect(doc.transact(() => upgradeRows(doc))).toBe(true);
    expect(doc.transact(() => upgradeRows(doc))).toBe(false);
    expect(readRoot(doc)).toEqual(before);
    expect(findDraftRowText(doc, draftId)).toBe(originalText);
    expect(readRoot(copy(doc))).toEqual(before);
  });

  it("never duplicates or drops a row when two people move it at once", () => {
    const a = shared(scriptFor(randomUUID(), ["one", "two", "three", "four"]));
    const b = copy(a);
    const ids = draft(a).activeDraft.blocks.map((block) => block.id);
    edit(a, (next) => { next.activeDraft.blocks.push(next.activeDraft.blocks.splice(1, 1)[0]!); });
    edit(b, (next) => { next.activeDraft.blocks.splice(3, 0, next.activeDraft.blocks.splice(1, 1)[0]!); });
    expect(draft(a).activeDraft.blocks.map((block) => block.id)).toEqual([ids[0], ids[2], ids[3], ids[4], ids[1]]);
    merge(a, b);
    const merged = draft(a).activeDraft.blocks.map((block) => block.id);
    expect([...merged].sort()).toEqual([...ids].sort());
    expect(draft(b).activeDraft.blocks.map((block) => block.id)).toEqual(merged);
  });

  it("orders inserted positions strictly between their neighbours", () => {
    let low = "";
    const keys: string[] = [];
    for (let index = 0; index < 200; index += 1) keys.push(low = positionBetween(low, null));
    expect([...keys].sort()).toEqual(keys);
    let high = keys[1]!;
    for (let index = 0; index < 200; index += 1) {
      const middle = positionBetween(keys[0]!, high);
      expect(middle > keys[0]! && middle < high).toBe(true);
      high = middle;
    }
  });
});
