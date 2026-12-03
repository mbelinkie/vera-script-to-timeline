import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SqlClient } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyRowEditV2, projectPrimarySequenceV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { createResearchClient, ResearchReadError } from "@vera/contracts/research-clip-client";
import { ProjectAuthError } from "@vera/project-authorization";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { checkedDocument } from "@vera/project-documents";
import { boundPrimaryFixture, researchCandidate, researchId, researchNote, researchStashFixture, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

import { parseQaConfig, type QaConfig } from "../src/qa-config.js";
import { type QaPgPool } from "../src/pg-pool.js";
import { startQaServer, QaStartupRefusal, type QaRunningServer } from "../src/serve.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { trimIntervalFromCutClock } from "../src/research-footage-overlap.js";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import { readRetainedResearchQuotePicture, retainResearchQuotePicture } from "../src/research-quote-picture-cache.js";
import { unusedLoopbackPort } from "./loopback-port.js";

const dirs: string[] = [];
const running: QaRunningServer[] = [];
const sha = "a".repeat(40);
const privateToken = randomBytes(32).toString("hex");
const subject = "synthetic-owner";
const privateUrl = "postgresql://qa_test_actor:hidden-password@127.0.0.1:5432/vera_stt_qa_fake";

const sourceFixture = JSON.parse(readFileSync(new URL(
  "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
), "utf8")) as { document: ScriptDocumentV2 };

/** Three independent Draft rows: a visual source, narrated receiver and blank receiver. */
function pictureMoveFixture() {
  const document = structuredClone(sourceFixture.document);
  const source = document.activeDraft.blocks[0];
  if (source?.type !== "narration" || !source.primaryVisualSequence) throw new Error("missing source row");
  const narrated = structuredClone(source);
  narrated.id = randomUUID();
  narrated.orderKey = "b0";
  narrated.tokens = [{ ...source.tokens[0]!, id: randomUUID() }];
  narrated.primaryVisualSequence!.id = randomUUID();
  narrated.primaryVisualSequence!.slots = [{
    id: randomUUID(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
    payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
  }];
  const blank = structuredClone(narrated);
  blank.id = randomUUID();
  blank.orderKey = "c0";
  blank.text = "";
  blank.tokens = [];
  blank.primaryVisualSequence!.id = randomUUID();
  blank.primaryVisualSequence!.slots[0]!.id = randomUUID();
  document.activeDraft.blocks.push(narrated, blank);
  expect(validateScriptDocumentV2(document).valid).toBe(true);
  return { document, source, narrated, blank };
}

async function authoringRequests(projects: (request: Request) => Promise<Response> = vi.fn(() =>
  Promise.resolve(Response.json({ error: "unexpected_project_route" }, { status: 500 })))) {
  const origin = "http://127.0.0.1:38429";
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects);
  const request = async (path: string, body: unknown, opts: { session?: string; origin?: string; site?: string } = {}) =>
    await host.handle(new Request(`${origin}/authoring/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": opts.site ?? "same-origin", Origin: opts.origin ?? origin,
        ...(opts.session ? { "X-VERA-Session": opts.session } : {}),
        ...(path === "session" ? { "X-VERA-Launch": host.launchCode } : {}),
      },
      body: JSON.stringify(body),
    })) as Response;
  const session = await request("session", {});
  expect(session.status).toBe(200);
  const { sessionProof } = await session.json() as { sessionProof: string };
  const authorized = (path: string, body: unknown, opts: { session?: string; origin?: string; site?: string } = {}) =>
    request(path, body, { session: sessionProof, ...opts });
  return { request, authorized, sessionProof, projects, host };
}

describe("browser Extras operation boundary (#78)", () => {
  const origin = "http://127.0.0.1:38429";
  const projectId = randomUUID();
  const path = `projects/${projectId}/document/extras-operations`;
  const body = { expectedRevision: 7, clientMutationId: randomUUID(),
    operation: { kind: "stash_rows", rowIds: [randomUUID()], bundleId: randomUUID() } };

  it("delegates the exact enrolled POST and preserves the durable service result", async () => {
    const receipt = { projectId, clientMutationId: body.clientMutationId, revision: 8,
      digest: `sha256:${"a".repeat(64)}`, duplicateDelivery: false };
    let upstream = Response.json(receipt);
    const projects = vi.fn(async (request: Request) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe(`${origin}/v1/${path}`);
      expect(request.headers.get("authorization")).toBe(`Bearer ${privateToken}`);
      expect(request.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(request.headers.get("x-vera-session")).toBeNull();
      expect(request.headers.get("x-vera-authoring")).toBeNull();
      expect(await request.json()).toEqual(body);
      return upstream.clone();
    });
    const { host, sessionProof } = await authoringRequests(projects);
    const post = () => host.handle(new Request(`${origin}/authoring/${path}`, {
      method: "POST", headers: { Origin: origin, "Sec-Fetch-Site": "same-origin",
        "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof,
        "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(body),
    })) as Promise<Response>;
    const accepted = await post();
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual(receipt);
    for (const status of [400, 403, 404, 409]) {
      upstream = Response.json({ error: "operation_refused" }, { status });
      const refused = await post();
      expect(refused.status).toBe(status);
      expect(await refused.json()).toEqual({ error: "operation_refused" });
    }
    expect(projects).toHaveBeenCalledTimes(5);
  });

  it("requires the existing enrollment and origin boundary and the exact JSON POST route", async () => {
    const { request, authorized, projects, host, sessionProof } = await authoringRequests();
    expect((await request(path, body)).status).toBe(401);
    expect((await authorized(path, body, { session: "a".repeat(64) })).status).toBe(401);
    expect((await authorized(path, body, { origin: "http://127.0.0.1:38430" })).status).toBe(403);
    expect((await authorized(path, body, { site: "cross-site" })).status).toBe(403);
    const raw = async (suffix: string, method = "POST", contentType = "application/json",
      site = "same-origin", proof = "1") => await host.handle(new Request(`${origin}/authoring/${suffix}`, {
      method, headers: { Origin: origin, "Sec-Fetch-Site": site, "X-VERA-Authoring": proof,
        "X-VERA-Session": sessionProof, "Content-Type": contentType },
      body: method === "POST" || method === "PUT" ? JSON.stringify(body) : null,
    })) as Response;
    for (const suffix of [`${path}/`, `${path}?extra=1`,
      "projects/not-uuid/document/extras-operations", `projects/${projectId}/extras-operations`]) {
      expect((await raw(suffix)).status).toBe(404);
    }
    for (const method of ["GET", "PUT", "DELETE", "OPTIONS"]) expect((await raw(path, method)).status).toBe(404);
    expect((await raw(path, "POST", "text/plain")).status).toBe(400);
    expect((await raw(path, "POST", "application/json", "", "1")).status).toBe(403);
    expect((await raw(path, "POST", "application/json", "same-origin", "")).status).toBe(403);
    expect(projects).not.toHaveBeenCalled();
  });
});

describe("browser Sorting trial HTTP boundary", () => {
  function fixture() {
    const { document, source, narrated, blank } = pictureMoveFixture();
    const checked = checkedDocument(document, document.projectId);
    const head = { projectId: document.projectId, revision: 7, digest: checked.digest, document: checked.document };
    const move = { kind: "move_rows", rowIds: [blank.id],
      destination: { sectionId: null, afterRowId: null, beforeRowId: source.id } };
    const original = document.activeDraft.blocks.map((row) => row.id);
    const reordered = [blank.id, source.id, narrated.id];
    const body = { expectedRevision: head.revision, expectedDigest: head.digest, moves: [move], action: "preview" };
    const projects = vi.fn((request: Request) => {
      expect(request.method).toBe("GET");
      expect(new URL(request.url).pathname).toBe(`/v1/projects/${head.projectId}/document`);
      expect(request.headers.get("authorization")).toBe(`Bearer ${privateToken}`);
      return Promise.resolve(Response.json(head));
    });
    return { head, body, move, projects, original, reordered, source, narrated, blank,
      path: `projects/${head.projectId}/sorting-trial` };
  }

  it("isolates a reorder preview; discarding commands leaves the saved Draft exactly intact; acceptance projects only order", async () => {
    const f = fixture();
    const before = structuredClone(f.head.document);
    const { authorized } = await authoringRequests(f.projects);
    const preview = await authorized(f.path, f.body);
    expect(preview.status).toBe(200);
    const trial = await preview.json() as CommandResult & { movedRowIds: string[] };
    expect(trial.ok, JSON.stringify(trial.diagnostics)).toBe(true);
    expect(trial.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.reordered);
    expect(trial.movedRowIds).toEqual(f.move.rowIds);
    expect(f.head.document).toEqual(before);
    const discarded = await (await authorized(f.path, { ...f.body, moves: [], action: "preview" })).json() as CommandResult;
    expect(discarded.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.original);
    expect(discarded.document).toEqual(before);
    const noChange: unknown = await (await authorized(f.path, { ...f.body, moves: [], action: "accept" })).json();
    expect(noChange).toMatchObject({ ok: true, changed: false, document: before });
    const accepted = await (await authorized(f.path, { ...f.body, action: "accept" })).json() as CommandResult & { changed: boolean };
    expect(accepted.ok, JSON.stringify(accepted.diagnostics)).toBe(true);
    expect(accepted.changed).toBe(true);
    expect(accepted.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.reordered);
    expect(accepted.document.rowEditRevision).toBe((before.rowEditRevision ?? 0) + 1);
    expect(f.head.document).toEqual(before);
    expect(f.projects).toHaveBeenCalledTimes(4);
  });

  it("rejects stale revision and digest, illegal gaps, arbitrary edits and unenrolled requests", async () => {
    const f = fixture();
    const before = structuredClone(f.head.document);
    const { authorized } = await authoringRequests(f.projects);
    const illegal = await authorized(f.path, { ...f.body, moves: [{ ...f.move,
      destination: { sectionId: null, afterRowId: null, beforeRowId: randomUUID() } }] });
    expect((await illegal.json() as CommandResult).ok).toBe(false);
    for (const body of [
      { ...f.body, moves: [{ kind: "delete_rows", rowIds: f.move.rowIds }] },
      { ...f.body, document: before },
      { ...f.body, moves: [{ ...f.move, rowIds: [...f.move.rowIds, ...f.move.rowIds] }] },
      { ...f.body, moves: [{ ...f.move, destination: { ...f.move.destination, extra: null } }] },
    ]) expect((await authorized(f.path, body)).status).toBe(400);
    expect((await authorized(f.path, f.body, { session: "f".repeat(64) })).status).toBe(401);
    expect((await authorized(f.path, f.body, { site: "cross-site" })).status).toBe(403);
    expect(f.projects).toHaveBeenCalledTimes(1);
    f.head.revision += 1;
    const stale = await authorized(f.path, { ...f.body, action: "accept" });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ diagnostics: [{ code: "SORTING_BASELINE_CHANGED" }] });
    f.head.revision -= 1;
    f.head.digest = `sha256:${"a".repeat(64)}`;
    expect((await authorized(f.path, { ...f.body, action: "accept" })).status).toBe(409);
    expect(f.head.document).toEqual(before);
  });

  it("honors the authorized saved-document read boundary", async () => {
    const f = fixture();
    const projects = vi.fn(() => Promise.resolve(Response.json({ error: "denied" }, { status: 403 })));
    const { authorized } = await authoringRequests(projects);
    expect((await authorized(f.path, f.body)).status).toBe(403);
    expect(projects).toHaveBeenCalledTimes(1);
  });

  it("replays mixed row and visual commands, exposes a fresh projection, and composes each acceptance outcome", async () => {
    const f = fixture();
    const source = f.head.document.activeDraft.blocks.find((row) => row.id === f.source.id);
    const visualRow = f.head.document.activeDraft.blocks.find((row) => row.id === f.narrated.id);
    if (source?.type !== "narration" || visualRow?.type !== "narration") throw new Error("fixture rows are missing");
    const onCamera = visualRow.primaryVisualSequence?.slots.find((slot) => slot.kind === "content" && slot.payload.kind === "on_camera");
    if (onCamera?.kind !== "content") throw new Error("fixture has no On Camera card");
    const baseline = structuredClone(f.head.document);
    const narration = (document: ScriptDocumentV2, rowId: string) => {
      const row = document.activeDraft.blocks.find((block) => block.id === rowId);
      if (!row || row.type !== "narration") throw new Error(`narration row ${rowId} is missing`);
      return row;
    };
    const framing = (document: ScriptDocumentV2) => {
      const slot = narration(document, visualRow.id).primaryVisualSequence?.slots.find((item) => item.id === onCamera.id);
      if (slot?.kind !== "content" || slot.payload.kind !== "on_camera") throw new Error("On Camera card is missing");
      return slot.payload.framing;
    };
    const operations = [
      { kind: "command", command: f.move },
      { kind: "batch", operations: [
        { kind: "command", command: { kind: "edit_narration_text", rowId: source.id,
          startOffset: source.text.length, endOffset: source.text.length, insertedText: " again", editId: randomUUID() } },
        { kind: "visual", command: { kind: "set_on_camera_framing", blockId: visualRow.id,
          slotId: onCamera.id, framing: "tight" }, expectedSequenceVersion: visualRow.primaryVisualSequence!.version },
      ] },
    ];
    const requestBody = (action: "preview" | "accept", outcome?: "all" | "edits_only" | "sorting_only") => ({
      expectedRevision: f.head.revision, expectedDigest: f.head.digest, operations, action,
      ...(outcome ? { outcome } : {}),
    });
    const { authorized } = await authoringRequests(f.projects);
    const preview = await (await authorized(f.path, requestBody("preview"))).json() as CommandResult & {
      movedRowIds: string[]; undoDepth: number; projection: { rows: Array<{ blockId: string }> };
    };
    expect(preview.ok, JSON.stringify(preview.diagnostics)).toBe(true);
    expect(preview.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.reordered);
    expect(narration(preview.document, source.id).text).toBe(`${source.text} again`);
    expect(framing(preview.document)).toBe("tight");
    expect(preview.projection.rows.map((row) => row.blockId)).toContain(visualRow.id);
    expect(preview.undoDepth).toBe(3);
    expect(f.head.document).toEqual(baseline);

    const accept = async (outcome: "all" | "edits_only" | "sorting_only") =>
      await (await authorized(f.path, requestBody("accept", outcome))).json() as CommandResult & { changed: boolean };
    const edits = await accept("edits_only");
    expect(edits.ok, JSON.stringify(edits.diagnostics)).toBe(true);
    expect(edits.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.original);
    expect(narration(edits.document, source.id).text).toBe(`${source.text} again`);
    expect(framing(edits.document)).toBe("tight");
    const sorting = await accept("sorting_only");
    expect(sorting.ok, JSON.stringify(sorting.diagnostics)).toBe(true);
    expect(sorting.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.reordered);
    expect(narration(sorting.document, source.id).text).toBe(source.text);
    expect(framing(sorting.document)).toBe(onCamera.payload.kind === "on_camera" ? onCamera.payload.framing : undefined);
    const all = await accept("all");
    expect(all.ok, JSON.stringify(all.diagnostics)).toBe(true);
    expect(all.changed).toBe(true);
    expect(all.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.reordered);
    expect(f.head.document).toEqual(baseline);
  });

  it("replays Undo without saving and rejects arbitrary replacement, malformed operations, stale visual versions, and invalid outcomes", async () => {
    const f = fixture();
    const { authorized } = await authoringRequests(f.projects);
    const body = { expectedRevision: f.head.revision, expectedDigest: f.head.digest,
      action: "preview", operations: [{ kind: "command", command: f.move }, { kind: "undo" }] };
    const undone = await authorized(f.path, body);
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ ok: true, document: f.head.document, movedRowIds: [] });
    expect(f.head.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.original);

    const arbitrary = await authorized(f.path, { ...body, document: f.head.document });
    expect(arbitrary.status).toBe(400);
    const malformed = await authorized(f.path, { ...body, operations: [{ kind: "command",
      command: { ...f.move, injected: true } }] });
    expect(malformed.status).toBe(200);
    expect(await malformed.json()).toMatchObject({ ok: false, diagnostics: [{ code: "SORTING_COMMAND_INVALID" }] });
    const staleVisual = await authorized(f.path, { ...body, operations: [{ kind: "visual",
      command: { kind: "set_on_camera_framing", blockId: f.narrated.id, slotId: randomUUID(), framing: "tight" },
      expectedSequenceVersion: 999 }] });
    expect(staleVisual.status).toBe(200);
    expect(await staleVisual.json()).toMatchObject({ ok: false, diagnostics: [{ code: "SEQUENCE_VERSION_STALE" }] });
    const invalidOutcome = await authorized(f.path, { ...body, action: "accept", outcome: "replace_document" });
    expect(invalidOutcome.status).toBe(400);
    expect(f.head.document.activeDraft.blocks.map((row: { id: string }) => row.id)).toEqual(f.original);
  });

  it("composes a Stash visual transfer independently from narration edits for selective acceptance", async () => {
    const f = fixture();
    const sourceInHead = f.head.document.activeDraft.blocks.find((row) => row.id === f.source.id);
    if (!sourceInHead || sourceInHead.type !== "narration") throw new Error("fixture narration row is missing");
    const movedSlotInHead = sourceInHead.primaryVisualSequence?.slots.find((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual");
    if (movedSlotInHead?.kind !== "content" || movedSlotInHead.payload.kind !== "visual") throw new Error("fixture has no transferable visual");
    movedSlotInHead.payload.selectedSourceRange = { startFrame: 0, durationFrames: 1 };
    movedSlotInHead.payload.sourceUsage = { ...movedSlotInHead.payload.sourceUsage, sourceInFrame: 0 };
    const trimmed = checkedDocument(f.head.document, f.head.projectId);
    f.head.document = trimmed.document;
    f.head.digest = trimmed.digest;
    const source = sourceInHead;
    const movedSlot = movedSlotInHead;
    const narration = (document: ScriptDocumentV2) => {
      const row = document.activeDraft.blocks.find((block) => block.id === source.id);
      if (!row || row.type !== "narration") throw new Error("fixture narration row is missing");
      return row;
    };
    const transfer = { kind: "stash_visual", rowId: source.id, slotId: movedSlot.id,
      bundleId: randomUUID(), stashRowId: randomUUID(), sectionId: null, parentRowId: null, afterRowId: null };
    const edit = { kind: "edit_narration_text", rowId: source.id, startOffset: source.text.length,
      endOffset: source.text.length, insertedText: " edited", editId: randomUUID() };
    const operations = [{ kind: "command", command: transfer }, { kind: "command", command: edit }];
    const requestBody = (outcome: "all" | "edits_only" | "sorting_only") => ({
      expectedRevision: f.head.revision, expectedDigest: f.head.digest, operations, action: "accept", outcome,
    });
    const { authorized } = await authoringRequests(f.projects);
    const accept = async (outcome: "all" | "edits_only" | "sorting_only") =>
      await (await authorized(f.path, requestBody(outcome))).json() as CommandResult & { changed: boolean };
    const all = await accept("all");
    expect(all.ok, JSON.stringify(all.diagnostics)).toBe(true);
    expect(all.document.stash?.flatMap((bundle) => bundle.rows).some((row) => row.id === transfer.stashRowId)).toBe(true);
    expect(narration(all.document).text).toBe(`${source.text} edited`);

    const edits = await accept("edits_only");
    expect(edits.ok, JSON.stringify(edits.diagnostics)).toBe(true);
    expect(edits.document.stash?.flatMap((bundle) => bundle.rows).some((row) => row.id === transfer.stashRowId) ?? false).toBe(false);
    expect(narration(edits.document).text).toBe(`${source.text} edited`);

    const sorting = await accept("sorting_only");
    expect(sorting.ok, JSON.stringify(sorting.diagnostics)).toBe(true);
    expect(sorting.document.stash?.flatMap((bundle) => bundle.rows).some((row) => row.id === transfer.stashRowId) ?? false).toBe(true);
    expect(narration(sorting.document).text).toBe(source.text);
  });

  it("keeps an independently inserted Stash visual with sorting-only and restores it with edits-only", async () => {
    const f = fixture();
    const source = f.head.document.activeDraft.blocks.find((row) => row.id === f.source.id);
    if (!source || source.type !== "narration") throw new Error("fixture narration row is missing");
    const clip = source.primaryVisualSequence?.slots.find((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual");
    if (clip?.kind !== "content" || clip.payload.kind !== "visual") throw new Error("fixture has no clip");
    clip.payload.selectedSourceRange = { startFrame: 0, durationFrames: 1 };
    clip.payload.sourceUsage = { ...clip.payload.sourceUsage, sourceInFrame: 0 };
    const trimmed = applyRowEditV2(f.head.document, f.head.document.rowEditRevision ?? 0, {
      kind: "stash_visual", rowId: source.id, slotId: clip.id, bundleId: randomUUID(),
      stashRowId: randomUUID(), sectionId: null, parentRowId: null, afterRowId: null,
    });
    expect(trimmed.ok, JSON.stringify(trimmed.diagnostics)).toBe(true);
    const saved = checkedDocument(trimmed.document, f.head.projectId);
    f.head.document = saved.document;
    f.head.digest = saved.digest;
    const stashRow = saved.document.stash?.flatMap((bundle) => bundle.rows).find((row) => row.type === "visual_only");
    if (!stashRow || stashRow.type !== "visual_only") throw new Error("saved Stash visual is missing");
    const insertion = { kind: "insert_stash_visual", stashRowId: stashRow.id,
      destinationRowId: f.narrated.id, destinationSlotId: randomUUID() };
    const narrationEdit = { kind: "edit_narration_text", rowId: source.id, startOffset: source.text.length,
      endOffset: source.text.length, insertedText: " edited", editId: randomUUID() };
    const operations = [{ kind: "command", command: insertion }, { kind: "command", command: narrationEdit }];
    const requestBody = (outcome: "all" | "edits_only" | "sorting_only") => ({
      expectedRevision: f.head.revision, expectedDigest: f.head.digest, operations, action: "accept", outcome,
    });
    const { authorized } = await authoringRequests(f.projects);
    const accept = async (outcome: "all" | "edits_only" | "sorting_only") =>
      await (await authorized(f.path, requestBody(outcome))).json() as CommandResult;
    const edits = await accept("edits_only");
    expect(edits.ok, JSON.stringify(edits.diagnostics)).toBe(true);
    expect(edits.document.stash?.flatMap((bundle) => bundle.rows).some((row) => row.id === stashRow.id)).toBe(true);
    const editsTarget = edits.document.activeDraft.blocks.find((row) => row.id === f.narrated.id);
    expect(editsTarget?.type === "narration" ? editsTarget.unattachedVisuals : undefined).toBeUndefined();
    const sorting = await accept("sorting_only");
    expect(sorting.ok, JSON.stringify(sorting.diagnostics)).toBe(true);
    expect(sorting.document.stash?.flatMap((bundle) => bundle.rows).some((row) => row.id === stashRow.id)).toBe(false);
    const target = sorting.document.activeDraft.blocks.find((row) => row.id === f.narrated.id);
    expect(target?.type === "narration" && target.unattachedVisuals?.some((item) => item.slotId === insertion.destinationSlotId)).toBe(true);
    const sortedSource = sorting.document.activeDraft.blocks.find((row) => row.id === source.id);
    expect(sortedSource?.type === "narration" ? sortedSource.text : undefined).toBe(source.text);
  });
});

describe("saved prompter export HTTP boundary", () => {
  const origin = "http://127.0.0.1:38429";
  const saved = checkedDocument(sourceFixture.document, sourceFixture.document.projectId);
  const projectId = saved.document.projectId;
  const path = `projects/${projectId}/prompter-export`;
  const view = { projectId, revision: 7, digest: saved.digest, document: saved.document };
  const settings = { includeSectionNavigation: false, includeBeatNumbers: false };
  const body = { expectedRevision: view.revision, expectedDigest: view.digest, settings };

  it("delegates exactly one authorized GET of the current saved head and returns a pinned, no-store pair", async () => {
    const projects = vi.fn((request: Request) => {
      expect(request.method).toBe("GET");
      expect(request.url).toBe(`${origin}/v1/projects/${projectId}/document`);
      expect(request.headers.get("authorization")).toBe(`Bearer ${privateToken}`);
      expect(request.headers.get("x-vera-session")).toBeNull();
      expect(request.body).toBeNull();
      return Promise.resolve(Response.json(view));
    });
    const { authorized } = await authoringRequests(projects);
    const first = await authorized(path, body);
    const second = await authorized(path, body);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("x-content-type-options")).toBe("nosniff");
    expect(second.status).toBe(200);
    const pair = await first.json() as { projectId: string; revision: number; digest: string;
      text: string; sidecarJson: string; textSha256: string; sidecarSha256: string;
      sourceDocument: { liveHeadSequence: number } };
    expect(pair).toMatchObject({ projectId, revision: 7, digest: view.digest });
    expect(pair.text).toContain("hello");
    expect(pair.sidecarJson).toContain("prompter");
    expect(pair.textSha256).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(pair.sidecarSha256).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(await second.json()).toEqual(pair);
    const defaultSettings = await authorized(path, {
      expectedRevision: view.revision, expectedDigest: view.digest,
    });
    expect(defaultSettings.status).toBe(200);
    expect(await defaultSettings.json()).toEqual(pair);
    expect(JSON.stringify(pair)).not.toContain(privateToken);
    expect(projects).toHaveBeenCalledTimes(3);
  });

  it("refuses missing enrollment, other origins/sites, wrong paths and forged input before any saved read", async () => {
    const { request, authorized, projects, sessionProof, host } = await authoringRequests();
    for (const response of [
      await request(path, body),
      await authorized(path, body, { session: "a".repeat(64) }),
      await authorized(path, body, { origin: "http://127.0.0.1:38430" }),
      await authorized(path, body, { site: "cross-site" }),
    ]) {
      expect([401, 403]).toContain(response.status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
    const bad = [
      null, [], {}, { ...body, expectedRevision: -1 }, { ...body, expectedRevision: 1.5 },
      { ...body, expectedRevision: "7" }, { ...body, expectedDigest: "sha256:bad" },
      { ...body, expectedDigest: view.digest.toUpperCase() },
      { ...body, document: view.document }, { ...body, projectId }, { ...body, extra: true },
      { ...body, settings: null }, { ...body, settings: {} },
      { ...body, settings: { ...settings, extra: 1 } },
      { ...body, settings: { ...settings, includeBeatNumbers: "false" } },
      { ...body, settings: { includeBeatNumbers: true } },
    ];
    for (const invalid of bad) {
      const response = await authorized(path, invalid);
      expect(response.status, JSON.stringify(invalid)).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: "invalid_prompter_export" });
    }
    const raw = async (url: string, method: string, payload = JSON.stringify(body), contentType = "application/json") =>
      await host.handle(new Request(url, {
        method, headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1",
          "X-VERA-Session": sessionProof, "Content-Type": contentType }, body: method === "POST" ? payload : null,
      })) as Response;
    for (const url of [
      `${origin}/authoring/${path}?debug=1`, `${origin}/authoring/${path}/`,
      `${origin}/authoring/projects/not-uuid/prompter-export`,
    ]) expect((await raw(url, "POST")).status).toBe(404);
    expect((await raw(`${origin}/authoring/${path}`, "GET")).status).toBe(404);
    expect((await raw(`${origin}/authoring/${path}`, "POST", "{not json")).status).toBe(400);
    expect((await raw(`${origin}/authoring/${path}`, "POST", JSON.stringify(body), "text/plain")).status).toBe(400);
    expect(projects).not.toHaveBeenCalled();
  });

  it("preserves permission denials and refuses stale, inaccessible or corrupted saved heads without output", async () => {
    let upstream: Response = Response.json(view);
    const projects = vi.fn(() => Promise.resolve(upstream.clone()));
    const { authorized } = await authoringRequests(projects);
    for (const invalid of [
      { ...body, expectedRevision: 6 }, { ...body, expectedDigest: `sha256:${"0".repeat(64)}` },
    ]) {
      const response = await authorized(path, invalid);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "saved_script_changed" });
    }
    for (const status of [401, 403, 404]) {
      upstream = Response.json({ error: "private information", document: view.document }, { status });
      const response = await authorized(path, body);
      expect(response.status).toBe(status);
      expect(await response.json()).not.toHaveProperty("document");
      expect(JSON.stringify(await authorized(path, body).then((r) => r.json()))).not.toContain("private information");
    }
    for (const invalid of [
      { ...view, digest: `sha256:${"0".repeat(64)}` },
      { ...view, document: { ...view.document, title: "tampered" } },
      { ...view, projectId: randomUUID() },
      { ...view, document: { ...view.document, activeDraft: null } },
    ]) {
      upstream = Response.json(invalid);
      const response = await authorized(path, body);
      expect(response.status).toBe(503);
      expect(await response.json()).not.toHaveProperty("text");
    }
    upstream = new Response("broken", { status: 200, headers: { "Content-Type": "application/json" } });
    expect((await authorized(path, body)).status).toBe(503);
    const unexportable = structuredClone(view.document);
    const row = unexportable.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing fixture narration");
    row.primaryVisualSequence.slots = [];
    const savedInvalid = checkedDocument(unexportable, projectId);
    upstream = Response.json({ ...view, digest: savedInvalid.digest, document: savedInvalid.document });
    const refused = await authorized(path, { ...body, expectedDigest: savedInvalid.digest });
    expect(refused.status).toBe(422);
    const validation = await refused.json() as { error: string; diagnostics: Array<{ code: string }>;
      text?: string; sidecarJson?: string };
    expect(validation.error).toBe("prompter_validation_failed");
    expect(validation.diagnostics.map(({ code }) => code)).toContain("PRIMARY_SEQUENCE_EMPTY");
    expect(validation).not.toHaveProperty("text");
    expect(validation).not.toHaveProperty("sidecarJson");
    expect(projects).toHaveBeenCalled();
  });
});

type CommandResult = { ok: boolean; document: ScriptDocumentV2; diagnostics: Array<{ code: string }>;
  evidence?: { kind: string; blockIds: string[]; payloadIds: string[] } };

async function commandResult(response: Response): Promise<CommandResult> {
  expect(response.status).toBe(200);
  return await response.json() as CommandResult;
}

describe("browser transition commands (#677)", () => {
  it("projects the named pair through the enrolled host and removes only that intent", async () => {
    const { document, source, narrated, blank } = pictureMoveFixture();
    const root = source.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("missing clip root");
    narrated.primaryVisualSequence!.slots[0] = {
      ...structuredClone(root), id: randomUUID(),
      payload: { ...root.payload, payloadId: randomUUID() },
    };
    const { authorized, projects } = await authoringRequests();
    const command = { kind: "add_row_transition", transitionId: randomUUID(), fromRowId: source.id,
      toRowId: narrated.id, expectedFromVersion: source.version, expectedToVersion: narrated.version };
    const envelope = { document, command, expectedRowEditRevision: document.rowEditRevision ?? 0 };
    const added = await commandResult(await authorized("command", envelope));
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.rowTransitions).toEqual([{ id: command.transitionId, fromRowId: source.id,
      toRowId: narrated.id, effect: "Cross Dissolve", settings: { durationFrames: 24, alignment: "center" }, state: "active" }]);
    expect(added.document.activeDraft).toEqual(document.activeDraft);
    expect(added.document.rowEditRevision).toBe(envelope.expectedRowEditRevision + 1);
    const removed = await commandResult(await authorized("command", {
      document: added.document, command: { ...command, kind: "remove_row_transition" },
      expectedRowEditRevision: added.document.rowEditRevision,
    }));
    expect(removed.ok, JSON.stringify(removed.diagnostics)).toBe(true);
    expect(removed.document.rowTransitions ?? []).toEqual([]);
    expect(removed.document.activeDraft).toEqual(document.activeDraft);
    const sectioned = structuredClone(document);
    sectioned.activeDraft.blocks.splice(1, 0, {
      type: "section", id: randomUUID(), title: "Second act", orderKey: "a5", version: 1,
    });
    const across = await commandResult(await authorized("command", { ...envelope, document: sectioned }));
    expect(across.ok, JSON.stringify(across.diagnostics)).toBe(true);
    expect(across.document.rowTransitions).toEqual(added.document.rowTransitions);

    const opening = { kind: "add_row_transition", transitionId: randomUUID(), toRowId: source.id,
      expectedToVersion: source.version };
    const withOpening = await commandResult(await authorized("command", {
      document: across.document, command: opening, expectedRowEditRevision: across.document.rowEditRevision,
    }));
    expect(withOpening.ok, JSON.stringify(withOpening.diagnostics)).toBe(true);
    expect(withOpening.document.rowTransitions).toEqual([...across.document.rowTransitions!, {
      id: opening.transitionId, toRowId: source.id, effect: "Cross Dissolve",
      settings: { durationFrames: 24, alignment: "right" }, state: "active",
    }]);
    const withoutOpening = await commandResult(await authorized("command", {
      document: withOpening.document, command: { ...opening, kind: "remove_row_transition" },
      expectedRowEditRevision: withOpening.document.rowEditRevision,
    }));
    expect(withoutOpening.ok, JSON.stringify(withoutOpening.diagnostics)).toBe(true);
    expect(withoutOpening.document.rowTransitions).toEqual(across.document.rowTransitions);
    for (const [input, edit, code] of [
      [document, { ...command, expectedToVersion: narrated.version + 1 }, "ROW_TRANSITION_STALE"],
      [document, { ...command, fromRowId: narrated.id, toRowId: blank.id,
        expectedFromVersion: narrated.version, expectedToVersion: blank.version }, "ROW_TRANSITION_INELIGIBLE"],
    ] as const) {
      const refused = await commandResult(await authorized("command", {
        document: input, command: edit, expectedRowEditRevision: input.rowEditRevision ?? 0,
      }));
      expect(refused).toMatchObject({ ok: false, document: input, diagnostics: [{ code }] });
    }
    expect(projects).not.toHaveBeenCalled();
  });
});

async function setup(): Promise<QaConfig> {
  const dir = await mkdtemp(join(tmpdir(), "stt159-server-"));
  dirs.push(dir);
  const file = join(dir, "identity.json");
  await writeFile(file, JSON.stringify({ version: 1, credentials: [{
    tokenSha256: createHash("sha256").update(privateToken).digest("hex"),
    issuer: "urn:vera:stt:development-qa", subject,
  }] }), { mode: 0o600 });
  await chmod(file, 0o600);
  return parseQaConfig({ VERA_STT_MODE: "development-qa", VERA_STT_QA_HOST: "127.0.0.1",
    VERA_STT_QA_PORT: String(await unusedLoopbackPort()), VERA_STT_SOURCE_SHA: sha,
    VERA_STT_QA_IDENTITY_FILE: file, VERA_STT_QA_DATABASE_URL: privateUrl }, sha, "/work/fake-repo");
}

function infra() {
  const query = vi.fn((sql: string) => {
    if (/^(BEGIN|ROLLBACK|COMMIT)/u.test(sql)) return Promise.resolve({ rows: [] });
    if (sql.includes("INSERT INTO vera_identity_actors")) return Promise.resolve({ rows: [{
      id: randomUUID(), disabled_at: null,
    }] });
    if (sql.includes("SELECT m.role")) return Promise.resolve({ rows: [] });
    // Startup recovery (#384): nothing was left waiting to be written back.
    if (sql.includes("FROM stt_live_heads WHERE materialization='pending'")) return Promise.resolve({ rows: [] });
    return Promise.reject(new Error(`unexpected SQL: ${sql}`));
  });
  const release = vi.fn();
  const connect = vi.fn(() => Promise.resolve({ query, release } as unknown as SqlClient));
  const close = vi.fn(() => Promise.resolve());
  const pool: QaPgPool = { connect, close };
  const createPool = vi.fn((config: QaConfig, onIdleError: () => void) => {
    if (!config.databaseName || typeof onIdleError !== "function") throw new Error("bad pool inputs");
    return pool;
  });
  const migrate = vi.fn(() => Promise.resolve([]));
  return { createPool, migrate, query, connect, close };
}

afterEach(async () => {
  for (const server of running.splice(0)) await server.stop();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const TIMELINE_PROJECT = researchId(900080);
const RESEARCH_PROJECT = researchId(710002);
const RESEARCH_CLIP = researchId(710001);
const RESEARCH_STILL = researchId(710003);
const LEGACY_STILL = researchId(710004);
const RESEARCH_STILL_SOURCE = researchId(710005);
const RESEARCH_QUOTE = researchId(710006);
const RESEARCH_QUOTE_SOURCE = researchId(710007);
const RESEARCH_QUOTE_PICTURE = researchId(710008);
const RESEARCH_AUDIO = researchId(710009);
const RESEARCH_AUDIO_SOURCE = researchId(710010);
const audioBytes = Buffer.from("synthetic kept audio");
const audioHash = createHash("sha256").update(audioBytes).digest("hex");
// A tiny generated WebP thumbnail. No source page is part of the kept API.
const thumbnailBytes = Buffer.from("UklGRhwAAABXRUJQVlA4TBAAAAAvAAAAAAcQBSxg/wMR0f8A", "base64");
const keptStillAsset = { versionId: "immutable-kept-still", sha256: createHash("sha256").update(thumbnailBytes).digest("hex"),
  byteCount: thumbnailBytes.length, mimeType: "image/webp", width: 1, height: 1 };
const stillProvenance = { kind: "url", sourceUrl: "https://offline.example.invalid/still.webp",
  pageUrl: "https://offline.example.invalid/article", inputSha256: keptStillAsset.sha256 };
const RESEARCH_SECRET = "private-research-test-bearer-never-send";

function fakeResearchCatalog() {
  const calls: Array<{ pathname: string; method: string | undefined;
    redirect: RequestRedirect | undefined; bearer: string | undefined }> = [];
  const state = { visible: true, failStatus: 0, offline: false, stillVersion: 3, quoteVersion: 7,
    quoteDisplayText: "This is the spoken quotation.", quoteImage: "none",
    stillProject: RESEARCH_PROJECT, missingStill: false, corruptThumbnail: false, oversizedStill: false,
    transcriptVersion: 4, transcriptProject: RESEARCH_PROJECT, audioVersion: 3, audioRelink: false,
    // #919: a revised current range and a fuller transcript workspace than the cue-only default.
    selectionOverride: undefined as undefined | Partial<ReturnType<typeof researchCandidate>["selection"]>,
    transcriptOverride: undefined as unknown, extraClips: [] as unknown[] };
  const request: typeof fetch = (input, init) => {
    const { pathname, searchParams } = new URL(input instanceof Request ? input.url : String(input));
    const bearer = (init?.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({ pathname, method: init?.method, redirect: init?.redirect, bearer });
    if (state.offline) return Promise.reject(new Error(`private request failed with ${RESEARCH_SECRET}`));
    if (state.failStatus) return Promise.resolve(new Response(null, {
      status: state.failStatus,
      ...(state.failStatus >= 300 && state.failStatus < 400 ?
        { headers: { Location: `https://${RESEARCH_SECRET}.example.org/steal` } } : {}),
    }));
    if (pathname === "/api/projects") return Promise.resolve(Response.json(state.visible ? [
      { id: RESEARCH_PROJECT, name: "Field research", hiddenBearer: RESEARCH_SECRET },
    ] : []));
    const project = `/api/projects/${RESEARCH_PROJECT}`;
    const quote = { kind: "quote", id: RESEARCH_QUOTE, projectId: RESEARCH_PROJECT,
      sourceId: RESEARCH_QUOTE_SOURCE, version: state.quoteVersion, content: {
        text: "This is the longer original quotation.", latestDisplayText: state.quoteDisplayText,
        speaker: "Sam Producer", hidden: RESEARCH_SECRET,
      } };
    const audio = { kind: "audio", id: RESEARCH_AUDIO, projectId: RESEARCH_PROJECT,
      sourceId: RESEARCH_AUDIO_SOURCE, version: state.audioVersion, content: {
        title: "Named interview", startMs: 100, endMs: 400, role: "speech", text: "A saved speech excerpt",
      } };
    if (pathname === `${project}/items` && searchParams.get("kind") === "audio") {
      // A full raw page can have no eligible named selections.
      if (searchParams.get("offset") === "0") return Promise.resolve(Response.json(
        Array.from({ length: 13 }, (_, i) => ({ ...audio, id: researchId(710100 + i), content: {} }))));
      return Promise.resolve(Response.json([audio]));
    }
    if (pathname === `${project}/items/${RESEARCH_AUDIO}`) return Promise.resolve(Response.json(audio));
    if (pathname === `${project}/sources/${RESEARCH_AUDIO_SOURCE}`) return Promise.resolve(Response.json({
      id: RESEARCH_AUDIO_SOURCE, projectId: RESEARCH_PROJECT, kind: "audio", version: 2, bibliography: {}, details: {},
    }));
    if (pathname === `${project}/audio/${RESEARCH_AUDIO_SOURCE}`) return Promise.resolve(Response.json({
      durationMs: 1000, playbackDurationMs: 1000, mimeType: "audio/wav", playbackSha256: audioHash,
      origin: state.audioRelink ? { kind: "file", originalSha256: audioHash } : { kind: "url" }, peaks: Array(256).fill(0.2),
    }));
    if (pathname === `${project}/audio/${RESEARCH_AUDIO_SOURCE}/playback`) return Promise.resolve(
      new Response(audioBytes, { headers: { "Content-Type": "audio/wav" } }));
    if (pathname === `${project}/items` && searchParams.get("kind") === "quote") {
      return Promise.resolve(Response.json([quote]));
    }
    if (pathname === `${project}/items/${RESEARCH_QUOTE}`) {
      if (init?.method === "PATCH") {
        const { latestDisplayText, expectedVersion } = JSON.parse(typeof init.body === "string" ? init.body : "") as {
          latestDisplayText: string; expectedVersion: number;
        };
        if (expectedVersion !== state.quoteVersion) return Promise.resolve(new Response(null, { status: 409 }));
        state.quoteVersion++;
        state.quoteDisplayText = latestDisplayText;
        return Promise.resolve(Response.json({ ...quote, version: state.quoteVersion,
          content: { ...quote.content, latestDisplayText } }));
      }
      return Promise.resolve(Response.json(quote));
    }
    if (pathname === `${project}/sources/${RESEARCH_QUOTE_SOURCE}`) return Promise.resolve(Response.json({
      id: RESEARCH_QUOTE_SOURCE, projectId: RESEARCH_PROJECT, kind: "offline", details: {},
      bibliography: { title: { value: "A synthetic source" } }, hidden: RESEARCH_SECRET,
    }));
    if (pathname.includes("/library-reference-pictures/")) {
      const picture = `${project}/library-reference-pictures/source/${RESEARCH_QUOTE_SOURCE}`;
      if (state.quoteImage === "none" || !pathname.startsWith(picture)) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      if (pathname === picture) return Promise.resolve(Response.json({ revisionId: RESEARCH_QUOTE_PICTURE,
        assets: { original: keptStillAsset, thumbnail: keptStillAsset } }));
      return Promise.resolve(new Response(state.quoteImage === "valid" ? thumbnailBytes : Buffer.alloc(thumbnailBytes.length),
        { headers: { "Content-Type": "image/webp" } }));
    }
    if (pathname === `${project}/sources/${RESEARCH_STILL_SOURCE}`) return Promise.resolve(Response.json({
      id: RESEARCH_STILL_SOURCE, projectId: RESEARCH_PROJECT, kind: "image", details: {},
      bibliography: { title: { value: "Synthetic photo source" } },
    }));
    const still = { kind: "still", id: RESEARCH_STILL, projectId: state.stillProject,
      sourceId: RESEARCH_STILL_SOURCE, version: state.stillVersion, content: { title: "Saved photo",
        credit: "Test photographer", licence: "Test permission", hiddenBearer: RESEARCH_SECRET } };
    if (pathname === `${project}/items`) return Promise.resolve(Response.json([
      still, { ...still, id: LEGACY_STILL },
    ]));
    if (pathname === `${project}/items/${RESEARCH_STILL}`) return Promise.resolve(Response.json(still));
    if (pathname === `${project}/stills/${LEGACY_STILL}/assets` ||
        (state.missingStill && pathname === `${project}/stills/${RESEARCH_STILL}/assets`)) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    if (pathname === `${project}/stills/${RESEARCH_STILL}/assets`) return Promise.resolve(Response.json({
      assets: { thumbnail: keptStillAsset, display: keptStillAsset,
        original: state.oversizedStill ? { ...keptStillAsset, width: 6000, height: 4000 } : keptStillAsset },
      provenance: { ...stillProvenance, hiddenBearer: RESEARCH_SECRET },
    }));
    if (pathname === `${project}/stills/${RESEARCH_STILL}/assets/thumbnail`) return Promise.resolve(new Response(
      state.corruptThumbnail ? Buffer.alloc(thumbnailBytes.length) : thumbnailBytes,
      { headers: { "Content-Type": "image/webp", "Content-Length": String(thumbnailBytes.length) } },
    ));
    const candidate = researchCandidate();
    if (state.selectionOverride) Object.assign(candidate.selection, state.selectionOverride);
    if (pathname === `${project}/videos/${candidate.catalogVideoId}/transcript`) {
      if (state.transcriptOverride !== undefined) return Promise.resolve(Response.json(state.transcriptOverride));
      const { selection, video } = candidate;
      return Promise.resolve(Response.json({
        schemaVersion: 1, catalogState: "active_verified", projectId: state.transcriptProject,
        catalogVideoId: candidate.catalogVideoId, youtubeVideoId: video.youtubeVideoId,
        english: { track: { id: selection.trackId, videoId: video.youtubeVideoId, kind: "english",
          language: "en", version: state.transcriptVersion, timingPrecision: "cue" },
          segments: [
            { id: selection.firstSegmentId, trackId: selection.trackId, startMs: 1000, endMs: 2000,
              text: "First caption", hiddenBearer: RESEARCH_SECRET },
            { id: selection.lastSegmentId, trackId: selection.trackId, startMs: 2000, endMs: 4000,
              text: "Second caption" },
          ] },
      }));
    }
    const clip = { ...candidate, hiddenBearer: RESEARCH_SECRET,
      video: { ...candidate.video, hiddenBearer: RESEARCH_SECRET },
      selection: { ...candidate.selection, hiddenBearer: RESEARCH_SECRET } };
    if (pathname === `/api/projects/${RESEARCH_PROJECT}/clips`) return Promise.resolve(Response.json([clip, ...state.extraClips]));
    if (pathname === `/api/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}`) return Promise.resolve(Response.json(clip));
    return Promise.resolve(Response.json({ error: "unexpected_research_path" }, { status: 500 }));
  };
  const client = createResearchClient({ bearer: RESEARCH_SECRET, request });
  return { catalog: {
    ...client,
    quotePicture: async (projectId: string, quote: Awaited<ReturnType<typeof client.quote>>) =>
      (await client.readQuotePicture(projectId, quote))?.picture ?? null,
    quoteThumbnail: (projectId: string, quote: Awaited<ReturnType<typeof client.quote>>) =>
      client.readQuotePicture(projectId, quote, true),
    retainedQuotePicture: vi.fn(() => Promise.resolve(thumbnailBytes)),
  }, state, calls };
}

