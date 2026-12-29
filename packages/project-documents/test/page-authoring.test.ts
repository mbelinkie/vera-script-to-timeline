import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { applyRowEditV2, applyVisualSequenceEditV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { LocalPageCaptureIdentityV2, StandaloneVisualPayloadV2, VisualOnlyBlockV2, ScriptDocumentV2, NarrationBlockV2, ContentSlot, NarratedVisualPayloadV2 } from "@vera/contracts/v2";
import { pinNewPlacement, applyPageEdit, pageHead } from "@vera/contracts/page-revision";
import { PageAuthoringService, type PageOperation, type PageAuthoringPort, type PageCaptureCommand } from "../src/page-authoring.js";
import { createProjectApiHandler } from "../src/api.js";
import { buildBaseHistory, ids } from "../../contracts/test/page-revision-scenario.js";
import { documentFor, harness, longDocumentFor } from "./helpers.js";

const hash = (digit: string) => "sha256:" + digit.repeat(64);

// The managed Linux validation slot supplies a bounded budget for slow fixture
// setup and storage round trips. These CAS tests do not measure latency; keep
// Vitest's normal five-second budget when that allowance is absent.
const pageCasTestTimeout = process.env.VERA_TEST_TIMEOUT_MS === "120000" ? 120_000 : 5_000;

it("validates saved active occurrence tuples, not a hash or textual candidate alone", async () => {
  const { service, owner, db } = await harness();
  try {
    const projectId = randomUUID(), payloadId = randomUUID(), otherId = randomUUID();
    const document = documentFor(projectId);
    await service.createProject(owner, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    const ref = { kind: "draft_occurrence" as const, projectId, resourceId: document.id,
      resourceVersionDigest: document.liveContentHash, occurrenceId: payloadId };
    expect(await service.hasSavedDraftOccurrence(projectId, ref)).toBe(false);
    const placed = structuredClone(document);
    placed.activeDraft.blocks = [{ type: "visual_only", id: randomUUID(), orderKey: "1", version: 1,
      payload: { kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "url", url: `https://example.org/${otherId}` } },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } }];
    await service.putDocument(projectId, owner, { expectedRevision: 0, clientMutationId: randomUUID(), document: placed });
    expect(await service.hasSavedDraftOccurrence(projectId, ref)).toBe(true);
    expect(await service.hasSavedDraftOccurrence(projectId, { ...ref, occurrenceId: otherId })).toBe(false);
    const next = structuredClone(placed);
    next.liveContentHash = hash("f");
    (next.activeDraft.blocks[0] as VisualOnlyBlockV2).payload.payloadId = otherId;
    await service.putDocument(projectId, owner, { expectedRevision: 1, clientMutationId: randomUUID(), document: next });
    const head = await service.getDocument(projectId, owner);
    expect(await service.hasSavedDraftOccurrence(projectId, ref)).toBe(true);
    expect(await service.hasSavedDraftOccurrence(projectId, { ...ref, resourceVersionDigest: next.liveContentHash })).toBe(false);
    expect(await service.hasSavedDraftOccurrence(projectId, { ...ref, occurrenceId: otherId,
      resourceVersionDigest: next.liveContentHash })).toBe(true);
    expect(await service.hasSavedDraftOccurrence(projectId, { ...ref, occurrenceId: otherId })).toBe(false);
    expect(await service.getDocument(projectId, owner)).toEqual(head);
  } finally { await db.close(); }
}, 30_000);

