import { describe, expect, it } from "vitest";

import { applyRowEditV2, createRowEditSessionV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, OverlayEventV2, RowAudioSpanIntentV2, ScriptDocumentV2, SupportingItemV2 } from "@vera/contracts/v2";
import { tableDocument, tableIds, tokenId, wordAnchor } from "./table-fixtures.js";

// Row words: alpha(0) beta(1) gamma(2) delta(3) epsilon(4). Every bracket covers beta..delta.
const id = (value: number) => `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const revision = `sha256:${"b".repeat(64)}`;

const kinds: Record<string, (event: OverlayEventV2) => void> = {
  plain: (event) => { delete event.table; },
  table: () => {},
  "quote box": (event) => {
    delete event.table;
    event.quoteBox = { researchQuoteId: id(1), displayText: "A quote", speakerName: "Ada", speakerTitle: "Writer",
      citationText: "Source", italicSpan: null, templateRevision: revision, backgroundPayloadId: id(2) };
  },
  "lower third": (event) => {
    delete event.table;
    event.lowerThird = { templateRevision: "sha256:7abb4e07a3c6472fd93e6b752a8623855f2fa03a8591fff10e6e33746e7ff2df",
      values: { country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: "Nemo", badgeOverrideAssetId: null } };
  },
};

function overlayDocument(kind = "plain"): ScriptDocumentV2 {
  const doc = tableDocument();
  kinds[kind]!(rowOf(doc).overlayEvents[0]!);
  return doc;
}

function rowOf(doc: ScriptDocumentV2): NarrationBlockV2 {
  const row = doc.activeDraft.blocks.find((block) => block.id === tableIds.row);
  if (row?.type !== "narration") throw new Error("Expected narration");
  return row;
}

/** Replace [from, to) of the saved text; offsets are found from the words themselves. */
function type(doc: ScriptDocumentV2, from: number, to: number, insertedText: string) {
  return applyRowEditV2(doc, doc.rowEditRevision ?? 0, {
    kind: "edit_narration_text", rowId: tableIds.row, startOffset: from, endOffset: to, insertedText, editId: id(900),
  });
}

function saved(result: ReturnType<typeof type>): ScriptDocumentV2 {
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
}

const word = (doc: ScriptDocumentV2, index: number) => rowOf(doc).tokens.find((token) => token.id === tokenId(index))!;
const edge = (doc: ScriptDocumentV2, side: "start" | "end") => {
  const point = rowOf(doc).overlayEvents[0]!.timing[side];
  if (point?.kind !== "word" && point?.kind !== "audible_word_end") throw new Error("Expected a word edge");
  return point.anchor;
};

describe("#1647 typing over the word an overlay bracket sits on", () => {
  for (const kind of Object.keys(kinds)) for (const [side, index] of [["start", 1], ["end", 3]] as const) {
    it.each([
      ["types inside", 1, 1, "q"],
      ["adds punctuation", 99, 99, ","],
      ["shortens", 2, 99, ""],
      ["replaces", 0, 99, "zebra"],
    ])(`${kind} ${side}: %s`, (_name, from, to, text) => {
      const doc = overlayDocument(kind);
      const token = word(doc, index), length = token.value.length;
      const at = (offset: number) => token.startOffset + Math.min(offset, length);
      const session = createRowEditSessionV2(doc);
      const next = saved(session.apply({ kind: "edit_narration_text", rowId: tableIds.row,
        startOffset: at(from), endOffset: at(to), insertedText: text, editId: id(900) }));
      const value = token.value.slice(0, Math.min(from, length)) + text + token.value.slice(Math.min(to, length));
      expect(edge(next, side)).toEqual({ ...edge(doc, side), quotedWord: value, anchorVersion: rowOf(next).version });
      expect(word(next, index).value).toBe(value);
      const other = side === "start" ? "end" : "start";
      expect(edge(next, other)).toEqual(edge(doc, other));
      expect(rowOf(next).overlayEvents[0]!.version).toBe(2);
      expect(validateScriptDocumentV2(next).valid).toBe(true);
      expect(session.undo().ok).toBe(true);
      expect(rowOf(session.document)).toEqual(rowOf(doc));
    });

    it(`${kind} ${side}: a deleted word is still refused`, () => {
      const doc = overlayDocument(kind);
      const token = word(doc, index);
      const result = type(doc, token.startOffset, token.endOffset + 1, "");
      expect(result.ok).toBe(false);
      expect(result.document).toBe(doc);
      expect(result.diagnostics.map((item) => item.code)).toContain("STALE_PLACEMENT_ANCHOR");
    });
  }

  it("follows a bracket word that is split, then joined again", () => {
    const doc = overlayDocument();
    const { startOffset } = word(doc, 3);
    const split = saved(type(doc, startOffset + 3, startOffset + 3, " "));
    expect(edge(split, "end").quotedWord).toBe("ta");
    const joined = saved(type(split, startOffset + 3, startOffset + 4, ""));
    expect(edge(joined, "end")).toMatchObject({ tokenId: tokenId(3), quotedWord: "delta" });
    const merged = saved(type(doc, word(doc, 1).startOffset - 1, word(doc, 1).startOffset, ""));
    expect(edge(merged, "start")).toMatchObject({ tokenId: tokenId(0), quotedWord: "alphabeta" });
  });

  it("does not repair an anchor that was already stale", () => {
    const doc = overlayDocument();
    edge(doc, "start").quotedWord = "other";
    const next = saved(type(doc, word(doc, 1).endOffset, word(doc, 1).endOffset, "!"));
    expect(edge(next, "start")).toEqual(edge(doc, "start"));
  });
});

describe("#1647 other saved words that are typed over", () => {
  const range = (quotedText = "beta gamma delta") => ({ blockId: tableIds.row, startTokenId: tokenId(1), endTokenId: tokenId(3),
    startAffinity: "before" as const, endAffinity: "after" as const, quotedText, anchorVersion: 1 });
  /** Types "q" inside the word, so beta becomes bqeta. */
  const typeInside = (doc: ScriptDocumentV2, index: number) => type(doc, word(doc, index).startOffset + 1, word(doc, index).startOffset + 1, "q");
  const remove = (doc: ScriptDocumentV2, index: number) => type(doc, word(doc, index).startOffset, word(doc, index).endOffset + 1, "");

  it("keeps prompter annotations and recording beats on their words", () => {
    const doc = overlayDocument();
    rowOf(doc).overlayEvents = [];
    rowOf(doc).annotations = [{ id: id(10), kind: "performance_note", range: range(), value: "softly", includeInPrompter: true, version: 1 }];
    rowOf(doc).performanceBeats = [{ id: id(11), range: range(), version: 1 }];
    for (const [index, quotedText] of [[1, "bqeta gamma delta"], [2, "beta gqamma delta"], [3, "beta gamma dqelta"]] as const) {
      const next = rowOf(saved(typeInside(doc, index)));
      for (const item of [next.annotations![0]!, next.performanceBeats![0]!]) {
        expect(item).toMatchObject({ version: 2, range: { ...range(quotedText), anchorVersion: next.version } });
      }
    }
    expect(remove(doc, 1).diagnostics.map((item) => item.code)).toContain("STALE_TEXT_RANGE");
  });

  it.each([
    ["point", { kind: "point", anchor: { kind: "word", anchor: wordAnchor(1) } }, "STALE_PLACEMENT_ANCHOR"],
    ["range", { kind: "range", range: range() }, "STALE_TEXT_RANGE"],
    ["timed", { kind: "timed", start: { kind: "word", anchor: wordAnchor(1) },
      end: { kind: "audible_word_end", anchor: { ...wordAnchor(3), affinity: "after" } } }, "STALE_PLACEMENT_ANCHOR"],
  ])("keeps a supporting picture's %s placement", (_kind, placement, code) => {
    const doc = overlayDocument();
    rowOf(doc).overlayEvents = [];
    doc.activeDraft.supportingItems = [{ id: id(20), version: 1, orderKey: "a", role: "picture", content: "Map",
      pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Map" }, placement } as SupportingItemV2];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    const next = saved(typeInside(doc, 1));
    expect(validateScriptDocumentV2(next).diagnostics).toEqual([]);
    expect(next.activeDraft.supportingItems[0]!.version).toBe(2);
    expect(JSON.stringify(next.activeDraft.supportingItems[0]!.placement)).toContain("bqeta");
    expect(remove(doc, 1).diagnostics.map((item) => item.code)).toContain(code);
  });

  it.each(["music", "effects", "ambience"] as const)("keeps %s on its words, and still asks for review when one is deleted", (role) => {
    const doc = overlayDocument();
    rowOf(doc).overlayEvents = [];
    const span: RowAudioSpanIntentV2 = { id: id(30), startRowId: tableIds.row, endRowId: tableIds.row, role,
      source: { mediaReferenceId: id(31), artifactId: id(32), artifactVersion: 1, contentHash: revision }, settings: {},
      timing: { sourceInFrame: 0, timelineIn: { kind: "word", anchor: wordAnchor(1) },
        timelineOut: { kind: "word", anchor: { ...wordAnchor(3), affinity: "after" } } } };
    doc.rowAudioSpans = [span];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    for (const [index, side, value] of [[1, "timelineIn", "bqeta"], [3, "timelineOut", "dqelta"]] as const) {
      const next = saved(typeInside(doc, index));
      expect(validateScriptDocumentV2(next).diagnostics).toEqual([]);
      expect(next.rowAudioSpans![0]!.timing![side]).toMatchObject({ anchor: { tokenId: tokenId(index), quotedWord: value } });
    }
    const deleted = saved(remove(doc, 1));
    expect(deleted.rowAudioSpans![0]).toEqual(span);
    expect(validateScriptDocumentV2(deleted).diagnostics.map((item) => item.code)).toEqual(["MUSIC_CUE_ANCHOR_REVIEW"]);
  });
});
