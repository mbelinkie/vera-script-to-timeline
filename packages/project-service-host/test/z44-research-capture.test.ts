import { expect, it } from "vitest";
// @ts-expect-error Browser module is plain JavaScript.
import { researchCaptureIntent, matchesResearchCapture } from "../browser/next/z44-research-capture.js";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const project = id(1), itemId = id(2), sourceId = id(3), clipId = id(4);
const identity = { researchProjectId: project, itemId, itemVersion: 7 };
const prior = { id: id(5), projectId: id(6), rowEditRevision: 9, activeDraft: { blocks: [] },
  stashResearchItems: [{ id: id(8), sectionId: null, noteRowId: null }, { id: id(9), sectionId: id(10), noteRowId: null }] };
const location = { sectionId: null, noteRowId: null, afterItemId: id(8) };
const sources = [
  { kind: "quote", ...identity, sourceId },
  { kind: "still", ...identity, credit: "Credit" },
  { kind: "file", ...identity, sourceVersion: 3, role: "effects" },
  { kind: "clip", researchProjectId: project, clipId, clipVersion: 4 },
];
const pins = [
  { kind: "quote", quote: { researchProjectId: project, researchQuoteId: itemId, researchQuoteVersion: 7, researchSourceId: sourceId } },
  { kind: "still", still: { ...identity, credit: "Credit" } },
  { kind: "audio", role: "effects", source: { researchSelection: { ...identity, sourceVersion: 3 } } },
  { kind: "audio", role: "dialogue", source: { researchClipAudio: { snapshot: { researchProjectId: project, clipId, clipVersion: 4 } } } },
];
const actions = ["capture_quote", "capture_still", "capture_audio", "capture_clip_audio"];

it.each(actions.map((action, index) => ({ action, index })))("#2518 validates $action and precisely one new top-level item", ({ action, index }) => {
  const source = sources[index]!;
  const intent = researchCaptureIntent(prior, source, true);
  expect(intent).toMatchObject({ action, location, researchProjectId: project });
  if (index === 3) expect(intent).toMatchObject({ clipId, clipVersion: 4, authorizationConfirmed: true });
  else expect(intent).toMatchObject(identity);
  const added = { id: id(11), sectionId: null, noteRowId: null, ...pins[index]! };
  const next = { ...prior, rowEditRevision: 10, stashResearchItems: [prior.stashResearchItems[0], added, prior.stashResearchItems[1]] };
  expect(matchesResearchCapture(prior, next, intent, source)).toBe(true);
  expect(matchesResearchCapture(prior, { ...next, rowEditRevision: 11 }, intent, source)).toBe(false);
  expect(matchesResearchCapture(prior, { ...next, activeDraft: { blocks: ["unrelated"] } }, intent, source)).toBe(false);
  expect(matchesResearchCapture(prior, { ...next, stashResearchItems: [added, ...prior.stashResearchItems] }, intent, source)).toBe(false);
  expect(matchesResearchCapture(prior, { ...next, stashResearchItems: [prior.stashResearchItems[0], { ...added, kind: "wrong" }, prior.stashResearchItems[1]] }, intent, source)).toBe(false);
  const changed = structuredClone(source);
  if (changed.kind === "clip") changed.clipVersion = 99;
  else changed.itemVersion = 99;
  expect(matchesResearchCapture(prior, next, researchCaptureIntent(prior, changed, true), changed)).toBe(false);
});

it("#2518 refuses incomplete or unconfirmed source identity", () => {
  expect(researchCaptureIntent(prior, sources[3], false)).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[0], sourceId: "" })).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[1], itemVersion: 0 })).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[2], role: "unknown" })).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[2], sourceVersion: 0 })).toBeNull();
});