async function researchBrowserRequests(media?: ResearchMediaConfig, options: {
  readSavedHead?: (request: Request) => Promise<Response>;
} = {}) {
  const origin = "http://127.0.0.1:38429";
  const fake = fakeResearchCatalog();
  const authorizeTimelineProject = vi.fn((id: string, action: "view_document" | "edit_document" = "view_document") =>
    id === TIMELINE_PROJECT && (action === "view_document" || action === "edit_document")
      ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
  const projects = vi.fn<(request: Request) => Promise<Response>>(() =>
    Promise.resolve(Response.json({ error: "unexpected_project_route" }, { status: 500 })));
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects, {
    catalog: fake.catalog, authorizeTimelineProject,
  }, false, authorizeTimelineProject, media, undefined, options.readSavedHead);
  const browser = async (path: string, opts: {
    method?: "GET" | "POST" | "DELETE"; session?: string; launch?: string;
    origin?: string; site?: string; marker?: string; body?: unknown; signal?: AbortSignal;
  } = {}) => await host.handle(new Request(`${origin}/authoring/${path}`, {
    method: opts.method ?? "GET",
    ...(opts.signal ? { signal: opts.signal } : {}),
    headers: {
      "X-VERA-Authoring": opts.marker ?? "1", "Sec-Fetch-Site": opts.site ?? "same-origin",
      Origin: opts.origin ?? origin,
      ...(opts.session ? { "X-VERA-Session": opts.session } : {}),
      ...(opts.launch ? { "X-VERA-Launch": opts.launch } : {}),
    },
    ...(opts.method === "POST" ? { body: JSON.stringify(opts.body ?? {}) } : {}),
  })) as Response;
  const session = await browser("session", { method: "POST", launch: host.launchCode });
  expect(session.status).toBe(200);
  const { sessionProof } = await session.json() as { sessionProof: string };
  const read = (path: string, opts: Parameters<typeof browser>[1] = {}) =>
    browser(path, { session: sessionProof, ...opts });
  return { browser, read, sessionProof, fake, authorizeTimelineProject, projects };
}

