import { describe, expect, it } from "vitest";
import { applyRowEditV2, createRowEditSessionV2, validateScriptDocumentV2 } from "../src/authoring-v2.js";
import {
  beginStashGroupMemberStageV2, cancelStashGroupMemberStageV2,
  saveStashGroupStageCommandV2, stageStashGroupMembersV2,
  stashGroupLocationProblemV2, stashGroupMembershipProblemV2,
} from "../src/authoring-v2-stash-groups.js";
import type { StashRowGroupV2 } from "../src/generated/contracts-v2.js";
import { documentWith, edit, id, row, valid } from "./support/stash-examples-v2.js";

function fixture() {
  const doc = documentWith(row(100, "draft stays"));
  const a = row(101, "first words"), b = row(102, "second words");
  const c = row(103, "third words"), d = row(104, "fourth words");
  const rows = [a, b, c, d];
  // Storage order is deliberately different from canonical outline order.
  doc.stash = [{ id: id(9000), rows: [d, c, b, a], supportingItems: [] }];
  doc.stashOutline = rows.map(r => ({ rowId: r.id, kind: "row", parentRowId: null, sectionId: null }));
  const group: StashRowGroupV2 = {
    id: id(9001), rowIds: [a.id, b.id], createdBy: id(9004), createdAt: "2026-01-01T00:00:00Z",
  };
  doc.stashGroups = [group];
  return { doc, group, a, b, c, d };
}
type Fixture = ReturnType<typeof fixture>;
const missing = "Every group member must be a saved row in the canonical Stash outline.";
const consecutive = "Group members must be consecutive in canonical Stash order.";
const sibling = "Group members must be ordinary sibling rows in the same Stash section.";
const distinct = "A saved group requires at least two distinct row IDs.";
const compact = "A grouped row cannot retain compact note or clip return eligibility.";

describe("direct Stash group location and membership", () => {
  const cases: [string, (f: Fixture) => void, string][] = [
    ["no outline", ({ doc }) => { delete doc.stashOutline; }, "Saved groups require the canonical Stash outline."],
    ["too few IDs", ({ group }) => { group.rowIds.pop(); }, distinct],
    ["duplicate IDs", ({ group, a }) => { group.rowIds = [a.id, a.id]; }, distinct],
    ["missing outline entry", ({ doc }) => { doc.stashOutline!.splice(1, 1); }, missing],
    ["outlined but not stored", ({ doc, b }) => {
      const rows = doc.stash![0]!.rows;
      rows.splice(rows.findIndex(r => r.id === b.id), 1);
    }, missing],
    ["no bundles", ({ doc }) => { delete doc.stash; }, missing],
    ["wrong order", ({ group }) => { group.rowIds.reverse(); }, consecutive],
    ["gap", ({ group, a, c }) => { group.rowIds = [a.id, c.id]; }, consecutive],
    ["different parents", ({ doc, c }) => { doc.stashOutline![1]!.parentRowId = c.id; }, sibling],
    ["different sections", ({ doc }) => { doc.stashOutline![1]!.sectionId = id(9005); }, sibling],
    ["note location", ({ doc }) => { doc.stashOutline![0]!.kind = "note"; }, sibling],
    ["clip location", ({ doc }) => { doc.stashOutline![1]!.kind = "clip"; }, sibling],
    ...(["note", "clip"] as const).map((kind): [string, (f: Fixture) => void, string] =>
      [`eligible ${kind} return`, ({ b }) => { b.stashOrigin = {
        kind, parentRowId: null, sectionId: null, beforeSiblingRowId: null,
        afterSiblingRowId: null, returnEligible: true,
      }; }, compact]),
  ];
  it.each(cases)("%s reports the precise location problem and cannot open", (_name, change, message) => {
    const f = fixture();
    valid(f.doc);
    change(f);
    const snapshot = structuredClone(f.doc);
    expect(stashGroupLocationProblemV2(f.doc, f.group)).toBe(message);
    expect(stashGroupMembershipProblemV2(f.doc)).toBe(message);
    expect(beginStashGroupMemberStageV2(f.doc, f.group.id)).toBeNull();
    expect(f.doc).toEqual(snapshot);
  });

  it.each(["row", "note", "clip"] as const)("accepts historical %s origin with compatible eligibility", kind => {
    const { doc, group, b } = fixture();
    b.stashOrigin = {
      kind, parentRowId: null, sectionId: null, beforeSiblingRowId: null,
      afterSiblingRowId: null, returnEligible: kind === "row",
    };
    valid(doc);
    const snapshot = structuredClone(doc);
    expect(stashGroupLocationProblemV2(doc, group)).toBeNull();
    expect(stashGroupMembershipProblemV2(doc)).toBeNull();
    expect(doc).toEqual(snapshot);
  });

  it("accepts absent and disjoint groups, but refuses overlap and reports a later invalid location", () => {
    const { doc, group, b, c, d } = fixture();
    const other: StashRowGroupV2 = { id: id(9002), rowIds: [c.id, d.id] };
    doc.stashGroups = [group, other];
    valid(doc);
    expect(stashGroupMembershipProblemV2(doc)).toBeNull();
    expect(stashGroupMembershipProblemV2(documentWith(row(100, "draft")))).toBeNull();
    expect(stashGroupMembershipProblemV2({ ...doc, stashGroups: [] })).toBeNull();
    other.rowIds = [b.id, c.id];
    const snapshot = structuredClone(doc);
    expect(stashGroupLocationProblemV2(doc, other)).toBeNull();
    expect(stashGroupMembershipProblemV2(doc)).toBe("A saved row cannot belong to multiple Stash groups.");
    expect(validateScriptDocumentV2(doc).diagnostics.map(d => d.code)).toContain("STASH_GROUP_INVALID");
    expect(doc).toEqual(snapshot);
    other.rowIds = [d.id, c.id];
    expect(stashGroupMembershipProblemV2(doc)).toBe(consecutive);
  });
});

