import { describe, expect, it } from "vitest";
import { applyRowEditV2 } from "../src/authoring-v2.js";
import { derivedCoverageIdV2 } from "../src/authoring-v2-coverage.js";
import { isStashSelectedWordsCommandV2, isInsertStashNoteWordsCommandV2,
  prepareStashWordCutV2, spliceSpokenStashNoteV2,
  type StashSelectedWordsCommandV2 } from "../src/authoring-v2-stash-words.js";
import type { NarrationBlockV2, ScriptDocumentV2, SupportingItemV2 } from "../src/generated/contracts-v2.js";
import { id,row,documentWith,edit,valid,offsets } from "./support/stash-examples-v2.js";
const cutCommand = (r:NarrationBlockV2, start=1,end=start): StashSelectedWordsCommandV2 => ({
  kind:"stash_selected_words", rowId:r.id, bundleId:id(9001),stashRowId:id(9002),
  words:{startTokenId:r.tokens[start]!.id,endTokenId:r.tokens[end]!.id},
});
const saved = (d:ScriptDocumentV2) => d.stash!.flatMap(b=>b.rows)
  .find(r=>r.id===id(9002)) as NarrationBlockV2;
describe("direct Stash word helper contracts",()=>{
  it("cuts one word then inserts into the original gap and another row without losing the note",()=>{
    const source=row(100,"Alpha beta gamma");
    const other=row(101,"One two");
    const control = row(102, "unchanged control");
    const doc=documentWith(source,other,control);
    valid(doc);
    const cut=edit(doc,cutCommand(source));
    expect(cut.activeDraft.blocks[0]).toMatchObject({text:"Alpha gamma",
      tokens:[source.tokens[0],{...source.tokens[2],startOffset:6,endOffset:11}]});
    expect(saved(cut).text).toBe("beta");
    expect(saved(cut).tokens.map(t=>t.id)).toEqual([source.tokens[1]!.id]);
    expect(saved(cut).stashChecklist).toEqual({completed:false,manualRevision:0});
    const inserted=edit(cut,{kind:"insert_stash_note_words",noteRowId:id(9002),
      rowId:source.id,beforeTokenId:source.tokens[2]!.id});
    const restored=inserted.activeDraft.blocks[0] as NarrationBlockV2;
    expect(restored.text).toBe(source.text);
    expect(restored.tokens.map(t=>t.value)).toEqual(source.tokens.map(t=>t.value));
    expect(restored.tokens[0]!.id).toBe(source.tokens[0]!.id);
    expect(restored.tokens[2]!.id).toBe(source.tokens[2]!.id);
    expect(restored.tokens[1]!.id).not.toBe(source.tokens[1]!.id);
    expect(restored.tokens[1]!.spoken).toBe(true);
    expect(saved(inserted)).toEqual({...saved(cut),stashChecklist:{completed:true,manualRevision:0}});
    expect(inserted.stashOutline).toEqual(cut.stashOutline);
    offsets(restored); offsets(saved(inserted));
    const again=edit(inserted,{kind:"insert_stash_note_words",noteRowId:id(9002),
      rowId:other.id,beforeTokenId:other.tokens[1]!.id});
    const receiver=again.activeDraft.blocks[1] as NarrationBlockV2;
    expect(receiver.text).toBe("One beta two");
    expect(receiver.tokens[0]!.id).toBe(other.tokens[0]!.id);
    expect(receiver.tokens[2]!.id).toBe(other.tokens[1]!.id);
    expect(new Set([receiver.tokens[1]!.id,restored.tokens[1]!.id,source.tokens[1]!.id]).size).toBe(3);
    expect(again.activeDraft.blocks[0]).toEqual(restored);
    expect(again.activeDraft.blocks[2]).toEqual(control);
    expect(saved(again)).toEqual(saved(inserted));
    offsets(receiver);
  });
  it("names both strict guards and separates structural validity from selection semantics",()=>{
    const r=row(100,"a b c"), cmd=cutCommand(r);
    expect(isStashSelectedWordsCommandV2(cmd)).toBe(true);
    for(const input of [null,[],{...cmd,extra:1},{...cmd,rowId:"bad"},
      {...cmd,words:{...cmd.words,extra:true}},
      {...cmd,words:{startTokenId:cmd.words.startTokenId}},
      Object.assign(Object.create(null) as object,cmd)]) expect(isStashSelectedWordsCommandV2(input)).toBe(false);
    const insert={kind:"insert_stash_note_words",noteRowId:id(9002),rowId:r.id,beforeTokenId:r.tokens[1]!.id};
    expect(isInsertStashNoteWordsCommandV2(insert)).toBe(true);
    for(const input of [null,[],{...insert,extra:true},{...insert,beforeTokenId:"bad"},
      {...insert,kind:"wrong"},Object.assign(Object.create(null) as object,insert)])
      expect(isInsertStashNoteWordsCommandV2(input)).toBe(false);
    const doc=documentWith(r);
    const full=cutCommand(r,0,2);
    expect(isStashSelectedWordsCommandV2(full)).toBe(true);
    const before=structuredClone(doc);
    const rejected=applyRowEditV2(doc,0,full);
    expect(rejected.ok).toBe(false);
    expect(rejected.diagnostics.map(d=>d.code)).toContain("ROW_STASH_WHOLE_ROW");
    expect(rejected.document).toBe(doc);
    expect(doc).toEqual(before);
  });
  it("prepares detached rows, refuses reserved IDs, never publishes",()=>{
    const r=row(100,"a b c"), doc=documentWith(r), cmd=cutCommand(r);
    const before=structuredClone(doc);
    const planned=prepareStashWordCutV2(doc,cmd,new Set());
    if("code" in planned) throw Error(planned.message);
    expect(planned.kind).toBe("note");
    expect(planned.updated.text).toBe("a c");
    expect(planned.saved.text).toBe("b");
    expect(planned.saved.tokens[0]!.id).toBe(r.tokens[1]!.id);
    expect(planned.saved.tokens[0]!.spoken).toBe(false);
    expect(planned.updated.version).toBe(r.version+1);
    expect(doc).toEqual(before);
    const committed=edit(doc,cmd);
    expect(committed.activeDraft.blocks[0]).toEqual(planned.updated);
    expect(saved(committed)).toEqual(planned.saved);
    expect(prepareStashWordCutV2(doc,cmd,new Set([cmd.bundleId.toLowerCase()])))
      .toMatchObject({code:"STASH_WORD_ID_DUPLICATE"});
    expect(doc).toEqual(before);
  });
  it("splices UTF-16 text with detached inputs and refuses unsafe offsets",()=>{
    const target=row(100,"😀 café"), copy=row(101,"[word] 🐱");
    const before=structuredClone({target,copy});
    const result=spliceSpokenStashNoteV2(target,copy,target.tokens[1]!.id);
    if("error" in result) throw Error(result.error);
    expect(result.row.text).toBe("😀 [word] 🐱 café");
    expect(result.firstInsertedTokenId).toBe(copy.tokens[0]!.id);
    expect(result.row.tokens.map(t=>t.id)).toEqual([target.tokens[0]!.id,
      ...copy.tokens.map(t=>t.id),target.tokens[1]!.id]);
    expect(result.row.tokens.slice(1,3).every(t=>t.spoken===true)).toBe(true);
    offsets(result.row);
    expect({target,copy}).toEqual(before);
    const corrupt=structuredClone(copy);
    corrupt.tokens[0]!.endOffset+=1;
    const corruptBefore=structuredClone(corrupt);
    expect(spliceSpokenStashNoteV2(target,corrupt,target.tokens[1]!.id)).toMatchObject({error:"The saved word offsets or Unicode text cannot be spliced safely."});
    expect(corrupt).toEqual(corruptBefore);
    expect(spliceSpokenStashNoteV2(target,copy,target.tokens[0]!.id)).toMatchObject({error:"Choose a gap between adjacent spoken words in the same row."});
  });
});

