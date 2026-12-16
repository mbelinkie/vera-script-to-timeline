import { describe, expect, it } from "vitest";
import { spliceNarrationTextV2, createRowEditSessionV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { docOf, id, rowOf } from "./support/helper-examples-v2.js";

function identity(row: NarrationBlockV2, reserved: string[] = []) {
  return {
    documentId: id(1), revision: 0,
    reservedIds: new Set([id(1), id(2), row.id, ...row.tokens.map(t => t.id),
      row.primaryVisualSequence!.id, ...row.primaryVisualSequence!.slots.map(s => s.id), ...reserved]),
  };
}
const edit = (startOffset: number, endOffset: number, insertedText: string, n = 8000) =>
  ({ startOffset, endOffset, insertedText, editId: id(n) });

describe("direct narration splice identity and refusal", () => {
  it("refuses stale source token coordinates and an actual stale transaction without changing input", () => {
    const row = rowOf();
    row.tokens[1]!.startOffset = 0; // source text and saved offsets disagree
    const before = structuredClone(row);
    expect(spliceNarrationTextV2(row, edit(0, 0, "new "), identity(row)))
      .toMatchObject({ ok: false, code: "NARRATION_TEXT_GRAMMAR_UNSUPPORTED" });
    expect(row).toEqual(before);

    const current = rowOf();
    const document = docOf(current);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const session = createRowEditSessionV2(document);
    const command = { kind: "edit_narration_text" as const, rowId: current.id, ...edit(0, 0, "new ") };
    expect(session.apply(command, 0).ok).toBe(true);
    const committed = structuredClone(session.document);
    expect(session.revision).toBe(1);
    expect(session.undoDepth).toBe(1);
    const redoDepth = session.redoDepth;
    const depth = session.undoDepth;
    const revision = session.revision;
    const stale = session.apply(command, 0);
    expect(stale).toMatchObject({ ok: false, diagnostics: [{ code: "ROW_REVISION_STALE" }] });
    expect(session.document).toEqual(committed);
    expect(session.undoDepth).toBe(depth);
    expect(session.revision).toBe(revision);
    expect(session.redoDepth).toBe(redoDepth);
    expect(stale.document).toEqual(committed);
  });

  it("inserts beside repeated words without stealing their IDs, then refuses a reserved collision", () => {
    const row = rowOf("one two one three");
    const before = structuredClone(row);
    const ids = row.tokens.map(t => t.id);
    const change = edit(8, 8, "one ");
    const result = spliceNarrationTextV2(row, change, identity(row));
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.code);
    const created = result.createdTokenIds[0]!;
    expect(result.createdTokenIds).toHaveLength(1);
    expect(result.survivingTokenIds).toEqual(ids);
    expect(result.deletedTokenIds).toEqual([]);
    expect(result.reshapedTokenIds.size).toBe(0);
    expect(result.row.text).toBe("one two one one three");
    expect(result.row.tokens.map(t => [t.id, t.value, t.startOffset, t.endOffset])).toEqual([
      [ids[0], "one", 0, 3], [ids[1], "two", 4, 7], [created, "one", 8, 11],
      [ids[2], "one", 12, 15], [ids[3], "three", 16, 21],
    ]);
    expect(validateScriptDocumentV2(docOf(result.row)).valid).toBe(true);
    expect(spliceNarrationTextV2(row, change, identity(row))).toEqual(result);
    expect(spliceNarrationTextV2(row, change, identity(row, [created])))
      .toMatchObject({ ok: false, code: "NARRATION_TEXT_ID_COLLISION" });
    expect(row).toEqual(before);
  });

  it("replaces only the second repeated word and deletes only its ID", () => {
    const row = rowOf();
    const ids = row.tokens.map(t => t.id);
    const result = spliceNarrationTextV2(row, edit(8, 11, "four"), identity(row));
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.code);
    expect(result.row.text).toBe("one two four three");
    expect(result.row.tokens.map(t => t.id)).toEqual(ids);
    expect(result.row.tokens.map(t => [t.startOffset,t.endOffset])).toEqual([[0,3],[4,7],[8,12],[13,18]]);
    expect(result.createdTokenIds).toEqual([]);
    expect(result.deletedTokenIds).toEqual([]);
    const deletion = spliceNarrationTextV2(result.row, edit(8, 13, "", 8001), identity(result.row));
    expect(deletion.ok).toBe(true);
    if (!deletion.ok) throw Error(deletion.code);
    expect(deletion.row.text).toBe("one two three");
    expect(deletion.row.tokens.map(t => t.id)).toEqual([ids[0], ids[1], ids[3]]);
    expect(deletion.deletedTokenIds).toEqual([ids[2]]);
    expect(deletion.survivingTokenIds).toEqual([ids[0], ids[1], ids[3]]);
    expect(deletion.createdTokenIds).toEqual([]);
    expect(validateScriptDocumentV2(docOf(deletion.row)).valid).toBe(true);
  });

  it.each([[-1,0],[0,99],[2,1],[0.5,1]])("refuses invalid range %s..%s", (start,end) => {
    const row = rowOf();
    const snapshot = structuredClone(row);
    expect(spliceNarrationTextV2(row, edit(start,end,"x"), identity(row)))
      .toMatchObject({ ok:false, code:"NARRATION_TEXT_SPAN_INVALID" });
    expect(row).toEqual(snapshot);
  });

  it("keeps the first fragment's identity on a split and maps both contributors on a join", () => {
    const row = rowOf("harbor");
    const before = structuredClone(row);
    const old = row.tokens[0]!.id;
    const split = spliceNarrationTextV2(row, edit(3, 3, " "), identity(row));
    if (!split.ok) throw Error(split.code);
    expect(split.createdTokenIds).toHaveLength(1);
    const created = split.createdTokenIds[0]!;
    expect(created).not.toBe(old);
    expect(split.row.text).toBe("har bor");
    expect(split.row.version).toBe(row.version);
    expect(split.row.tokens).toEqual([
      { id: old, value: "har", startOffset: 0, endOffset: 3 },
      { id: created, value: "bor", startOffset: 4, endOffset: 7 },
    ]);
    expect(split.survivingTokenIds).toEqual([old]);
    expect(split.deletedTokenIds).toEqual([]);
    expect(split.reshapedTokenIds).toEqual(new Map([[old, [old, created]]]));
    expect(validateScriptDocumentV2(docOf(split.row)).valid).toBe(true);
    expect(row).toEqual(before);
    expect(split.row.primaryVisualSequence).not.toBe(row.primaryVisualSequence);

    const splitBefore = structuredClone(split.row);
    const join = spliceNarrationTextV2(split.row, edit(3, 4, "", 8001), identity(split.row));
    if (!join.ok) throw Error(join.code);
    expect(join.row).toEqual(row);
    expect(join.survivingTokenIds).toEqual([old]);
    expect(join.deletedTokenIds).toEqual([created]);
    expect(join.createdTokenIds).toEqual([]);
    expect(join.reshapedTokenIds).toEqual(new Map([[old, [old]], [created, [old]]]));
    expect(split.row).toEqual(splitBefore);
  });

  it("preserves exact UTF-16 offsets and identities with combining, non-BMP and RTL words", () => {
    const row = rowOf("cafe\u0301 🌊 שלום end");
    const ids = row.tokens.map(t => t.id);
    const before = structuredClone(row);
    const change = edit(9, 9, "new ");
    const result = spliceNarrationTextV2(row, change, identity(row));
    if (!result.ok) throw Error(result.code);
    expect(result.createdTokenIds).toHaveLength(1);
    const added = result.createdTokenIds[0]!;
    expect(result.row.text).toBe("cafe\u0301 🌊 new שלום end");
    expect(result.row.tokens.map(t => [t.id, t.value, t.startOffset, t.endOffset])).toEqual([
      [ids[0], "cafe\u0301", 0, 5], [ids[1], "🌊", 6, 8],
      [added, "new", 9, 12], [ids[2], "שלום", 13, 17], [ids[3], "end", 18, 21],
    ]);
    expect(result.survivingTokenIds).toEqual(ids);
    expect(result.deletedTokenIds).toEqual([]);
    expect(row).toEqual(before);
  });

  it("also refuses deterministic collisions with an existing row token even when omitted from reservedIds", () => {
    const row = rowOf();
    const change = edit(8, 8, "new ");
    const first = spliceNarrationTextV2(row, change, identity(row));
    if (!first.ok) throw Error(first.code);
    expect(first.createdTokenIds).toHaveLength(1);
    row.tokens[0]!.id = first.createdTokenIds[0]!;
    const input = identity(row);
    input.reservedIds.delete(row.tokens[0]!.id);
    const before = structuredClone(row);
    const reserved = [...input.reservedIds];
    expect(spliceNarrationTextV2(row, change, input)).toMatchObject({
      ok: false, code: "NARRATION_TEXT_ID_COLLISION",
    });
    expect(row).toEqual(before);
    expect([...input.reservedIds]).toEqual(reserved);
  });

  it.each([
    ["invalid edit UUID", { editId: "not-a-uuid" }],
    ["unpaired high surrogate", { insertedText: "\ud83c" }],
    ["unpaired low surrogate", { insertedText: "\udf0a" }],
    ["split emoji", { startOffset: 7, endOffset: 7 }],
    ["unsafe offset", { startOffset: Number.MAX_SAFE_INTEGER + 1 }],
  ])("refuses %s without changing input", (_label, overrides) => {
    const row = rowOf("cafe\u0301 🌊 שלום end");
    const snapshot = structuredClone(row);
    expect(spliceNarrationTextV2(row, { ...edit(0, 0, "x"), ...overrides }, identity(row)))
      .toMatchObject({ ok: false, code: "NARRATION_TEXT_SPAN_INVALID" });
    expect(row).toEqual(snapshot);
  });

  it.each([
    ["non-UUID document", { documentId: "invalid" }],
    ["negative revision", { revision: -1 }],
    ["fractional revision", { revision: 0.5 }],
    ["unsafe revision", { revision: Number.MAX_SAFE_INTEGER + 1 }],
  ])("refuses identity with %s", (_label, overrides) => {
    const row = rowOf();
    const before = structuredClone(row);
    expect(spliceNarrationTextV2(row, edit(0, 0, "new "), { ...identity(row), ...overrides }))
      .toMatchObject({ ok: false, code: "NARRATION_TEXT_IDENTITY_INVALID" });
    expect(row).toEqual(before);
  });

  it("refuses wrong target, stale token values, duplicate IDs, unchanged text and unpaired direction edits", () => {
    const plain = { ...rowOf(), plainDirection: true as const };
    const wrongValue = rowOf();
    wrongValue.tokens[1]!.value = "stale";
    const duplicate = rowOf();
    duplicate.tokens[1]!.id = duplicate.tokens[0]!.id;
    const missing = rowOf();
    missing.tokens.pop();
    const direction = rowOf("say [soft voice] now");
    direction.tokens[1]!.spoken = false;
    direction.tokens[2]!.spoken = false;
    const malformed = structuredClone(direction);
    malformed.tokens[2]!.spoken = true;
    const cases: [NarrationBlockV2, ReturnType<typeof edit>, string][] = [
      [plain, edit(0, 0, "new "), "NARRATION_TEXT_TARGET_INVALID"],
      [wrongValue, edit(0, 0, "new "), "NARRATION_TEXT_GRAMMAR_UNSUPPORTED"],
      [duplicate, edit(0, 0, "new "), "NARRATION_TEXT_GRAMMAR_UNSUPPORTED"],
      [missing, edit(0, 0, "new "), "NARRATION_TEXT_GRAMMAR_UNSUPPORTED"],
      [rowOf(), edit(0, 3, "one"), "NARRATION_TEXT_NO_CHANGE"],
      [direction, edit(4, 5, ""), "NARRATION_TEXT_DIRECTION_UNSUPPORTED"],
      [malformed, edit(0, 0, "new "), "NARRATION_TEXT_DIRECTION_UNSUPPORTED"],
    ];
    for (const [row, change, code] of cases) {
      const before = structuredClone(row);
      const input = identity(row);
      const reserved = [...input.reservedIds];
      expect(spliceNarrationTextV2(row, change, input)).toMatchObject({ ok: false, code });
      expect(row).toEqual(before);
      expect([...input.reservedIds]).toEqual(reserved);
    }
  });
});
