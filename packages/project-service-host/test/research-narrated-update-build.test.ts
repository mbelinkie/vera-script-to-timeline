import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { presentAttachedFootageForSortingV2, snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { updateResearchOccurrence } from "@vera/project-documents";
import { researchCandidate, researchNestedNote, researchNote, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { documentFor } from "../../project-documents/test/helpers.js";
import { makeResearchBindingProofMedia } from "./research-binding-proof-media.js";
import { prepareForBuild, type PrepAcquire } from "./research-range-prep.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
const old = researchCandidate();
const latest = snapshotResearchCandidateV2({ ...old, version: 4, englishText: "Revised synthetic cut",
  selection: { ...old.selection, exportStartMs: 1000, exportEndMs: 1334,
    transcriptStartMs: 1050, transcriptEndMs: 1250, text: "Revised synthetic cut" } });

let root: string;
let folder: string;
let unversioned: string;

/** Two narration uses of the clip, bound and trimmed to version 3, then both updated to version 4. */
function updatedScript() {
  const note = researchNote(730100);
  delete note.plainDirection;
  for (const token of note.tokens) token.spoken = true;
  const attached = researchOccurrence(730120, true);
  note.attachedFootage = { clip: attached };
  note.stashOrigin = { kind: "note", returnEligible: true, parentRowId: null, sectionId: null,
    afterSiblingRowId: null, beforeSiblingRowId: null };
  expect(presentAttachedFootageForSortingV2(note)).toBe(true);
  note.orderKey = "a";
  const words = researchNestedNote(740100);
  words.overlayEvents = [];
  words.orderKey = "b";
  const slot = words.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual slot");
  Object.assign(slot.payload, { pictureKind: "clip", source: attached.payload.source,
    frameBinding: attached.frameBinding, selectedSourceRange: { startFrame: 24, durationFrames: 36 },
    sourceUsage: { sourceInFrame: 24 } });
  const document = documentFor(randomUUID());
  document.activeDraft.blocks = [note, words];
  return updateResearchOccurrence(updateResearchOccurrence(document, attached.id, latest), slot.payload.payloadId, latest);
}

const prepare = async (acquire: PrepAcquire, wordMs = 125) => {
  const document = updatedScript();
  return { document, result: await prepareForBuild({
    root: await realpath(await mkdtemp(join(root, "build-"))), document, wordMs, acquire }) };
};

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "vera-narrated-build-")));
  const cut = async (name: string, versioned: boolean) => {
    await mkdir(join(root, name));
    const proof = await makeResearchBindingProofMedia(join(root, name), latest, randomUUID(), randomUUID());
    const path = join(proof.folder, latest.clipId + ".json");
    const manifest = JSON.parse(await readFile(path, "utf8")) as object;
    if (versioned) await writeFile(path, JSON.stringify({ ...manifest, clipVersion: latest.clipVersion }));
    return proof.folder;
  };
  [folder, unversioned] = await Promise.all([cut("versioned", true), cut("unversioned", false)]);
});
afterAll(() => rm(root, { recursive: true, force: true }));

it("builds updated narration uses from the exact new cut without moving them", async () => {
  const { document, result } = await prepare({ folder });
  if (result.error !== undefined) throw new Error(result.error);
  // One fetch serves both uses, and the saved script itself is only read.
  expect(result).toMatchObject({ acquired: [4], scriptUntouched: true });
  expect(result.resolutions.map(item => [item.owner.kind, item.sourceSnapshot.version, item.selectedSourceRange]))
    .toEqual(Array(2).fill(["primary_slot", 4, { startFrame: 0, endFrame: 8 }]));
  // Four words of 125 ms: each row plays the new cut from its first frame, in its own place.
  const rows = document.activeDraft.blocks as NarrationBlockV2[];
  expect(result.events.filter(event => event.kind === "primary_visual").map(event =>
    [event.provenance.blockId, event.sourceRange, event.recordRange])).toEqual([
    [rows[0]!.id, { startFrame: 0, endFrame: 6 }, { startFrame: 0, endFrame: 6 }],
    [rows[1]!.id, { startFrame: 0, endFrame: 6 }, { startFrame: 6, endFrame: 12 }],
  ]);
  const boundaries = (blocks: NarrationBlockV2[]) => blocks.map(row => [row.id, row.tokens,
    row.primaryVisualSequence!.slots.map(slot => slot.kind === "content" && [slot.id, slot.boundaryBefore, slot.relation])]);
  expect(boundaries(result.document.activeDraft.blocks as NarrationBlockV2[])).toEqual(boundaries(rows));
});

it.each([
  ["the download failed", () => ({ failed: true } as const), 125, /^RESEARCH_MEDIA_UNRESOLVED: .* needs its verified project cut$/u],
  ["the cut does not say which version it is", () => ({ folder: unversioned }), 125, /does not match the frozen clip revision/u],
  ["the new range is shorter than its narration", () => ({ folder }), 250,
    /^SOURCE_INSUFFICIENT: The range used from "Frozen research source" is shorter than the narration it covers\. Use a longer range or shorten the narration\.$/u],
])("refuses without a slate, an old cut or a build when %s", async (_name, acquire, wordMs, message) => {
  const { result } = await prepare(acquire(), wordMs);
  expect(result).toMatchObject({ error: expect.stringMatching(message) as string, handoffs: 0 });
});
