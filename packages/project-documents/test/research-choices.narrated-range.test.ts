import { randomUUID } from "node:crypto";

import { snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import type { PrincipalRef } from "@vera/contracts";
import type { SuiteIdentityPort } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProjectApiHandler } from "../src/api.js";
import {
  ResearchChoiceReadService,
  ResearchReadDeniedError,
  type ResearchAuthorizedReadPort,
} from "../src/research-choices.js";
import { documentFor, harness } from "./helpers.js";
import {
  researchCandidate,
  researchId,
  researchMirroredNote,
  researchOccurrence,
} from "../../contracts/test/issue-367-fixture.js";

/* eslint-disable @typescript-eslint/require-await -- trusted test-only authorization adapters */
vi.setConfig({ testTimeout: 90_000 });

const cleaners: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleaners.splice(0)) await close();
});

const base = "https://local.stt.test/v1/projects";

const identity: SuiteIdentityPort = {
  authenticate: async (request) => {
    const subject = request.headers.get("X-Test-Suite-Identity");
    if (!subject) throw new Error("No suite identity");
    return { issuer: "https://trusted.suite.test", subject };
  },
};

const request = (path: string, subject = "owner", method = "GET") =>
  new Request(base + path, {
    method,
    headers: { "X-Test-Suite-Identity": subject },
  });

const compareRequest = (projectId: string, occurrenceId: string, subject = "owner") =>
  request("/" + projectId + "/research-choices/compare?occurrenceId=" + occurrenceId, subject);

const choiceInput = (
  occurrenceId: string,
  choice: "keep" | "update",
  expectedRevision = 0,
  clientMutationId?: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  choice,
  occurrenceId,
  researchProjectId: researchId(710002),
  clipId: researchId(710001),
  expectedRevision,
  expectedClipVersion: 3,
  expectedLatestVersion: 4,
  ...overrides,
  ...(clientMutationId ? { clientMutationId } : {}),
});

const choiceRequest = (
  projectId: string,
  data: Record<string, unknown>,
  subject = "owner",
) => new Request(base + "/" + projectId + "/research-choices/choice", {
  method: "POST",
  headers: {
    "X-Test-Suite-Identity": subject,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(data),
});

async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected JSON object");
  }
  return value as Record<string, unknown>;
}

function revisedCandidate() {
  const original = researchCandidate();
  return {
    ...original,
    version: 4,
    selection: {
      ...original.selection,
      exportStartMs: 750,
      transcriptStartMs: 1_250,
      transcriptEndMs: 3_750,
      exportEndMs: 4_250,
      text: "Revised Research transcript",
    },
    englishText: "Revised English text",
  };
}

async function setup() {
  const h = await harness();
  cleaners.push(async () => { await h.db.close(); });

  const projectId = randomUUID();
  const document = documentFor(projectId);
  const narrated = researchMirroredNote(730100, true);
  const other = researchOccurrence(730200, true);
  // A separate, independently trimmed use of the same Research identity.
  other.visualOnlyTiming.selectedSourceRange = { startFrame: 36, durationFrames: 48 };
  document.activeDraft.blocks = [narrated, other];

  await h.service.createProject(h.owner, {
    projectId,
    document,
    title: "Narrated range choice",
    clientRequestId: randomUUID(),
  });

  const allowed = new Set([h.owner.principalId]);
  const calls: Array<{
    principal: PrincipalRef;
    researchProjectId: string;
    clipId: string;
  }> = [];
  let candidate: unknown = revisedCandidate();

  const port: ResearchAuthorizedReadPort = {
    readCurrentClip: async (principal, researchProjectId, clipId) => {
      calls.push({ principal, researchProjectId, clipId });
      if (principal.principalKind !== "user" || !allowed.has(principal.principalId)) throw new ResearchReadDeniedError();
      if (researchProjectId !== researchId(710002) || clipId !== researchId(710001)) {
        throw new Error("Unexpected Research identity");
      }
      return candidate;
    },
  };

  const researchChoices = new ResearchChoiceReadService(h.service, port);
  const api = createProjectApiHandler({
    identity,
    authorization: h.auth,
    documents: h.service,
    researchChoices,
  });

  return {
    ...h,
    projectId,
    narrated,
    other,
    allowed,
    calls,
    api,
    setCandidate: (value: unknown) => { candidate = value; },
  };
}

