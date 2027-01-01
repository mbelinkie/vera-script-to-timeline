import { describe, expect, it } from "vitest";
import { applyRowEditV2, validStandaloneClipSoundCommandV2, type StandaloneClipSoundCommandV2, type TrustedStandaloneClipSoundV2 } from "../src/authoring-v2-rows.js";
import { researchOccurrence, researchId } from "./issue-367-fixture.js";
import { docOf, rowOf } from "./support/helper-examples-v2.js";

function fixture(policy: "mute" | "quiet" | "full" = "mute") {
  const row = researchOccurrence(920100);
  row.payload.audioPolicy = policy;
  const document = docOf(row, rowOf("Keep these words.", 930100));
  const command: StandaloneClipSoundCommandV2 = {
    kind: "set_visual_only_clip_audio_policy", rowId: row.id, payloadId: row.payload.payloadId,
    expectedRowVersion: row.version, expectedPolicy: policy, policy: "full",
  };
  const reduce = (change: StandaloneClipSoundCommandV2 = command, evidence?: TrustedStandaloneClipSoundV2, revision = 0) =>
    applyRowEditV2(document, revision, change, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, evidence);
  return { row, document, command, reduce };
}

describe("verified standalone clip sound", () => {
  it("changes just one bound occurrence and the revisions", () => {
    const f = fixture();
    const expected = structuredClone(f.document);
    const row = expected.activeDraft.blocks[0]!;
    if (row.type !== "visual_only") throw Error("fixture");
    row.payload.audioPolicy = "full";
    row.version++;
    expected.rowEditRevision = 1;
    const result = f.reduce(f.command, { row: f.row, audio: "audible" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document).toEqual(expected);
    expect(f.row.payload.audioPolicy).toBe("mute");
  });

  it("allows No sound without media and refuses a no-op", () => {
    const f = fixture("full");
    const noop = f.reduce();
    expect(noop.ok).toBe(false);
    expect(noop.document).toBe(f.document);
    const mute = f.reduce({ ...f.command, policy: "mute" });
    expect(mute.ok, JSON.stringify(mute.diagnostics)).toBe(true);
    expect(mute.document.activeDraft.blocks[0]).toMatchObject({ payload: { audioPolicy: "mute" } });
  });

  it("fails closed for absent, silent, wrong occurrence or stale evidence", () => {
    const f = fixture();
    for (const evidence of [undefined, { row: f.row, audio: "silent" as const },
      { row: researchOccurrence(920200), audio: "audible" as const }]) {
      const result = f.reduce(f.command, evidence);
      expect(result.ok).toBe(false);
      expect(result.document).toBe(f.document);
    }
    for (const command of [{ ...f.command, expectedRowVersion: f.row.version + 1 },
      { ...f.command, expectedPolicy: "quiet" as const }, { ...f.command, payloadId: researchId(920900) }]) {
      expect(f.reduce(command, { row: f.row, audio: "audible" }).document).toBe(f.document);
    }
    expect(f.reduce(f.command, { row: f.row, audio: "audible" }, 1).ok).toBe(false);
  });

  it.each(["active", "needs_review"] as const)("refuses enabling audio across a %s transition", state => {
    const f = fixture();
    f.document.rowTransitions = [{ id: researchId(920500), toRowId: f.row.id,
      effect: "Cross Dissolve", settings: { alignment: "right", durationFrames: 24 }, state }];
    const result = f.reduce(f.command, { row: f.row, audio: "audible" });
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("CLIP_SOUND_TRANSITION");
    expect(result.document).toBe(f.document);
  });

  it("allows Quiet only with exact authorized history", () => {
    const f = fixture();
    const command = { ...f.command, policy: "quiet" as const, historyRevision: 3 };
    expect(validStandaloneClipSoundCommandV2(command)).toBe(true);
    expect(validStandaloneClipSoundCommandV2({ ...f.command, policy: "quiet" })).toBe(false);
    expect(validStandaloneClipSoundCommandV2({ ...f.command, verified: true })).toBe(false);
    expect(f.reduce(command, { row: f.row, audio: "audible", quietHistoryRevision: 2 }).ok).toBe(false);
    expect(f.reduce(command, { row: f.row, audio: "audible", quietHistoryRevision: 3 }).ok).toBe(true);
  });
});