describe("same-origin, independently authorized Research catalog", () => {
  it("allows just the isolated no-cookie frame, retaining same-origin API and no-referrer policy", async () => {
    const origin = "http://127.0.0.1:38429";
    const host = createAuthoringHandler(origin, `Bearer ${privateToken}`,
      vi.fn(() => Promise.resolve(Response.json({ error: "unexpected" }, { status: 500 }))));
    for (const path of ["/", "/research-panel.js", "/footage-player.js", "/contracts/browser/authoring-v2-json.js"]) {
      const response = await host.handle(new Request(`${origin}${path}`));
      expect(response?.status).toBe(200);
      const csp = response?.headers.get("Content-Security-Policy");
      expect(csp).toContain("default-src 'none'; script-src 'self'; style-src 'self'");
      expect(csp).toContain("connect-src 'self'; frame-src https://www.youtube-nocookie.com;");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("https://www.youtube.com");
      expect(response?.headers.get("Referrer-Policy")).toBe("no-referrer");
    }
  });
  const base = `research/${TIMELINE_PROJECT}/projects`;
  const clipList = `${base}/${RESEARCH_PROJECT}/clips`;
  const detail = `${clipList}/${RESEARCH_CLIP}`;

  it("reads visible Research projects, clips and exact detail only after Timeline authorization", async () => {
    const h = await researchBrowserRequests();
    const projectResponse = await h.read(base);
    expect(projectResponse.status).toBe(200);
    expect(await projectResponse.json()).toEqual({ projects: [
      { id: RESEARCH_PROJECT, name: "Field research" },
    ] });
    const list = await h.read(clipList);
    expect(list.status).toBe(200);
    const clips = await list.json() as { clips: unknown[] };
    expect(clips.clips).toEqual([researchCandidate()]);
    const one = await h.read(detail);
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ clip: researchCandidate() });
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(3);
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT);
    expect(h.fake.calls.map((call) => call.pathname)).toEqual([
      "/api/projects", "/api/projects", `/api/projects/${RESEARCH_PROJECT}/clips`,
      "/api/projects", `/api/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}`,
    ]);
    expect(h.fake.calls.every((call) => call.method === "GET" && call.redirect === "manual" &&
      call.bearer === `Bearer ${RESEARCH_SECRET}`)).toBe(true);
    expect(h.projects).not.toHaveBeenCalled();
    expect(JSON.stringify(clips)).not.toContain(RESEARCH_SECRET);
  });

  it("accepts mixed-case UUIDs in read-only Research routes without bypassing membership", async () => {
    const h = await researchBrowserRequests();
    h.authorizeTimelineProject.mockImplementation((id) => id.toLowerCase() === TIMELINE_PROJECT
      ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
    const response = await h.read(`research/${TIMELINE_PROJECT.toUpperCase()}/projects`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ projects: [{ id: RESEARCH_PROJECT, name: "Field research" }] });
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT.toUpperCase());
  });

  it("rejects other origins, missing/bad session, unsafe methods, paths, and query fields before Research", async () => {
    const h = await researchBrowserRequests();
    for (const response of [
      await h.browser(base),
      await h.read(base, { session: "a".repeat(64) }),
      await h.read(base, { origin: "http://127.0.0.1:9000" }),
      await h.read(base, { site: "cross-site" }),
      await h.read(base, { marker: "0" }),
      await h.read(base, { method: "POST" }),
      await h.read(base, { method: "DELETE" }),
      await h.read(`${base}?query=private`),
      await h.read(`${base}/${RESEARCH_PROJECT}/clips?sort=newest`),
      await h.read(`${base}/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}/extra`),
      await h.read(`research/${TIMELINE_PROJECT}/anything`),
    ]) expect(response.status).toBeGreaterThanOrEqual(400);
    expect(h.fake.calls).toHaveLength(0);
    expect(h.authorizeTimelineProject).not.toHaveBeenCalled();
  });

  it("refuses another Timeline project and revoked Timeline permission without invoking Research", async () => {
    const h = await researchBrowserRequests();
    const foreign = await h.read(`research/${researchId(900081)}/projects`);
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: "action_not_allowed" });
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.read(clipList)).status).toBe(403);
    expect(h.fake.calls).toHaveLength(0);
    expect(h.projects).not.toHaveBeenCalled();
  });

  it("rechecks Research visibility for every clip request and refuses foreign project ids", async () => {
    const h = await researchBrowserRequests();
    expect((await h.read(clipList)).status).toBe(200);
    h.fake.state.visible = false; // Revoked independently after the initial catalog read.
    const revoked = await h.read(clipList);
    expect(revoked.status).toBe(403);
    expect(await revoked.json()).toEqual({ error: "research_project_forbidden" });
    expect((await h.read(detail)).status).toBe(403);
    expect((await h.read(`research/${TIMELINE_PROJECT}/projects/${researchId(900082)}/clips`)).status)
      .toBe(403);
    expect(h.fake.calls.filter((call) => call.pathname.endsWith("/clips"))).toHaveLength(1);
    expect(h.fake.calls.filter((call) => call.pathname.endsWith(`/${RESEARCH_CLIP}`))).toHaveLength(0);
  });

  it("keeps browser writing available without Research and redacts Research denied, redirect and offline errors", async () => {
    const origin = "http://127.0.0.1:38429";
    const absent = createAuthoringHandler(origin, `Bearer ${privateToken}`,
      () => Promise.resolve(Response.json({})));
    const session = await absent.handle(new Request(`${origin}/authoring/session`, {
      method: "POST", headers: { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin",
        Origin: origin, "X-VERA-Launch": absent.launchCode },
    })) as Response;
    const { sessionProof } = await session.json() as { sessionProof: string };
    const disabled = await absent.handle(new Request(`${origin}/authoring/${base}`, { headers: {
      "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin,
      "X-VERA-Session": sessionProof,
    } })) as Response;
    expect(disabled.status).toBe(503);
    expect(await disabled.json()).toEqual({ error: "research_unavailable" });

    const h = await researchBrowserRequests();
    for (const status of [401, 403, 404, 500, 302, 307, 308]) {
      h.fake.state.failStatus = status;
      const response = await h.read(clipList);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "research_unavailable" });
      expect(response.headers.get("location")).toBeNull();
    }
    h.fake.state.failStatus = 0;
    h.fake.state.offline = true;
    const outage = await h.read(base);
    expect(outage.status).toBe(503);
    expect(await outage.text()).not.toContain(RESEARCH_SECRET);
    expect(h.fake.calls.every((call) => call.redirect === "manual")).toBe(true);
  });

  it("connects the real QA Timeline membership check before any Research catalog exposure", async () => {
    const config = await setup();
    const h = infra();
    const fake = fakeResearchCatalog();
    const server = await startQaServer({ ...config, authoringToken: privateToken }, {
      ...h, researchCatalog: fake.catalog,
    });
    running.push(server);
    const origin = `http://127.0.0.1:${config.port}`;
    const headers = { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin };
    const session = await fetch(`${origin}/authoring/session`, { method: "POST", headers: {
      ...headers, "X-VERA-Launch": server.authoringLaunchCode!,
    } });
    expect(session.status).toBe(200);
    const { sessionProof } = await session.json() as { sessionProof: string };
    const get = () => fetch(`${origin}/authoring/${base}`, {
      headers: { ...headers, "X-VERA-Session": sessionProof },
    });
    const forbidden = await get();
    expect(forbidden.status).toBe(403);
    expect(fake.calls).toHaveLength(0);
    expect(h.query).toHaveBeenCalledWith(expect.stringContaining("SELECT m.role"),
      expect.arrayContaining([TIMELINE_PROJECT]));
    // The same actor can see a project only when the membership record is active.
    const baselineQuery = h.query.getMockImplementation()!;
    let active = true;
    h.query.mockImplementation((sql: string) => sql.includes("SELECT m.role") ? Promise.resolve({
      rows: active ? [{ id: randomUUID(), role: "viewer", active: true, version: 1, disabled_at: null }] : [],
    }) : baselineQuery(sql));
    const allowed = await get();
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ projects: [{ id: RESEARCH_PROJECT, name: "Field research" }] });
    active = false;
    expect((await get()).status).toBe(403);
    expect(fake.calls).toHaveLength(1);
  });
});

describe("saved Research Audio Library", () => {
  it("returns real reader pages and rechecks the saved selection version without a production media adapter", async () => {
    const h = await researchBrowserRequests();
    const base = `research/${TIMELINE_PROJECT}/projects/${RESEARCH_PROJECT}/audio`;
    expect(await (await h.read(`${base}?offset=0`)).json()).toEqual({ audio: [], nextOffset: 12 });
    const page = await h.read(`${base}?offset=12`);
    expect(page.status).toBe(200);
    expect(page.headers.get("Cache-Control")).toBe("no-store");
    const selection = { researchProjectId: RESEARCH_PROJECT, itemId: RESEARCH_AUDIO, sourceId: RESEARCH_AUDIO_SOURCE,
      itemVersion: 3, title: "Named interview", startMs: 100, endMs: 400, role: "speech", speechExcerpt: "A saved speech excerpt" };
    expect(await page.json()).toEqual({ audio: [{ status: "candidate", selection: {
      ...selection, sourceVersion: 2, playbackHash: "sha256:" + audioHash,
    } }], nextOffset: null });
    const detail = `${base}/${RESEARCH_AUDIO}?version=3`;
    h.fake.state.audioRelink = true;
    expect(await (await h.read(detail)).json()).toEqual({ status: "relink_required", selection });
    h.fake.state.audioVersion = 4;
    expect((await h.read(detail)).status).toBe(409);
    h.fake.state.visible = false;
    expect((await h.read(`${base}?offset=12`)).status).toBe(403);
  });
});