describe("Research choices on one trimmed narration attachment", () => {
  it("compares exact pinned and latest ranges without changing the saved Script", async () => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;
    const clip = h.narrated.attachedFootage!.clip;
    const pinned = clip.researchClip!;
    expect(pinned.clipVersion).toBe(3);
    expect(clip.visualOnlyTiming.selectedSourceRange).toEqual({ startFrame: 24, durationFrames: 36 });
    expect(clip.frameBinding).toEqual({
      clipId: researchId(710001), clipVersion: 3, mediaReferenceId: researchId(710008),
      loggedStartFrame: 12, loggedEndFrame: 108,
    });
    expect(before.revision).toBe(0);
    expect(before.document.activeDraft.blocks).toEqual([h.narrated, h.other]);
    const latest = snapshotResearchCandidateV2(revisedCandidate());

    const response = await h.api(compareRequest(h.projectId, occurrenceId));
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      projectId: h.projectId,
      revision: before.revision,
      digest: before.digest,
      occurrenceId,
      location: { kind: "active_attachment", rowId: h.narrated.id },
      assessment: {
        kind: "update_available",
        pinned,
        latest,
        changedFields: ["loggedSelection", "englishText"],
      },
    });

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toEqual({
      principal: h.owner,
      researchProjectId: researchId(710002),
      clipId: researchId(710001),
    });
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(before);
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(1);
  });

  it("keeps the attached clip pin, trim, binding, mirror and other use byte-stable", async () => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;

    const comparison = await h.api(compareRequest(h.projectId, occurrenceId));
    expect(comparison.status).toBe(200);

    const response = await h.api(choiceRequest(h.projectId,
      choiceInput(occurrenceId, "keep")));
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      projectId: h.projectId,
      choice: "keep",
      revision: before.revision,
      digest: before.digest,
      unchanged: true,
    });

    expect(h.calls).toEqual(Array.from({ length: 2 }, () => ({
      principal: h.owner, researchProjectId: researchId(710002), clipId: researchId(710001),
    })));
    const after = await h.service.getDocument(h.projectId, h.owner);
    expect(after).toEqual(before);
    expect(after.digest).toBe(before.digest);
    expect(after.document.activeDraft.blocks[0]).toEqual(before.document.activeDraft.blocks[0]);
    expect(after.document.activeDraft.blocks[1]).toEqual(before.document.activeDraft.blocks[1]);
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(1);
  });

  it("updates only the selected attached use and preserves its authored row placement", async () => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;
    const latest = snapshotResearchCandidateV2(revisedCandidate());
    const mutationId = randomUUID();

    const comparison = await h.api(compareRequest(h.projectId, occurrenceId));
    expect(comparison.status).toBe(200);

    // Keep is not sticky: the same reviewed occurrence can subsequently be updated.
    const keep = await h.api(choiceRequest(h.projectId, choiceInput(occurrenceId, "keep")));
    expect(keep.status).toBe(200);
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(before);

    const response = await h.api(choiceRequest(h.projectId,
      choiceInput(occurrenceId, "update", 0, mutationId)));
    expect(response.status).toBe(200);
    const after = await h.service.getDocument(h.projectId, h.owner);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.digest).not.toBe(before.digest);
    expect(await json(response)).toEqual({
      projectId: h.projectId,
      revision: after.revision,
      digest: after.digest,
      clientMutationId: mutationId,
      duplicateDelivery: false,
    });
    expect(h.calls).toEqual(Array.from({ length: 3 }, () => ({
      principal: h.owner, researchProjectId: researchId(710002), clipId: researchId(710001),
    })));

    // Change only the authoritative attachment and its required active projection.
    const expected = structuredClone(before.document);
    const row = expected.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.attachedFootage || !row.primaryVisualSequence) {
      throw new Error("Expected an active narration row with an attached clip and mirror");
    }

    const clip = row.attachedFootage.clip;
    clip.researchClip = structuredClone(latest);
    delete clip.frameBinding;
    clip.payload.pictureKind = "unresolved_visual";
    clip.payload.source = {
      kind: "unresolved_visual",
      description: "Research clip lacks verified Timeline media/frame binding",
    };
    delete clip.visualOnlyTiming.selectedSourceRange;
    clip.version += 1;

    const sequence = row.primaryVisualSequence;
    const slot = sequence.slots[0];
    if (!slot || slot.kind !== "content" || slot.payload.kind !== "visual") {
      throw new Error("Expected the one projected visual slot");
    }
    slot.payload.researchClip = structuredClone(latest);
    delete slot.payload.frameBinding;
    delete slot.payload.selectedSourceRange;
    slot.payload.pictureKind = "unresolved_visual";
    slot.payload.source = structuredClone(clip.payload.source);
    slot.payload.sourceUsage = null;
    slot.version += 1;
    sequence.version += 1;
    row.version += 1;

    expect(after.document).toEqual(expected);
    expect(after.document.activeDraft.blocks.map((block) => block.id))
      .toEqual(before.document.activeDraft.blocks.map((block) => block.id));
    expect(after.document.activeDraft.blocks[1])
      .toEqual(before.document.activeDraft.blocks[1]);

    const updatedRow = after.document.activeDraft.blocks[0];
    if (updatedRow?.type !== "narration" || !updatedRow.attachedFootage) {
      throw new Error("Updated narration attachment is missing");
    }
    expect(updatedRow.orderKey).toBe(h.narrated.orderKey);
    expect(updatedRow.tokens).toEqual(h.narrated.tokens);
    expect(updatedRow.attachedFootage.clip.researchClip).toEqual(latest);
    expect(updatedRow.attachedFootage.clip.frameBinding).toBeUndefined();
    expect(updatedRow.attachedFootage.clip.visualOnlyTiming.selectedSourceRange).toBeUndefined();

    const oldRevision = await h.service.getDocumentRevision(h.projectId, h.owner, 0);
    expect(oldRevision).toMatchObject({ document: before.document, digest: before.digest });
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(2);
  });

  it.each(["keep", "update"] as const)("refuses stale latest after Compare (%s)", async (choice) => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;
    expect((await h.api(compareRequest(h.projectId, occurrenceId))).status).toBe(200);
    h.setCandidate({ ...revisedCandidate(), version: 5 });
    const response = await h.api(choiceRequest(h.projectId,
      choiceInput(occurrenceId, choice, 0, choice === "update" ? randomUUID() : undefined)));
    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({ error: "version_conflict" });
    expect(h.calls).toHaveLength(2);
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(before);
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(1);
  });

  it.each(["keep", "update"] as const)("refuses stale clip pin (%s)", async (choice) => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;
    expect((await h.api(compareRequest(h.projectId, occurrenceId))).status).toBe(200);
    const response = await h.api(choiceRequest(h.projectId, choiceInput(occurrenceId, choice,
      0, choice === "update" ? randomUUID() : undefined, { expectedClipVersion: 2 })));
    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({ error: "version_conflict" });
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(before);
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(1);
  });

  it.each(["keep", "update"] as const)("refuses stale Script revision after a concurrent edit (%s)", async (choice) => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;
    expect((await h.api(compareRequest(h.projectId, occurrenceId))).status).toBe(200);
    const concurrent = structuredClone(before.document);
    concurrent.title = "Concurrent title edit";
    await h.service.putDocument(h.projectId, h.owner, {
      expectedRevision: before.revision,
      clientMutationId: randomUUID(),
      document: concurrent,
    });
    const beforeChoice = await h.service.getDocument(h.projectId, h.owner);
    expect(beforeChoice.revision).toBe(1);
    expect(beforeChoice.document).toEqual(concurrent);
    const response = await h.api(choiceRequest(h.projectId, choiceInput(occurrenceId, choice,
      before.revision, choice === "update" ? randomUUID() : undefined)));
    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({ error: "version_conflict" });
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(beforeChoice);
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(2);
  });

  it("denies a non-member before probing Research and discloses no Research details", async () => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;
    const deniedRequests = [
      request("/" + h.projectId + "/research-choices", "editor"),
      compareRequest(h.projectId, occurrenceId, "editor"),
      choiceRequest(h.projectId, choiceInput(occurrenceId, "keep"), "editor"),
      choiceRequest(h.projectId, choiceInput(occurrenceId, "update", 0, randomUUID()), "editor"),
    ];
    for (const deniedRequest of deniedRequests) {
      const response = await h.api(deniedRequest);
      expect(response.status).toBe(403);
      expect(await json(response)).toEqual({ error: "action_not_allowed" });
    }
    expect(h.calls).toHaveLength(0);
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(before);
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(1);
  });

  it("denies list, Compare, Keep and Update after Research access is revoked", async () => {
    const h = await setup();
    const before = await h.service.getDocument(h.projectId, h.owner);
    const occurrenceId = h.narrated.attachedFootage!.clip.id;
    const comparison = await h.api(compareRequest(h.projectId, occurrenceId));
    expect(comparison.status).toBe(200);
    expect(h.calls).toHaveLength(1);
    h.allowed.delete(h.owner.principalId);
    const deniedRequests = [
      request("/" + h.projectId + "/research-choices"),
      compareRequest(h.projectId, occurrenceId),
      choiceRequest(h.projectId, choiceInput(occurrenceId, "keep")),
      choiceRequest(h.projectId, choiceInput(occurrenceId, "update", 0, randomUUID())),
    ];
    for (const deniedRequest of deniedRequests) {
      const response = await h.api(deniedRequest);
      expect(response.status).toBe(403);
      expect(await json(response)).toEqual({ error: "action_not_allowed" });
    }
    expect(h.calls).toEqual(Array.from({ length: 5 }, () => ({
      principal: h.owner, researchProjectId: researchId(710002), clipId: researchId(710001),
    })));
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(before);
    expect((await h.service.listDocumentRevisions(h.projectId, h.owner)).revisions)
      .toHaveLength(1);
  });
});
