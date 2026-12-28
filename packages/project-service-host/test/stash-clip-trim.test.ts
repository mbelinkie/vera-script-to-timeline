import { randomUUID } from "node:crypto";

import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { RowStashBundleV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";

import { loggedRange, researchRangeFixture } from "./research-range-fixture.js";

it("refuses a saved Stash trim without edit permission, a current basis, or a supported source", async () => {
  const f = await researchRangeFixture({ playableStash: true });
  try {
    const { projectId, documents, actors } = f.host;
    const initial = await f.head();
    const document = structuredClone(initial.document);
    const clip = document.activeDraft.blocks.pop()!;
    const note = document.activeDraft.blocks.shift()!;
    if (clip.type !== "visual_only" || !clip.researchClip || note.type !== "narration") throw new Error("Missing the saved rows");
    const bundle: RowStashBundleV2 = { id: randomUUID(), rows: [clip, note], supportingItems: [],
      originalGap: { sectionId: null, afterRowId: null, beforeRowId: document.activeDraft.blocks[0]!.id } };
    document.stash = [bundle];
    document.stashOutline = [{ rowId: clip.id, kind: "row", parentRowId: null, sectionId: null },
      { rowId: note.id, kind: "row", parentRowId: null, sectionId: null }];
    const save = async () => {
      const validation = validateScriptDocumentV2(document);
      expect(validation.valid, JSON.stringify(validation.diagnostics)).toBe(true);
      await documents.putDocument(projectId, actors.owner!, {
        expectedRevision: (await f.head()).revision, clientMutationId: randomUUID(), document,
      });
      return f.head();
    };
    const post = async (head: Awaited<ReturnType<typeof f.head>>, changes: object = {}) => {
      const response = await f.browser(`/authoring/projects/${projectId}/document/extras-operations`, {
        expectedRevision: head.revision, clientMutationId: randomUUID(),
        operation: {
          kind: "trim_stash_clip", bundleId: bundle.id, rowId: clip.id, rowVersion: clip.version,
          researchProjectId: clip.researchClip!.researchProjectId, clipId: clip.researchClip!.clipId,
          clipVersion: clip.researchClip!.clipVersion, expectedDigest: head.digest, startFrame: 72, endFrame: 144,
          ...changes,
        },
      });
      return { status: response.status, body: await response.json() as unknown };
    };
    const before = await save();
    await f.setRole("viewer");
    expect(await post(before)).toMatchObject({ status: 403 });
    await f.setRole("editor");
    expect(await post(before, { bundleId: randomUUID() })).toMatchObject({ status: 409 });
    expect(await post(before, { rowVersion: clip.version + 1 })).toMatchObject({ status: 409 });
    expect(await post(before, { clipVersion: clip.researchClip.clipVersion + 1 })).toMatchObject({ status: 409 });
    expect(await post(before, { expectedDigest: "sha256:" + "0".repeat(64) })).toMatchObject({ status: 409 });
    f.change();
    expect(await post(before)).toMatchObject({ status: 409, body: { operationCode: "STASH_CLIP_VERSION_STALE" } });
    expect(await f.head()).toEqual(before);

    document.stashGroups = [{ id: randomUUID(), rowIds: [clip.id, note.id] }];
    const locked = await save();
    expect(await post(before)).toMatchObject({ status: 409 });
    expect(await post(locked)).toMatchObject({ status: 400, body: { operationCode: "STASH_GROUP_ATOMIC_REQUIRED" } });
    expect(await f.head()).toEqual(locked);

    delete document.stashGroups;
    const binding = clip.frameBinding!;
    delete clip.frameBinding;
    delete clip.visualOnlyTiming.selectedSourceRange;
    clip.payload.pictureKind = "unresolved_visual";
    clip.payload.source = { kind: "unresolved_visual", description: "No verified media" };
    const unsupported = await save();
    expect(await post(unsupported)).toMatchObject({ status: 400, body: { operationCode: "STASH_CLIP_TRIM_UNSUPPORTED" } });
    f.change({ ...loggedRange, video: { ...loggedRange.video, youtubeVideoId: "synthetic01", canonicalUrl: "https://youtu.be/synthetic01" } });
    expect(await post(unsupported, { binding: { ...binding, mediaReferenceId: randomUUID() } }))
      .toMatchObject({ status: 400, body: { operationCode: "STASH_CLIP_BINDING_UNVERIFIED" } });
    expect(await f.head()).toEqual(unsupported);
  } finally { await f.stop(); }
}, 45_000);