describe("protected kept Research stills", () => {
  const base = `research/${TIMELINE_PROJECT}/projects/${RESEARCH_PROJECT}/stills`;
  const preview = `${base}/${RESEARCH_STILL}/thumbnail?version=3`;

  function requestFixture() {
    const document = researchStashFixture(false).doc;
    const row = researchNote(880100);
    delete row.plainDirection;
    row.tokens.forEach((token) => { token.spoken = true; });
    document.projectId = TIMELINE_PROJECT;
    document.activeDraft.blocks = [row];
    return { timelineProjectId: TIMELINE_PROJECT, document, researchProjectId: RESEARCH_PROJECT,
      itemId: RESEARCH_STILL, itemVersion: 3, expectedDocumentRevision: document.rowEditRevision ?? 0,
      placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
        expectedSequenceVersion: row.primaryVisualSequence!.version,
        startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id } };
  }

  it("captures and consumes a kept still with the exact saved pin, refusing stale source or destination", async () => {
    const h = await researchBrowserRequests();
    const base = requestFixture();
    const { placement, ...common } = base;
    const send = (body: unknown) => h.read("research-stash", { method: "POST", body });
    const captured = await (await send({ ...common, action: "capture_still",
      location: { sectionId: null, noteRowId: null, afterItemId: null } })).json() as CommandResult;
    expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
    const item = captured.document.stashResearchItems![0]!;
    expect(item).toMatchObject({ kind: "still", still: { original: keptStillAsset, provenance: stillProvenance } });
    const place = { action: "place", timelineProjectId: TIMELINE_PROJECT, document: captured.document,
      expectedDocumentRevision: captured.document.rowEditRevision, itemId: item.id, placement };
    h.fake.state.stillVersion = 4;
    expect((await send(place)).status).toBe(409);
    h.fake.state.stillVersion = 3;
    const refused = await (await send({ ...place, placement: { ...placement,
      expectedRowVersion: placement.expectedRowVersion + 1 } })).json() as CommandResult;
    expect(refused.ok).toBe(false);
    expect(refused.document).toEqual(captured.document);
    const result = await (await send(place)).json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.stashResearchItems).toBeUndefined();
    const row = result.document.activeDraft.blocks[0] as NarrationBlockV2;
    const stillSlot = row.primaryVisualSequence?.slots.find((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchStill);
    expect(stillSlot?.kind === "content" && stillSlot.payload.kind === "visual"
      ? stillSlot.payload.researchStill : null).toEqual(item.kind === "still" ? item.still : null);
    expect(row.tokens).toEqual((base.document.activeDraft.blocks[0] as NarrationBlockV2).tokens);
  });

  it("lists kept stills only, verifies the thumbnail and inserts a normal image with server-owned metadata", async () => {
    const h = await researchBrowserRequests();
    const list = await h.read(`${base}?offset=0`);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ stills: [{ itemId: RESEARCH_STILL, itemVersion: 3,
      researchProjectId: RESEARCH_PROJECT, title: "Saved photo", credit: "Test photographer",
      licence: "Test permission", topics: [], sourceTitle: "Synthetic photo source" }], nextOffset: null });
    const thumbnail = await h.read(preview);
    expect(thumbnail.headers.get("Content-Type")).toBe("image/webp");
    expect(thumbnail.headers.get("Cache-Control")).toBe("no-store");
    expect(Buffer.from(await thumbnail.arrayBuffer())).toEqual(thumbnailBytes);
    const body = requestFixture();
    const inserted = await h.read("research-still-insert", { method: "POST", body });
    expect(inserted.status).toBe(200);
    const result = await inserted.json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
    const row = result.document.activeDraft.blocks[0] as NarrationBlockV2;
    const stillSlot = row.primaryVisualSequence?.slots.find((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.pictureKind === "image");
    expect(stillSlot?.kind === "content" ? stillSlot.payload : null).toMatchObject({
      pictureKind: "image", sourceUsage: null, audioPolicy: "mute",
      researchStill: { researchProjectId: RESEARCH_PROJECT, itemId: RESEARCH_STILL, itemVersion: 3,
        sourceId: RESEARCH_STILL_SOURCE, title: "Saved photo", credit: "Test photographer",
        licence: "Test permission", provenance: stillProvenance, original: keptStillAsset },
    });
    expect(result.document.rowEditRevision).toBe(body.expectedDocumentRevision + 1);
    expect(JSON.stringify(result)).not.toContain(RESEARCH_SECRET);
    expect(h.authorizeTimelineProject).toHaveBeenLastCalledWith(TIMELINE_PROJECT, "edit_document");
    expect(h.fake.calls.every(({ method, bearer, redirect }) => method === "GET" &&
      bearer === `Bearer ${RESEARCH_SECRET}` && redirect === "manual")).toBe(true);
  });

  it("rechecks both memberships and the exact item, and refuses unavailable or corrupt kept data", async () => {
    const h = await researchBrowserRequests();
    const body = requestFixture();
    const insert = (request: unknown = body) => h.read("research-still-insert", { method: "POST", body: request });
    expect((await h.browser(preview)).status).toBe(401);
    expect((await h.read(preview, { site: "cross-site" })).status).toBe(403);
    expect((await h.read(`${preview}&version=3`)).status).toBe(404);
    expect((await insert({ ...body, original: keptStillAsset })).status).toBe(400);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.read(preview)).status).toBe(403);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await insert()).status).toBe(403);
    expect(h.fake.calls).toHaveLength(0);

    h.fake.state.visible = false;
    expect((await h.read(preview)).status).toBe(403);
    expect((await insert()).status).toBe(403);
    expect(h.fake.calls.map(({ pathname }) => pathname)).toEqual(["/api/projects", "/api/projects"]);
    h.fake.state.visible = true;
    h.fake.state.stillVersion = 4;
    expect((await h.read(preview)).status).toBe(409);
    expect((await insert()).status).toBe(409);
    h.fake.state.stillVersion = 3;
    h.fake.state.stillProject = researchId(900081);
    expect((await insert()).status).toBe(503);
    h.fake.state.stillProject = RESEARCH_PROJECT;
    h.fake.state.missingStill = true;
    expect((await insert()).status).toBe(404);
    h.fake.state.missingStill = false;
    h.fake.state.corruptThumbnail = true;
    expect((await h.read(preview)).status).toBe(503);
    h.fake.state.oversizedStill = true;
    expect(await (await h.read(base)).json()).toEqual({ stills: [], nextOffset: null });
    expect((await insert()).status).toBe(422);
    expect(h.projects).not.toHaveBeenCalled();
  });
});

describe("protected Research quote placement", () => {
  const base = `research/${TIMELINE_PROJECT}/projects/${RESEARCH_PROJECT}/quotes`;

  function quoteRequest() {
    const document = researchStashFixture(false).doc;
    document.projectId = TIMELINE_PROJECT;
    document.activeDraft.blocks = [];
    return { timelineProjectId: TIMELINE_PROJECT, document, researchProjectId: RESEARCH_PROJECT,
      quoteId: RESEARCH_QUOTE, quoteVersion: 7, expectedDocumentRevision: document.rowEditRevision ?? 0,
      placement: { kind: "gap", destination: { sectionId: null, afterRowId: null, beforeRowId: null } } };
  }

  it("captures authorized quotes, attaches to a note, and consumes only after exact placement", async () => {
    const h = await researchBrowserRequests();
    const base = quoteRequest();
    const note = base.document.stashOutline!.find(({ kind }) => kind === "note")!;
    const capture = { action: "capture_quote", timelineProjectId: TIMELINE_PROJECT,
      document: base.document, expectedDocumentRevision: base.expectedDocumentRevision,
      researchProjectId: RESEARCH_PROJECT, itemId: RESEARCH_QUOTE, itemVersion: 7,
      location: { sectionId: note.sectionId, noteRowId: note.rowId, afterItemId: null } };
    const send = (body: unknown) => h.read("research-stash", { method: "POST", body });
    expect((await send({ ...capture, quote: { displayText: "forged" } })).status).toBe(400);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await send(capture)).status).toBe(403);
    expect(h.fake.calls).toHaveLength(0);
    h.fake.state.quoteVersion = 8;
    expect((await send(capture)).status).toBe(409);
    h.fake.state.quoteVersion = 7;
    const response = await send(capture);
    expect(response.status).toBe(200);
    const saved = await response.json() as CommandResult;
    expect(saved.ok, JSON.stringify(saved.diagnostics)).toBe(true);
    expect(saved.document.activeDraft).toEqual(base.document.activeDraft);
    const item = saved.document.stashResearchItems![0]!;
    expect(item).toMatchObject({ kind: "quote", noteRowId: note.rowId, background: null,
      quote: { displayText: "This is the spoken quotation.", researchQuoteVersion: 7 } });
    const place = { action: "place", timelineProjectId: TIMELINE_PROJECT, document: saved.document,
      expectedDocumentRevision: saved.document.rowEditRevision, itemId: item.id, placement: base.placement };
    h.fake.state.visible = false;
    expect((await send(place)).status).toBe(403);
    h.fake.state.visible = true;
    const stale = await send({ ...place, placement: { kind: "gap", destination: { sectionId: null,
      afterRowId: researchId(991234), beforeRowId: null } } });
    const refused = await stale.json() as CommandResult;
    expect(refused.ok).toBe(false);
    expect(refused.document).toEqual(saved.document);
    h.fake.state.quoteVersion = 8;
    h.fake.state.quoteDisplayText = "A changed Library display";
    const placed = await (await send(place)).json() as CommandResult;
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    expect(placed.document.stashResearchItems).toBeUndefined();
    expect(placed.document.rowEditRevision).toBe(saved.document.rowEditRevision! + 1);
    const row = placed.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(row.overlayEvents[0]!.quoteBox).toMatchObject({ displayText: "This is the spoken quotation.", researchQuoteVersion: 7 });
    expect(h.fake.calls.every(({ method }) => method === "GET")).toBe(true);
  });

  it("stashes the actual edited box without touching its words or background and preserves its fields on re-placement", async () => {
    const h = await researchBrowserRequests();
    const base = quoteRequest();
    h.fake.state.quoteImage = "valid";
    const placed = await (await h.read("research-quote-insert", { method: "POST", body: base })).json() as CommandResult;
    expect(placed.ok).toBe(true);
    const row = placed.document.activeDraft.blocks[0] as NarrationBlockV2;
    const event = row.overlayEvents[0]!;
    Object.assign(event.quoteBox!, { displayText: "Edited display", speakerName: "Edited speaker",
      speakerTitle: "Edited title", citationText: "Edited citation", italicSpan: null, citationOverridden: true });
    const before = structuredClone(row);
    const capture = { action: "capture_quote_box", timelineProjectId: TIMELINE_PROJECT, document: placed.document,
      expectedDocumentRevision: placed.document.rowEditRevision, rowId: row.id, expectedRowVersion: row.version,
      overlayId: event.id, expectedOverlayVersion: event.version,
      location: { sectionId: null, noteRowId: null, afterItemId: null } };
    const send = (body: unknown) => h.read("research-stash", { method: "POST", body });
    expect((await send({ ...capture, expectedOverlayVersion: event.version + 1 })).status).toBe(409);
    // Newer Library display text must not replace this placed use's spoken words.
    h.fake.state.quoteVersion = 8;
    h.fake.state.quoteDisplayText = "New Library wording";
    const captured = await (await send(capture)).json() as CommandResult;
    expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
    const after = captured.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(after.tokens).toEqual(before.tokens);
    expect(after.primaryVisualSequence).toEqual(before.primaryVisualSequence);
    expect(after.overlayEvents).toEqual([]);
    expect(captured.document.rowEditRevision).toBe(placed.document.rowEditRevision! + 1);
    const item = captured.document.stashResearchItems![0]!;
    expect(item).toMatchObject({ kind: "quote", quote: { spokenText: "This is the spoken quotation.", researchQuoteVersion: 7, displayText: "Edited display", speakerName: "Edited speaker",
      speakerTitle: "Edited title", citationText: "Edited citation", italicSpan: null, citationOverridden: true },
      background: { picture: { revisionId: RESEARCH_QUOTE_PICTURE } } });
    const place = { action: "place", timelineProjectId: TIMELINE_PROJECT, document: captured.document,
      expectedDocumentRevision: captured.document.rowEditRevision, itemId: item.id,
      placement: { kind: "gap", destination: { sectionId: null, afterRowId: row.id, beforeRowId: null } } };
    h.fake.catalog.retainedQuotePicture.mockResolvedValueOnce(null as never);
    expect((await send(place)).status).toBe(404);
    const replaced = await (await send(place)).json() as CommandResult;
    expect(replaced.ok, JSON.stringify(replaced.diagnostics)).toBe(true);
    const newRow = replaced.document.activeDraft.blocks.find(({ id }) => id !== row.id) as NarrationBlockV2;
    expect(newRow.text).toBe(before.text);
    expect(newRow.overlayEvents[0]!.quoteBox).toMatchObject({ displayText: "Edited display",
      speakerName: "Edited speaker", speakerTitle: "Edited title", citationText: "Edited citation" });
    expect(replaced.document.stashResearchItems).toBeUndefined();
    expect(h.fake.calls.every(({ method }) => method === "GET")).toBe(true);
  });

  it("lists a slim quote DTO and assembles one edit from the exact current quote", async () => {
    const h = await researchBrowserRequests();
    const list = await h.read(`${base}?offset=0`);
    expect(list.headers.get("Cache-Control")).toBe("no-store");
    expect(list.status).toBe(200);
    const page: unknown = await list.json();
    expect(page).toMatchObject({ nextOffset: null, quotes: [{
      itemId: RESEARCH_QUOTE, sourceId: RESEARCH_QUOTE_SOURCE, itemVersion: 7,
      speakerName: "Sam Producer", sourceTitle: "A synthetic source",
    }] });
    expect(JSON.stringify(page)).not.toContain(RESEARCH_SECRET);
    expect(JSON.stringify(page)).not.toContain("sourceKind");
    const body = quoteRequest();
    const placed = await h.read("research-quote-insert", { method: "POST", body });
    expect(placed.status).toBe(200);
    const result = await placed.json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.rowEditRevision).toBe(body.expectedDocumentRevision + 1);
    const row = result.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(row.text).toBe("“This is the spoken quotation.”");
    expect(row.overlayEvents).toHaveLength(1);
    const event = row.overlayEvents[0]!;
    expect(event.quoteBox).toMatchObject({ displayText: "This is the spoken quotation.",
      researchQuoteVersion: 7, researchProjectId: RESEARCH_PROJECT, researchSourceId: RESEARCH_QUOTE_SOURCE });
    expect(h.authorizeTimelineProject).toHaveBeenLastCalledWith(TIMELINE_PROJECT, "edit_document");

    const edited = await h.read("research-quote-box-edit", { method: "POST", body: {
      document: result.document, rowId: row.id, overlayId: event.id, expectedRowVersion: row.version,
      expectedDocumentRevision: result.document.rowEditRevision, expectedOverlayVersion: event.version,
      edit: { displayText: "A shorter on-screen quote." },
    } });
    expect(edited.status).toBe(200);
    const editResult = await edited.json() as CommandResult;
    expect(editResult.ok, JSON.stringify(editResult.diagnostics)).toBe(true);
    const editedRow = editResult.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(editedRow.text).toBe(row.text);
    expect(editedRow.overlayEvents[0]!.quoteBox).toMatchObject({ displayText: "A shorter on-screen quote." });
    const editOverlay = (model: CommandResult, edit: unknown) => {
      const current = model.document.activeDraft.blocks[0] as NarrationBlockV2;
      return h.read("research-quote-box-edit", { method: "POST", body: {
        document: model.document, rowId: current.id, overlayId: event.id, expectedRowVersion: current.version,
        expectedDocumentRevision: model.document.rowEditRevision, expectedOverlayVersion: current.overlayEvents[0]!.version,
        edit,
      } });
    };
    const first = row.tokens[0]!.id;
    const last = row.tokens.at(-1)!.id;
    expect((await editOverlay(editResult, { range: { startTokenId: last, endTokenId: first } })).status).toBe(409);
    const ranged = await (await editOverlay(editResult, { range: { startTokenId: last, endTokenId: last } }))
      .json() as CommandResult;
    expect(ranged.ok, JSON.stringify(ranged.diagnostics)).toBe(true);
    const rangedRow = ranged.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(rangedRow.primaryVisualSequence).toEqual(editedRow.primaryVisualSequence);
    expect(rangedRow.overlayEvents[0]!.timing).toMatchObject({ start: { anchor: { tokenId: last } },
      end: { anchor: { tokenId: last } } });
    const removed = await (await editOverlay(ranged, { delete: true })).json() as CommandResult;
    expect(removed.ok, JSON.stringify(removed.diagnostics)).toBe(true);
    const afterDelete = removed.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(afterDelete.tokens).toEqual(row.tokens);
    expect(afterDelete.primaryVisualSequence).toEqual(row.primaryVisualSequence);
    expect(afterDelete.overlayEvents).toEqual([]);
    expect(h.fake.calls.every(({ method }) => method === "GET")).toBe(true);
  });

  it("refuses extra record fields, revoked membership and a changed quote version", async () => {
    const h = await researchBrowserRequests();
    const body = quoteRequest();
    const place = (request: unknown = body) => h.read("research-quote-insert", { method: "POST", body: request });
    expect((await h.browser(base)).status).toBe(401);
    expect((await place({ ...body, picture: keptStillAsset })).status).toBe(400);
    expect((await place({ ...body, placement: { ...body.placement, quoteText: "forged" } })).status).toBe(400);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await place()).status).toBe(403);
    expect(h.fake.calls).toHaveLength(0);
    h.fake.state.visible = false;
    expect((await h.read(base)).status).toBe(403);
    expect((await place()).status).toBe(403);
    h.fake.state.visible = true;
    h.fake.state.quoteVersion++;
    expect((await place()).status).toBe(409);
    expect(h.projects).not.toHaveBeenCalled();
  });

  it("returns authorized kept thumbnail bytes and places only a verified source picture", async () => {
    const h = await researchBrowserRequests();
    h.fake.state.quoteImage = "valid";
    const preview = `${base}/${RESEARCH_QUOTE}/thumbnail?version=7`;
    const image = await h.read(preview);
    expect(image.headers.get("Content-Type")).toBe("image/webp");
    expect(image.headers.get("Cache-Control")).toBe("no-store");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(thumbnailBytes);
    expect((await h.read(preview.replace("version=7", "version=6"))).status).toBe(409);
    const place = async () => {
      const response = await h.read("research-quote-insert", { method: "POST", body: quoteRequest() });
      expect(response.status).toBe(200);
      const result = await response.json() as CommandResult;
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      return JSON.stringify(result.document);
    };
    expect(await place()).toContain(RESEARCH_QUOTE_PICTURE);
    h.fake.state.quoteImage = "corrupted";
    expect((await h.read(preview)).status).toBe(404);
    expect(await place()).not.toContain(RESEARCH_QUOTE_PICTURE);
  });

  it("reads a placed picture by its saved payload and checks Research access again", async () => {
    const h = await researchBrowserRequests();
    h.fake.state.quoteImage = "valid";
    const response = await h.read("research-quote-insert", { method: "POST", body: quoteRequest() });
    const { document } = await response.json() as CommandResult;
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence?.slots.find((entry) =>
      entry.kind === "content" && entry.payload.kind === "visual" && entry.payload.researchQuotePicture);
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a verified picture.");
    const route = `research/${TIMELINE_PROJECT}/quote-pictures/${slot.payload.payloadId}`;
    const head = { projectId: TIMELINE_PROJECT, document };
    h.projects.mockResolvedValueOnce(Response.json(head));
    const image = await h.read(route);
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer())).toEqual(thumbnailBytes);
    expect(h.fake.catalog.retainedQuotePicture).toHaveBeenCalledWith(slot.payload.researchQuotePicture);
    h.fake.state.visible = false;
    h.projects.mockResolvedValueOnce(Response.json(head));
    expect((await h.read(route)).status).toBe(403);
    expect(h.fake.catalog.retainedQuotePicture).toHaveBeenCalledTimes(1);
  });

  it("updates the Library default from the exact saved box and uses the fresh Research version", async () => {
    const h = await researchBrowserRequests();
    const placed = await h.read("research-quote-insert", { method: "POST", body: quoteRequest() });
    const result = await placed.json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const row = result.document.activeDraft.blocks[0] as NarrationBlockV2;
    const event = row.overlayEvents[0]!;
    event.quoteBox!.displayText = "The use I just saved.";
    const digest = `sha256:${"a".repeat(64)}`;
    const head = { projectId: TIMELINE_PROJECT, document: result.document, revision: 12, digest };
    const intent = { timelineProjectId: TIMELINE_PROJECT, rowId: row.id,
      overlayId: event.id, expectedRevision: 12, expectedDigest: digest };
    const publish = () => h.read("research-quote-display-default", { method: "POST", body: intent });

    h.projects.mockResolvedValueOnce(Response.json({ ...head, revision: 13 }));
    expect((await publish()).status).toBe(409);
    expect(h.fake.calls.some(({ method }) => method === "PATCH")).toBe(false);
    h.fake.state.quoteVersion = 10;
    const priorDisplayText = h.fake.state.quoteDisplayText;
    h.projects.mockResolvedValueOnce(Response.json(head));
    const written = await publish();
    expect(written.status).toBe(200);
    const receipt = (await written.json() as { undo: string }).undo;
    expect(h.fake.state.quoteVersion).toBe(11);
    expect(h.fake.state.quoteDisplayText).toBe("The use I just saved.");

    event.quoteBox!.displayText = "My earlier per-use wording.";
    const undo = (proof: string) => h.read("research-quote-display-default", {
      method: "POST", body: { ...intent, expectedRevision: 13, undo: proof },
    });
    expect((await undo(`${receipt}tampered`)).status).toBe(400);
    h.fake.state.quoteDisplayText = "A newer Research edit.";
    h.projects.mockResolvedValueOnce(Response.json({ ...head, revision: 13 }));
    expect((await undo(receipt)).status).toBe(409);
    h.fake.state.quoteDisplayText = "The use I just saved.";
    h.projects.mockResolvedValueOnce(Response.json({ ...head, revision: 13 }));
    expect((await undo(receipt)).status).toBe(204);
    expect(h.fake.state.quoteDisplayText).toBe(priorDisplayText);
  });

  it("uses original narration when the latest display text contains direction brackets", async () => {
    const h = await researchBrowserRequests();
    h.fake.state.quoteDisplayText = "[A speaker] described the finding.";
    const placed = await h.read("research-quote-insert", { method: "POST", body: quoteRequest() });
    expect(placed.status).toBe(200);
    const result = await placed.json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const row = result.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(row.text).toBe("“This is the longer original quotation.”");
    expect(row.overlayEvents[0]?.quoteBox?.displayText).toBe(h.fake.state.quoteDisplayText);
  });

  it("publishes an immutable kept picture only after verifying its size and hash", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-retained-quote-test-"));
    dirs.push(home);
    const revisionId = RESEARCH_QUOTE_PICTURE;
    const picture = { researchProjectId: RESEARCH_PROJECT, ownerKind: "source" as const,
      ownerId: RESEARCH_QUOTE_SOURCE, revisionId,
      original: { ...keptStillAsset, mimeType: "image/webp" as const } };
    await expect(retainResearchQuotePicture(picture, Buffer.alloc(thumbnailBytes.length), home)).rejects.toThrow("Invalid retained");
    await Promise.all([
      retainResearchQuotePicture(picture, thumbnailBytes, home),
      retainResearchQuotePicture(picture, thumbnailBytes, home),
    ]);
    const path = join(home, ".local", "state", "vera", "research-quote-pictures", RESEARCH_PROJECT, revisionId,
      picture.original.sha256);
    expect(await readFile(path)).toEqual(thumbnailBytes);
    expect(await readRetainedResearchQuotePicture(picture, home)).toEqual(thumbnailBytes);
    await writeFile(path, Buffer.alloc(thumbnailBytes.length));
    expect(await readRetainedResearchQuotePicture(picture, home)).toBeNull();
  });
});