it("round trips exact local capture identity and framing through the saved document service", async () => {
  const { service, owner, viewer, auth, db } = await harness();
  try {
    const projectId = randomUUID();
    const document = documentFor(projectId);
    await service.createProject(owner, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    const payloadId = randomUUID();
    const captureId = randomUUID();
    const revisionId = randomUUID();
    const page = {
      schema: "vera.local-page-capture.v1",
      projectId, captureId, revisionId,
      artifactId: randomUUID(), rasterDigest: hash("b"), byteLength: 1000,
      provenanceId: randomUUID(), provenanceDigest: hash("c"),
      profileId: "33333333-3333-4333-8333-333333333333", profileVersion: 2, profileDigest: hash("d"),
      settingsDigest: hash("e"), width: 3840, height: 2160,
      viewportWidth: 1920, viewportHeight: 1080, deviceScaleFactor: 2,
      region: { x: 0, y: 0, width: 3840, height: 2160 },
      committedAt: "2026-12-14T00:00:00.000Z",
      warningCodes: [], status: "ready",
    } satisfies LocalPageCaptureIdentityV2;
    const payload = {
      kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "capture_revision", captureId, revisionId, identity: page },
      pageFraming: { startPercent: 0, endPercent: 75, target: { kind: "auto" } },
    } satisfies StandaloneVisualPayloadV2;
    const edited = { ...document, activeDraft: { ...document.activeDraft, blocks: [{
      type: "visual_only", id: randomUUID(), orderKey: "1", version: 1, payload,
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    }] } } satisfies ScriptDocumentV2;
    // Generic insertion must fail even when the descriptor is structurally valid.
    expect(validateScriptDocumentV2(edited)).toEqual({ valid: true, diagnostics: [] });
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: edited,
    })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const pending = structuredClone(edited);
    const pendingBlock = pending.activeDraft.blocks[0] as VisualOnlyBlockV2;
    pendingBlock.payload = { kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "url", url: "https://example.com/article" } };
    await service.putDocument(projectId, owner, { expectedRevision: 0, clientMutationId: randomUUID(), document: pending });
    const head = await service.getDocument(projectId, owner);
    const command: PageOperation = { occurrenceId: payloadId, expectedRevision: head.revision, expectedDigest: head.digest,
      clientMutationId: randomUUID(), command: { kind: "insert_local", jobId: randomUUID(), revisionId,
        rasterDigest: page.rasterDigest, acknowledgeWarnings: false, expectedPreviousSelectionId: null, framing: payload.pageFraming } };
    const stageLocal = vi.fn().mockResolvedValue(page);
    const port: PageAuthoringPort = { readResearch: vi.fn(), latestResearch: vi.fn(), stageLocal };
    const pages = new PageAuthoringService(service, port);
    const receipt = await pages.apply(projectId, owner, command);
    expect(receipt.revision).toBe(2);
    edited.activeDraft.blocks[0]!.version = 2;
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
    expect(await pages.apply(projectId, owner, command)).toEqual({ ...receipt, duplicateDelivery: true });
    expect(stageLocal).toHaveBeenCalledTimes(1);
    expect((await service.getDocumentRevision(projectId, owner, 0)).document).toEqual(document);
    const foreign = { ...edited, activeDraft: { ...edited.activeDraft, blocks: [{
      ...edited.activeDraft.blocks[0]!, payload: { ...payload, source: { ...payload.source,
        identity: { ...page, projectId: randomUUID() } } },
    }] } };
    await expect(service.putDocument(projectId, owner, { expectedRevision: 2, clientMutationId: randomUUID(), document: foreign }))
      .rejects.toThrow("Invalid typed authoring document");
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
    const deleted = structuredClone(edited);
    deleted.activeDraft.blocks.shift();
    await service.putDocument(projectId, owner, { expectedRevision: 2, clientMutationId: randomUUID(), document: deleted });
    const absent = await service.getDocument(projectId, owner);
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    await expect(service.putDocument(projectId, viewer, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: edited,
    })).rejects.toMatchObject({ status: 403 });
    const wrongOwner = structuredClone(edited);
    wrongOwner.activeDraft.blocks[0]!.id = randomUUID();
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: wrongOwner,
    })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const forged = structuredClone(edited);
    const forgedPayload = (forged.activeDraft.blocks[0] as VisualOnlyBlockV2).payload;
    forgedPayload.pageFraming = { startPercent: 0, endPercent: 10, target: { kind: "auto" } };
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: forged,
    })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const copiedAfterDeletion = structuredClone(edited);
    (copiedAfterDeletion.activeDraft.blocks[0] as VisualOnlyBlockV2).payload.payloadId = randomUUID();
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: copiedAfterDeletion,
    })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const duplicate = structuredClone(edited);
    duplicate.activeDraft.blocks.push({ ...structuredClone(duplicate.activeDraft.blocks[0]!), id: randomUUID(), orderKey: "3" });
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: duplicate,
    })).rejects.toThrow();
    expect(await service.getDocument(projectId, owner)).toEqual(absent);
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 2, clientMutationId: randomUUID(), document: edited,
    })).rejects.toMatchObject({ status: 409 });
    await service.putDocument(projectId, owner, { expectedRevision: 3, clientMutationId: randomUUID(), document: edited });
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
  } finally {
    await db.close();
  }
}, 30_000);

it("persists Research identity independently of local capture identity and refuses copied pins", async () => {
  const { service, owner, db } = await harness();
  try {
    const projectId = randomUUID();
    const document = documentFor(projectId);
    await service.createProject(owner, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    const payloadId = randomUUID();
    const history = buildBaseHistory();
    const revision = history.revisions.at(-1)!;
    const payload = {
      kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "research_page_revision", researchProjectId: randomUUID(), sourceId: revision.sourceId,
        pageId: revision.pageId, revision: revision.revision, revisionHash: revision.revisionHash,
        captureId: revision.capture.captureId, rasterDigest: revision.capture.rasterDigest,
        width: revision.capture.width, height: revision.capture.height },
      pagePin: pinNewPlacement(history, { placementId: payloadId }),
      pageFraming: { startPercent: 20, endPercent: 90, target: { kind: "group", groupId: ids.revenue } },
    } satisfies StandaloneVisualPayloadV2;
    const block = { type: "visual_only", id: randomUUID(), orderKey: "1", version: 1, payload,
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } } satisfies VisualOnlyBlockV2;
    const legacy = { ...block, id: randomUUID(), orderKey: "2", payload: {
      kind: "visual", payloadId: randomUUID(), pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "capture_revision", captureId: randomUUID(), revisionId: randomUUID() },
    } } satisfies VisualOnlyBlockV2;
    const edited = { ...document, activeDraft: { ...document.activeDraft, blocks: [block, legacy] } };
    expect(validateScriptDocumentV2(edited)).toEqual({ valid: true, diagnostics: [] });
    await expect(service.putDocument(projectId, owner, { expectedRevision: 0, clientMutationId: randomUUID(), document: edited }))
      .rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const pending: ScriptDocumentV2 = structuredClone(edited);
    (pending.activeDraft.blocks[0] as VisualOnlyBlockV2).payload = { kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute",
      framingPolicy: "contain", source: { kind: "url", url: "https://example.com/article" } };
    await service.putDocument(projectId, owner, { expectedRevision: 0, clientMutationId: randomUUID(), document: pending });
    const head = await service.getDocument(projectId, owner);
    const pages = new PageAuthoringService(service, { stageLocal: vi.fn(), latestResearch: vi.fn().mockResolvedValue(revision), readResearch: vi.fn() });
    const { researchProjectId, sourceId, pageId, revision: version, revisionHash } = payload.source;
    await pages.apply(projectId, owner, { occurrenceId: payloadId, expectedRevision: 1, expectedDigest: head.digest,
      clientMutationId: randomUUID(), command: { kind: "insert_research", target: { researchProjectId, sourceId, pageId, revision: version, revisionHash },
        framing: payload.pageFraming } });
    block.version = 2;
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
    const copied = { ...edited, activeDraft: { ...edited.activeDraft, blocks: [
      { ...block, payload: { ...payload, payloadId: randomUUID() } }, legacy,
    ] } };
    await expect(service.putDocument(projectId, owner, { expectedRevision: 2, clientMutationId: randomUUID(), document: copied }))
      .rejects.toThrow("Invalid typed authoring document");
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
    const deleted = structuredClone(edited);
    deleted.activeDraft.blocks.shift();
    await service.putDocument(projectId, owner, { expectedRevision: 2, clientMutationId: randomUUID(), document: deleted });
    const absent = await service.getDocument(projectId, owner);
    const wrongOwner = structuredClone(edited);
    wrongOwner.activeDraft.blocks[0]!.id = randomUUID();
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: wrongOwner,
    })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const forged = structuredClone(edited);
    const forgedPayload = (forged.activeDraft.blocks[0] as VisualOnlyBlockV2).payload;
    forgedPayload.pageFraming = { startPercent: 0, endPercent: 10, target: { kind: "auto" } };
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: forged,
    })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const duplicate = structuredClone(edited);
    duplicate.activeDraft.blocks.push({ ...structuredClone(duplicate.activeDraft.blocks[0]!), id: randomUUID(), orderKey: "3" });
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 3, clientMutationId: randomUUID(), document: duplicate,
    })).rejects.toThrow();
    expect(await service.getDocument(projectId, owner)).toEqual(absent);
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: 2, clientMutationId: randomUUID(), document: edited,
    })).rejects.toMatchObject({ status: 409 });
    await service.putDocument(projectId, owner, { expectedRevision: 3, clientMutationId: randomUUID(), document: edited });
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
    const otherProject = randomUUID(), otherDocument = documentFor(otherProject);
    await service.createProject(owner, { projectId: otherProject, title: otherDocument.title,
      clientRequestId: randomUUID(), document: otherDocument });
    const transplanted = { ...otherDocument, activeDraft: { ...otherDocument.activeDraft, blocks: [block] } };
    await expect(service.putDocument(otherProject, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: transplanted,
    })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    expect((await service.getDocument(otherProject, owner)).document).toEqual(otherDocument);
  } finally {
    await db.close();
  }
}, 30_000);

