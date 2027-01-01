import { describe, expect, it } from "vitest";

import { applyRowEditV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";

import { confirmedStaleSaveRefusal, createStashRowEditorDocument, refusedMemberTexts, retainRefusedMembers } from "../browser/stash-row-editor.js";
import { documentStashSnapshot } from "../browser/stash-actions.js";

const researchId = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

function researchNote(n: number, text = "Look closer"): NarrationBlockV2 {
  return {
    type: "narration", id: researchId(n), orderKey: `note-${n}`, text, plainDirection: true,
    tokens: [
      { id: researchId(n + 1), value: "Look", startOffset: 0, endOffset: 4, spoken: false },
      { id: researchId(n + 2), value: "closer", startOffset: 5, endOffset: 11, spoken: false },
    ],
    primaryVisualSequence: { id: researchId(n + 3), version: 1, slots: [{
      id: researchId(n + 4), kind: "content", version: 1, relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}

function groupedDocument() {
  const members = [researchNote(720100), researchNote(720200)];
  for (const member of members) {
    delete member.plainDirection;
    member.tokens.forEach((token) => { token.spoken = true; });
  }
  const ids: [string, string] = [members[0]!.id, members[1]!.id];
  const sectionId = researchId(790001);
  const groupId = researchId(790002);
  const doc: ScriptDocumentV2 = {
    schemaVersion: "script-document/v2", id: researchId(1), projectId: researchId(2), title: "Editor stage",
    activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
    stash: members.map((row, index) => ({ id: researchId(740100 + index), rows: [row], supportingItems: [] })),
    stashOutline: members.map((row) => ({ rowId: row.id, kind: "row", parentRowId: null, sectionId })),
  };
  doc.stashSections = [{ id: sectionId, title: "Interview", rowIds: [] }];
  doc.stashGroups = [{ id: groupId, rowIds: ids, createdBy: researchId(790003), createdAt: "2026-11-25T12:00:00Z" }];
  const valid = validateScriptDocumentV2(doc);
  expect(valid.valid, JSON.stringify(valid.diagnostics)).toBe(true);
  return { doc, ids, groupId, sectionId };
}

function expectValid(document: ScriptDocumentV2) {
  const result = validateScriptDocumentV2(document);
  expect(result.valid, JSON.stringify(result.diagnostics)).toBe(true);
}

describe("copy-only refused saved-row words", () => {
  it("requires a proven uncommitted refusal and changed Stash in the originating script", () => {
    const { doc } = groupedDocument();
    const scope = { projectId: doc.projectId, documentId: doc.id, stashSnapshot: documentStashSnapshot(doc) };
    const refused = { ok: false, committed: false };
    const changed = structuredClone(doc);
    changed.stash = [];
    expect(confirmedStaleSaveRefusal(refused, changed, scope)).toBe(true);
    expect(confirmedStaleSaveRefusal(refused, doc, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal(refused, { ...doc, rowEditRevision: (doc.rowEditRevision ?? 0) + 1 }, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal(refused, { ...changed, projectId: researchId(99) }, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal(refused, { ...changed, id: researchId(98) }, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal(refused, undefined, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal({ ok: false, committed: true }, changed, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal({ ok: false }, changed, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal(false, changed, scope)).toBe(false);
    expect(confirmedStaleSaveRefusal({ ok: true, committed: false }, changed, scope)).toBe(false);
  });
  it("compares stable member IDs and preserves exact changed words in attempted order", () => {
    const { doc } = groupedDocument();
    const baseline = doc.stash!.flatMap((bundle) => bundle.rows);
    const [first, second] = baseline;
    const attempted = [
      { ...second!, text: "HARBOUR\n [literal] " },
      { ...first!, text: "LANTERN" },
    ];
    expect(refusedMemberTexts(baseline, attempted)).toEqual([
      { rowId: second!.id, text: "HARBOUR\n [literal] " },
      { rowId: first!.id, text: "LANTERN" },
    ]);
    expect(refusedMemberTexts(baseline, [second!, first!])).toEqual([]);
    expect(refusedMemberTexts(baseline, [attempted[0]!, first!])).toEqual([
      { rowId: second!.id, text: "HARBOUR\n [literal] " },
    ]);
  });

  it("deduplicates by member and exact text within an editor, not across identical member text", () => {
    const { doc } = groupedDocument();
    const baseline = doc.stash!.flatMap((bundle) => bundle.rows);
    const attempted = baseline.map((row) => ({ ...row, text: "HARBOUR" }));
    const seen = new Map<string, Set<string>>();
    const calls: string[] = [];
    const retain = (text: string) => { calls.push(text); };
    expect(retainRefusedMembers(baseline, attempted, seen, retain)).toBe(true);
    expect(retainRefusedMembers(baseline, attempted, seen, retain)).toBe(false);
    expect(retainRefusedMembers(baseline, [{ ...attempted[0]!, text: "HARBOUR again" }, attempted[1]!], seen, retain)).toBe(true);
    expect(retainRefusedMembers(baseline, attempted, seen, retain)).toBe(false);
    expect(calls).toEqual(["HARBOUR\nHARBOUR", "HARBOUR again"]);
    expect(retainRefusedMembers(baseline, attempted, new Map(), retain)).toBe(true);
    expect(calls.at(-1)).toBe("HARBOUR\nHARBOUR");
  });

  it("does not mark words retained if the scope callback declines", () => {
    const { doc } = groupedDocument();
    const baseline = doc.stash!.flatMap((bundle) => bundle.rows);
    const attempted = [{ ...baseline[0]!, text: "HARBOUR" }];
    const seen = new Map<string, Set<string>>();
    expect(retainRefusedMembers(baseline, attempted, seen, () => false)).toBe(false);
    expect(seen.size).toBe(0);
    expect(retainRefusedMembers(baseline, attempted, seen, () => true)).toBe(true);
    expect(retainRefusedMembers(baseline, attempted, seen, () => true)).toBe(false);
  });

  it("includes a new text-bearing member but not empty or metadata-only changes", () => {
    const { doc } = groupedDocument();
    const baseline = doc.stash!.flatMap((bundle) => bundle.rows);
    const [first, second] = baseline;
    const id = researchId(799999);
    expect(refusedMemberTexts(baseline, [
      { ...first!, text: "" }, { ...second!, version: second!.version + 1 },
      { ...first!, id, text: "New row" },
      { ...second!, id: researchId(799998), text: "" },
    ])).toEqual([{ rowId: id, text: "New row" }]);
    expect(refusedMemberTexts(baseline, [])).toEqual([]);
  });

  it("uses rejected optimistic text in preference to an older stage, only for its own member", () => {
    const { doc } = groupedDocument();
    const baseline = doc.stash!.flatMap((bundle) => bundle.rows);
    const [first, second] = baseline;
    const attempted = [{ ...first!, text: "Earlier" }, second!];
    const before = structuredClone(attempted);
    const refusedInputs = new Map([[first!.id, "Latest HARBOUR"], [researchId(799997), "Outside the editor"]]);
    expect(refusedMemberTexts(baseline, attempted, refusedInputs)).toEqual([
      { rowId: first!.id, text: "Latest HARBOUR" },
    ]);
    expect(refusedMemberTexts(baseline, baseline, refusedInputs)).toEqual([
      { rowId: first!.id, text: "Latest HARBOUR" },
    ]);
    refusedInputs.set(first!.id, "");
    expect(refusedMemberTexts(baseline, attempted, refusedInputs)).toEqual([]);
    expect(attempted).toEqual(before);
  });
});

describe("detached saved-row editor document", () => {
  it("moves a named Stash group to a private Draft lane without changing its source document", () => {
    const { doc, groupId, sectionId } = groupedDocument();
    const before = structuredClone(doc);
    const members = doc.stash!.flatMap((bundle) => bundle.rows);

    const stage = createStashRowEditorDocument(doc, members, groupId);

    expectValid(stage);
    expect(stage.activeDraft.blocks.slice(-members.length)).toEqual(members);
    expect(stage.activeDraft.blocks.at(-members.length - 1)).toMatchObject({ type: "section", title: "Saved rows" });
    expect(stage.stash?.flatMap((bundle) => bundle.rows.map((row) => row.id)) ?? []).toEqual([]);
    expect(stage.stashOutline).toEqual([]);
    expect(stage.stashSections).toEqual([{ id: sectionId, title: "Interview", rowIds: [] }]);
    expect(stage.stashGroups).toBeUndefined();
    expect(doc).toEqual(before);
  });

  it("supports one saved row but refuses stale, grouped or mismatched member snapshots", () => {
    const { doc, groupId } = groupedDocument();
    const singleDoc = structuredClone(doc);
    delete singleDoc.stashGroups;
    singleDoc.stashOutline = singleDoc.stashOutline!.filter((entry) => entry.rowId !== researchId(720200));
    singleDoc.stash = singleDoc.stash!.filter((bundle) => bundle.rows[0]?.id !== researchId(720200));
    const anchor = singleDoc.stash?.[0]?.rows[0];
    if (!anchor) throw new Error("Expected one remaining saved row.");
    const member = anchor;

    const stage = createStashRowEditorDocument(singleDoc, [member]);
    expectValid(stage);
    expect(stage.activeDraft.blocks.at(-1)).toEqual(member);
    expect(() => createStashRowEditorDocument(doc, [member], groupId)).toThrow(/membership changed/u);
    expect(() => createStashRowEditorDocument(singleDoc, [{ ...member, orderKey: "stale" }])).toThrow(/saved rows changed/u);
  });

  it("applies text edits to the detached Draft members while the saved source stays unchanged", () => {
    const { doc, groupId } = groupedDocument();
    const original = structuredClone(doc);
    const members = doc.stash!.flatMap((bundle) => bundle.rows);
    const stage = createStashRowEditorDocument(doc, members, groupId);
    const row = members[0]!;

    const result = applyRowEditV2(stage, stage.rowEditRevision ?? 0, {
      kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 4,
      insertedText: "Watch", editId: researchId(790004),
    });

    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.activeDraft.blocks.at(-2)).toMatchObject({ id: row.id, text: "Watch closer" });
    expect(stage.activeDraft.blocks.at(-2)).toMatchObject({ id: row.id, text: "Look closer" });
    expect(doc).toEqual(original);
  });
});

it("#2581 does not consume a member's refusal version when the callback refuses scope", () => {
  const { doc } = groupedDocument();
  const baseline = doc.stash!.flatMap(bundle => bundle.rows);
  const overlay = new Map([[baseline[0]!.id, "HARBOUR"]]);
  const seen = new Map<string, Set<string>>();
  const calls: string[] = [];
  expect(retainRefusedMembers(baseline, baseline, seen, () => false, overlay)).toBe(false);
  expect(seen.size).toBe(0);
  expect(retainRefusedMembers(baseline, baseline, seen, text => { calls.push(text); }, overlay)).toBe(true);
  expect(calls).toEqual(["HARBOUR"]);
  expect(retainRefusedMembers(baseline, baseline, seen, text => { calls.push(text); }, overlay)).toBe(false);
});