describe("word command shape boundaries", () => {
  const source = row(100, "one two three");
  const cut = cutCommand(source);
  const insert = { kind: "insert_stash_note_words", noteRowId: id(9002),
    rowId: source.id, beforeTokenId: source.tokens[1]!.id };
  for (const [label, command, guard] of [
    ["cut", cut, isStashSelectedWordsCommandV2],
    ["insert", insert, isInsertStashNoteWordsCommandV2],
  ] as const) {
    it(`rejects each malformed ${label} command independently`, () => {
      expect(guard(command)).toBe(true);
      for (const value of [undefined, null, 1, "command", [], Object.create(command),
        Object.assign(Object.create(null) as object, command),
        Object.assign(new (class Command {})(), command), { ...command, extra: 0 },
        { ...command, kind: "wrong" }]) {
        expect(guard(value)).toBe(false);
      }
      for (const key of Object.keys(command)) {
        const missing: Record<string, unknown> = { ...command };
        delete missing[key];
        expect(guard(missing), key).toBe(false);
        if (key.endsWith("Id")) {
          for (const bad of ["invalid", 123, null]) expect(guard({ ...command, [key]: bad }), key).toBe(false);
        }
      }
    });
  }
  it("enforces the nested selection shape and accepts structural reversed ranges", () => {
    expect(isStashSelectedWordsCommandV2({ ...cut, words: {
      startTokenId: source.tokens[2]!.id, endTokenId: source.tokens[0]!.id,
    } })).toBe(true);
    expect(isStashSelectedWordsCommandV2({ ...cut, bundleId: id(0xabcdef).toUpperCase() })).toBe(true);
    for (const words of [null, 2, [], Object.create(cut.words) as object,
      Object.assign(Object.create(null) as object, cut.words),
      Object.assign(new (class Selection {})(), cut.words),
      { ...cut.words, extra: true }, { startTokenId: cut.words.startTokenId },
      { endTokenId: cut.words.endTokenId }, { ...cut.words, startTokenId: "bad" },
      { ...cut.words, endTokenId: "bad" }]) {
      expect(isStashSelectedWordsCommandV2({ ...cut, words })).toBe(false);
    }
  });
});