it("restores only the exact saved waiting Page after deletion", async () => {
  const h = await harness();
  try {
    const projectId = randomUUID(), researchProjectId = randomUUID(), occurrenceId = randomUUID(), rowId = randomUUID();
    const history = buildBaseHistory(), revision = history.revisions.at(-1)!;
    const document = documentFor(projectId);
    const slotId = randomUUID();
    document.activeDraft.blocks = [{ type: "narration", id: rowId, orderKey: "1", text: "one",
      tokens: [{ id: randomUUID(), value: "one", startOffset: 0, endOffset: 3 }], overlayEvents: [],
      timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: slotId, kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval", version: 1,
        payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", sourceUsage: null,
          framingPolicy: "contain", source: { kind: "url", url: "https://example.com/article" } } }] } }];
    await h.service.createProject(h.owner, { projectId, title: document.title, document, clientRequestId: randomUUID() });
    const pages = new PageAuthoringService(h.service, { stageLocal: vi.fn(), readResearch: vi.fn(),
      latestResearch: vi.fn().mockResolvedValue(revision) });
    const first = await h.service.getDocument(projectId, h.owner);
    await pages.apply(projectId, h.owner, { occurrenceId, expectedRevision: first.revision, expectedDigest: first.digest,
      clientMutationId: randomUUID(), command: { kind: "insert_research", target: { researchProjectId,
        sourceId: revision.sourceId, pageId: revision.pageId, revision: revision.revision, revisionHash: revision.revisionHash },
        framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } } });
    const placed = await h.service.getDocument(projectId, h.owner);
    const waiting = structuredClone(placed.document);
    const row = waiting.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0] as ContentSlot;
    if (slot.payload.kind !== "visual") throw new Error("expected Page");
    row.unattachedVisuals = [{ slotId, payload: slot.payload, version: 1 }];
    row.primaryVisualSequence!.slots = [{ ...slot, id: randomUUID(), payload: { kind: "on_camera", presenterChoiceId: null } }];
    await h.service.putDocument(projectId, h.owner, { expectedRevision: placed.revision, clientMutationId: randomUUID(), document: waiting });
    const saved = await h.service.getDocument(projectId, h.owner);
    const deleted = structuredClone(saved.document);
    delete (deleted.activeDraft.blocks[0] as NarrationBlockV2).unattachedVisuals;
    await h.service.putDocument(projectId, h.owner, { expectedRevision: saved.revision, clientMutationId: randomUUID(), document: deleted });
    const absent = await h.service.getDocument(projectId, h.owner);
    const forged = structuredClone(saved.document);
    (forged.activeDraft.blocks[0] as NarrationBlockV2).unattachedVisuals![0]!.payload.pageFraming =
      { startPercent: 0, endPercent: 10, target: { kind: "auto" } };
    await expect(h.service.putDocument(projectId, h.owner, { expectedRevision: absent.revision,
      clientMutationId: randomUUID(), document: forged })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    for (const kind of ["slot", "row", "identity"] as const) {
      const changed = structuredClone(saved.document);
      const candidate = changed.activeDraft.blocks[0] as NarrationBlockV2;
      if (kind === "slot") candidate.unattachedVisuals![0]!.slotId = randomUUID();
      if (kind === "row") candidate.id = randomUUID();
      if (kind === "identity") {
        const payload = candidate.unattachedVisuals![0]!.payload;
        payload.payloadId = randomUUID();
        payload.pagePin!.placementId = payload.payloadId;
      }
      await expect(h.service.putDocument(projectId, h.owner, { expectedRevision: absent.revision,
        clientMutationId: randomUUID(), document: changed })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    }
    expect(await h.service.getDocument(projectId, h.owner)).toEqual(absent);
    await h.service.putDocument(projectId, h.owner, { expectedRevision: absent.revision, clientMutationId: randomUUID(), document: saved.document });
    expect((await h.service.getDocument(projectId, h.owner)).document).toEqual(saved.document);
  } finally { await h.db.close(); }
}, 30_000);