describe("detached group editor", () => {
  it("uses canonical order and revision, detaches nested payloads at each boundary, and cancels without Undo", () => {
    const { doc, group, a, b } = fixture();
    doc.rowEditRevision = 7;
    valid(doc);
    const snapshot = structuredClone(doc);
    const session = createRowEditSessionV2(doc);
    expect(beginStashGroupMemberStageV2(doc, id(9999))).toBeNull();
    const opened = beginStashGroupMemberStageV2(doc, group.id)!;
    expect(opened).toEqual({ groupId: group.id, expectedRevision: 7, expectedRowIds: [a.id, b.id], members: [a, b] });
    const first = opened.members[0]!;
    if (first.type !== "narration") throw Error("expected narration");
    first.notes.push("opened only");
    expect(doc).toEqual(snapshot);
    const openedSnapshot = structuredClone(opened);
    const input = structuredClone(opened.members).reverse();
    const staged = stageStashGroupMembersV2(opened, input);
    const stagedSnapshot = structuredClone(staged);
    const inputMember = input[0]!;
    if (inputMember.type !== "narration") throw Error("expected narration");
    inputMember.notes.push("input only");
    expect(staged).toEqual(stagedSnapshot);
    const command = saveStashGroupStageCommandV2(staged);
    expect(command).toEqual({ kind: "save_stash_group", ...stagedSnapshot });
    const stagedMember = staged.members[0]!;
    if (stagedMember.type !== "narration") throw Error("expected narration");
    stagedMember.notes.push("stage only");
    staged.expectedRowIds.reverse();
    expect(opened).toEqual(openedSnapshot);
    expect(command).toEqual({ kind: "save_stash_group", ...stagedSnapshot });
    expect(cancelStashGroupMemberStageV2(staged)).toBeNull();
    expect(doc).toEqual(snapshot);
    expect(session.document).toEqual(snapshot);
    expect(session.undoDepth).toBe(0);
  });

  it("publishes reorder, authored edit and new member in a single Save and undoes the complete change", () => {
    const { doc, group, a, b, c, d } = fixture();
    valid(doc);
    const original = structuredClone(doc);
    const session = createRowEditSessionV2(doc);
    const opened = beginStashGroupMemberStageV2(doc, group.id)!;
    expect(opened.expectedRevision).toBe(0);
    const changed = structuredClone(b);
    changed.notes.push("new authored note");
    const newRow = row(105, "new member");
    const command = saveStashGroupStageCommandV2(stageStashGroupMembersV2(opened, [changed, newRow, a]));
    expect(doc).toEqual(original);
    const saved = session.apply(command);
    expect(saved.ok, JSON.stringify(saved.diagnostics)).toBe(true);
    valid(saved.document);
    expect(saved.document.rowEditRevision).toBe(1);
    expect(session.undoDepth).toBe(1);
    expect(saved.document.stashGroups).toEqual([{ ...group, rowIds: [b.id, newRow.id, a.id] }]);
    expect(saved.document.stashOutline!.map(r => r.rowId)).toEqual([b.id, newRow.id, a.id, c.id, d.id]);
    const stored = saved.document.stash!.flatMap(bundle => bundle.rows);
    expect(stored).toHaveLength(5);
    for (const expected of [changed, newRow, a, c, d]) expect(stored.find(r => r.id === expected.id)).toEqual(expected);
    expect(saved.document.activeDraft).toEqual(original.activeDraft);
    const undo = session.undo();
    expect(undo.ok).toBe(true);
    valid(undo.document);
    expect({ ...undo.document, rowEditRevision: undefined }).toEqual({ ...original, rowEditRevision: undefined });
    const redo = session.redo();
    expect(redo.ok).toBe(true);
    valid(redo.document);
    expect({ ...redo.document, rowEditRevision: undefined }).toEqual({ ...saved.document, rowEditRevision: undefined });
    expect(doc).toEqual(original);
    const snapshot = structuredClone(saved.document);
    const stale = applyRowEditV2(saved.document, 1, command);
    expect(stale.ok).toBe(false);
    expect(stale.diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    expect(stale.document).toBe(saved.document);
    expect(saved.document).toEqual(snapshot);
  });

  it("permits staging invalid membership but refuses atomic Save of a member owned by another group", () => {
    const { doc, group, a, b, c, d } = fixture();
    doc.stashGroups!.push({ id: id(9002), rowIds: [c.id, d.id] });
    valid(doc);
    const snapshot = structuredClone(doc);
    const opened = beginStashGroupMemberStageV2(doc, group.id)!;
    const changed = structuredClone(a);
    changed.notes.push("must not publish");
    const staged = stageStashGroupMembersV2(opened, [changed, b, c]);
    expect(staged.members.map(r => r.id)).toEqual([a.id, b.id, c.id]);
    const command = saveStashGroupStageCommandV2(staged);
    const refused = applyRowEditV2(doc, 0, command);
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics[0]?.code).toBe("STASH_GROUP_MEMBERS_INVALID");
    expect(refused.document).toBe(doc);
    expect(doc).toEqual(snapshot);
    const stale = applyRowEditV2(doc, 0, { ...command, expectedRowIds: [b.id, a.id] });
    expect(stale.ok).toBe(false);
    expect(stale.diagnostics[0]?.code).toBe("STASH_GROUP_STALE");
    expect(stale.document).toBe(doc);
    expect(doc).toEqual(snapshot);
    const advanced = edit(doc, { kind: "create_stash_section", sectionId: id(9010), title: "After open" });
    const advancedSnapshot = structuredClone(advanced);
    const late = applyRowEditV2(advanced, 1, command);
    expect(late.ok).toBe(false);
    expect(late.diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    expect(late.document).toBe(advanced);
    expect(advanced).toEqual(advancedSnapshot);
  });
});