describe("prepareStashWordCutV2 direct plans", () => {
  it.each([
    [0, 0, "beta gamma delta", "alpha"],
    [1, 2, "alpha delta", "beta gamma"],
    [3, 3, "alpha beta gamma", "delta"],
  ] as const)("plans range %i–%i with exact ownership", (start, end, kept, parked) => {
    const r = row(100, "alpha beta gamma delta");
    const doc = documentWith(r);
    const before = structuredClone(doc);
    const cmd = cutCommand(r, start, end);
    const plan = prepareStashWordCutV2(doc, cmd, new Set());
    if ("code" in plan) throw Error(plan.message);
    expect(plan.kind).toBe("note");
    expect(plan.updated.text).toBe(kept);
    expect(plan.saved.text).toBe(parked);
    expect(plan.saved.tokens.map(t => t.id)).toEqual(r.tokens.slice(start, end + 1).map(t => t.id));
    expect(plan.updated.tokens.map(t => t.id)).toEqual([...r.tokens.slice(0, start), ...r.tokens.slice(end + 1)].map(t => t.id));
    expect(plan.saved.stashChecklist).toEqual({ completed: false, manualRevision: 0 });
    expect(plan.saved.tokens.every(t => t.spoken === false)).toBe(true);
    offsets(plan.updated); offsets(plan.saved);
    const committed = edit(doc, cmd);
    expect(committed.activeDraft.blocks[0]).toEqual(plan.updated);
    expect(saved(committed)).toEqual(plan.saved);
    plan.updated.tokens[0]!.value = "changed";
    plan.saved.tokens[0]!.value = "changed";
    expect(doc).toEqual(before);
  });

  it("refuses all newly owned identity collisions, including generated coverage IDs", () => {
    const r = row(100, "alpha beta gamma");
    const doc = documentWith(r);
    const cmd = { ...cutCommand(r), stashRowId: id(0xabcdef).toUpperCase() };
    const before = structuredClone(doc);
    for (const collision of [cmd.bundleId, cmd.stashRowId,
      derivedCoverageIdV2(`${cmd.stashRowId}:note-sequence`),
      derivedCoverageIdV2(`${cmd.stashRowId}:note-base-slot`)]) {
      expect(prepareStashWordCutV2(doc, cmd, new Set([collision.toLowerCase()])))
        .toMatchObject({ code: "STASH_WORD_ID_DUPLICATE" });
    }
    expect(prepareStashWordCutV2(doc, { ...cmd, bundleId: cmd.stashRowId.toLowerCase() }, new Set()))
      .toMatchObject({ code: "STASH_WORD_ID_DUPLICATE" });
    expect(doc).toEqual(before);
  });

  it("refuses missing, plain-direction, version, coverage and range problems without mutation", () => {
    const r = row(100, "alpha beta gamma");
    const doc = documentWith(r);
    const cmd = cutCommand(r);
    const plain: NarrationBlockV2 = { ...r, plainDirection: true };
    const missingSequence = structuredClone(r);
    delete missingSequence.primaryVisualSequence;
    const cases: Array<[ScriptDocumentV2, StashSelectedWordsCommandV2, string]> = [
      [doc, { ...cmd, rowId: id(99999) }, "ROW_SELECTION_INVALID"],
      [documentWith(plain), cmd, "ROW_SELECTION_INVALID"],
      [documentWith({ ...r, version: Number.MAX_SAFE_INTEGER }), cmd, "ROW_CONTENT_INVALID"],
      [documentWith({ ...r, version: 1.5 }), cmd, "ROW_CONTENT_INVALID"],
      [documentWith(missingSequence), cmd, "STASH_WORD_OWNERSHIP_REVIEW_REQUIRED"],
      [doc, cutCommand(r, 2, 1), "ROW_SELECTION_INVALID"],
      [doc, cutCommand(r, 0, 2), "ROW_STASH_WHOLE_ROW"],
    ];
    for (const [input, selection, code] of cases) {
      const before = structuredClone(input);
      expect(prepareStashWordCutV2(input, selection, new Set())).toMatchObject({ code });
      expect(input).toEqual(before);
    }
  });

  it("uses whole-row stash and restore for a whole selection instead of turning it into a note", () => {
    const source = row(100, "one two three");
    const control = row(101, "still here");
    const doc = documentWith(source, control);
    valid(doc);
    const parked = edit(doc, { kind: "stash_rows", rowIds: [source.id], bundleId: id(9001) });
    expect(parked.activeDraft.blocks).toEqual([control]);
    expect(parked.stash![0]!.rows).toEqual([source]);
    const restored = edit(parked, { kind: "restore_stash", bundleId: id(9001),
      destination: { sectionId: null, afterRowId: null, beforeRowId: control.id } });
    expect(restored.activeDraft.blocks).toEqual([source, control]);
    expect(restored.stash ?? []).toEqual([]);
  });

  it("conserves a moved visual and annotation through ordinary row restoration", () => {
    const source = row(100, "alpha beta gamma delta");
    const control = row(101, "still here");
    const word = source.tokens[1]!;
    const visual = {
      id: id(8001), kind: "content" as const, relation: { kind: "sequential" as const },
      boundaryBefore: { kind: "spoken_word" as const, anchor: { blockId: source.id,
        tokenId: word.id, quotedWord: word.value, affinity: "before" as const, anchorVersion: 1 } },
      payload: { kind: "visual" as const, payloadId: id(8002), pictureKind: "clip" as const,
        source: { kind: "media_reference" as const, mediaReferenceId: id(8003) },
        sourceUsage: { sourceInFrame: 48 }, selectedSourceRange: { startFrame: 48, durationFrames: 96 },
        audioPolicy: "quiet" as const, framingPolicy: "cover" as const },
      playoutPolicy: "match_structural_interval" as const, version: 1,
    };
    source.primaryVisualSequence!.slots.push(visual);
    source.annotations = [{ id: id(8004), kind: "performance_note", range: {
      blockId: source.id, startTokenId: word.id, endTokenId: word.id,
      startAffinity: "before", endAffinity: "after", quotedText: word.value, anchorVersion: 1,
    }, value: "pause", includeInPrompter: true, version: 1 }];
    const doc = documentWith(source, control);
    valid(doc);
    const cmd = cutCommand(source, 1, 2);
    const plan = prepareStashWordCutV2(doc, cmd, new Set());
    if ("code" in plan) throw Error(plan.message);
    expect(plan.kind).toBe("row");
    expect(plan.saved.plainDirection).toBeUndefined();
    expect(plan.saved.tokens.map(t => t.id)).toEqual(source.tokens.slice(1, 3).map(t => t.id));
    expect(plan.saved.annotations).toEqual([{ ...source.annotations[0]!, range: {
      ...source.annotations[0]!.range, blockId: cmd.stashRowId,
    } }]);
    expect(plan.updated.annotations).toEqual([]);
    expect(plan.saved.primaryVisualSequence!.slots).toContainEqual(expect.objectContaining({
      id: visual.id, payload: visual.payload,
    }));
    expect(plan.updated.primaryVisualSequence!.slots.some(slot => slot.id === visual.id)).toBe(false);
    const cut = edit(doc, cmd);
    expect(saved(cut)).toEqual(plan.saved);
    expect(cut.stashOutline![0]!.kind).toBe("row");
    const snapshot = structuredClone(cut);
    const refused = applyRowEditV2(cut, 1, { kind: "insert_stash_note_words",
      noteRowId: cmd.stashRowId, rowId: control.id, beforeTokenId: control.tokens[1]!.id });
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics[0]?.code).toBe("STASH_NOTE_CONTENT_INVALID");
    expect(refused.document).toBe(cut);
    expect(cut).toEqual(snapshot);
    const restored = edit(cut, { kind: "restore_stash", bundleId: cmd.bundleId,
      destination: { sectionId: null, afterRowId: control.id, beforeRowId: null } });
    expect(restored.activeDraft.blocks).toEqual([plan.updated, control, plan.saved]);
    expect(restored.stash ?? []).toEqual([]);
    const all = restored.activeDraft.blocks.flatMap(b => b.type === "narration" ? b.tokens.map(t => t.id) : []);
    expect(all.toSorted()).toEqual([...source.tokens, ...control.tokens].map(t => t.id).toSorted());
    // A range crossing the cut boundary must not be silently divided.
    const straddling = structuredClone(source);
    straddling.annotations![0]!.range.startTokenId = source.tokens[0]!.id;
    straddling.annotations![0]!.range.quotedText = "alpha beta";
    const invalidCut = documentWith(straddling, control);
    const before = structuredClone(invalidCut);
    expect(prepareStashWordCutV2(invalidCut, cmd, new Set()))
      .toMatchObject({ code: "ROW_ANCHOR_STRADDLES_BOUNDARY" });
    expect(invalidCut).toEqual(before);
  });
});