it("restores only the exact saved Page after its type was changed, and after more changes or a deletion", async () => {
  const h = await harness();
  try {
    const projectId = randomUUID(), researchProjectId = randomUUID(), occurrenceId = randomUUID(), rowId = randomUUID(), slotId = randomUUID();
    const history = buildBaseHistory(), revision = history.revisions.at(-1)!;
    const document = documentFor(projectId);
    document.activeDraft.blocks = [{ type: "narration", id: rowId, orderKey: "1", text: "one two",
      tokens: [{ id: randomUUID(), value: "one", startOffset: 0, endOffset: 3 }, { id: randomUUID(), value: "two", startOffset: 4, endOffset: 7 }],
      overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: slotId, kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval", version: 1,
        payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", sourceUsage: null,
          framingPolicy: "contain", source: { kind: "url", url: "https://example.com/article" } } }] } }];
    await h.service.createProject(h.owner, { projectId, title: document.title, document, clientRequestId: randomUUID() });
    const pages = new PageAuthoringService(h.service, { stageLocal: vi.fn(), readResearch: vi.fn(),
      latestResearch: vi.fn().mockResolvedValue(revision) });
    const head = () => h.service.getDocument(projectId, h.owner);
    const save = async (next: ScriptDocumentV2) => h.service.putDocument(projectId, h.owner, {
      expectedRevision: (await head()).revision, clientMutationId: randomUUID(), document: next });
    const first = await head();
    await pages.apply(projectId, h.owner, { occurrenceId, expectedRevision: first.revision, expectedDigest: first.digest,
      clientMutationId: randomUUID(), command: { kind: "insert_research", target: { researchProjectId,
        sourceId: revision.sourceId, pageId: revision.pageId, revision: revision.revision, revisionHash: revision.revisionHash },
        framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } } });
    const placed = (await head()).document;
    const change = (from: ScriptDocumentV2, type: "onscreen_placeholder" | "need_to_find" | "still_image" | "web_capture") => {
      const edit = applyVisualSequenceEditV2(from, (from.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.version,
        { kind: "change_visual_type", blockId: rowId, slotId, to: { type } });
      expect(edit.ok, JSON.stringify(edit.diagnostics)).toBe(true);
      return edit.document;
    };
    for (const type of ["onscreen_placeholder", "need_to_find", "still_image"] as const) {
      const changed = change(placed, type);
      await save(changed);
      for (const kind of ["framing", "slot"] as const) {
        const forged = structuredClone(placed);
        const slot = (forged.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[0] as ContentSlot;
        if (kind === "slot") slot.id = randomUUID();
        else if (slot.payload.kind === "visual") slot.payload.pageFraming = { startPercent: 0, endPercent: 10, target: { kind: "auto" } };
        await expect(save(forged)).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
      }
      expect((await head()).document).toEqual(changed);
      await save(placed);
      expect((await head()).document).toEqual(placed);
    }
    // Undo can go back several changes at once, past the type that asks for a page again and past a deletion.
    const placeholder = change(placed, "onscreen_placeholder");
    await save(placeholder);
    await save(change(placeholder, "web_capture"));
    await save(placed);
    await save(placeholder);
    const deleted = structuredClone(placeholder);
    ((deleted.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[0] as ContentSlot).payload = { kind: "on_camera", presenterChoiceId: null };
    await save(deleted);
    await save(placed);
    expect((await head()).document).toEqual(placed);
  } finally { await h.db.close(); }
}, 30_000);