describe("protected Research clip insertion", () => {
  it("refuses forged or stale Footage replacement and checks both authorizations before resolving any media", async () => {
    const h = await researchBrowserRequests({
      projectId: TIMELINE_PROJECT, mediaRoot: "/unused", python: "/unused", cwd: "/unused",
    });
    const { doc: document } = researchStashFixture(false);
    document.projectId = TIMELINE_PROJECT;
    const row = researchOccurrence(886500, false);
    document.activeDraft.blocks = [row];
    const head = { document, revision: 1, digest: `sha256:${"a".repeat(64)}` };
    const body = { timelineProjectId: TIMELINE_PROJECT, researchProjectId: RESEARCH_PROJECT,
      clipId: RESEARCH_CLIP, clipVersion: researchCandidate().version, expectedRevision: head.revision,
      expectedDigest: head.digest, expectedRowEditRevision: 0, clientMutationId: randomUUID(),
      target: { rowId: row.id, rowVersion: row.version, placementId: row.id, payloadId: row.payload.payloadId } };
    const post = (value: unknown) => h.read("research-replace", { method: "POST", body: value });
    expect((await post({ ...body, binding: {} })).status).toBe(400);
    expect((await post({ ...body, document: head.document })).status).toBe(400);
    expect(h.authorizeTimelineProject).not.toHaveBeenCalled();
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await post(body)).status).toBe(403);
    expect(h.projects).not.toHaveBeenCalled();
    h.projects.mockResolvedValueOnce(Response.json({ ...head, revision: head.revision + 1 }));
    expect((await post(body)).status).toBe(409);
    expect(h.fake.calls).toHaveLength(0);
    h.fake.state.visible = false;
    h.projects.mockResolvedValueOnce(Response.json(head));
    expect((await post(body)).status).toBe(403);
    h.fake.state.visible = true;
    h.projects.mockResolvedValueOnce(Response.json(head));
    expect((await post({ ...body, clipVersion: body.clipVersion + 1 })).status).toBe(409);
    expect(h.projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
    const forged = createHmac("sha256", Buffer.from(h.sessionProof, "hex")).update(JSON.stringify([
      "vera-footage-undo", "http://127.0.0.1:38429", TIMELINE_PROJECT, 0, head.digest,
    ])).digest("hex");
    expect((await h.read("research-replace/undo", { method: "POST", body: {
      timelineProjectId: TIMELINE_PROJECT, expectedRevision: head.revision, expectedDigest: head.digest,
      clientMutationId: randomUUID(), originalRevision: 0, undoProof: forged,
    } })).status).toBe(409);
  });

  function insertionFixture() {
    const document = researchStashFixture(false).doc;
    document.projectId = TIMELINE_PROJECT;
    const first = researchNote(880100);
    const second = researchNote(880200);
    for (const row of [first, second]) {
      delete row.plainDirection;
      row.tokens.forEach((token) => { token.spoken = true; });
    }
    document.activeDraft.blocks = [first, second];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const candidate = researchCandidate();
    const common = { timelineProjectId: TIMELINE_PROJECT, document,
      researchProjectId: RESEARCH_PROJECT, clipId: RESEARCH_CLIP,
      clipVersion: candidate.version, expectedDocumentRevision: document.rowEditRevision ?? 0 };
    const gap = { kind: "gap", destination: { sectionId: null, afterRowId: first.id, beforeRowId: second.id } };
    const selected = { kind: "selected_words", rowId: first.id, expectedRowVersion: first.version,
      expectedSequenceVersion: first.primaryVisualSequence!.version,
      startTokenId: first.tokens[0]!.id, endTokenId: first.tokens[0]!.id };
    return { document, common, gap, selected, first, second };
  }

  it("refetches exact clip and independently authorizes both projects for gap and selected words", async () => {
    const h = await researchBrowserRequests();
    const f = insertionFixture();
    const post = (body: unknown) => h.read("research-insert", { method: "POST", body });
    const original = structuredClone(f.document);
    const gap = await post({ ...f.common, placement: f.gap });
    expect(gap.status).toBe(200);
    const added = await gap.json() as CommandResult;
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.activeDraft.blocks.map((item) => item.id)).toEqual([
      f.first.id, expect.any(String), f.second.id,
    ]);
    expect(added.document.activeDraft.blocks[1]).toMatchObject({ type: "visual_only",
      researchClip: { clipId: RESEARCH_CLIP, researchProjectId: RESEARCH_PROJECT } });
    expect(added.document.rowEditRevision).toBe(1);
    const words = await post({ ...f.common, placement: f.selected });
    expect(words.status).toBe(200);
    const selected = await words.json() as CommandResult;
    expect(selected.ok, JSON.stringify(selected.diagnostics)).toBe(true);
    const row = selected.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(row.primaryVisualSequence!.slots.some((slot) => slot.kind === "content" &&
      slot.payload.kind === "visual" && slot.payload.researchClip?.clipId === RESEARCH_CLIP)).toBe(true);
    expect(f.document).toEqual(original);
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(2);
    expect(h.authorizeTimelineProject).toHaveBeenNthCalledWith(1, TIMELINE_PROJECT, "edit_document");
    expect(h.authorizeTimelineProject).toHaveBeenNthCalledWith(2, TIMELINE_PROJECT, "edit_document");
    expect(h.fake.calls.map(({ pathname }) => pathname)).toEqual([
      "/api/projects", `/api/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}`,
      "/api/projects", `/api/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}`,
    ]);
    expect(h.projects).not.toHaveBeenCalled();
  });

  it("refuses forged source, stale version, wrong project and unsafe browser/session without Research read", async () => {
    const h = await researchBrowserRequests();
    const f = insertionFixture();
    const valid = { ...f.common, placement: f.selected };
    const insert = (body: unknown, opts: Parameters<typeof h.read>[1] = {}) =>
      h.read("research-insert", { method: "POST", body, ...opts });
    for (const body of [
      { ...valid, candidate: researchCandidate() },
      { ...valid, source: { secret: "forged" } },
      { ...valid, placement: { ...f.selected, frameBinding: { startFrame: 1 } } },
      { ...valid, placement: { ...f.gap, destination: { ...f.gap.destination, extra: 1 } } },
      { ...valid, document: { ...f.document, projectId: randomUUID() } },
      { ...valid, expectedDocumentRevision: "0" },
    ]) expect((await insert(body)).status).toBe(400);
    expect((await insert(valid, { session: "f".repeat(64) })).status).toBe(401);
    expect((await insert(valid, { origin: "http://127.0.0.1:9999" })).status).toBe(403);
    expect((await insert(valid, { site: "cross-site" })).status).toBe(403);
    expect((await h.read("research-insert", { method: "GET" })).status).toBe(404);
    const otherProject = randomUUID();
    const otherTimeline = await insert({ ...valid, timelineProjectId: otherProject,
      document: { ...f.document, projectId: otherProject } });
    expect(otherTimeline.status).toBe(403);
    expect(h.fake.calls).toHaveLength(0);
    const crossResearch = await insert({ ...valid, researchProjectId: randomUUID() });
    expect(crossResearch.status).toBe(403);
    h.fake.state.visible = false;
    const revoked = await insert(valid);
    expect(revoked.status).toBe(403);
    h.fake.state.visible = true;
    const stale = await insert({ ...valid, clipVersion: valid.clipVersion + 1 });
    const refusal = await stale.json() as CommandResult;
    expect(stale.status).toBe(200);
    expect(refusal.ok).toBe(false);
    expect(refusal.document).toEqual(f.document);
    expect(refusal.diagnostics[0]?.code).toBe("RESEARCH_CLIP_STALE");
    expect(JSON.stringify(refusal)).not.toContain(RESEARCH_SECRET);
    expect(h.fake.calls).toHaveLength(4);
  });

  it("allows a viewer to read catalog but refuses insertion without Timeline edit permission", async () => {
    const h = await researchBrowserRequests();
    h.authorizeTimelineProject.mockImplementation((_id, action) => action === "edit_document"
      ? Promise.reject(new ProjectAuthError("action_not_allowed", 403)) : Promise.resolve());
    expect((await h.read(`research/${TIMELINE_PROJECT}/projects`)).status).toBe(200);
    const f = insertionFixture();
    const insertion = await h.read("research-insert", { method: "POST", body: {
      ...f.common, placement: f.selected,
    } });
    expect(insertion.status).toBe(403);
    expect(h.fake.calls).toHaveLength(1); // The protected insert must not touch Research.
    expect(h.authorizeTimelineProject).toHaveBeenNthCalledWith(2, TIMELINE_PROJECT, "edit_document");
  });
});