describe("spliceSpokenStashNoteV2 direct boundaries", () => {
  it.each([
    ["a b", "x", "a x b"],
    ["a b", " x ", "a  x b"],
    ["a b", "x ", "a x b"],
    ["a b", " x", "a  x b"],
  ])("preserves whitespace for %j and %j", (text, note, expected) => {
    const target = row(100, text);
    const copy = row(101, note);
    const snap = structuredClone({ target, copy });
    const result = spliceSpokenStashNoteV2(target, copy, target.tokens[1]!.id);
    if ("error" in result) throw Error(result.error);
    expect(result.row.text).toBe(expected);
    expect(result.row.tokens.map(t => t.id)).toEqual([target.tokens[0]!.id, copy.tokens[0]!.id, target.tokens[1]!.id]);
    expect(result.firstInsertedTokenId).toBe(copy.tokens[0]!.id);
    offsets(result.row);
    result.row.tokens[0]!.value = "changed";
    expect({ target, copy }).toEqual(snap);
  });

  it("refuses invalid Unicode, token offsets, empty/nonspoken notes and invalid gaps", () => {
    const target = row(100, "alpha beta gamma");
    const copy = row(101, "one two");
    const badNotes: NarrationBlockV2[] = [
      row(102, "\ud800"), row(102, "\udc00"),
      { ...copy, tokens: [] }, { ...copy, plainDirection: true },
      { ...copy, tokens: [{ ...copy.tokens[0]!, spoken: false }, copy.tokens[1]!] },
    ];
    for (const change of [{ startOffset: -1 }, { startOffset: 0.5 }, { endOffset: 0 },
      { endOffset: 100 }, { value: "wrong" }]) {
      badNotes.push({ ...copy, tokens: [{ ...copy.tokens[0]!, ...change }, copy.tokens[1]!] });
    }
    badNotes.push({ ...copy, tokens: [copy.tokens[0]!, { ...copy.tokens[1]!, startOffset: 1 }] });
    for (const note of badNotes) {
      const snap = structuredClone({ target, note });
      expect(spliceSpokenStashNoteV2(target, note, target.tokens[1]!.id)).toHaveProperty("error");
      expect({ target, note }).toEqual(snap);
    }
    for (const gap of [target.tokens[0]!.id, id(99999)]) {
      expect(spliceSpokenStashNoteV2(target, copy, gap)).toMatchObject({ error: "Choose a gap between adjacent spoken words in the same row." });
    }
    const direction = structuredClone(target);
    direction.tokens[0]!.spoken = false;
    expect(spliceSpokenStashNoteV2(direction, copy, direction.tokens[1]!.id)).toMatchObject({ error: "Choose a gap between adjacent spoken words in the same row." });
    expect(spliceSpokenStashNoteV2(direction, copy, direction.tokens[2]!.id)).toMatchObject({ error: "A note cannot be inserted into a stage direction." });
  });
});

