import { expect, it } from "vitest";
import { captureStillCredit, stillCreditFor } from "../browser/next/z32-still-credit.js";

function fixture() {
  const payload = { kind: "visual", pictureKind: "image", payloadId: "p",
    researchStill: { credit: " Archive " }, showResearchStillCredit: undefined as boolean | undefined };
  const slot = { kind: "content", id: "s", version: 1, payload };
  const row = { type: "narration", state: "active", id: "r", version: 1,
    primaryVisualSequence: { id: "seq", version: 4, slots: [slot] },
    unattachedVisuals: [] as { slotId: string; version: number; payload: typeof payload }[] };
  const document = { projectId: "proj", id: "doc", activeDraft: { blocks: [row] } };
  return { document, row, slot, payload };
}

it("resolves only the exact saved occurrence and never mutates it", () => {
  const { document, payload } = fixture();
  const basis = captureStillCredit(document, "r", "s", "p");
  const original = structuredClone(document);
  expect(basis).toMatchObject({ show: false, credit: "Archive", placement: "content" });
  expect(Object.isFrozen(basis)).toBe(true);
  expect(stillCreditFor(document, basis, true)).toEqual({
    kind: "set_research_still_credit", blockId: "r", slotId: "s", payloadId: "p", show: true,
  });
  expect(document).toEqual(original);
  expect(stillCreditFor(document, basis, false)).toBeNull();
  payload.showResearchStillCredit = true;
  expect(stillCreditFor(document, basis, true)).toBeNull();
  expect(stillCreditFor(document, captureStillCredit(document, "r", "s", "p"), false)?.show).toBe(false);
});

it("rejects changed project, document, row, sequence, slot, or payload identity and versions", () => {
  const { document, row, slot, payload } = fixture();
  const basis = captureStillCredit(document, "r", "s", "p");
  for (const change of [
    () => { document.projectId = "other"; }, () => { document.id = "other"; },
    () => { row.id = "other"; }, () => { row.version++; },
    () => { row.primaryVisualSequence.id = "other"; }, () => { row.primaryVisualSequence.version++; },
    () => { slot.id = "other"; }, () => { slot.version++; }, () => { payload.payloadId = "other"; },
  ]) {
    change();
    expect(stillCreditFor(document, basis, true)).toBeNull();
    Object.assign(document, { projectId: "proj", id: "doc" });
    Object.assign(row, { id: "r", version: 1 });
    Object.assign(row.primaryVisualSequence, { id: "seq", version: 4 });
    Object.assign(slot, { id: "s", version: 1 });
    payload.payloadId = "p";
  }
  expect(stillCreditFor(document, basis, true)).not.toBeNull();
  row.primaryVisualSequence.slots.push(structuredClone(slot));
  expect(stillCreditFor(document, basis, true)).toBeNull();
});

it("requires a credited Research still and supports exact waiting occurrences", () => {
  const { document, row, slot, payload } = fixture();
  payload.researchStill.credit = "  ";
  const blank = captureStillCredit(document, "r", "s", "p");
  expect(blank).toMatchObject({ credit: "", show: false });
  expect(stillCreditFor(document, blank, true)).toBeNull();
  payload.researchStill.credit = "Archive";
  payload.pictureKind = "clip";
  expect(captureStillCredit(document, "r", "s", "p")).toBeNull();
  payload.pictureKind = "image";
  row.primaryVisualSequence.slots = [];
  row.unattachedVisuals.push({ slotId: "s", version: slot.version, payload });
  const waiting = captureStillCredit(document, "r", "s", "p");
  expect(waiting).toMatchObject({ placement: "waiting" });
  expect(stillCreditFor(document, waiting, true)?.slotId).toBe("s");
  row.unattachedVisuals[0]!.version++;
  expect(stillCreditFor(document, waiting, true)).toBeNull();
});
