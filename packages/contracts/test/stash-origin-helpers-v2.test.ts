import { describe, expect, it } from "vitest";
import { applyRowEditV2 } from "../src/authoring-v2.js";
import {
  markStashOriginEditedV2, preserveStashOriginAfterEditV2,
  type RowWithStashOriginV2,
} from "../src/authoring-v2-stash-origin.js";
import {
  beginStashGroupMemberStageV2, saveStashGroupStageCommandV2, stageStashGroupMembersV2,
} from "../src/authoring-v2-stash-groups.js";
import { applyStashRowEditV2 } from "../src/authoring-v2-stash.js";
import type { StashOriginV2 } from "../src/generated/contracts-v2.js";
import { documentWith, edit, id, row, valid } from "./support/stash-examples-v2.js";

function history(returnEligible = true): StashOriginV2 {
  return {
    kind: "note", parentRowId: id(7001), sectionId: id(7002),
    afterSiblingRowId: id(7003), beforeSiblingRowId: id(7004),
    precedingSiblingRowIds: [id(7003), id(7005)],
    followingSiblingRowIds: [id(7004), id(7006)],
    originalParentContext: {
      parentRowId: id(7007), sectionId: id(7002),
      precedingSiblingRowIds: [id(7008)], followingSiblingRowIds: [id(7009)],
    },
    sourceNoteRowId: id(7010), sourceContentStamp: "frozen authored source",
    completionCaused: true, completionManualRevision: 3, returnEligible,
  };
}
function forged(): StashOriginV2 {
  return {
    kind: "clip", parentRowId: null, sectionId: null, afterSiblingRowId: null,
    beforeSiblingRowId: null, returnEligible: true, originalAttachedNoteRowId: id(7011),
  };
}

describe("direct frozen Stash origin helpers", () => {
  it.each([true, false])("mark only invalidates eligibility (initially %s) and is idempotent", eligible => {
    const original = history(eligible);
    const value = { stashOrigin: structuredClone(original), label: "keep" };
    const reference = value.stashOrigin;
    expect(markStashOriginEditedV2(value)).toBeUndefined();
    expect(value).toEqual({ stashOrigin: { ...original, returnEligible: false }, label: "keep" });
    expect(value.stashOrigin).toBe(reference);
    markStashOriginEditedV2(value);
    expect(value).toEqual({ stashOrigin: { ...original, returnEligible: false }, label: "keep" });
  });

  it("mark does not invent an origin", () => {
    const value: RowWithStashOriginV2 & { label: string } = { label: "untouched" };
    markStashOriginEditedV2(value);
    expect(value).toEqual({ label: "untouched" });
    expect(Object.hasOwn(value, "stashOrigin")).toBe(false);
  });

  it.each([true, false])("preserves every current history field and invalidates eligibility (%s)", eligible => {
    const current = { stashOrigin: history(eligible) };
    const snapshot = structuredClone(current);
    const replacement = { stashOrigin: forged(), label: "authored" };
    expect(preserveStashOriginAfterEditV2(current, replacement)).toBe(replacement);
    expect(replacement).toEqual({ stashOrigin: { ...snapshot.stashOrigin, returnEligible: false }, label: "authored" });
    expect(replacement.stashOrigin).not.toBe(current.stashOrigin);
    expect(current).toEqual(snapshot);
    replacement.stashOrigin.kind = "row";
    expect(current).toEqual(snapshot);
  });

  it("restores omitted history, preserves legacy shape and removes invented origin when absent", () => {
    const legacy: StashOriginV2 = {
      kind: "row", parentRowId: null, sectionId: null, afterSiblingRowId: null,
      beforeSiblingRowId: null, returnEligible: true,
    };
    const replacement: RowWithStashOriginV2 & { label: string } = { label: "changed" };
    const current = { stashOrigin: legacy };
    expect(preserveStashOriginAfterEditV2(current, replacement)).toBe(replacement);
    expect(replacement).toEqual({ label: "changed", stashOrigin: { ...legacy, returnEligible: false } });
    expect(legacy.returnEligible).toBe(true);
    expect(preserveStashOriginAfterEditV2({}, replacement)).toBe(replacement);
    expect(replacement).toEqual({ label: "changed" });
    expect(Object.hasOwn(replacement, "stashOrigin")).toBe(false);
    expect(preserveStashOriginAfterEditV2({}, replacement)).toBe(replacement);
  });
});

