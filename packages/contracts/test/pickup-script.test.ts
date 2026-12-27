import { describe, expect, it } from "vitest";

import { spliceNarrationTextV2 } from "../src/authoring-v2-narration-text.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { buildPickupScriptV2 } from "../src/pickup-script.js";
import { presenterRecordingStatusV2, type PresenterRecordingEntryV2, type PresenterRecordingStatusV2 } from "../src/presenter-recording-status.js";
import { compareLastPrompterExportV2, type LastPrompterExportV2, type SavedPrompterSourceV2 } from "../src/prompter-staleness.js";
import { docOf, id, rowOf, still } from "./support/row-direction-examples-v2.js";

type Camera = "OC" | "VO" | "none";
const wordIds = (row: NarrationBlockV2) => row.tokens.filter(({ spoken }) => spoken !== false).map(({ id: tokenId }) => tokenId);

function row(n: number, text: string, cuts: [number, Camera][] = [[0, "OC"]]): NarrationBlockV2 {
  const value = rowOf(n, text);
  const spoken = value.tokens.filter((token) => token.spoken !== false);
  value.primaryVisualSequence!.slots = cuts.map(([word, camera], index) => ({
    ...still(n * 10_000 + 1000 + index * 10, "Cutaway"),
    relation: { kind: index === 0 ? "base" : "sequential" },
    boundaryBefore: index === 0 ? { kind: "row_start" } : { kind: "spoken_word", anchor: {
      blockId: value.id, tokenId: spoken[word]!.id, affinity: "before",
      quotedWord: spoken[word]!.value, anchorVersion: 1,
    } },
    ...(camera === "OC" ? { payload: { kind: "on_camera", presenterChoiceId: null } }
      : camera === "none" ? { payload: { kind: "undefined", payloadId: id(n * 10_000 + 1050 + index), description: "To be chosen" } } : {}),
  }));
  return value;
}

const statusFor = (document: ScriptDocumentV2) => presenterRecordingStatusV2({ document, recordings: [], readings: [] });
function entry(row: NarrationBlockV2, kind: PresenterRecordingEntryV2["kind"], start: number, end = start): PresenterRecordingEntryV2 {
  return { kind, rowId: row.id, startTokenId: wordIds(row)[start]!, endTokenId: wordIds(row)[end]!,
    sectionId: null, sentences: 1, picture: null, hasTakes: true, pickups: [], cutaway: null };
}

/** Preserve the real #1928 sentence boundaries, but provide the Recording
 * panel entries explicitly: the pickup builder must not re-judge recordings. */
function withEntries(document: ScriptDocumentV2, ...entries: PresenterRecordingEntryV2[]): PresenterRecordingStatusV2 {
  return { ...statusFor(document), entries };
}