describe("development QA service bootstrap and shutdown", () => {
  it("protects visual commands and projections with the same browser session and exact envelopes", async () => {
    const origin = "http://127.0.0.1:38429";
    const projects = vi.fn(() => Promise.resolve(Response.json({ error: "unexpected_project_route" }, { status: 500 })));
    const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects);
    const document = structuredClone(sourceFixture.document);
    const row = document.activeDraft.blocks.find((block) => block.type === "narration");
    if (!row?.primaryVisualSequence || row.tokens.length < 1) throw new Error("missing visual fixture row");
    const command = {
      kind: "add_visual_on_selection", blockId: row.id, slotId: randomUUID(), payloadId: randomUUID(),
      startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id, visualType: "need_to_find",
    };
    const request = async (path: string, body: unknown, opts: {
      origin?: string; session?: string; site?: string; launch?: string;
    } = {}) => await host.handle(new Request(`${origin}/authoring/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": opts.site ?? "same-origin", Origin: opts.origin ?? origin,
        ...(opts.session ? { "X-VERA-Session": opts.session } : {}),
        ...(opts.launch ? { "X-VERA-Launch": opts.launch } : {}),
      },
      body: JSON.stringify(body),
    })) as Response;
    const session = await request("session", {}, { launch: host.launchCode });
    expect(session.status).toBe(200);
    const { sessionProof } = await session.json() as { sessionProof: string };
    const valid = { document, command, expectedSequenceVersion: row.primaryVisualSequence.version };
    for (const path of ["command", "projection"]) {
      const envelope = path === "command" ? valid : { document };
      expect((await request(path, envelope)).status).toBe(401);
      expect((await request(path, envelope, { session: "a".repeat(64) })).status).toBe(401);
      expect((await request(path, envelope, { origin: "http://127.0.0.1:10", session: sessionProof })).status).toBe(403);
      expect((await request(path, envelope, { site: "cross-site", session: sessionProof })).status).toBe(403);
    }
    const malformed = [
      { ...valid, expectedSequenceVersion: "0" },
      { ...valid, expectedSequenceVersion: -1 },
      { ...valid, expectedSequenceVersion: 1.2 },
      { document, command },
      { ...valid, splitProof: "f".repeat(64) },
      { ...valid, command: { ...command, visualType: "footage" } },
      { ...valid, command: { ...command, extra: true } },
      { ...valid, command: { ...command, kind: "arbitrary_visual" } },
      { ...valid, command: { kind: "change_visual_type", blockId: row.id,
        slotId: command.slotId, to: { type: "need_to_find", source: { secret: true } } } },
    ];
    for (const envelope of malformed) {
      const response = await request("command", envelope, { session: sessionProof });
      expect(response.status, JSON.stringify(envelope.command)).toBe(400);
    }
    const noDocument = await request("projection", { document: {} }, { session: sessionProof });
    expect(noDocument.status).toBe(400);
    const forgedOptions = await request("projection", { document, options: { secret: true } }, { session: sessionProof });
    expect(forgedOptions.status).toBe(400);
    const projection = await request("projection", { document }, { session: sessionProof });
    expect(projection.status).toBe(200);
    const projectionBody = await projection.json() as { projection: ReturnType<typeof projectPrimarySequenceV2> };
    expect(projectionBody.projection).toEqual(projectPrimarySequenceV2(document));
    expect(projectionBody.projection.rows.flatMap((item) => item.cards).map((card) => card.startTokenIndex)
      .filter((item): item is number => item !== null)).toEqual(
        [...projectionBody.projection.rows.flatMap((item) => item.cards).map((card) => card.startTokenIndex)
          .filter((item): item is number => item !== null)].sort((a, b) => a - b),
      );
    expect(JSON.stringify(projectionBody)).not.toContain(privateToken);
    const applied = await request("command", valid, { session: sessionProof });
    expect(applied.status).toBe(200);
    const outcome = await applied.json() as { ok: boolean; document: ScriptDocumentV2; diagnostics: Array<{ code: string }> };
    expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true);
    const stale = await request("command", { ...valid, document: outcome.document }, { session: sessionProof });
    expect(stale.status).toBe(200);
    expect((await stale.json() as { diagnostics: Array<{ code: string }> }).diagnostics[0]?.code).toBe("SEQUENCE_VERSION_STALE");
    const changed = await request("command", { document: outcome.document,
      expectedSequenceVersion: row.primaryVisualSequence.version + 1,
      command: { kind: "change_visual_type", blockId: row.id, slotId: command.slotId,
        to: { type: "onscreen_placeholder" } },
    }, { session: sessionProof });
    expect(changed.status).toBe(200);
    const changedBody = await changed.json() as { ok: boolean; document: ScriptDocumentV2;
      diagnostics: Array<{ code: string }> };
    expect(changedBody.ok, JSON.stringify(changedBody.diagnostics)).toBe(true);
    const deleted = await request("command", { document: changedBody.document,
      expectedSequenceVersion: row.primaryVisualSequence.version + 2,
      command: { kind: "delete_visual", blockId: row.id, slotId: command.slotId },
    }, { session: sessionProof });
    expect(deleted.status).toBe(200);
    const deletedBody = await deleted.json() as { ok: boolean; diagnostics: Array<{ code: string }> };
    expect(deletedBody.ok, JSON.stringify(deletedBody.diagnostics)).toBe(true);
    expect(projects).not.toHaveBeenCalled();
  });
  it("authorizes exact move/Attach commands, checks source sequence and preserves refusals", async () => {
    const { document, source, narrated } = pictureMoveFixture();
    const { request, authorized, projects } = await authoringRequests();
    const slotId = source.primaryVisualSequence!.slots[0]!.id;
    const command = { kind: "move_visual_to_row", blockId: source.id, slotId,
      destinationBlockId: narrated.id };
    const envelope = { document, command, expectedSequenceVersion: 1 };
    for (const path of ["command", "projection"]) {
      const body = path === "command" ? envelope : { document };
      expect((await request(path, body)).status).toBe(401);
      expect((await authorized(path, body, { session: "f".repeat(64) })).status).toBe(401);
      expect((await authorized(path, body, { origin: "http://127.0.0.1:38430" })).status).toBe(403);
      expect((await authorized(path, body, { site: "cross-site" })).status).toBe(403);
    }
    for (const bad of [
      { ...envelope, command: { ...command, unexpected: true } },
      { ...envelope, command: { ...command, destinationBlockId: "not-uuid" } },
      { ...envelope, command: { ...command, blockId: "not-uuid" } },
      { ...envelope, command: { ...command, slotId: "" } },
      { ...envelope, command: { ...command, expectedDestinationRowVersion: "1" } },
      { ...envelope, command: { ...command, expectedDestinationRowVersion: -1 } },
      { ...envelope, expectedSequenceVersion: undefined },
      { ...envelope, expectedSequenceVersion: 1, splitProof: "f".repeat(64) },
    ]) expect((await authorized("command", bad)).status).toBe(400);
    expect((await authorized("visual-command", envelope)).status).toBe(400); // No broad /visual-command bypass.
    for (const refused of [
      await commandResult(await authorized("command", { ...envelope, expectedSequenceVersion: 0 })),
      await commandResult(await authorized("command", { ...envelope, command: { ...command, blockId: randomUUID() } })),
      await commandResult(await authorized("command", { ...envelope, command: { ...command, destinationBlockId: randomUUID() } })),
    ]) {
      expect(refused.ok).toBe(false);
      expect(refused.document).toEqual(document);
    }
    const moved = await commandResult(await authorized("command", envelope));
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expect(moved.evidence).toMatchObject({ kind: "move_visual_to_row", blockIds: [source.id, narrated.id] });
    const destinationAfter = moved.document.activeDraft.blocks.find((row) => row.id === narrated.id) as NarrationBlockV2;
    expect(destinationAfter.unattachedVisuals?.[0]?.slotId).toBe(slotId);
    expect(destinationAfter.unattachedVisuals?.[0]?.payload).toEqual((source.primaryVisualSequence!.slots[0] as { payload: unknown }).payload);
    expect(moved.document.activeDraft.blocks.find((row) => row.id === source.id)).not.toEqual(source);

    const attach = { kind: "attach_visual_to_words", blockId: narrated.id, slotId,
      startTokenId: narrated.tokens[0]!.id, endTokenId: narrated.tokens[0]!.id };
    for (const bad of [
      { ...attach, missingToken: true }, { ...attach, endTokenId: "invalid" },
      { ...attach, startTokenId: undefined }, { ...attach, slotId: randomUUID(), extras: "no" },
    ]) expect((await authorized("command", {
      document: moved.document, command: bad, expectedSequenceVersion: destinationAfter.primaryVisualSequence!.version,
    })).status).toBe(400);
    const stale = await commandResult(await authorized("command", {
      document: moved.document, command: attach, expectedSequenceVersion: 1,
    }));
    expect(stale).toMatchObject({ ok: false, document: moved.document });
    expect(stale.diagnostics[0]?.code).toBe("SEQUENCE_VERSION_STALE");
    const attached = await commandResult(await authorized("command", {
      document: moved.document, command: attach, expectedSequenceVersion: destinationAfter.primaryVisualSequence!.version,
    }));
    expect(attached.ok, JSON.stringify(attached.diagnostics)).toBe(true);
    expect(attached.evidence?.kind).toBe("attach_visual_to_words");
    const attachedRow = attached.document.activeDraft.blocks.find((row) => row.id === narrated.id) as NarrationBlockV2;
    expect(attachedRow.unattachedVisuals ?? []).toHaveLength(0);
    expect(projects).not.toHaveBeenCalled();
  });

  it("projects and saves only eligible exact music cue matches through the row command", async () => {
    const { document, source, blank } = pictureMoveFixture();
    const { authorized } = await authoringRequests();
    const payloadId = randomUUID();
    const added = await commandResult(await authorized("command", {
      document, expectedRowEditRevision: 0,
      command: { kind: "add_visual_to_wordless_row", rowId: blank.id, payloadId,
        slotId: randomUUID(), visualType: "onscreen_placeholder" },
    }));
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    const cue = (rowId: string) => ({
      id: randomUUID(), startRowId: rowId, endRowId: rowId,
      source: { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
        contentHash: `sha256:${"b".repeat(64)}` },
      settings: { gainDb: -12 },
      timing: { sourceInFrame: 12, sourceOutFrame: 84,
        timelineIn: { kind: "row_edge" as const, blockId: rowId, edge: "start" as const } },
    });
    const eligible = cue(blank.id);
    const outside = cue(source.id);
    const saved = { ...added.document, rowAudioSpans: [eligible, outside] };
    const command = { kind: "set_visual_only_audio_match", rowId: blank.id, payloadId, cueId: eligible.id };
    const envelope = { document: saved, expectedRowEditRevision: 1, command };
    const response = await authorized("projection", { document: saved });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ projection: { visualAudioMatches: [{
      rowId: blank.id, payloadId, matchedCueId: null,
      choices: [{ cueId: eligible.id, ordinal: 1, durationFrames: 72 }],
    }] } });
    for (const bad of [outside.id, randomUUID()]) {
      const refused = await commandResult(await authorized("command", { ...envelope, command: { ...command, cueId: bad } }));
      expect(refused).toMatchObject({ ok: false, document: saved });
      expect(refused.diagnostics[0]?.code).toBe("VISUAL_AUDIO_MATCH_INVALID");
    }
    const stale = await commandResult(await authorized("command", { ...envelope, expectedRowEditRevision: 0 }));
    expect(stale).toMatchObject({ ok: false, document: saved });
    expect(stale.diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    const matched = await commandResult(await authorized("command", envelope));
    expect(matched.ok, JSON.stringify(matched.diagnostics)).toBe(true);
    expect(matched.document.activeDraft.blocks.find((row) => row.id === blank.id)).toMatchObject({
      visualOnlyTiming: { durationOverrideMs: 4000, matchAudioDuration: { cueId: eligible.id } },
    });
    expect(matched.document.rowAudioSpans).toEqual(saved.rowAudioSpans);
    const cleared = await commandResult(await authorized("command", { document: matched.document,
      expectedRowEditRevision: 2, command: { ...command, cueId: null } }));
    expect(cleared.ok, JSON.stringify(cleared.diagnostics)).toBe(true);
    expect(cleared.diagnostics).toContainEqual(expect.objectContaining({ code: "VISUAL_AUDIO_MATCH_CLEARED" }));
    expect(cleared.document.activeDraft.blocks.find((row) => row.id === blank.id)).toMatchObject({
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    });
    // A relationship change can leave a still referring to a removed cue.
    // The author must be able to clear that stale match without weakening
    // validation for unrelated commands or structurally invalid documents.
    const orphaned = { ...matched.document, rowAudioSpans: [outside] };
    const repair = { document: orphaned, expectedRowEditRevision: 2,
      command: { ...command, cueId: null } };
    expect((await authorized("command", { ...repair, command })).status).toBe(400);
    expect((await authorized("command", { ...repair,
      document: { ...orphaned, schemaVersion: "invalid" } })).status).toBe(400);
    const staleRepair = await commandResult(await authorized("command", { ...repair, expectedRowEditRevision: 1 }));
    expect(staleRepair).toMatchObject({ ok: false, document: orphaned });
    expect(staleRepair.diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    const repaired = await commandResult(await authorized("command", repair));
    expect(repaired.ok, JSON.stringify(repaired.diagnostics)).toBe(true);
    expect(repaired.document.rowAudioSpans).toEqual([outside]);
    expect(repaired.document.activeDraft.blocks.find((row) => row.id === blank.id)).toMatchObject({
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    });
    expect(repaired.diagnostics).toContainEqual(expect.objectContaining({ code: "VISUAL_AUDIO_MATCH_CLEARED" }));
  });

  it("routes wordless add, reorder, Hold and move through exact row revisions and model refusals", async () => {
    const { document, source, blank } = pictureMoveFixture();
    const { authorized, projects } = await authoringRequests();
    const firstPayloadId = randomUUID();
    const secondPayloadId = randomUUID();
    const first = { kind: "add_visual_to_wordless_row", rowId: blank.id,
      payloadId: firstPayloadId, slotId: randomUUID(), visualType: "onscreen_placeholder" };
    const firstEnvelope = { document, command: first, expectedRowEditRevision: 0 };
    for (const bad of [
      { ...firstEnvelope, expectedRowEditRevision: undefined },
      { ...firstEnvelope, expectedSequenceVersion: 0 },
      { ...firstEnvelope, extra: true },
      { ...firstEnvelope, command: { ...first, unexpected: true } },
      { ...firstEnvelope, command: { ...first, rowId: "not-a-uuid" } },
      { ...firstEnvelope, command: { ...first, slotId: "" } },
      { ...firstEnvelope, command: { ...first, visualType: "footage" } },
      { ...firstEnvelope, expectedRowEditRevision: -1 },
      { ...firstEnvelope, expectedRowEditRevision: 1.5 },
    ]) expect((await authorized("command", bad)).status).toBe(400);
    const added = await commandResult(await authorized("command", firstEnvelope));
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    const wordless = added.document.activeDraft.blocks.find((row) => row.id === blank.id);
    expect(wordless).toMatchObject({ type: "visual_only", payload: { payloadId: firstPayloadId },
      visualOnlyTiming: { durationOverrideMs: 4000 } });
    const staleRow = await commandResult(await authorized("command", {
      document: added.document, command: { ...first, payloadId: randomUUID(), slotId: randomUUID() }, expectedRowEditRevision: 0,
    }));
    expect(staleRow).toMatchObject({ ok: false, document: added.document });
    expect(staleRow.diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    const second = await commandResult(await authorized("command", {
      document: added.document, expectedRowEditRevision: 1,
      command: { ...first, payloadId: secondPayloadId, slotId: randomUUID(), visualType: "need_to_find" },
    }));
    expect(second.ok, JSON.stringify(second.diagnostics)).toBe(true);
    const wrongOrder = await commandResult(await authorized("command", {
      document: second.document, expectedRowEditRevision: 2,
      command: { kind: "reorder_visual_only", rowId: blank.id, payloadIds: [firstPayloadId, firstPayloadId] },
    }));
    expect(wrongOrder).toMatchObject({ ok: false, document: second.document });
    const reordered = await commandResult(await authorized("command", {
      document: second.document, expectedRowEditRevision: 2,
      command: { kind: "reorder_visual_only", rowId: blank.id, payloadIds: [secondPayloadId, firstPayloadId] },
    }));
    expect(reordered.ok, JSON.stringify(reordered.diagnostics)).toBe(true);
    const held = await commandResult(await authorized("command", {
      document: reordered.document, expectedRowEditRevision: 3,
      command: { kind: "set_visual_only_hold", rowId: blank.id, payloadId: firstPayloadId, holdSeconds: 6 },
    }));
    expect(held.ok, JSON.stringify(held.diagnostics)).toBe(true);
    const invalidHold = await commandResult(await authorized("command", {
      document: held.document, expectedRowEditRevision: 4,
      command: { kind: "set_visual_only_hold", rowId: blank.id, payloadId: firstPayloadId, holdSeconds: -2 },
    }));
    expect(invalidHold).toMatchObject({ ok: false, document: held.document });
    expect(invalidHold.diagnostics[0]?.code).toBe("VISUAL_HOLD_INVALID");
    const oldProjection = await authorized("projection", { document: held.document });
    expect(oldProjection.status).toBe(200);
    expect((await oldProjection.json() as { projection: unknown }).projection)
      .toEqual(projectPrimarySequenceV2(held.document));

    const move = { kind: "move_wordless_visual", sourceRowId: blank.id,
      payloadId: secondPayloadId, destinationRowId: source.id, destinationSlotId: randomUUID(),
      expectedDestinationSequenceVersion: source.primaryVisualSequence!.version };
    for (const bad of [
      { ...move, destinationRowId: "bad-id" },
      { ...move, expectedDestinationSequenceVersion: -1 },
      { ...move, strange: "secret" },
    ]) expect((await authorized("command", {
      document: held.document, expectedRowEditRevision: 4, command: bad,
    })).status).toBe(400);
    for (const bad of [
      { ...move, destinationRowId: randomUUID() },
      { ...move, sourceRowId: randomUUID() },
      { ...move, expectedDestinationSequenceVersion: source.primaryVisualSequence!.version + 1 },
    ]) {
      const refused = await commandResult(await authorized("command", {
        document: held.document, expectedRowEditRevision: 4, command: bad,
      }));
      expect(refused.ok).toBe(false);
      expect(refused.document).toEqual(held.document);
    }
    const moved = await commandResult(await authorized("command", {
      document: held.document, expectedRowEditRevision: 4, command: move,
    }));
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const receiving = moved.document.activeDraft.blocks.find((row) => row.id === source.id) as NarrationBlockV2;
    expect(receiving.unattachedVisuals?.[0]?.payload).toMatchObject({ payloadId: secondPayloadId });
    expect(moved.document.activeDraft.blocks.find((row) => row.id === blank.id)).toMatchObject({
      type: "visual_only", payload: { payloadId: firstPayloadId }, visualOnlyTiming: { durationOverrideMs: 6000 },
    });
    expect(projects).not.toHaveBeenCalled();
  });

  it("requires the destination wordless row revision when moving a narrated visual", async () => {
    const { document, source, blank } = pictureMoveFixture();
    const { authorized } = await authoringRequests();
    const originalSlot = source.primaryVisualSequence!.slots[0]!;
    if (originalSlot.kind !== "content") throw new Error("missing visual source");
    // This move deliberately uses a source-free picture. The model separately
    // refuses untrimmed footage to a wordless hold rather than guessing timing.
    originalSlot.payload = { kind: "visual", payloadId: randomUUID(), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Harbour" }, sourceUsage: null,
      audioPolicy: "mute", framingPolicy: "contain" };
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const added = await commandResult(await authorized("command", {
      document, expectedRowEditRevision: 0, command: { kind: "add_visual_to_wordless_row",
        rowId: blank.id, payloadId: randomUUID(), slotId: randomUUID(), visualType: "onscreen_placeholder" },
    }));
    expect(added.ok).toBe(true);
    const target = added.document.activeDraft.blocks.find((row) => row.id === blank.id);
    if (target?.type !== "visual_only") throw new Error("expected visual-only destination");
    const command = { kind: "move_visual_to_row", blockId: source.id, slotId: originalSlot.id,
      destinationBlockId: blank.id };
    for (const malformed of [{ ...command, expectedDestinationRowVersion: "2" },
      { ...command, expectedDestinationRowVersion: -1 }, { ...command, nonsense: "extra" }]) {
      expect((await authorized("command", { document: added.document, command: malformed,
        expectedSequenceVersion: source.primaryVisualSequence!.version })).status).toBe(400);
    }
    for (const staleVersion of [undefined, target.version - 1, target.version + 1]) {
      const refused = await commandResult(await authorized("command", {
        document: added.document, expectedSequenceVersion: source.primaryVisualSequence!.version,
        command: { ...command, ...(staleVersion === undefined ? {} : { expectedDestinationRowVersion: staleVersion }) },
      }));
      expect(refused.ok).toBe(false);
      expect(refused.document).toEqual(added.document);
      expect(refused.diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    }
    const moved = await commandResult(await authorized("command", {
      document: added.document, expectedSequenceVersion: source.primaryVisualSequence!.version,
      command: { ...command, expectedDestinationRowVersion: target.version },
    }));
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const receiving = moved.document.activeDraft.blocks.find((row) => row.id === blank.id);
    expect(receiving).toMatchObject({ type: "visual_only", additionalVisuals: [{
      payload: { payloadId: originalSlot.payload.payloadId }, visualOnlyTiming: { durationOverrideMs: 4000 },
    }] });
  });
  it("authenticates only trusted bearer identities through existing API and authorization service", async () => {
    const config = await setup();
    const h = infra();
    const server = await startQaServer(config, h);
    running.push(server);
    // Startup itself reads the database once for live-collaboration recovery;
    // what matters below is that a forged request never reaches it.
    h.connect.mockClear();
    expect(server.server.address()).toMatchObject({ address: "127.0.0.1", port: config.port });
    const url = `http://127.0.0.1:${config.port}/v1/projects/${randomUUID()}/document`;
    const forged = await fetch(url, { headers: { "X-Test-Suite-Identity": subject,
      "X-Forwarded-User": subject, "X-Role": "producer" } });
    expect(forged.status).toBe(401);
    expect(h.connect).not.toHaveBeenCalled();
    const verified = await fetch(url, { headers: { Authorization: `Bearer ${privateToken}`,
      "X-Test-Suite-Identity": "different-user", "X-Role": "admin" } });
    expect(verified.status).toBe(403); // Valid actor but not a project member.
    expect(h.connect).toHaveBeenCalled();
    expect(h.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO vera_identity_actors"),
      expect.arrayContaining(["urn:vera:stt:development-qa", subject]));
    const commentUrl = `http://127.0.0.1:${config.port}/v1/projects/${randomUUID()}/comments`;
    expect((await fetch(commentUrl, { headers: { "X-Test-Suite-Identity": subject } })).status).toBe(401);
    expect((await fetch(commentUrl, { headers: { Authorization: `Bearer ${privateToken}` } })).status).toBe(403);
    expect((await fetch(`${commentUrl}/operations`, { method: "POST", headers: {
      Authorization: `Bearer ${privateToken}`, "Content-Type": "application/json",
    }, body: "{}" })).status).toBe(400);
    const extrasUrl = `http://127.0.0.1:${config.port}/v1/projects/${randomUUID()}/document/extras-operations`;
    expect((await fetch(extrasUrl, { method: "POST", headers: {
      "Content-Type": "application/json", "X-Forwarded-User": "producer",
    }, body: "{}" })).status).toBe(401);
    expect((await fetch(extrasUrl, { method: "POST", headers: {
      Authorization: `Bearer ${privateToken}`, "Content-Type": "application/json",
    }, body: "{}" })).status).toBe(400); // Strict operation envelope; no backend bypass.
    const subtitleUrl = `http://127.0.0.1:${config.port}/v1/projects/${randomUUID()}` +
      `/subtitle-copies/${randomUUID()}`;
    expect((await fetch(subtitleUrl, { headers: { "X-Test-Suite-Identity": subject } })).status).toBe(401);
    expect((await fetch(subtitleUrl, { headers: { Authorization: `Bearer ${privateToken}` } })).status)
      .toBe(403); // Mounted route checks real project membership, no ambient Research bearer.
    expect((await fetch(subtitleUrl + "/revisions", {
      headers: { Authorization: `Bearer ${privateToken}` },
    })).status).toBe(403);
    expect((await fetch(subtitleUrl + "/derive", { method: "POST", headers: {
      Authorization: `Bearer ${privateToken}`, "Content-Type": "application/json",
    }, body: JSON.stringify({ expectedSourceDigest: "forged", clientMutationId: randomUUID(),
      expectedDocumentRevision: 0, expectedDocumentDigest: "forged", source: { secret: true } }) })).status)
      .toBe(400); // No caller-supplied source or Research credentials.
    expect((await fetch(subtitleUrl, { method: "DELETE", headers: {
      Authorization: `Bearer ${privateToken}` },
    })).status).toBe(404);
    const anonymousBuild = await fetch(`http://127.0.0.1:${config.port}/v1/projects/${randomUUID()}/builds`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    expect(anonymousBuild.status).toBe(401);
    const anonymousAgent = await fetch(`http://127.0.0.1:${config.port}/v1/agent/projects/${randomUUID()}/queue`);
    expect(anonymousAgent.status).toBe(401);
    await server.stop();
    await server.stop();
    expect(h.close).toHaveBeenCalledOnce();
    expect(server.server.listening).toBe(false);
  });

  it("routes the inspection request to scoped agent authentication without trusting its evidence kind", async () => {
    const config = await setup();
    const h = infra();
    const inspect = vi.fn(() => Promise.resolve(null));
    // A genuine adapter may be supplied by a trusted host, not by a request.
    // This QA host has none by default; neither route grants native authority.
    const server = await startQaServer(config, { ...h, evidenceInspector: { inspect } });
    running.push(server);
    const url = `http://127.0.0.1:${config.port}/v1/agent/projects/${randomUUID()}` +
      `/jobs/${randomUUID()}/leases/1/inspect`;
    const body = JSON.stringify({ stageKey: "verifying_timeline",
      receiptDigest: "sha256:" + "a".repeat(64), kind: "native_readback" });
    const anonymous = await fetch(url, { method: "POST", headers: {
      "Content-Type": "application/json",
    }, body });
    expect(anonymous.status).toBe(400);
    expect(inspect).not.toHaveBeenCalled();
    const forged = await fetch(url, { method: "POST", headers: {
      "Content-Type": "application/json", Authorization: `Bearer ${privateToken}`,
      "X-Agent-Credential-Version": "1",
    }, body: JSON.stringify({ stageKey: "verifying_timeline",
      receiptDigest: "sha256:" + "a".repeat(64) }) });
    expect(forged.status).toBe(401); // User token is not a paired agent token.
    expect(inspect).not.toHaveBeenCalled();
  });

  it("refuses missing identity before DB access and all unsafe bind/mode combinations", async () => {
    const config = await setup();
    const h = infra();
    await expect(startQaServer({ ...config, bindHost: "0.0.0.0" } as unknown as QaConfig, h))
      .rejects.toThrow(QaStartupRefusal);
    await expect(startQaServer({ ...config, deploymentMode: "hosted-release" } as unknown as QaConfig, h))
      .rejects.toThrow(QaStartupRefusal);
    await expect(startQaServer({ ...config, port: 0 }, h)).rejects.toThrow(QaStartupRefusal);
    await expect(startQaServer({ ...config, identityFile: `${config.identityFile}.missing` }, h))
      .rejects.toThrow(QaStartupRefusal);
    await expect(startQaServer({ ...config, authoringToken: randomBytes(32).toString("hex") }, h))
      .rejects.toThrow(QaStartupRefusal);
    expect(h.createPool).not.toHaveBeenCalled();
  });

  it("refuses failed migrations without binding and without revealing secrets", async () => {
    const config = await setup();
    const h = infra();
    h.migrate.mockRejectedValueOnce(new Error(`${privateToken} ${privateUrl}`));
    await expect(startQaServer(config, h)).rejects.toThrowError(new QaStartupRefusal());
    expect(h.close).toHaveBeenCalledOnce();
    const got = await fetch(`http://127.0.0.1:${config.port}/v1/projects`).catch(() => null);
    expect(got).toBeNull();
  });

  it("limits the browser identity to same-origin project and document routes", async () => {
    const config = await setup();
    const h = infra();
    const server = await startQaServer({ ...config, authoringToken: privateToken }, h);
    running.push(server);
    h.connect.mockClear();
    const origin = `http://127.0.0.1:${config.port}`;
    const route = `${origin}/authoring/projects/${randomUUID()}`;
    expect((await fetch(route)).status).toBe(403);
    expect((await fetch(route, { headers: {
      "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: "http://127.0.0.1:2",
    } })).status).toBe(403);
    expect((await fetch(route, { headers: {
      "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin,
    } })).status).toBe(401);
    const deniedSession = await fetch(`${origin}/authoring/session`, { method: "POST", headers: {
      "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin,
      "X-VERA-Launch": randomBytes(32).toString("hex"),
    } });
    expect(deniedSession.status).toBe(401);
    expect(await deniedSession.json()).toEqual({ error: "authoring_browser_required" });
    expect((await fetch(route + "/builds", { headers: {
      "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin,
    } })).status).toBe(404);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("refuses a competing listener and closes its database pool", async () => {
    const config = await setup();
    const first = infra();
    const app = await startQaServer(config, first);
    running.push(app);
    const other = infra();
    await expect(startQaServer(config, other)).rejects.toThrow(QaStartupRefusal);
    expect(other.close).toHaveBeenCalledOnce();
    expect(app.server.listening).toBe(true);
  });

  it("stops accepting requests and closes the pool on an idle database fault", async () => {
    const config = await setup();
    const h = infra();
    const app = await startQaServer(config, h);
    running.push(app);
    h.createPool.mock.calls[0]![1]();
    await vi.waitFor(() => { expect(h.close).toHaveBeenCalledOnce(); });
    expect(app.server.listening).toBe(false);
  });
});

describe("saved occurrence trim HTTP boundary", () => {
  function fixture() {
    const document = researchStashFixture().doc;
    document.projectId = TIMELINE_PROJECT;
    const first = researchOccurrence(880300);
    const sibling = researchOccurrence(880400);
    document.activeDraft.blocks = [first, sibling];
    const saved = checkedDocument(document, TIMELINE_PROJECT);
    const head = { projectId: TIMELINE_PROJECT, revision: 7, digest: saved.digest, document: saved.document };
    const body = { timelineProjectId: TIMELINE_PROJECT, expectedRevision: head.revision,
      expectedDigest: head.digest, expectedRowEditRevision: document.rowEditRevision ?? 0 };
    const command = { kind: "trim_research_clip", clipRowId: first.id, edge: "range", startFrame: 30, endFrame: 50 };
    return { head, body, first, sibling, command };
  }

  it("applies only the exact saved owner, retains immutable source and sibling, and refuses stale or malformed requests", async () => {
    const h = await researchBrowserRequests();
    const f = fixture();
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    const post = (body: unknown) => h.read("research-trim", { method: "POST", body });
    const response = await post({ ...f.body, command: f.command });
    expect(response.status).toBe(200);
    const result = await response.json() as { ok: boolean; document: ScriptDocumentV2 };
    expect(result.ok).toBe(true);
    expect(result.document.rowEditRevision).toBe(f.body.expectedRowEditRevision + 1);
    expect(result.document.activeDraft.blocks[0]).toMatchObject({
      id: f.first.id, version: f.first.version + 1, researchClip: f.first.researchClip,
      frameBinding: f.first.frameBinding, visualOnlyTiming: { selectedSourceRange: { startFrame: 30, durationFrames: 20 } },
    });
    expect(result.document.activeDraft.blocks[1]).toEqual(f.sibling);
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT, "edit_document");
    expect(h.projects).toHaveBeenCalledTimes(1);
    expect(h.fake.calls).toEqual([]);
    expect((await post({ ...f.body, expectedRevision: 6, command: f.command })).status).toBe(409);
    expect((await post({ ...f.body, expectedRowEditRevision: 19, command: f.command })).status).toBe(409);
    expect((await post({ ...f.body, command: { ...f.command, startFrame: 1 } })).status).toBe(200);
    expect(await (await post({ ...f.body, command: { ...f.command, startFrame: 1 } })).json()).toMatchObject({ ok: false });
    expect((await post({ ...f.body, command: { ...f.command, endFrame: 30 } })).status).toBe(400);
    expect((await post({ ...f.body, command: { ...f.command, frameBinding: f.first.frameBinding } })).status).toBe(400);
    expect((await post({ ...f.body, document: f.head.document, command: f.command })).status).toBe(400);
    expect((await post({ ...f.body, timelineProjectId: randomUUID(), command: f.command })).status).toBe(403);
    expect((await h.read("command", { method: "POST", body: { document: f.head.document, command: f.command } })).status).toBe(400);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await post({ ...f.body, command: f.command })).status).toBe(403);
    expect(f.head.document.activeDraft.blocks[0]).toEqual(f.first);
  });

  it("previews the exact bound primary payload against the saved revision", async () => {
    const h = await researchBrowserRequests();
    const { doc, first, row } = boundPrimaryFixture();
    doc.projectId = TIMELINE_PROJECT;
    const saved = checkedDocument(doc, TIMELINE_PROJECT);
    const head = { projectId: TIMELINE_PROJECT, revision: 7, digest: saved.digest, document: saved.document };
    h.projects.mockImplementation(() => Promise.resolve(Response.json(head)));
    const body = {
      timelineProjectId: TIMELINE_PROJECT, expectedRevision: head.revision,
      expectedDigest: head.digest, expectedRowEditRevision: doc.rowEditRevision ?? 0,
      command: { kind: "trim_research_clip", payloadId: first.payload.payloadId,
        edge: "range", startFrame: 30, endFrame: 50 },
    };
    const response = await h.read("research-trim", { method: "POST", body });
    expect(response.status).toBe(200);
    const result = await response.json() as { ok: boolean; document: ScriptDocumentV2 };
    expect(result.ok).toBe(true);
    expect(result.document.activeDraft.blocks[0]).toMatchObject({
      id: row.id, version: row.version + 1, unattachedVisuals: row.unattachedVisuals!,
      primaryVisualSequence: { slots: [{ payload: { sourceUsage: { sourceInFrame: 30 },
        selectedSourceRange: { startFrame: 30, durationFrames: 20 } } }] },
    });
    expect((await h.read("research-trim", { method: "POST", body: { ...body, expectedRevision: 6 } })).status).toBe(409);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.read("research-trim", { method: "POST", body })).status).toBe(403);

  });

  it("reads only matched active published English cues after both authorization checks", async () => {
    const h = await researchBrowserRequests();
    const f = fixture();
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    const read = () => h.read("research-trim-timing", { method: "POST", body: { ...f.body, clipRowId: f.first.id } });
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ cues: [
      { startMs: 1000, endMs: 2000, text: "First caption" },
      { startMs: 2000, endMs: 4000, text: "Second caption" },
    ] });
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT, "view_document");
    expect(h.projects).toHaveBeenCalledTimes(2);
    expect(h.fake.calls.map(c => c.pathname)).toEqual([
      "/api/projects", `/api/projects/${RESEARCH_PROJECT}/videos/${f.first.researchClip!.catalogVideoId}/transcript`,
    ]);
    h.projects.mockResolvedValueOnce(Response.json(f.head))
      .mockResolvedValueOnce(Response.json({ ...f.head, revision: 8 }));
    expect((await read()).status).toBe(409);
    h.projects.mockResolvedValueOnce(Response.json(f.head))
      .mockResolvedValueOnce(Response.json({ error: "action_not_allowed" }, { status: 403 }));
    expect((await read()).status).toBe(403);
    h.fake.state.transcriptVersion = 5;
    expect(await (await read()).json()).toEqual({ cues: null });
    h.fake.state.transcriptVersion = 4;
    h.fake.state.transcriptProject = randomUUID();
    expect(await (await read()).json()).toEqual({ cues: null });
    h.fake.state.visible = false;
    expect((await read()).status).toBe(403);
    h.fake.state.visible = true;
    h.fake.state.failStatus = 404;
    expect(await (await read()).json()).toEqual({ cues: null });
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await read()).status).toBe(403);
  });
});