describe("word-cut ownership fences", () => {
  it("refuses row-level references, transitions, audio and active or parked supporting references", () => {
    const source = row(100, "alpha beta gamma");
    const other = row(101, "other words");
    const word = source.tokens[1]!;
    const anchor = { kind: "word" as const, anchor: { blockId: source.id, tokenId: word.id,
      quotedWord: word.value, affinity: "before" as const, anchorVersion: 1 } };
    const support: SupportingItemV2 = { id: id(8001), version: 1, orderKey: "citation",
      role: "citation", content: "Keep citation", placement: { kind: "point", anchor },
      displayAttachment: anchor };
    const input = documentWith(source, other);
    const scenarios: ScriptDocumentV2[] = [
      { ...input, rowReferences: [{ id: id(8002), rowId: source.id, kind: "comment",
        anchor: { kind: "text", blockId: source.id, startTokenId: word.id, endTokenId: word.id } }] },
      { ...input, rowTransitions: [{ id: id(8003), fromRowId: source.id, toRowId: other.id,
        effect: "crossfade", settings: { frames: 6 }, state: "active" }] },
      { ...input, rowAudioSpans: [{ id: id(8004), startRowId: source.id, endRowId: other.id,
        source: { mediaReferenceId: id(8005), artifactId: id(8006), artifactVersion: 1,
          contentHash: input.liveContentHash }, settings: { gainDb: -12 } }] },
      { ...input, activeDraft: { ...input.activeDraft, supportingItems: [support] } },
      { ...input, stash: [{ id: id(8007), rows: [row(102, "parked row")], supportingItems: [support] }] },
    ];
    for (const [index, doc] of scenarios.entries()) {
      // Parked reference is a defensive direct-plan case; no publication attempted.
      if (index < 4) valid(doc);
      const before = structuredClone(doc);
      expect(prepareStashWordCutV2(doc, cutCommand(source), new Set()))
        .toMatchObject({ code: "ROW_REFERENCE_REVIEW_REQUIRED" });
      expect(doc).toEqual(before);
    }
  });

  it("rejects excluded rows, unavailable visual ownership and stage direction cuts", () => {
    const source = row(100, "alpha beta gamma");
    const cmd = cutCommand(source);
    const unattached = structuredClone(source);
    unattached.unattachedVisuals = [{ slotId: id(8001), version: 1, payload: {
      kind: "visual", payloadId: id(8002), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "unattached" }, sourceUsage: null,
      audioPolicy: "mute", framingPolicy: "contain",
    } }];
    const attached = structuredClone(source);
    attached.attachedFootage = { clip: { type: "visual_only", id: id(8003), orderKey: "clip",
      payload: { kind: "visual", payloadId: id(8004), pictureKind: "clip",
        source: { kind: "media_reference", mediaReferenceId: id(8005) },
        audioPolicy: "quiet", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 13, durationFrames: 55 } },
      version: 1 } };
    const direction = row(100, "alpha [quiet] gamma");
    direction.tokens[1] = { ...direction.tokens[1]!, value: "quiet", startOffset: 7, endOffset: 12, spoken: false };
    const malformed = structuredClone(direction);
    malformed.text = "alpha (quiet] gamma";
    const cases: Array<[NarrationBlockV2, string]> = [
      [{ ...source, state: "excluded" }, "ROW_SELECTION_INVALID"],
      [unattached, "STASH_WORD_OWNERSHIP_REVIEW_REQUIRED"],
      [attached, "STASH_WORD_OWNERSHIP_REVIEW_REQUIRED"],
      [direction, "ROW_STASH_DIRECTION_BOUNDARY"],
      [malformed, "ROW_STAGE_DIRECTION_INVALID"],
    ];
    for (const [r, code] of cases) {
      const doc = documentWith(r);
      const before = structuredClone(doc);
      expect(prepareStashWordCutV2(doc, cmd, new Set())).toMatchObject({ code });
      expect(doc).toEqual(before);
    }
  });

  it("keeps prior-start visuals on the source and carries authored camera starts as rows", () => {
    const source = row(100, "alpha beta gamma");
    const base = source.primaryVisualSequence!.slots[0]!;
    if (base.kind !== "content") throw Error("expected content slot");
    base.payload = { kind: "visual", payloadId: id(8001), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "prior visual" }, sourceUsage: null,
      audioPolicy: "mute", framingPolicy: "contain" };
    const doc = documentWith(source);
    valid(doc);
    const plan = prepareStashWordCutV2(doc, cutCommand(source), new Set());
    if ("code" in plan) throw Error(plan.message);
    expect(plan.kind).toBe("note");
    expect(plan.updated.primaryVisualSequence!.slots).toContainEqual(expect.objectContaining({
      id: base.id, payload: base.payload,
    }));
    expect(plan.saved.primaryVisualSequence!.slots.some(slot => slot.id === base.id)).toBe(false);
    const committed = edit(doc, cutCommand(source));
    expect(saved(committed)).toEqual(plan.saved);
    const camera = row(101, "alpha beta gamma");
    const token = camera.tokens[1]!;
    camera.primaryVisualSequence!.slots.push({
      id: id(8002), kind: "content", relation: { kind: "sequential" },
      boundaryBefore: { kind: "spoken_word", anchor: { blockId: camera.id, tokenId: token.id,
        quotedWord: token.value, affinity: "before", anchorVersion: 1 } },
      payload: { kind: "on_camera", presenterChoiceId: null, framing: "tight" },
      playoutPolicy: "match_structural_interval", version: 1,
    });
    const cameraDoc = documentWith(camera);
    valid(cameraDoc);
    const cameraPlan = prepareStashWordCutV2(cameraDoc, cutCommand(camera), new Set());
    if ("code" in cameraPlan) throw Error(cameraPlan.message);
    expect(cameraPlan.kind).toBe("row");
    expect(cameraPlan.saved.primaryVisualSequence!.slots).toContainEqual(expect.objectContaining({
      id: id(8002), payload: { kind: "on_camera", presenterChoiceId: null, framing: "tight" },
    }));
    expect(saved(edit(cameraDoc, cutCommand(camera)))).toEqual(cameraPlan.saved);
  });
});

it.each([
  ["x", "a x b"], [" x", "a x b"], ["x ", "a x b"], [" x ", "a x b"],
])("splices adjacent token spans without losing a separating space (%j)", (note, expected) => {
  const target = row(100, "ab");
  target.tokens = [
    { id: id(7001), value: "a", startOffset: 0, endOffset: 1 },
    { id: id(7002), value: "b", startOffset: 1, endOffset: 2 },
  ];
  const copy = row(101, note);
  const before = structuredClone({ target, copy });
  const result = spliceSpokenStashNoteV2(target, copy, target.tokens[1]!.id);
  if ("error" in result) throw Error(result.error);
  expect(result.row.text).toBe(expected);
  expect(result.row.tokens.map(t => [t.startOffset, t.endOffset])).toEqual([[0, 1], [2, 3], [4, 5]]);
  expect({ target, copy }).toEqual(before);
});