describe("origin protection at the real save boundary", () => {
  function fixture() {
    const active = row(100, "draft stays"), saved = row(101, "saved words"), other = row(102, "other words");
    const doc = documentWith(active);
    saved.stashOrigin = {
      kind: "row", parentRowId: null, sectionId: null, afterSiblingRowId: id(7101),
      beforeSiblingRowId: id(7102), precedingSiblingRowIds: [id(7101)],
      followingSiblingRowIds: [id(7102)], returnEligible: true,
    };
    doc.stash = [{ id: id(9000), rows: [saved, other], supportingItems: [] }];
    doc.stashOutline = [saved, other].map(r => ({ rowId: r.id, kind: "row", parentRowId: null, sectionId: null }));
    valid(doc);
    return { doc, saved, other };
  }

  it("ordinary saved-row edits reject provenance-only changes and preserve trusted history on authored edits", () => {
    const { doc, saved, other } = fixture();
    const before = structuredClone(doc);
    const command = { bundleId: id(9000), rowId: saved.id, row: { ...structuredClone(saved), stashOrigin: forged() } };
    const refused = applyStashRowEditV2(doc, 0, command);
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics[0]?.code).toBe("STASH_ROW_EDIT_NO_CHANGE");
    expect(refused.document).toBe(doc);
    expect(doc).toEqual(before);
    command.row.notes.push("authored change");
    const commandBefore = structuredClone(command);
    const edited = applyStashRowEditV2(doc, 0, command);
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    valid(edited.document);
    expect(edited.document.rowEditRevision).toBe(1);
    expect(edited.document.stash![0]!.rows[0]).toEqual({
      ...saved, notes: ["authored change"], stashOrigin: { ...saved.stashOrigin, returnEligible: false },
    });
    expect(edited.document.stash![0]!.rows[1]).toEqual(other);
    expect(command).toEqual(commandBefore);
    expect(doc).toEqual(before);
    const noOrigin = applyStashRowEditV2(edited.document, 1, {
      bundleId: id(9000), rowId: other.id, row: { ...other, notes: ["edited"], stashOrigin: forged() },
    });
    expect(noOrigin.ok, JSON.stringify(noOrigin.diagnostics)).toBe(true);
    valid(noOrigin.document);
    expect(noOrigin.document.stash![0]!.rows[1]).toEqual({ ...other, notes: ["edited"] });
  });

  it("group Save ignores provenance-only edits, strips invented history from existing members and rejects a forged new member atomically", () => {
    const { doc, saved, other } = fixture();
    const group = { id: id(9001), rowIds: [saved.id, other.id] as [string, string] };
    doc.stashGroups = [group];
    valid(doc);
    const before = structuredClone(doc);
    const opened = beginStashGroupMemberStageV2(doc, group.id)!;
    const editedOther = { ...structuredClone(other), notes: ["authored"], stashOrigin: forged() };
    const editedSaved = { ...structuredClone(saved), stashOrigin: forged() };
    const stage = stageStashGroupMembersV2(opened, [editedSaved, editedOther]);
    const newRow = { ...row(103, "new words"), stashOrigin: forged() };
    const bad = saveStashGroupStageCommandV2(stageStashGroupMembersV2(stage, [...stage.members, newRow]));
    const rejected = applyRowEditV2(doc, 0, bad);
    expect(rejected.ok).toBe(false);
    expect(rejected.diagnostics[0]?.code).toBe("STASH_GROUP_MEMBERS_INVALID");
    expect(rejected.document).toBe(doc);
    expect(doc).toEqual(before);
    const updated = edit(doc, saveStashGroupStageCommandV2(stage));
    expect(updated.stash![0]!.rows).toEqual([saved, { ...other, notes: ["authored"] }]);
    expect(updated.stashGroups).toEqual([group]);
    const reopened = beginStashGroupMemberStageV2(updated, group.id)!;
    const changed = { ...editedSaved, notes: ["actual edit"] };
    const second = edit(updated, saveStashGroupStageCommandV2(stageStashGroupMembersV2(reopened, [changed, reopened.members[1]!])));
    expect(second.stash![0]!.rows[0]).toEqual({
      ...saved, notes: ["actual edit"], stashOrigin: { ...saved.stashOrigin, returnEligible: false },
    });
    expect(second.stash![0]!.rows[1]).toEqual(updated.stash![0]!.rows[1]);
    expect(doc).toEqual(before);
  });
});