describe("pickup script (TL#2011, approved r3)", () => {
  it("copies picture 8 exactly with lines before and after on and off", () => {
    // Approved r3, assets/08-copied-text-1400.png; line wrapping in the picture
    // is presentation only. These are the two passages and their actual neighbours.
    const a = row(1, "Together, those details explain why the apparent spike is not a sudden change in the harbor.");
    const b = row(2, "Across the channel, the keeper checks the same instrument against a third gauge.");
    const c = row(3, "The comparison matters because a single bad reading can look convincing on its own.");
    const d = row(4, "Those notes tell us when the instrument was cleaned, moved, or exposed by the tide.");
    const e = row(5, "[holds up the field notebook, page toward camera] This entry was written the morning the signal changed.");
    const f = row(6, "The number alone looks alarming, but the note beside it explains exactly what happened.");
    const document = docOf(a, b, c, d, e, f);
    const mark = { id: id(500_001), note: "Slower, and look up on “changed.”", startTokenId: wordIds(e)[0]!, endTokenId: wordIds(e).at(-1)! };
    const status = withEntries(document, entry(b, "video_missing", 3, 5), { ...entry(e, "pickup", 0, wordIds(e).length - 1), pickups: [mark] });
    status.sentences.find(({ rowId }) => rowId === e.id)!.pickups = [mark];
    const first = "[OC] Across the channel, the keeper checks the same instrument against a third gauge.";
    const second = "[NOTE: Slower, and look up on “changed.”]\n[OC] [holds up the field notebook, page toward camera] This entry was written the morning the signal changed.";
    expect(buildPickupScriptV2(document, status).text).toBe([
      "[B: Together, those details explain why the apparent spike is not a sudden change in the harbor.]",
      first,
      "[A: The comparison matters because a single bad reading can look convincing on its own.]",
      "",
      "[B: Those notes tell us when the instrument was cleaned, moved, or exposed by the tide.]",
      second,
      "[A: The number alone looks alarming, but the note beside it explains exactly what happened.]",
      "",
    ].join("\n"));
    expect(buildPickupScriptV2(document, status, { includeContext: false }).text).toBe(`${first}\n\n${second}\n`);
  });

  it("before the first shoot reads each Recording entry as one whole row, without context duplicates", () => {
    const a = row(1, "One sentence. Another sentence.");
    const b = row(2, "Third sentence.", [[0, "VO"]]);
    const document = docOf(a, b);
    const status = statusFor(document);
    expect(status.entries.map(({ kind, sentences }) => [kind, sentences])).toEqual([["never_recorded", 2], ["never_recorded", 1]]);
    const result = buildPickupScriptV2(document, status);
    expect(result.passages.map(({ lines }) => lines.map(({ text }) => text))).toEqual([["One sentence.", "Another sentence."], ["Third sentence."]]);
    expect(result.passages.map(({ before, after }) => [before, after])).toEqual([[null, null], [null, null]]);
    expect(result.text).toBe("[OC] One sentence. Another sentence.\n\n[VO] Third sentence.\n");
  });

  it("copies a single changed sentence with before/after across row and section boundaries, or with context off", () => {
    const a = row(1, "At the pier.", [[0, "VO"], [2, "OC"]]);
    const section: ScriptDocumentV2["activeDraft"]["blocks"][number] = { type: "section", id: id(300_001), orderKey: "row-1a", title: "Harbor", version: 1 };
    const b = row(2, "[softly] It was winter.", [[0, "VO"]]);
    const c = row(3, "The boats had gone. Later came spring.");
    const document = docOf(a, section, b, c);
    const status = withEntries(document, entry(b, "changed", 0, 2));
    const result = buildPickupScriptV2(document, status);
    expect(result.passages[0]).toMatchObject({
      before: { text: "At the pier.", cameraCues: [{ offset: 0, camera: "voiceover" }, { offset: 7, camera: "on_camera" }] },
      after: { text: "The boats had gone." }, lines: [{ text: "It was winter.", readCamera: "voiceover" }],
    });
    expect(result.text).toBe("[B: At the pier.]\n[VO] [softly] It was winter.\n[A: The boats had gone.]\n");
    expect(buildPickupScriptV2(document, status, { includeContext: false }).text).toBe("[VO] [softly] It was winter.\n");
    expect(buildPickupScriptV2(document, status, { includeNonSpokenAnnotations: false }).text).toBe("[B: At the pier.]\n[VO] It was winter.\n[A: The boats had gone.]\n");
  });

  it("expands a missing-picture fragment to the whole sentence on camera and merges overlapping reasons", () => {
    const a = row(1, "Before that. Read this entire sentence. After that.", [[0, "VO"], [4, "OC"], [5, "VO"]]);
    const document = docOf(a);
    const status = withEntries(document, entry(a, "video_missing", 4), entry(a, "pickup", 2, 5), entry(a, "video_missing", 4));
    const mark = { id: id(500_001), note: "More energy.", startTokenId: wordIds(a)[2]!, endTokenId: wordIds(a)[5]! };
    status.sentences[1]!.pickups = [mark];
    const result = buildPickupScriptV2(document, status);
    expect(result.passages).toHaveLength(1);
    expect(result.passages[0]!.reasons.map(({ kind }) => kind)).toEqual(["video_missing", "pickup", "video_missing"]);
    expect(result.text).toBe("[B: Before that.]\n[NOTE: More energy.]\n[OC] Read this entire sentence.\n[A: After that.]\n");
    expect(buildPickupScriptV2(document, status, { includeContext: false }).text).toBe("[NOTE: More energy.]\n[OC] Read this entire sentence.\n");
    expect(buildPickupScriptV2(document, status, { includeNonSpokenAnnotations: false }).text).not.toContain("NOTE");
  });

  it("keeps separate passages in script order, each with its own label, and never repeats the one grey line between them", () => {
    const a = row(1, "First line. Middle line. Last line.");
    const document = docOf(a);
    const result = buildPickupScriptV2(document, withEntries(document, entry(a, "changed", 4, 5), entry(a, "changed", 0, 1)));
    expect(result.text).toBe("[OC] First line.\n[A: Middle line.]\n\n[OC] Last line.\n");
    expect(result.passages[1]!.before).toBeNull();
  });

  it("adds and undoes adjacent context, moves the outer boundary, and never takes another chosen passage's line", () => {
    const a = row(1, "First line. Second line. Third line. Fourth line. Fifth line.", [[0, "OC"], [4, "VO"], [8, "OC"]]);
    const document = docOf(a);
    const status = withEntries(document, entry(a, "changed", 2, 3), entry(a, "pickup", 8, 9));
    const first = buildPickupScriptV2(document, status);
    const passageId = first.passages[0]!.id;
    const one = buildPickupScriptV2(document, status, { choices: { [passageId]: { after: 1 } } });
    expect(one.passages[0]!.addedLineIds).toEqual([wordIds(a)[4]]);
    expect(one.text).toBe("[B: First line.]\n[OC] Second line. [VO] Third line.\n[A: Fourth line.]\n\n[OC] Fifth line.\n");
    const two = buildPickupScriptV2(document, status, { choices: { [passageId]: { before: 1, after: 99 } } });
    expect(two.text).toBe("[OC] First line. Second line. [VO] Third line. Fourth line.\n\n[OC] Fifth line.\n");
    expect(buildPickupScriptV2(document, status, { choices: { [passageId]: { after: 0 } } })).toEqual(first);
  });

  it("labels the first passage read from each section, only when asked", () => {
    const section = (n: number, title: string): ScriptDocumentV2["activeDraft"]["blocks"][number] =>
      ({ type: "section", id: id(300_000 + n), orderKey: `row-${n}`, title, version: 1 });
    const [a, b, c, d] = [row(1, "Before any section."), row(2, "First line."), row(3, "Second line."), row(4, "Third line.")];
    const document = docOf(a, section(1, "The [old] harbor"), b, c, section(2, "Empty"), section(3, "The tide"), d);
    const status = statusFor(document);
    const text = (options: Parameters<typeof buildPickupScriptV2>[2]) => buildPickupScriptV2(document, status, options).text;
    expect(text({ includeSectionNavigation: true })).toBe("[OC] Before any section.\n\n[SECTION: The [old\\] harbor]\n[OC] First line.\n\n" +
      "[OC] Second line.\n\n[SECTION: The tide]\n[OC] Third line.\n");
    // Left out, the label moves to the next one read, which has no line before it here, as that line was already shown.
    expect(text({ includeSectionNavigation: true, choices: { [wordIds(b)[0]!]: { excluded: true } } })).toContain(
      "[A: First line.]\n\n[SECTION: The [old\\] harbor]\n[OC] Second line.");
    expect(text({})).not.toContain("SECTION");
    // A line added from the section above does not take the label with it.
    const last = withEntries(document, entry(d, "changed", 0, 1));
    expect(buildPickupScriptV2(document, last, { includeSectionNavigation: true, choices: { [wordIds(d)[0]!]: { before: 1 } } }).text)
      .toBe("[SECTION: The tide]\n[B: First line.]\n[OC] Second line. Third line.\n");
  });

  it("leaves a passage out only for this script, permits a grey left-out line to be added, and turns Create off when all are excluded", () => {
    const a = row(1, "First line. Second line.");
    const document = docOf(a);
    const status = withEntries(document, entry(a, "changed", 0, 1), entry(a, "changed", 2, 3));
    const first = buildPickupScriptV2(document, status);
    const [one, two] = first.passages.map(({ id: passageId }) => passageId);
    const before = structuredClone({ document, status });
    const choices = { [one!]: { excluded: true }, [two!]: { before: 1 } };
    expect(buildPickupScriptV2(document, status, { choices }).text).toBe("[OC] First line. Second line.\n");
    expect(buildPickupScriptV2(document, status, { choices: { [one!]: { excluded: true }, [two!]: { excluded: true } } })).toMatchObject({ canCreate: false, text: "" });
    expect(buildPickupScriptV2(document, status)).toEqual(first);
    expect({ document, status }).toEqual(before);
  });

  it("warns without blocking for unresolved camera choices, always labels them OC, and does not change the saved choice", () => {
    const a = row(1, "Known sentence. Undecided sentence.", [[0, "OC"], [2, "none"]]);
    const document = docOf(a);
    const status = withEntries(document, entry(a, "changed", 0, 1), entry(a, "pickup", 2, 3));
    const before = structuredClone(document);
    const result = buildPickupScriptV2(document, status);
    expect(result.text).toBe("[OC] Known sentence.\n\n[OC] Undecided sentence.\n");
    expect(result.canCreate).toBe(true);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "PROMPTER_HOST_VISIBILITY_UNRESOLVED" }));
    expect(document).toEqual(before);
  });

  it("uses only saved words, keeps directions and validated notes with their line, excludes non-active rows and does not mutate anything", () => {
    const a = row(1, "Not read. [turns slowly] “Read this,” please. [waves]");
    const excluded = { ...row(2, "Unconfirmed replacement."), state: "excluded" as const };
    const direction: ScriptDocumentV2["activeDraft"]["blocks"][number] = { type: "direction", id: id(400_001), orderKey: "row-0", text: "Wait [one beat]", buildBehavior: "none", version: 1 };
    const b = row(3, "Last line.");
    const document = docOf(a, excluded, direction, b);
    const status = withEntries(document, entry(a, "changed", 2, 4), entry(b, "pickup", 0, 1), entry(excluded, "pickup", 0, 1));
    const before = structuredClone({ document, status });
    const result = buildPickupScriptV2(document, status);
    expect(result.text).toBe("[B: Not read.]\n[OC] [turns slowly] “Read this,” please. [waves]\n\n[OC] [Wait (one beat)] Last line.\n");
    expect(result.text).not.toContain("Unconfirmed replacement");
    expect({ document, status }).toEqual(before);
    expect(buildPickupScriptV2(document, { ...status, entries: [] })).toMatchObject({ canCreate: false, text: "", passages: [] });
  });

  it("reads a partly on-camera changed sentence entirely on camera without a video-missing entry", () => {
    const a = row(1, "Read all this sentence.", [[0, "VO"], [2, "OC"]]);
    const document = docOf(a);
    const status = withEntries(document, entry(a, "changed", 0, 3));
    expect(buildPickupScriptV2(document, status).text).toBe("[OC] Read all this sentence.\n");
  });

  it("does not turn stale or cross-row entry anchors into a read of unrelated words", () => {
    const a = row(1, "First line.");
    const b = row(2, "Second line.");
    const document = docOf(a, b);
    const status = withEntries(document,
      { ...entry(a, "changed", 0, 1), endTokenId: wordIds(b)[1]! },
      { ...entry(b, "pickup", 0, 1), rowId: a.id },
      { ...entry(a, "pickup", 0, 1), startTokenId: id(999_999) },
    );
    expect(buildPickupScriptV2(document, status)).toMatchObject({ canCreate: false, passages: [], text: "" });
  });
});