describe("range-aware Library footage counts from verified pinned-trim evidence (#919)", () => {
  // Frame f of the cut sits at firstFrame + f * frameDuration seconds on the cut's alignment-audio
  // clock. The origin is not zero and the rate is fractional (24000/1001), so no millisecond or
  // package-local guess reproduces these edges: frame 1 starts at 0.54221 s, frame 3 at 0.625625 s,
  // frame 5 at 0.70904 s and frame 8 ends at 0.83421 s. The origin 12012/24000 is exactly the first
  // frame boundary at or after the pin's logged export start (500 ms), which is what proves that this
  // clock and the logged player-time bounds share one timebase.
  const clock = {
    schemaVersion: 1, transcriptVersionId: researchId(919001),
    trackId: researchCandidate().selection.trackId, trackVersion: researchCandidate().selection.transcriptVersion,
    trackContentSha256: "a".repeat(64), alignmentFingerprint: "b".repeat(64),
    alignmentAudioSha256: `sha256:${"c".repeat(64)}`,
    firstFrame: { numerator: 12012, denominator: 24000 },
    frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8, mediaSha256: "d".repeat(64),
  };
  const OLD_VERSION = 2;
  const MEDIA = researchId(710008);
  const binding = { clipId: RESEARCH_CLIP, clipVersion: OLD_VERSION, mediaReferenceId: MEDIA, loggedStartFrame: 0, loggedEndFrame: 8 };
  const range = (startMs: number, endMs: number) =>
    ({ exportStartMs: startMs, exportEndMs: endMs, transcriptStartMs: startMs, transcriptEndMs: endMs });

  type Segment = { startMs: number; endMs: number };
  /** A transcript workspace that Research would serve for the pinned track, consistent with the clock. */
  function transcript(overrides: { fingerprint?: string; segments?: Segment[] } = {}) {
    const pin = researchCandidate();
    const [first = { startMs: 542, endMs: 650 }, last = { startMs: 650, endMs: 792 }, ...more] = overrides.segments ?? [];
    return {
      schemaVersion: 1, catalogState: "active_verified", transcriptVersionId: clock.transcriptVersionId,
      projectId: pin.projectId, catalogVideoId: pin.catalogVideoId, youtubeVideoId: pin.video.youtubeVideoId,
      english: {
        track: { id: pin.selection.trackId, version: pin.selection.transcriptVersion, videoId: pin.video.youtubeVideoId,
          contentSha256: clock.trackContentSha256, alignment: { fingerprint: overrides.fingerprint ?? clock.alignmentFingerprint,
            audio: { hash: clock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 160_000 } } },
        segments: [
          { id: pin.selection.firstSegmentId, trackId: pin.selection.trackId, text: "Alpha beta", ...first },
          { id: pin.selection.lastSegmentId, trackId: pin.selection.trackId, text: "Gamma delta", ...last },
          ...more.map((segment, index) => ({ id: researchId(919600 + index), trackId: pin.selection.trackId, text: "More", ...segment })),
        ],
        tokens: [],
      },
    };
  }

  interface Scenario {
    entries?: Record<string, unknown>;
    withMedia?: boolean;
    /** Frozen logged selection of the saved (older) pin. */
    pinSelection?: Partial<ReturnType<typeof researchCandidate>["selection"]>;
    /** Saved trims as [startFrame, durationFrames]. */
    trims?: [[number, number], [number, number]];
    laterTitle?: string;
    laterMediaId?: string;
    transcriptSegments?: Segment[];
    delayMs?: number;
    evidenceBudgetMs?: number;
  }

  /** Two saved trims of one older verified cut, plus the Stash's untrimmed footage of the same clip. */
  function fixture(scenario: Scenario = {}) {
    const { doc } = researchStashFixture(false);
    doc.projectId = TIMELINE_PROJECT;
    const trim = (rowNumber: number, [startFrame, durationFrames]: [number, number]) => {
      const row = researchOccurrence(rowNumber);
      row.researchClip!.clipVersion = OLD_VERSION;
      Object.assign(row.researchClip!.loggedSelection, scenario.pinSelection);
      row.frameBinding = { ...binding };
      row.payload.source = { kind: "media_reference", mediaReferenceId: MEDIA };
      row.visualOnlyTiming.selectedSourceRange = { startFrame, durationFrames };
      return row;
    };
    const overlapping = trim(919100, scenario.trims?.[0] ?? [1, 2]);
    const later = trim(919200, scenario.trims?.[1] ?? [5, 3]);
    if (scenario.laterTitle) later.researchClip!.video.title = scenario.laterTitle;
    if (scenario.laterMediaId) {
      later.frameBinding = { ...binding, mediaReferenceId: scenario.laterMediaId };
      later.payload.source = { kind: "media_reference", mediaReferenceId: scenario.laterMediaId };
    }
    doc.activeDraft.blocks = [overlapping, later];
    expect(validateScriptDocumentV2(doc).valid).toBe(true);
    const saved = checkedDocument(doc, TIMELINE_PROJECT);
    const head = { projectId: TIMELINE_PROJECT, revision: 7, digest: saved.digest, document: saved.document };
    const body = { timelineProjectId: TIMELINE_PROJECT, researchProjectId: RESEARCH_PROJECT,
      expectedRevision: head.revision, expectedDigest: head.digest, expectedRowEditRevision: doc.rowEditRevision ?? 0 };
    return { doc, head, body, overlapping, later };
  }

  /** A disposable stand-in for the Python worker that records every request it receives. */
  async function worker(entries: Record<string, unknown>, delayMs = 0, evidenceBudgetMs?: number) {
    const directory = await mkdtemp(join(tmpdir(), "vera-overlap-"));
    dirs.push(directory);
    const log = join(directory, "requests.jsonl");
    const script = join(directory, "worker.cjs");
    await writeFile(script, `#!/usr/bin/env node
const fs = require("node:fs");
const request = JSON.parse(fs.readFileSync(0, "utf8").split("\\n")[0]);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ action: request.action, version: request.pin && request.pin.clipVersion }) + "\\n");
const entry = request.action === "read_cut_clock" ? ${JSON.stringify(entries)}[request.pin.clipVersion] : undefined;
if (!entry) process.exit(3);
setTimeout(() => console.log(JSON.stringify(entry)), ${delayMs});
`, { mode: 0o700 });
    const mediaRoot = join(directory, "media");
    await mkdir(mediaRoot);
    const requests = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as { action: string; version: number });
    const config: ResearchMediaConfig = { projectId: TIMELINE_PROJECT, mediaRoot, python: script, cwd: directory,
      ...(evidenceBudgetMs === undefined ? {} : { overlapEvidenceBudgetMs: evidenceBudgetMs }) };
    return { config, requests, mediaRoot };
  }
  const evidence = { [OLD_VERSION]: { binding, transcriptClock: clock } };

  async function setup(scenario: Scenario = {}) {
    const media = await worker(scenario.entries ?? evidence, scenario.delayMs, scenario.evidenceBudgetMs);
    const h = await researchBrowserRequests(scenario.withMedia === false ? undefined : media.config);
    const f = fixture(scenario);
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    h.fake.state.transcriptOverride = transcript(scenario.transcriptSegments ? { segments: scenario.transcriptSegments } : {});
    const read = (body: unknown = f.body, signal?: AbortSignal) =>
      h.read("research-footage-overlap", { method: "POST", body, ...(signal ? { signal } : {}) });
    const candidateOf = async (body: unknown = f.body) => {
      const response = await read(body);
      expect(response.status).toBe(200);
      const result = await response.json() as {
        basis: unknown; candidates: Array<{ clipId: string; clipVersion: number;
          script: { count: number | null; confirmedUses: Array<{ rowId: string }> };
          stash: { count: number | null; confirmedUses: Array<{ rowId: string }> } }>;
      };
      return { result, entry: result.candidates[0]! };
    };
    return { h, f, media, read, candidateOf };
  }

  it("maps a cut-local trim onto the cut's clock exactly, without rounding to milliseconds", () => {
    const first = { firstFrame: clock.firstFrame, frameDuration: clock.frameDuration };
    expect(trimIntervalFromCutClock(first, { startFrame: 1, durationFrames: 2 })).toEqual({
      start: { numerator: 13013, denominator: 24000 }, end: { numerator: 1001, denominator: 1600 },
    });
    expect(trimIntervalFromCutClock(first, { startFrame: 0, durationFrames: 1 })?.start).toEqual({ numerator: 1001, denominator: 2000 });
    for (const bad of [{ startFrame: -1, durationFrames: 1 }, { startFrame: 0, durationFrames: 0 }, { startFrame: 0.5, durationFrames: 1 }]) {
      expect(trimIntervalFromCutClock(first, bad)).toBeNull();
    }
    expect(trimIntervalFromCutClock({ ...first, frameDuration: { numerator: 0, denominator: 1 } }, { startFrame: 0, durationFrames: 1 })).toBeNull();
    // An unrepresentable exact time is unknown, never a rounded one.
    expect(trimIntervalFromCutClock({ firstFrame: { numerator: 1, denominator: 2 ** 52 + 1 },
      frameDuration: { numerator: 1, denominator: 2 ** 51 + 3 } }, { startFrame: 0, durationFrames: 1 })).toBeNull();
  });

  it("returns exactly the one overlapping placement of an older verified pin, and exact zero for a disjoint candidate", async () => {
    const { h, f, media, candidateOf } = await setup();
    const before = structuredClone(f.head.document);
    h.fake.state.selectionOverride = range(600, 700);
    const { result, entry } = await candidateOf();
    expect(result.basis).toEqual({ revision: 7, digest: f.head.digest, rowEditRevision: f.doc.rowEditRevision ?? 0 });
    expect(entry).toMatchObject({ clipId: RESEARCH_CLIP, clipVersion: researchCandidate().version });
    // Version 3 is current; the saved trims are pinned to version 2 and are the ones verified.
    expect(entry.script).toMatchObject({ count: 1, confirmedUses: [{ rowId: f.overlapping.id, placementId: f.overlapping.id, kind: "visual_only" }] });
    // The parked, untrimmed footage keeps its own frozen interval and stays separate.
    expect(entry.stash.count).toBe(1);
    // Both trims share one verified cut, which is read exactly once.
    expect(await media.requests()).toEqual([{ action: "read_cut_clock", version: OLD_VERSION }]);
    expect(h.fake.calls.filter(call => call.pathname.endsWith("/transcript"))).toHaveLength(1);

    // A verified disjoint revision is an exact zero, not unknown.
    h.fake.state.selectionOverride = range(900, 1000);
    expect((await candidateOf()).entry.script).toEqual({ count: 0, confirmedUses: [] });
    // Exact edges on the fractional clock: the first trim ends at 0.625625 s.
    h.fake.state.selectionOverride = range(625, 626);
    expect((await candidateOf()).entry.script.count).toBe(1);
    h.fake.state.selectionOverride = range(626, 627);
    expect((await candidateOf()).entry.script.count).toBe(0);
    // The later trim begins at 0.709042 s: ending at 709 ms misses it, one more millisecond reaches it.
    h.fake.state.selectionOverride = range(650, 709);
    expect((await candidateOf()).entry.script).toEqual({ count: 0, confirmedUses: [] });
    h.fake.state.selectionOverride = range(650, 710);
    expect((await candidateOf()).entry.script.confirmedUses.map(use => use.rowId)).toEqual([f.later.id]);
    expect(f.head.document).toEqual(before);
  }, 120_000);

  it("converts only with a proven shared timebase: an audio clock that starts 200 ms before the player bounds stays unknown", async () => {
    // 25 fps. The pin's logged export start is player time 1,000 ms. The audio-relative origin of the
    // cut is 800 ms because the source audio starts 200 ms after the video, so trim frame 5 plays at
    // 1,200-1,240 ms in the logged bounds' timebase although the raw clock says 1,000-1,040 ms.
    const shifted = { ...clock, firstFrame: { numerator: 4, denominator: 5 }, frameDuration: { numerator: 1, denominator: 25 } };
    const aligned = { ...shifted, firstFrame: { numerator: 1, denominator: 1 } };
    const common = { pinSelection: { exportStartMs: 1000, exportEndMs: 4500, transcriptStartMs: 1000, transcriptEndMs: 4000 },
      trims: [[5, 1], [6, 1]] as [[number, number], [number, number]] };
    const wrong = await setup({ ...common, entries: { [OLD_VERSION]: { binding, transcriptClock: shifted } },
      transcriptSegments: [{ startMs: 850, endMs: 1000 }, { startMs: 1000, endMs: 1100 }] });
    wrong.h.fake.state.selectionOverride = range(1000, 1040);
    // The naive mapping would have counted the trim against 1,000-1,040 ms as an overlap.
    expect((await wrong.candidateOf()).entry.script).toEqual({ count: null, confirmedUses: [] });
    expect((await wrong.candidateOf()).entry.stash.count).toBe(1);

    // A clock tied to the logged start gives exact answers in the logged bounds' timebase.
    const right = await setup({ ...common, entries: { [OLD_VERSION]: { binding, transcriptClock: aligned } },
      transcriptSegments: [{ startMs: 1000, endMs: 1100 }, { startMs: 1100, endMs: 1200 }] });
    right.h.fake.state.selectionOverride = range(1000, 1040);
    expect((await right.candidateOf()).entry.script.count).toBe(0);
    right.h.fake.state.selectionOverride = range(1200, 1240);
    expect((await right.candidateOf()).entry.script.confirmedUses.map(use => use.rowId)).toEqual([right.f.overlapping.id]);
  }, 120_000);

  it("reports unknown for missing, stale, mismatched or insufficient clock evidence and never borrows another cut", async () => {
    const cases: Array<[string, Scenario, (h: Awaited<ReturnType<typeof setup>>["h"]) => void]> = [
      // Only the latest version has a cut; the older pin must not borrow it.
      ["no exact earlier cut", { entries: { [researchCandidate().version]: { binding: { ...binding, clipVersion: researchCandidate().version },
        transcriptClock: clock } } }, () => undefined],
      ["no committed clock", { entries: { [OLD_VERSION]: { binding, transcriptClock: null } } }, () => undefined],
      ["another media identity", { entries: { [OLD_VERSION]: { binding: { ...binding, mediaReferenceId: researchId(919999) }, transcriptClock: clock } } }, () => undefined],
      ["another clip version binding", { entries: { [OLD_VERSION]: { binding: { ...binding, clipVersion: 9 }, transcriptClock: clock } } }, () => undefined],
      ["a clock for another frame count", { entries: { [OLD_VERSION]: { binding, transcriptClock: { ...clock, frameCount: 9 } } } }, () => undefined],
      // Far from the logged window and not even a valid transcript position.
      ["a clock far from the logged selection", { entries: { [OLD_VERSION]: { binding, transcriptClock: { ...clock, firstFrame: { numerator: 90, denominator: 1 } } } } }, () => undefined],
      // Inside the ten second alignment audio and the transcript, yet a different stretch than the logged window.
      ["a disjoint clock that passes transcript validation", {
        entries: { [OLD_VERSION]: { binding, transcriptClock: { ...clock, firstFrame: { numerator: 120120, denominator: 24000 } } } },
        transcriptSegments: [{ startMs: 542, endMs: 650 }, { startMs: 650, endMs: 792 }, { startMs: 5100, endMs: 5300 }],
      }, () => undefined],
      ["a clock Research cannot match to its transcript", {}, (h) => { h.fake.state.transcriptOverride = transcript({ fingerprint: "e".repeat(64) }); }],
      ["a transcript that is unavailable", {}, (h) => { h.fake.state.transcriptOverride = { schemaVersion: 1, catalogState: "inactive" }; }],
      ["another transcript version than the current candidate", {}, (h) => { h.fake.state.selectionOverride = { transcriptVersion: 5 }; }],
      ["another track with the same version", {}, (h) => { h.fake.state.selectionOverride = { trackId: researchId(919888) }; }],
    ];
    // The disjoint-clock case is only meaningful if the transcript check alone would have accepted it.
    const control = await setup({ entries: { [OLD_VERSION]: { binding, transcriptClock: { ...clock, firstFrame: { numerator: 12012, denominator: 24000 } } } } });
    control.h.fake.state.selectionOverride = range(600, 700);
    expect((await control.candidateOf()).entry.script.count).toBe(1);
    for (const [label, scenario, change] of cases) {
      const { h, f, media, candidateOf } = await setup(scenario);
      change(h);
      const { entry } = await candidateOf();
      expect(entry.script, label).toEqual({ count: null, confirmedUses: [] });
      // Another surface is not affected by the unknown one.
      expect(entry.stash.count, label).toBe(1);
      expect((await media.requests()).every(request => request.action === "read_cut_clock"), label).toBe(true);
      expect(f.head.document.activeDraft.blocks).toHaveLength(2);
    }
    // Without the local verified-media configuration the trims are unknown as well.
    const none = await setup({ withMedia: false });
    expect((await none.candidateOf()).entry.script).toEqual({ count: null, confirmedUses: [] });
    expect((await none.candidateOf()).entry.stash.count).toBe(1);
    // Untrimmed footage still counts exactly next to an unknown trim.
    const mixed = await setup({ withMedia: false });
    const full = researchOccurrence(919300, false);
    mixed.f.head.document.activeDraft.blocks.push(full);
    const refreshed = checkedDocument(mixed.f.head.document, TIMELINE_PROJECT);
    mixed.f.head.digest = refreshed.digest;
    mixed.f.head.document = refreshed.document;
    const { entry } = await mixed.candidateOf({ ...mixed.f.body, expectedDigest: refreshed.digest });
    expect(entry.script.count).toBeNull();
    expect(entry.script.confirmedUses.map(use => use.rowId)).toEqual([full.id]);
  }, 400_000);

  it("keeps a player-marked catalog clip from suppressing the supported counts and gives it an unknown result alone", async () => {
    const { h, f, media, candidateOf } = await setup();
    h.fake.state.selectionOverride = range(600, 700);
    const playerClip = { ...researchCandidate(), id: researchId(919500), version: 2,
      selection: { selectionType: "player_time_range", sourceStartMs: 1200, sourceEndMs: 1800, exportStartMs: 1000,
        exportEndMs: 2000, origin: "manual_player", speechStatus: "no_speech" } };
    h.fake.state.extraClips = [playerClip];
    const { result } = await candidateOf();
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]!.script.count).toBe(1);
    expect(result.candidates[1]).toEqual({ clipId: researchId(919500), clipVersion: 2,
      script: { count: null, confirmedUses: [] }, stash: { count: null, confirmedUses: [] } });
    // The ordinary clip detail route still refuses what it cannot read, and garbage is still an error.
    h.fake.state.extraClips = [{ ...playerClip, selection: { selectionType: "nonsense" } }];
    expect((await h.read("research-footage-overlap", { method: "POST", body: f.body })).status).toBe(503);
    expect((await media.requests()).length).toBeGreaterThan(0);
  }, 120_000);

  it("verifies one project-local cut once even when its saved occurrences carry different frozen titles", async () => {
    const { f, media, candidateOf } = await setup({ laterTitle: "A different frozen title" });
    expect(f.later.researchClip!.video.title).not.toBe(f.overlapping.researchClip!.video.title);
    const { entry } = await candidateOf();
    expect(entry.script.count).not.toBeNull();
    expect(await media.requests()).toEqual([{ action: "read_cut_clock", version: OLD_VERSION }]);
    // Each occurrence is still checked against the verified evidence on its own: a trim that claims
    // different media is unknown while the other one is not borrowed from it.
    const other = await setup({ laterTitle: "Another title", laterMediaId: researchId(919998) });
    const result = (await other.candidateOf()).entry.script;
    expect(result.count).toBeNull();
    expect(result.confirmedUses.map(use => use.rowId)).toEqual([other.f.overlapping.id]);
    expect(await other.media.requests()).toEqual([{ action: "read_cut_clock", version: OLD_VERSION }]);
  }, 120_000);

  it("spends at most the request's evidence budget and cancels reads when the caller disconnects", async () => {
    // Every read is slow; the budget ends the first and leaves the rest unread, so they are unknown.
    const slow = await setup({ delayMs: 20_000, evidenceBudgetMs: 400 });
    const started = Date.now();
    const { entry } = await slow.candidateOf();
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(entry.script).toEqual({ count: null, confirmedUses: [] });
    expect(entry.stash.count).toBe(1);
    expect((await slow.media.requests()).length).toBeLessThanOrEqual(1);

    // A caller that goes away stops the work; nothing is published for it.
    const gone = await setup({ delayMs: 20_000 });
    const controller = new AbortController();
    const pending = gone.read(gone.f.body, controller.signal);
    setTimeout(() => controller.abort(), 500);
    const closed = Date.now();
    const response = await pending.catch(() => undefined);
    expect(Date.now() - closed).toBeLessThan(15_000);
    if (response) {
      expect(response.status).not.toBe(200);
      expect(await response.text()).not.toContain("confirmedUses");
    }
  }, 120_000);

  it("stays bound to the authorized project and exact saved head and returns no usage when a gate refuses", async () => {
    const { h, f, media, read } = await setup();
    const refused = async (response: Response, status: number) => {
      expect(response.status).toBe(status);
      const text = await response.text();
      expect(text).not.toContain("candidates");
      expect(text).not.toContain("confirmedUses");
      expect(text).not.toContain("count");
    };
    expect((await read()).status).toBe(200);
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT, "view_document");
    expect(h.authorizeTimelineProject.mock.calls.every(call => call[1] === "view_document")).toBe(true);

    // Another Timeline project and a revoked Timeline permission never reach the saved head or Research.
    h.projects.mockClear();
    h.fake.calls.length = 0;
    await refused(await read({ ...f.body, timelineProjectId: researchId(919777) }), 403);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    await refused(await read(), 403);
    expect(h.projects).not.toHaveBeenCalled();
    expect(h.fake.calls).toEqual([]);

    // A stale basis is refused before Research or the media worker is touched.
    const requestsBefore = (await media.requests()).length;
    await refused(await read({ ...f.body, expectedRevision: 6 }), 409);
    await refused(await read({ ...f.body, expectedDigest: `sha256:${"b".repeat(64)}` }), 409);
    await refused(await read({ ...f.body, expectedRowEditRevision: 11 }), 409);
    expect(h.fake.calls).toEqual([]);
    expect(await media.requests()).toHaveLength(requestsBefore);

    // An unreadable Research project is refused before the catalog candidates or any media are read.
    h.fake.state.visible = false;
    await refused(await read(), 403);
    expect(h.fake.calls.map(call => call.pathname)).toEqual(["/api/projects"]);
    expect(await media.requests()).toHaveLength(requestsBefore);
    h.fake.state.visible = true;

    // The head can change while evidence is being read; the old result is never published.
    h.projects.mockImplementation(vi.fn()
      .mockResolvedValueOnce(Response.json(f.head))
      .mockResolvedValueOnce(Response.json({ ...f.head, revision: 8 })));
    await refused(await read(), 409);
    // Permission can be revoked while evidence is being read.
    h.projects.mockImplementation(vi.fn()
      .mockResolvedValueOnce(Response.json(f.head))
      .mockResolvedValueOnce(Response.json({ error: "action_not_allowed" }, { status: 403 })));
    await refused(await read(), 403);
    // Research can refuse the independent transcript check, which refuses the whole read.
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    h.fake.catalog.matchedCutTranscript = () => Promise.reject(new ResearchReadError(403, "refused"));
    await refused(await read(), 403);
  }, 120_000);

  it("makes the authorized saved-head check the last awaited step, after the final Research request", async () => {
    const { h, f, read } = await setup();
    const refused = async (response: Response, status: number) => {
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain("confirmedUses");
    };
    const projects = h.fake.catalog.projects.bind(h.fake.catalog);
    let calls = 0;
    let whenPending: () => void = () => undefined;
    h.fake.catalog.projects = async () => {
      // The second call is the final Research visibility request, after the evidence was read.
      if (++calls === 2) whenPending();
      return await projects();
    };
    // A save completes while that Research request is pending.
    whenPending = () => h.projects.mockImplementation(() => Promise.resolve(Response.json({ ...f.head, revision: 8 })));
    await refused(await read(), 409);
    expect(calls).toBe(2);
    // Timeline access is revoked while it is pending.
    calls = 0;
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    whenPending = () => h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    await refused(await read(), 403);
    // Neither change: the same request still succeeds.
    calls = 0;
    whenPending = () => undefined;
    expect((await read()).status).toBe(200);
  }, 120_000);

  it("never flushes a pending live edit: the saved head comes from the unflushed read, even when the count refuses", async () => {
    const f = fixture();
    // `projects` models the host's document wrapper, which flushes a pending live edit into a new saved
    // revision before every document read. The count must use the plain authenticated read instead.
    const flushed = vi.fn();
    const saved = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json(f.head)));
    const h = await researchBrowserRequests(undefined, { readSavedHead: saved });
    h.projects.mockImplementation(() => { flushed(); return Promise.resolve(Response.json(f.head)); });
    const read = (body: unknown = f.body) => h.read("research-footage-overlap", { method: "POST", body });
    expect((await read()).status).toBe(200);
    expect((await read({ ...f.body, expectedRevision: 6 })).status).toBe(409);
    h.fake.state.visible = false;
    expect((await read()).status).toBe(403);
    h.fake.state.visible = true;
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await read()).status).toBe(403);
    expect(saved).toHaveBeenCalled();
    expect(flushed).not.toHaveBeenCalled();
    expect(h.projects).not.toHaveBeenCalled();
    expect(saved.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  });

  it("validates the request shape and never accepts documents, pins, clocks or paths from the browser", async () => {
    const { h, f, read } = await setup();
    for (const extra of [{ document: f.head.document }, { pin: {} }, { transcriptClock: clock }, { path: "/etc" }, { clipId: RESEARCH_CLIP }]) {
      expect((await read({ ...f.body, ...extra })).status).toBe(400);
    }
    for (const bad of [{ expectedDigest: "not-a-digest" }, { expectedRevision: -1 }, { expectedRowEditRevision: 1.5 },
      { timelineProjectId: "nope" }, { researchProjectId: "nope" }]) {
      expect((await read({ ...f.body, ...bad })).status).toBe(400);
    }
    const missing: Record<string, unknown> = { ...f.body };
    delete missing.researchProjectId;
    expect((await read(missing)).status).toBe(400);
    expect(h.projects).not.toHaveBeenCalled();
    expect((await h.read("research-footage-overlap")).status).toBe(404);
    expect((await h.browser("research-footage-overlap", { method: "POST", body: f.body })).status).toBe(401);
  }, 120_000);

  it("reads without exporting, materializing, rewriting a script or changing a pin or build", async () => {
    const { h, f, media, candidateOf } = await setup();
    const saved = structuredClone(f.head);
    h.fake.state.selectionOverride = range(600, 700);
    await candidateOf();
    await candidateOf();
    // Only the read-only clock action ran (once per request); nothing was copied into the media root.
    expect(await media.requests()).toEqual([
      { action: "read_cut_clock", version: OLD_VERSION }, { action: "read_cut_clock", version: OLD_VERSION },
    ]);
    expect(await readdir(media.mediaRoot)).toEqual([]);
    expect(h.projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
    expect(h.fake.calls.every(call => (call.method ?? "GET") === "GET")).toBe(true);
    expect(f.head).toEqual(saved);
  }, 120_000);
});