it("CAS switches one Page, preserves historical/sibling pins, rejects bypass, and replays after a lost response", async () => {
  const h = await harness();
  try {
    const projectId = randomUUID(), researchProjectId = randomUUID();
    const history = buildBaseHistory(), first = history.revisions.at(-1)!;
    const next = applyPageEdit(history, pageHead(history), { kind: "remove_group", groupId: ids.revenue }, "2026-12-15T01:00:00.000Z");
    if (!next.ok) throw new Error(next.reason);
    const second = next.history.revisions.at(-1)!;
    const key = (r: typeof first) => ({ researchProjectId, sourceId: r.sourceId, pageId: r.pageId, revision: r.revision, revisionHash: r.revisionHash });
    const make = (i: number): VisualOnlyBlockV2 => ({ type: "visual_only", id: randomUUID(), version: 1, orderKey: String(i),
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "capture", audioPolicy: "mute",
        framingPolicy: "contain", source: { kind: "url", url: "https://example.com/article" } },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    const a = make(1), b = make(2), doc = documentFor(projectId);
    doc.activeDraft.blocks = [a,b];
    await h.service.createProject(h.owner, { projectId, title: doc.title, document: doc, clientRequestId: randomUUID() });
    await h.auth.changeMembership(projectId, h.owner, h.editor.principalId, "editor");
    await h.auth.changeMembership(projectId, h.owner, h.viewer.principalId, "viewer");
    const lease = await h.auth.openWriteSession(projectId, h.editor);
    const reader = vi.fn().mockImplementation((_principal: unknown, k: ReturnType<typeof key>) => Promise.resolve(k.revision === first.revision ? first : second));
    const port = { readResearch: reader, latestResearch: vi.fn().mockResolvedValue(first), stageLocal: vi.fn() };
    const api = createProjectApiHandler({ authorization: h.auth, documents: h.service, pageAuthoring: new PageAuthoringService(h.service, port),
      identity: { authenticate: req => Promise.resolve({ issuer: "https://trusted.suite.test", subject: req.headers.get("x-actor") ?? "editor" }) } });
    const route = `https://test.invalid/v1/projects/${projectId}/document/page-authoring`;
    const post = (path: string, value: unknown, actor = "editor") => api(new Request(route + path, { method: "POST",
      headers: { "content-type": "application/json", "x-actor": actor }, body: JSON.stringify(value) }));
    const head = () => h.service.getDocument(projectId, h.owner);
    const basis = async (occurrenceId: string) => { const current = await head(); return { occurrenceId,
      expectedRevision: current.revision, expectedDigest: current.digest, writeSessionId: lease, clientMutationId: randomUUID() }; };
    for (const block of [a,b]) {
      const request = { ...await basis(block.payload.payloadId), command: { kind: "insert_research", target: key(first),
        framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } } };
      expect((await post("/operations", request, "viewer")).status).toBe(403);
      expect((await post("/operations", { ...request, authorized: true })).status).toBe(400);
      expect((await post("/operations", request)).status).toBe(200);
    }
    const before = await head(), pinned = before.document.activeDraft.blocks[0] as VisualOnlyBlockV2;
    const pin = pinned.payload.pagePin!;
    const expectedPin = { revision: pin.revision, revisionHash: pin.revisionHash, placementVersion: pin.placementVersion, cuedGroupIds: pin.cuedGroupIds };
    const operation = { ...await basis(a.payload.payloadId), command: { kind: "apply", expectedPin, target: key(second) } } as const;
    const forged = structuredClone(before.document);
    const forgedPayload = (forged.activeDraft.blocks[0] as VisualOnlyBlockV2).payload;
    forgedPayload.pagePin = { ...pin, placementVersion: pin.placementVersion + 1 };
    await expect(h.service.putDocument(projectId, h.owner, { document: forged, expectedRevision: before.revision, clientMutationId: randomUUID() }))
      .rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    await h.db.query("BEGIN");
    try {
      await expect(h.service.commitLiveDocument(h.db, projectId, h.owner.principalId, before.revision, forged))
        .rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    } finally { await h.db.query("ROLLBACK"); }
    expect((await post("/operations", { ...operation, command: { ...operation.command,
      target: { ...key(second), revisionHash: hash("f") } } })).status).not.toBe(200);
    expect((await post("/operations", { ...operation, expectedDigest: hash("a") })).status).toBe(409);
    // Current actor authorization is also checked at the locked storage seam.
    const { writeSessionId: _lease, ...withoutLease } = operation;
    void _lease;
    await expect(h.service.applyPageOperation(projectId, h.viewer, withoutLease,
      { current: first, target: second })).rejects.toMatchObject({ status: 403 });
    expect(await head()).toEqual(before);
    // A stale digest must also fail at the locked storage seam after preflight.
    await expect(h.service.applyPageOperation(projectId, h.editor, { ...operation,
      expectedDigest: hash("a") }, { current: first, target: second })).rejects.toMatchObject({ status: 409 });
    expect(await head()).toEqual(before);
    const comparison = await post("/compare", { occurrenceId: operation.occurrenceId, expectedRevision: before.revision,
      expectedDigest: before.digest, writeSessionId: lease, target: key(second) });
    expect(comparison.status).toBe(200);
    expect(await comparison.json()).toMatchObject({ current: { revisionHash: first.revisionHash }, target: { revisionHash: second.revisionHash } });
    await h.db.exec(`CREATE FUNCTION reject_page_head_update() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'synthetic head failure'; END; $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_page_head_update BEFORE UPDATE ON stt_document_heads
      FOR EACH ROW EXECUTE FUNCTION reject_page_head_update();`);
    expect((await post("/operations", operation)).status).toBe(503);
    expect(await head()).toEqual(before);
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1", [projectId],
    )).rows[0]?.n).toBe(before.revision + 1);
    await h.db.exec("DROP TRIGGER reject_page_head_update ON stt_document_heads; DROP FUNCTION reject_page_head_update();");
    const applied = await post("/operations", operation);
    expect(applied.status).toBe(200);
    const receipt = await applied.json() as { revision: number; digest: string; duplicateDelivery: boolean };
    const after = await head();
    expect((after.document.activeDraft.blocks[0] as VisualOnlyBlockV2).payload.pagePin).toMatchObject({ revisionHash: second.revisionHash, placementVersion: 2 });
    expect(after.document.activeDraft.blocks[1]).toEqual(before.document.activeDraft.blocks[1]);
    expect((await h.service.getDocumentRevision(projectId, h.owner, before.revision)).document).toEqual(before.document);
    const replay = await post("/operations", operation);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ ...receipt, duplicateDelivery: true });
    expect((await post("/operations", { ...operation, command: { ...operation.command, target: key(first) } })).status).toBe(409);
    const undo = { ...await basis(a.payload.payloadId), command: { kind: "undo", originalRevision: before.revision,
      originalMutationId: operation.clientMutationId, originalCommand: operation.command } };
    expect((await post("/operations", undo)).status).toBe(200);
    expect((await head()).document.activeDraft.blocks[0]).toMatchObject({ payload: { pagePin: { revisionHash: first.revisionHash, placementVersion: 3 } } });
    const latest = await head();
    const removed = structuredClone(latest.document);
    removed.activeDraft.blocks.shift();
    await h.service.putDocument(projectId, h.owner, { expectedRevision: latest.revision, clientMutationId: randomUUID(), document: removed });
    const absent = await head();
    for (const candidate of [before.document, after.document]) {
      await expect(h.service.putDocument(projectId, h.owner, {
        expectedRevision: absent.revision, clientMutationId: randomUUID(), document: candidate,
      })).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    }
    expect(await head()).toEqual(absent);
    await h.service.putDocument(projectId, h.owner, { expectedRevision: absent.revision, clientMutationId: randomUUID(), document: latest.document });
    expect((await head()).document).toEqual(latest.document);
    await h.auth.changeMembership(projectId, h.owner, h.editor.principalId, "viewer");
    expect((await post("/operations", operation)).status).toBe(403);
  } finally { await h.db.close(); }
}, pageCasTestTimeout);