describe("last Prompter export (TL#2014)", () => {
  const saved = (document: ScriptDocumentV2, recording = statusFor(document)): SavedPrompterSourceV2 => ({ document, recording });
  const create = (source: SavedPrompterSourceV2, lines = source.recording.sentences): LastPrompterExportV2 =>
    ({ ...source, lines: lines.map(({ rowId, startTokenId, endTokenId }) => ({ rowId, startTokenId, endTokenId })) });
  const retype = (a: NarrationBlockV2, from: string, to: string, n: number) => {
    const startOffset = a.text.indexOf(from);
    const result = spliceNarrationTextV2(a, {
      startOffset, endOffset: startOffset + from.length, insertedText: to, editId: id(n),
    }, { documentId: docOf(a).id, revision: n, reservedIds: new Set() });
    if (!result.ok) throw new Error(result.code);
    return result.row;
  };

  it("counts a changed exported line once and clears on restoration or a fresh Create", () => {
    const a = row(1, "Bring the blue lantern.");
    const last = create(saved(docOf(a)));
    // Removing the word first makes its restored ID genuinely new.
    const shorter = retype(a, "blue ", "", 10);
    const revision = saved(docOf(retype(shorter, "lantern", "red lantern", 11)));
    expect(compareLastPrompterExportV2(last, revision)).toEqual({
      count: 1, passageIdsNotInLastExport: [wordIds(a)[0]],
    });

    const restoredRow = retype(shorter, "lantern", "blue lantern", 12);
    const restored = saved(docOf(restoredRow));
    expect(wordIds(restoredRow)[2]).not.toBe(wordIds(a)[2]);
    expect(compareLastPrompterExportV2(last, restored)).toEqual({ count: 0, passageIdsNotInLastExport: [] });
    const inputs = structuredClone(revision);
    expect(compareLastPrompterExportV2(create(revision), revision)).toEqual({ count: 0, passageIdsNotInLastExport: [] });
    expect(revision).toEqual(inputs);
  });

  it("keeps a deleted line in the count even when an identical line survives elsewhere", () => {
    const a = row(1, "Same words.");
    const b = row(2, "Same words.");
    const before = saved(docOf(a, b));
    const last = create(before, before.recording.sentences.slice(0, 1));
    expect(compareLastPrompterExportV2(last, saved(docOf(b)))).toEqual({
      count: 1, passageIdsNotInLastExport: [wordIds(b)[0]],
    });
  });

  it.each([
    ["Read that.", 0],
    ["Try something else.", 1],
  ] as const)("counts %s after deleting and retyping a whole sentence", (text, count) => {
    const a = row(1, "Keep this. Read that.");
    const last = create(saved(docOf(a)));
    const shorter = retype(a, " Read that.", "", 13);
    expect(compareLastPrompterExportV2(last, saved(docOf(shorter))).count).toBe(1);

    const edited = retype(shorter, "this.", `this. ${text}`, 14);
    expect(wordIds(edited).slice(0, 2)).toEqual(wordIds(a).slice(0, 2));
    expect(wordIds(edited).slice(2).some((id) => wordIds(a).includes(id))).toBe(false);
    expect(compareLastPrompterExportV2(last, saved(docOf(edited)))).toEqual({
      count, passageIdsNotInLastExport: count ? [wordIds(a)[0]] : [],
    });
  });

  it("counts a changed line and a new sentence separately within one pickup passage", () => {
    const a = row(1, "Keep this. Read that.");
    const last = create(saved(docOf(a)));
    const edited = retype(a, "that.", "this. Add a line.", 16);
    const current = saved(docOf(edited));
    expect(buildPickupScriptV2(current.document, current.recording).passages).toHaveLength(1);
    expect(compareLastPrompterExportV2(last, current)).toEqual({
      count: 2, passageIdsNotInLastExport: [wordIds(a)[0]],
    });
  });

  it("keeps a restored omitted line out of the count and out of the export", () => {
    const a = row(1, "Keep this. Read that.");
    const before = saved(docOf(a));
    const last = create(before, before.recording.sentences.slice(0, 1));
    const shorter = retype(a, " that", "", 17);
    const edited = retype(shorter, "Read.", "Read that.", 18);
    expect(wordIds(edited)[3]).not.toBe(wordIds(a)[3]);
    expect(compareLastPrompterExportV2(last, saved(docOf(edited)))).toEqual({
      count: 0, passageIdsNotInLastExport: [wordIds(a)[0]],
    });
  });

  it("keeps repeated sentences distinct within a row", () => {
    const a = row(1, "Same words. Same words.");
    const before = saved(docOf(a));
    const last = create(before, before.recording.sentences.slice(0, 1));
    const edited = retype(a, "Same words. ", "", 15);
    expect(wordIds(edited)).toEqual(wordIds(a).slice(2));
    expect(compareLastPrompterExportV2(last, saved(docOf(edited)))).toEqual({
      count: 1, passageIdsNotInLastExport: [wordIds(edited)[0]],
    });
  });

  it("distinguishes a new copy in a different slot of the same row", () => {
    const a = row(1, "Read that. Keep this.");
    const last = create(saved(docOf(a)));
    const shorter = retype(a, "Read that. ", "", 19);
    const edited = retype(shorter, "this.", "this. Read that.", 21);
    expect(compareLastPrompterExportV2(last, saved(docOf(edited)))).toEqual({
      count: 2, passageIdsNotInLastExport: [wordIds(edited)[0]],
    });
  });

  it("counts a new pickup and overlapping missing picture as one passage", () => {
    const a = row(1, "An earlier line.");
    const b = row(2, "Read these words again.");
    const document = docOf(a, b);
    const last = create(saved(document, withEntries(document)), statusFor(document).sentences.slice(0, 1));
    const pickup = saved(document, withEntries(document, entry(b, "pickup", 0, 3), entry(b, "video_missing", 2)));
    expect(compareLastPrompterExportV2(last, pickup)).toEqual({ count: 1, passageIdsNotInLastExport: [wordIds(b)[0]] });
    expect(compareLastPrompterExportV2(create(saved(document, withEntries(document))), pickup)).toEqual({
      count: 1, passageIdsNotInLastExport: [],
    });
    expect(compareLastPrompterExportV2(null, pickup)).toEqual({ count: 0, passageIdsNotInLastExport: [] });
    expect(compareLastPrompterExportV2(last, saved(document, withEntries(document)))).toEqual({
      count: 0, passageIdsNotInLastExport: [],
    });
    expect(compareLastPrompterExportV2(create(pickup), pickup)).toEqual({ count: 0, passageIdsNotInLastExport: [] });
    const marked = (markId: string) => {
      const need = entry(b, "pickup", 0, 3);
      const mark = { id: markId, note: "", startTokenId: need.startTokenId, endTokenId: need.endTokenId };
      return saved(document, withEntries(document, { ...need, pickups: [mark] }));
    };
    expect(compareLastPrompterExportV2(create(marked(id(900))), marked(id(901)))).toEqual({
      count: 1, passageIdsNotInLastExport: [],
    });
  });

  it("deduplicates a wording change and a new need on the same line", () => {
    const a = row(1, "Read these words.");
    const document = docOf(a);
    const last = create(saved(document, withEntries(document)));
    const edited = retype(a, "these", "those", 20);
    const changed = docOf(edited);
    expect(compareLastPrompterExportV2(last, saved(changed, withEntries(changed, entry(edited, "changed", 0, 2))))).toEqual({
      count: 1, passageIdsNotInLastExport: [wordIds(edited)[0]],
    });
  });

  it("ignores row reordering, sentence joins and edits to context-only words", () => {
    const a = row(1, "Read this. Then read that.");
    const b = row(2, "Grey context.");
    const document = docOf(a, b);
    const before = saved(document, withEntries(document, entry(a, "never_recorded", 0, 4)));
    const pickup = buildPickupScriptV2(document, before.recording);
    expect(pickup.passages[0]?.after?.text).toBe("Grey context.");
    const last = create(before, before.recording.sentences.filter(({ rowId }) => rowId === a.id));
    const joined = retype(a, "this. Then", "this, then", 30);
    const edited = retype(b, "Grey", "Changed", 31);
    const moved = docOf({ ...edited, orderKey: "row-1" }, { ...joined, orderKey: "row-2" });
    expect(compareLastPrompterExportV2(last, saved(moved, withEntries(moved, entry(joined, "never_recorded", 0, 4))))).toEqual({
      count: 0, passageIdsNotInLastExport: [],
    });
  });
});
