import { expect, it } from "vitest";
import { researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { docOf } from "../../contracts/test/support/helper-examples-v2.js";
import { admitVerifiedStandaloneClipSound, assertStandaloneClipSoundWrite, enablesStandaloneClipSound } from "../src/standalone-clip-sound.js";

it("requires a scoped server admission for an existing bound clip's audible policy", () => {
  const row = researchOccurrence(922100);
  const before = docOf(row);
  const after = structuredClone(before);
  const target = after.activeDraft.blocks[0]!;
  if (target.type !== "visual_only") throw Error("fixture");
  target.payload.audioPolicy = "full";
  target.version++;
  after.rowEditRevision = 1;
  expect(enablesStandaloneClipSound(before, after)).toBe(true);
  expect(() => assertStandaloneClipSoundWrite(4, before, after)).toThrow();
  admitVerifiedStandaloneClipSound(4, before, after);
  expect(() => assertStandaloneClipSoundWrite(4, before, after)).not.toThrow();
  expect(() => assertStandaloneClipSoundWrite(5, before, after)).toThrow();
  expect(() => assertStandaloneClipSoundWrite(4, before, { ...after, title: "Unrelated mutation" })).toThrow();
  expect(() => assertStandaloneClipSoundWrite(5, after, before)).not.toThrow();
});