it("checks saved cue words, group existence and cue-version CAS", async () => {
  const h = await harness();
  try {
    const projectId = randomUUID(), researchProjectId = randomUUID(), occurrenceId = randomUUID(), rowId = randomUUID();
    const history = buildBaseHistory(), first = history.revisions.at(-1)!;
    const next = applyPageEdit(history, pageHead(history), { kind: "remove_group", groupId: ids.revenue }, "2026-12-15T01:00:00.000Z");
    if (!next.ok) throw new Error(next.reason);
    const second = next.history.revisions.at(-1)!;
    // Two Research writers produce the same next number with different content (#1121).
    const other = applyPageEdit(history, pageHead(history), { kind: "rename_group", groupId: ids.revenue, name: "Other writer" }, "2026-12-15T01:00:00.000Z");
    if (!other.ok) throw new Error(other.reason);
    const competing = other.history.revisions.at(-1)!;
    expect(competing.revision).toBe(second.revision);
    const key = (r: typeof first) => ({ researchProjectId, sourceId: r.sourceId, pageId: r.pageId, revision: r.revision, revisionHash: r.revisionHash });
    const tokens = ["one", "two"].map((value, i) => ({ id: randomUUID(), value, startOffset: i * 4, endOffset: i * 4 + 3 }));
    const document = documentFor(projectId);
    document.activeDraft.blocks = [{ type: "narration", id: rowId, orderKey: "1", text: "one two", tokens,
      overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval", version: 1,
        payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", sourceUsage: null,
          framingPolicy: "contain", source: { kind: "url", url: "https://example.com/article" } } }] } }];
    await h.service.createProject(h.owner, { projectId, title: document.title, document, clientRequestId: randomUUID() });
    const readResearch = vi.fn().mockImplementation((_actor: unknown, k: ReturnType<typeof key>) =>
      Promise.resolve([first, second, competing].find(r => r.revisionHash === k.revisionHash)));
    const pages = new PageAuthoringService(h.service, { stageLocal: vi.fn(), latestResearch: vi.fn().mockResolvedValue(first),
      readResearch });
    const head = () => h.service.getDocument(projectId, h.owner);
    const execute = async (command: PageOperation["command"]) => {
      const saved = await head();
      return pages.apply(projectId, h.owner, { occurrenceId, expectedRevision: saved.revision, expectedDigest: saved.digest,
        clientMutationId: randomUUID(), command });
    };
    await execute({ kind: "insert_research", target: key(first), framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } });
    const expectation = async () => {
      const row = (await head()).document.activeDraft.blocks[0];
      if (row?.type !== "narration") throw new Error("missing narration");
      const slot = row.primaryVisualSequence?.slots[0];
      if (slot?.kind !== "content" || slot.payload.kind !== "visual" || !slot.payload.pagePin) throw new Error("missing Page");
      const { revision, revisionHash, placementVersion, cuedGroupIds } = slot.payload.pagePin;
      return { revision, revisionHash, placementVersion, cuedGroupIds };
    };
    const pin = await expectation();
    // An approval of the losing revision never lands on the winner with the same number.
    const beforeLoser = await head();
    readResearch.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await expect(execute({ kind: "apply", expectedPin: pin, target: key(competing) })).rejects.toMatchObject({ status: 409 });
    expect(await head()).toEqual(beforeLoser);
    const cue = { id: randomUUID(), anchor: { blockId: rowId, tokenId: tokens[0]!.id, affinity: "before" as const,
      quotedWord: "one", anchorVersion: 1 }, changes: [{ groupId: ids.revenue, direction: "on" as const }] as [{ groupId: string; direction: "on" }] };
    await execute({ kind: "cues", expectedPin: pin, cues: [cue] });
    const cued = await expectation();
    expect(cued).toMatchObject({ placementVersion: 2, cuedGroupIds: [ids.revenue] });
    await expect(execute({ kind: "apply", expectedPin: cued, target: key(second) })).rejects.toMatchObject({ status: 409 });
    await expect(execute({ kind: "cues", expectedPin: pin, cues: [] })).rejects.toMatchObject({ status: 409 });
    await expect(execute({ kind: "cues", expectedPin: cued, cues: [{ ...cue, anchor: { ...cue.anchor, quotedWord: "wrong" } }] })).rejects.toMatchObject({ status: 400 });
    const saved = await head();
    const oldApproval: PageOperation = { occurrenceId, expectedRevision: saved.revision, expectedDigest: saved.digest,
      clientMutationId: randomUUID(), command: { kind: "apply", expectedPin: cued, target: key(competing) } };
    const rowEdit = applyRowEditV2(saved.document, saved.document.rowEditRevision ?? 0, {
      kind: "edit_narration_text", rowId, startOffset: 0, endOffset: 3, insertedText: "new", editId: randomUUID(),
    });
    expect(rowEdit.ok, JSON.stringify(rowEdit.diagnostics)).toBe(true);
    const payloadOf = (doc: ScriptDocumentV2) => ((doc.activeDraft.blocks[0] as NarrationBlockV2)
      .primaryVisualSequence!.slots[0] as ContentSlot).payload as NarratedVisualPayloadV2;
    const save = (doc: ScriptDocumentV2, revision: number) => h.service.putDocument(projectId, h.owner,
      { expectedRevision: revision, clientMutationId: randomUUID(), document: doc });
    const stale = structuredClone(rowEdit.document);
    Object.assign(payloadOf(stale), payloadOf(saved.document));
    await expect(save(stale, saved.revision)).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const forged = structuredClone(rowEdit.document);
    payloadOf(forged).pagePin!.placementVersion++;
    await expect(save(forged, saved.revision)).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    const noText = structuredClone(saved.document);
    Object.assign(payloadOf(noText), payloadOf(rowEdit.document));
    await expect(save(noText, saved.revision)).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    expect(await head()).toEqual(saved);
    await save(rowEdit.document, saved.revision);
    const pruned = await head();
    expect(await expectation()).toMatchObject({ placementVersion: 3, cuedGroupIds: [] });
    expect(payloadOf(pruned.document).pageCues).toEqual([]);
    const forgedUndo = structuredClone(saved.document);
    payloadOf(forgedUndo).pageCues![0]!.id = randomUUID();
    await expect(save(forgedUndo, pruned.revision)).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    expect(await head()).toEqual(pruned);
    await save(saved.document, pruned.revision);
    expect(payloadOf((await head()).document)).toEqual(payloadOf(saved.document));
    // Text Undo restores the same pin version, but not an approval made before the edit.
    expect(await expectation()).toEqual(cued);
    await expect(pages.apply(projectId, h.owner, oldApproval)).rejects.toMatchObject({ status: 409 });
    expect(await expectation()).toEqual(cued);
    await save(rowEdit.document, (await head()).revision);
    expect(await expectation()).toMatchObject({ placementVersion: 3, cuedGroupIds: [] });
    await expect(execute({ kind: "cues", expectedPin: cued, cues: [] })).rejects.toMatchObject({ status: 409 });
    // An explicit Page command breaks the cue-prune history chain. A client
    // cannot make that unrelated command appear to have been a text edit.
    await save(saved.document, (await head()).revision);
    await execute({ kind: "cues", expectedPin: await expectation(), cues: [] });
    const cleared = await head();
    const afterClear = applyRowEditV2(cleared.document, cleared.document.rowEditRevision ?? 0, {
      kind: "edit_narration_text", rowId, startOffset: 0, endOffset: 3, insertedText: "new", editId: randomUUID(),
    });
    expect(afterClear.ok).toBe(true);
    await save(afterClear.document, cleared.revision);
    const explicitClear = await head();
    await expect(save(saved.document, explicitClear.revision)).rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    expect(await head()).toEqual(explicitClear);
    await execute({ kind: "apply", expectedPin: await expectation(), target: key(second) });
    expect(await expectation()).toMatchObject({ revision: second.revision, placementVersion: 4, cuedGroupIds: [] });
  } finally { await h.db.close(); }
}, pageCasTestTimeout);


function captureBarrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function withHeldCapture(
  kind: "acquire" | "preview",
  run: (fixture: {
    h: Awaited<ReturnType<typeof harness>>;
    projectId: string;
    head: Awaited<ReturnType<Awaited<ReturnType<typeof harness>>["service"]["getDocument"]>>;
    basis: { occurrenceId: string; expectedRevision: number; expectedDigest: string; writeSessionId: string };
    command: PageCaptureCommand;
    pages: PageAuthoringService;
    capture: ReturnType<typeof vi.fn>;
    result: unknown;
    start: () => Promise<void>;
    finish: () => Promise<unknown>;
    save: (document: ScriptDocumentV2) => Promise<void>;
  }) => Promise<void>,
) {
  const h = await harness();
  const entered = captureBarrier(), resume = captureBarrier();
  let pending: Promise<unknown> | undefined;
  try {
    const projectId = randomUUID(), occurrenceId = randomUUID(), jobId = randomUUID(), captureId = randomUUID();
    const document = documentFor(projectId);
    const visual: VisualOnlyBlockV2 = {
      type: "visual_only", id: randomUUID(), version: 1, orderKey: "a",
      payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute",
        framingPolicy: "contain", source: { kind: "url", url: "https://example.org/article" } },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    };
    document.activeDraft.blocks = [visual, { ...longDocumentFor(projectId).activeDraft.blocks[0]!, orderKey: "b" }];
    await h.service.createProject(h.owner, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    await h.auth.changeMembership(projectId, h.owner, h.editor.principalId, "editor");
    const writeSessionId = await h.auth.openWriteSession(projectId, h.editor);
    const head = await h.service.getDocument(projectId, h.owner);
    const basis = { occurrenceId, expectedRevision: head.revision, expectedDigest: head.digest, writeSessionId };
    const command: PageCaptureCommand = kind === "acquire"
      ? { kind, commandId: randomUUID(), url: "https://example.org/article", regionIntent: { kind: "full_viewport" } }
      : { kind, jobId };
    // The port is held after admission; durable worker/preview semantics are tested at the host seam.
    const result = kind === "acquire"
      ? { jobId, captureId, state: "queued", revisionId: null, captureRowVersion: 1 }
      : { jobId, captureId, revisionId: randomUUID(), rasterDigest: hash("c"), profileDigest: hash("d"),
        rasterBytes: Buffer.from("synthetic exact preview"), previousSelectionId: null };
    const capture = vi.fn(async () => {
      entered.release();
      await resume.promise;
      return result;
    });
    const pages = new PageAuthoringService(h.service, { capture, stageLocal: vi.fn(), readResearch: vi.fn(), latestResearch: vi.fn() });
    await run({ h, projectId, head, basis, command, pages, capture, result,
      start: async () => {
        pending = pages.capture(projectId, h.editor, { ...basis, command });
        await Promise.race([entered.promise, pending.then(() => { throw new Error("capture returned before the barrier"); })]);
      },
      finish: () => {
        resume.release();
        if (!pending) throw new Error("capture was not started");
        return pending;
      },
      save: async edited => {
        expect(validateScriptDocumentV2(edited)).toEqual({ valid: true, diagnostics: [] });
        await h.service.putDocument(projectId, h.owner, { expectedRevision: head.revision,
          clientMutationId: randomUUID(), document: edited });
      },
    });
  } finally {
    resume.release();
    await pending?.catch(() => undefined);
    await h.db.close();
  }
}

it.each(["acquire", "preview"] as const)("returns the held Page %s response after an unrelated narration save", async kind => {
  await withHeldCapture(kind, async ({ h, projectId, head, basis, command, capture, result, start, finish, save }) => {
    await start();
    const row = head.document.activeDraft.blocks[1] as NarrationBlockV2;
    const edit = applyRowEditV2(head.document, head.document.rowEditRevision ?? 0, {
      kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 5, insertedText: "Chapter", editId: randomUUID(),
    });
    expect(edit.ok, JSON.stringify(edit.diagnostics)).toBe(true);
    expect(edit.document.activeDraft.blocks[0]).toEqual(head.document.activeDraft.blocks[0]);
    expect((edit.document.activeDraft.blocks[1] as NarrationBlockV2).text).not.toBe(row.text);
    // Acquisition also exercises a save which does not advance the collaboration stamp.
    edit.document.liveContentHash = kind === "preview" ? hash("f") : head.document.liveContentHash;
    await save(edit.document);
    const saved = await h.service.getDocument(projectId, h.owner);
    expect(saved.revision).toBe(head.revision + 1);
    expect(saved.digest).not.toBe(head.digest);
    expect(saved.document.liveContentHash).toBe(edit.document.liveContentHash);
    await expect(finish()).resolves.toBe(result);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(h.editor, {
      projectId, kind: "draft_occurrence", resourceId: head.document.id,
      resourceVersionDigest: head.document.liveContentHash, occurrenceId: basis.occurrenceId,
    }, command);
    expect(await h.service.getDocument(projectId, h.owner)).toEqual(saved);
  });
}, 30_000);

it.each(["changed source", "changed owner timing", "deleted", "moved"] as const)("refuses a held Page response when the target is %s", async change => {
  await withHeldCapture("acquire", async ({ h, projectId, head, capture, start, finish, save }) => {
    await start();
    const edited = structuredClone(head.document);
    const visual = edited.activeDraft.blocks[0] as VisualOnlyBlockV2;
    // Do not depend on caller-supplied version bumps to detect changed target content/metadata.
    if (change === "changed source") visual.payload.source = { kind: "url", url: "https://example.org/different" };
    else if (change === "changed owner timing") visual.visualOnlyTiming = { kind: "visual_only", durationOverrideMs: 5000 };
    else if (change === "deleted") edited.activeDraft.blocks.shift();
    else visual.id = randomUUID();
    edited.liveContentHash = hash("f");
    await save(edited);
    const saved = await h.service.getDocument(projectId, h.owner);
    await expect(finish()).rejects.toMatchObject({ status: 409 });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(await h.service.getDocument(projectId, h.owner)).toEqual(saved);
  });
}, 30_000);

it.each(["membership", "write session"] as const)("refuses a held Page preview after revoking %s", async revoke => {
  await withHeldCapture("preview", async ({ h, projectId, head, basis, capture, start, finish }) => {
    await start();
    if (revoke === "membership") await h.auth.changeMembership(projectId, h.owner, h.editor.principalId, "viewer");
    else await h.auth.closeWriteSession(basis.writeSessionId);
    await expect(finish()).rejects.toMatchObject({ status: 403 });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(await h.service.getDocument(projectId, h.owner)).toEqual(head);
  });
}, 30_000);

it.each(["revision", "digest"] as const)("refuses a stale initial Page %s without invoking the capture port", async field => {
  await withHeldCapture("acquire", async ({ h, projectId, head, basis, pages, command, capture, result }) => {
    // If a mutant admits the stale request, return immediately so the negative
    // assertion fails rather than waiting indefinitely on the unused barrier.
    capture.mockResolvedValue(result);
    const stale = field === "revision" ? { expectedRevision: head.revision + 1 } : { expectedDigest: hash("f") };
    await expect(pages.capture(projectId, h.editor, { ...basis, ...stale, command })).rejects.toMatchObject({ status: 409 });
    expect(capture).not.toHaveBeenCalled();
    expect(await h.service.getDocument(projectId, h.owner)).toEqual(head);
  });
}, 30_000);

it.each(["view project", "document id", "document project"] as const)("refuses a held Page response with different %s identity", async field => {
  await withHeldCapture("preview", async ({ h, projectId, head, start, finish }) => {
    await start();
    // The real saved-document service validates these identities. Inject a
    // mismatched authorized-read result only at the defensive service seam.
    const after = structuredClone(head);
    if (field === "view project") after.projectId = randomUUID();
    else if (field === "document id") after.document.id = randomUUID();
    else after.document.projectId = randomUUID();
    const read = vi.spyOn(h.service, "getEditableResearchChoiceDocument").mockResolvedValueOnce(after);
    try {
      await expect(finish()).rejects.toMatchObject({ status: 409 });
      expect(read).toHaveBeenCalledTimes(1);
      expect(await h.service.getDocument(projectId, h.owner)).toEqual(head);
    } finally { read.mockRestore(); }
  });
}, 30_000);
