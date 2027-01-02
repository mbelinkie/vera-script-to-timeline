import { execFileSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { request as nodeRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SqlClient } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";
import { EV24_TABLE_DEFAULTS, EV24_TABLE_LIMITS, EV24_TABLE_SETTING_HASH } from "@vera/contracts/ev24-table";
import scriptDocumentSchema from "../../../contracts/script-document-v2.schema.json" with { type: "json" };
import { singleTable, tableDocument, tableIds, tableRows, tokenId, wordAnchor } from "../../contracts/test/table-fixtures.js";
import { checkTable } from "../browser/table-paste.js";
import { matchesExtraCueRestore } from "../browser/next/z68-extras-model.js";
import type { TableLimits } from "../browser/table-paste.js";
import { applyRowEditV2, createResearchClipOccurrenceV2, projectPrimarySequenceV2, validateScriptDocumentV2, transitionUseSnapshotsV2, snapshotResearchCandidateV2, type TableHighlightCommandV2, type TransitionMenuCommandV2 } from "@vera/contracts/authoring-v2";
import { CROSS_DISSOLVE_MENU_ID as cross, EDGE_WIPE_MENU_ID as wipe } from "@vera/contracts/transition-menu-v2";
import { createResearchClient, type ResearchCutTranscriptClock } from "@vera/contracts/research-clip-client";
import { ProjectAuthError } from "@vera/project-authorization";
import type { NarrationBlockV2, ResearchQuotePassageV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { checkedDocument, createProjectApiHandler, PROJECT_SETTINGS_DEFAULTS, type DocumentView } from "@vera/project-documents";
import { harness } from "../../project-documents/test/helpers.js";
import { boundPrimaryFixture, libraryResearchCandidate, noSpeechResearchCandidate, plainLibraryClip, playerResearchCandidate, researchCandidate, researchId, researchNote, researchStashFixture, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

import { parseQaConfig, type QaConfig } from "../src/qa-config.js";
import { type QaPgPool } from "../src/pg-pool.js";
import { startQaServer, QaStartupRefusal, type QaRunningServer } from "../src/serve.js";
import { createAuthoringHandler, type AuthoringResearchCatalog, type TransitionEvidenceConfig, type YouTubePresentationHostPort } from "../src/authoring.js";
import { listenQaHttp } from "../src/http.js";
import { ProjectCollaborationService } from "@vera/project-collaboration";
import type { ResearchMediaConfig } from "../src/research-media-authoring.js";
import { readRetainedResearchQuotePicture, retainResearchQuotePicture } from "../src/research-quote-picture-cache.js";
import { unusedLoopbackPort } from "./loopback-port.js";
import { presenterRecordingStatusV2 } from "@vera/contracts/presenter-recording-status";
import { withClashingPassage } from "./prompter-collision-fixture.js";
import { frozenWatchPagePreparer } from "../src/youtube-page-build.js";
import { captureFixture } from "./youtube-presentation-capture-fixture.js";
import { captureFixture as pageFixture } from "./youtube-presentation-fixture.js";
import { makeResearchBindingProofMedia } from "./research-binding-proof-media.js";
import { prepareTransitionFixture, transitionEvidenceFixture, transitionTargetFixture } from "./transition-evidence-fixture.js";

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
  Promise.resolve(Response.json({ error: "unexpected_project_route" }, { status: 500 }))), researchMedia?: ResearchMediaConfig, transitionEvidence?: TransitionEvidenceConfig) {
  const origin = "http://127.0.0.1:38429";
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects, undefined, false, undefined, researchMedia, undefined, transitionEvidence ?? researchMedia);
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

it("#1963 frames a run of words over both command routes and refuses anything but the exact command", async () => {
  const { document, narrated } = pictureMoveFixture();
  const row = document.activeDraft.blocks.find((block) => block.id === narrated.id);
  if (row?.type !== "narration") throw new Error("missing narrated row");
  row.text = "one two three four five";
  let offset = 0;
  const tokens = row.text.split(" ").map((value) => {
    const token = { id: randomUUID(), value, startOffset: offset, endOffset: offset + value.length };
    offset += value.length + 1;
    return token;
  });
  row.tokens = [tokens[0]!, ...tokens.slice(1)];
  row.overlayEvents = [];
  expect(validateScriptDocumentV2(document).valid).toBe(true);
  const command = { kind: "set_on_camera_framing_range", blockId: row.id,
    startTokenId: tokens[1]!.id, endTokenId: tokens[2]!.id, framing: "tight" };
  const { authorized } = await authoringRequests();
  const body = { document, command, expectedSequenceVersion: row.primaryVisualSequence!.version };
  for (const route of ["command", "visual-command"]) {
    const result = await (await authorized(route, body)).json() as { ok: boolean; document: ScriptDocumentV2 };
    expect(result.ok, route).toBe(true);
    const cards = projectPrimarySequenceV2(result.document).rows.find((item) => item.blockId === row.id)!.cards;
    expect(cards.map((card) => [card.framing, card.startTokenIndex, card.endTokenIndexExclusive]))
      .toEqual([["wide", 0, 1], ["tight", 1, 3], ["wide", 3, 5]]);
    const vera = await (await authorized(route, { ...body, command: { ...command, framingBy: "vera" } })).json() as { ok: boolean };
    expect(vera.ok, route).toBe(true);
    for (const bad of [{ framing: "close" }, { framingBy: "editor" }, { framingBy: undefined, extra: 1 }, { endTokenId: "" }]) {
      expect((await authorized(route, { ...body, command: { ...command, ...bad } })).status, route).toBe(400);
    }
  }
});

it("#2226 placement rename requires exact payload identity and row edit revision", async () => {
  const { document, source } = pictureMoveFixture();
  const slot = source.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("missing visual");
  const command = { kind: "rename_visual_placement", rowId: source.id, payloadId: slot.payload.payloadId, name: "  My placement  " };
  const revision = document.rowEditRevision ?? 0;
  const body = { document, command, expectedRowEditRevision: revision };
  const { authorized } = await authoringRequests();
  const result = await (await authorized("command", body)).json() as { ok: boolean; document: ScriptDocumentV2 };
  expect(result.ok).toBe(true);
  const changed = result.document.activeDraft.blocks[0];
  if (changed?.type !== "narration") throw new Error("missing renamed row");
  expect(changed.primaryVisualSequence!.slots[0]).toMatchObject({ payload: { ...slot.payload, displayName: "My placement" } });
  expect(result.document.activeDraft.blocks.slice(1)).toEqual(document.activeDraft.blocks.slice(1));
  expect(result.document.rowEditRevision).toBe(revision + 1);
  expect((await authorized("command", { document, command })).status).toBe(400);
  for (const bad of [{ name: 12 }, { extra: true }, { payloadId: "" }]) {
    expect((await authorized("command", { ...body, command: { ...command, ...bad } })).status).toBe(400);
  }
  for (const rejected of [
    { ...body, expectedRowEditRevision: revision + 1 },
    { ...body, command: { ...command, payloadId: slot.id } },
    { ...body, document: result.document, expectedRowEditRevision: revision + 1 },
  ]) {
    expect(await (await authorized("command", rejected)).json()).toMatchObject({ ok: false });
  }
  const cleared = await (await authorized("command", {
    document: result.document, expectedRowEditRevision: revision + 1, command: { ...command, name: "" },
  })).json() as { ok: boolean; document: ScriptDocumentV2 };
  expect(cleared.ok).toBe(true);
  const clearedRow = cleared.document.activeDraft.blocks[0];
  if (clearedRow?.type !== "narration") throw new Error("missing cleared row");
  const clearedSlot = clearedRow.primaryVisualSequence!.slots[0]!;
  if (clearedSlot.kind !== "content") throw new Error("missing cleared slot");
  expect(clearedSlot.payload).toEqual(slot.payload);
});

it("#2226 card Stash transfer and return preserve the exact payload, trim and neighboring row", async () => {
  const { document, source, narrated } = pictureMoveFixture();
  const slot = source.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.pictureKind !== "clip") throw new Error("missing clip");
  slot.payload.selectedSourceRange = { startFrame: 0, durationFrames: 1 };
  slot.payload.sourceUsage = { sourceInFrame: 0 };
  slot.payload.displayName = "This occurrence";
  const revision = document.rowEditRevision ?? 0;
  const command = { kind: "stash_visual", rowId: source.id, slotId: slot.id, bundleId: randomUUID(),
    stashRowId: randomUUID(), sectionId: null, parentRowId: null, afterRowId: null };
  const { authorized } = await authoringRequests();
  const body = { document, command, expectedRowEditRevision: revision };
  expect(await (await authorized("command", { ...body, expectedRowEditRevision: revision + 1 })).json()).toMatchObject({ ok: false });
  expect((await authorized("command", { ...body, command: { ...command, extra: true } })).status).toBe(400);
  expect(await (await authorized("command", { ...body, command: { ...command, slotId: slot.payload.payloadId } })).json()).toMatchObject({ ok: false });
  const moved = await (await authorized("command", body)).json() as CommandResult;
  expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
  expect(moved.document.activeDraft.blocks.slice(1)).toEqual(document.activeDraft.blocks.slice(1));
  const parked = moved.document.stash?.flatMap(bundle => bundle.rows).find(row => row.id === command.stashRowId);
  expect(parked).toMatchObject({ type: "visual_only", payload: {
    payloadId: slot.payload.payloadId, displayName: slot.payload.displayName, source: slot.payload.source,
    pictureKind: "clip", audioPolicy: slot.payload.audioPolicy,
  }, visualOnlyTiming: { selectedSourceRange: slot.payload.selectedSourceRange } });
  const insertion = { kind: "insert_stash_visual", stashRowId: command.stashRowId,
    destinationRowId: narrated.id, destinationSlotId: randomUUID() };
  const returnedBody = { document: moved.document, expectedRowEditRevision: revision + 1, command: insertion };
  expect(await (await authorized("command", { ...returnedBody, expectedRowEditRevision: revision })).json()).toMatchObject({ ok: false });
  const returned = await (await authorized("command", returnedBody)).json() as CommandResult;
  expect(returned.ok, JSON.stringify(returned.diagnostics)).toBe(true);
  expect(returned.document.stash?.flatMap(bundle => bundle.rows).some(row => row.id === command.stashRowId)).not.toBe(true);
  expect(returned.document.activeDraft.blocks.find(row => row.id === narrated.id)).toMatchObject({
    text: narrated.text, unattachedVisuals: [{ slotId: insertion.destinationSlotId, version: 1, payload: slot.payload }],
  });
  expect(returned.document.activeDraft.blocks[0]).toEqual(moved.document.activeDraft.blocks[0]);
});

it("#2226 camera framing applies only the named passage and refuses stale or repeated edits", async () => {
  const { document, narrated, blank } = pictureMoveFixture();
  const sequence = narrated.primaryVisualSequence!;
  const command = { kind: "set_on_camera_framing", blockId: narrated.id, slotId: sequence.slots[0]!.id, framing: "tight" };
  const { authorized } = await authoringRequests();
  const body = { document, command, expectedSequenceVersion: sequence.version };
  expect(await (await authorized("command", { ...body, expectedSequenceVersion: sequence.version + 1 })).json()).toMatchObject({ ok: false });
  expect(await (await authorized("command", { ...body, command: { ...command, slotId: blank.primaryVisualSequence!.slots[0]!.id } })).json()).toMatchObject({ ok: false });
  const framed = await (await authorized("command", body)).json() as CommandResult;
  expect(framed.ok, JSON.stringify(framed.diagnostics)).toBe(true);
  expect(framed.document.activeDraft.blocks.find(row => row.id === narrated.id)).toMatchObject({
    primaryVisualSequence: { slots: [{ payload: { kind: "on_camera", framing: "tight" } }] },
  });
  expect(framed.document.activeDraft.blocks.filter(row => row.id !== narrated.id)).toEqual(document.activeDraft.blocks.filter(row => row.id !== narrated.id));
  const current = framed.document.activeDraft.blocks.find(row => row.id === narrated.id);
  if (current?.type !== "narration") throw new Error("missing framed row");
  expect(await (await authorized("command", { ...body, document: framed.document,
    expectedSequenceVersion: current.primaryVisualSequence!.version })).json()).toMatchObject({ ok: false });
  const blankResult = await (await authorized("command", { document, expectedSequenceVersion: blank.primaryVisualSequence!.version,
    command: { ...command, blockId: blank.id, slotId: blank.primaryVisualSequence!.slots[0]!.id } })).json() as CommandResult;
  expect(blankResult.ok, JSON.stringify(blankResult.diagnostics)).toBe(true);
  expect(blankResult.document.activeDraft.blocks.find(row => row.id === blank.id)).toMatchObject({
    primaryVisualSequence: { slots: [{ payload: { framing: "tight" } }] },
  });
});

it("#2226 placement rename checks edit authorization before preparing the command", async () => {
  const { document, source } = pictureMoveFixture();
  const slot = source.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("missing visual");
  const command = { kind: "rename_visual_placement", rowId: source.id, payloadId: slot.payload.payloadId, name: "Denied" };
  const authorize = vi.fn(() => Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
  const origin = "http://127.0.0.1:38429";
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, vi.fn(), undefined, false, authorize);
  const post = async (path: string, value: unknown, headers: Record<string, string>) => await host.handle(new Request(`${origin}/authoring/${path}`, {
    method: "POST", body: JSON.stringify(value),
    headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin, ...headers },
  })) as Response;
  const { sessionProof } = await (await post("session", {}, { "X-VERA-Launch": host.launchCode })).json() as { sessionProof: string };
  expect((await post("command", { document, command, expectedRowEditRevision: document.rowEditRevision ?? 0 },
    { "X-VERA-Session": sessionProof })).status).toBe(403);
  expect(authorize).toHaveBeenCalledExactlyOnceWith(document.projectId, "edit_document");
});

it("#2252 local authoring checks edit authorization before preparing a selected-words Stash", async () => {
  const { document, source } = pictureMoveFixture();
  const token = source.tokens[0]!.id;
  const command = { kind: "stash_selected_words", rowId: source.id,
    words: { startTokenId: token, endTokenId: token }, bundleId: randomUUID(), stashRowId: randomUUID() };
  const authorize = vi.fn(() => Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
  const origin = "http://127.0.0.1:38429";
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, vi.fn(), undefined, false, authorize);
  const post = async (path: string, value: unknown, headers: Record<string, string>) => await host.handle(new Request(`${origin}/authoring/${path}`, {
    method: "POST", body: JSON.stringify(value),
    headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin, ...headers },
  })) as Response;
  const { sessionProof } = await (await post("session", {}, { "X-VERA-Launch": host.launchCode })).json() as { sessionProof: string };
  const denied = await post("command", { document, command }, { "X-VERA-Session": sessionProof });
  expect(denied.status, "local selected-word Stash edit authorization").toBe(403);
  expect(await denied.json()).toEqual({ error: "action_not_allowed" });
  expect(authorize).toHaveBeenCalledExactlyOnceWith(document.projectId, "edit_document");
});

it("#1965 saves take choices through the command route, for editors only", async () => {
  const { document, narrated } = pictureMoveFixture();
  const token = narrated.tokens[0]!.id;
  const command = { kind: "edit_presenter_choices", changes: [
    { kind: "use_reading", rowId: narrated.id, id: randomUUID(), words: { startTokenId: token, endTokenId: token },
      readingId: randomUUID(), from: 0, to: 0, chosenBy: "editor" },
    { kind: "set_shortlist", rowId: narrated.id, takeId: randomUUID(), shortlisted: true },
  ] };
  const body = { document, command, expectedRowEditRevision: document.rowEditRevision ?? 0 };
  const { authorized } = await authoringRequests();
  const result = await (await authorized("command", body)).json() as { ok: boolean; document: ScriptDocumentV2 };
  expect(result.ok).toBe(true);
  expect(result.document.activeDraft.blocks.find((block) => block.id === narrated.id)).toMatchObject({
    presenterReadings: [{ id: command.changes[0]!.id }], presenterShortlist: [{ id: command.changes[1]!.takeId }] });
  expect((await authorized("command", { document, command })).status).toBe(400);
  for (const bad of [{ changes: [] }, { changes: [{ ...command.changes[0], from: 1 }] }, { extra: 1 }]) {
    expect((await authorized("command", { ...body, command: { ...command, ...bad } })).status).toBe(400);
  }

  const asked: unknown[] = [];
  const origin = "http://127.0.0.1:38429";
  const viewer = createAuthoringHandler(origin, `Bearer ${privateToken}`, vi.fn(), undefined, false, (projectId, action) => {
    asked.push([projectId, action]);
    return Promise.reject(new ProjectAuthError("action_not_allowed", 403));
  });
  const post = async (path: string, value: unknown, headers: Record<string, string>) => await viewer.handle(new Request(`${origin}/authoring/${path}`, {
    method: "POST", body: JSON.stringify(value),
    headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin, ...headers },
  })) as Response;
  const { sessionProof } = await (await post("session", {}, { "X-VERA-Launch": viewer.launchCode })).json() as { sessionProof: string };
  expect((await post("command", body, { "X-VERA-Session": sessionProof })).status).toBe(403);
  expect(asked).toEqual([[document.projectId, "edit_document"]]);
});

it("bridges only the exact passive build display GET after local browser proof", async () => {
  const projectId = randomUUID();
  const origin = "http://127.0.0.1:38429";
  const path = `/projects/${projectId}/builds/latest-display`;
  const projects = vi.fn<(request: Request) => Promise<Response>>();
  const { host, sessionProof } = await authoringRequests(projects);
  const headers = { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", "X-VERA-Session": sessionProof };
  const request = async (suffix = "", method = "GET", overrides: Record<string, string> = {}) =>
    await host.handle(new Request(origin + "/authoring" + path + suffix, {
      method, headers: { ...headers, ...overrides },
    })) as Response;
  expect((await request("", "GET", { "X-VERA-Session": "invalid" })).status).toBe(401);
  expect((await request("", "GET", { Origin: "https://elsewhere.test" })).status).toBe(403);
  expect((await request("?jobId=anything")).status).toBe(404);
  expect((await request("/cancel")).status).toBe(404);
  expect((await request("", "POST")).status).toBe(404);
  expect(projects).not.toHaveBeenCalled();
  projects.mockResolvedValueOnce(Response.json({ build: null }));
  expect(await (await request()).json()).toEqual({ build: null });
  const forwarded = projects.mock.calls[0]![0];
  expect(forwarded.url).toBe(origin + "/v1" + path);
  expect(forwarded.method).toBe("GET");
  expect(forwarded.headers.get("authorization")).toBe(`Bearer ${privateToken}`);
  expect(forwarded.body).toBeNull();
});

it("reads the legacy visual hold from configured settings or the empty v2 GET view", async () => {
  const projectId = randomUUID();
  const origin = "http://127.0.0.1:38429";
  const projects = vi.fn<(request: Request) => Promise<Response>>();
  const { host, sessionProof } = await authoringRequests(projects);
  const read = async () => await host.handle(new Request(
    `${origin}/authoring/projects/${projectId}/visual-hold-default`, {
      headers: { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", "X-VERA-Session": sessionProof },
    })) as Response;
  projects.mockResolvedValueOnce(Response.json({ settingsRevision: 0, settings: null }));
  const empty = await read();
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ milliseconds: 3000 });
  projects.mockResolvedValueOnce(Response.json({ settingsRevision: 1, settings: { visualOnlyStillDurationMs: 4200 } }));
  expect(await (await read()).json()).toEqual({ milliseconds: 4200 });
  projects.mockResolvedValueOnce(Response.json({ settingsRevision: 2, settings: {} }));
  expect(await (await read()).json()).toEqual({ milliseconds: 3000 });
  projects.mockResolvedValueOnce(Response.json({ error: "forbidden" }, { status: 403 }));
  expect((await read()).status).toBe(503);
  expect(projects.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(
    Array<string>(4).fill(`/v1/projects/${projectId}/settings`));
});

it("serves the pinned EV24 Table schema and parser limits without project access", async () => {
  const origin = "http://127.0.0.1:38429";
  const projects = vi.fn(() => Promise.resolve(Response.json({ error: "unexpected_project_route" }, { status: 500 })));
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects);
  const url = origin + "/ev24-table-schema.js";
  const response = await host.handle(new Request(url));
  if (!response) throw new Error("Expected the Table schema response");
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");

  const source = await response.text();
  expect(source.startsWith("export default ")).toBe(true);
  expect(source.endsWith(";\n")).toBe(true);
  const schema = JSON.parse(source.slice("export default ".length, -2)) as {
    revision: string;
    values: Record<string, unknown>;
    defaults: unknown;
    limits: TableLimits;
  };
  expect(Object.keys(schema).sort()).toEqual(["defaults", "limits", "revision", "values"]);
  expect(schema.revision).toBe(EV24_TABLE_SETTING_HASH);
  expect(schema.defaults).toEqual(EV24_TABLE_DEFAULTS);
  expect(schema.limits).toEqual({
    single: { maxColumns: EV24_TABLE_LIMITS.single.maxColumns, maxRows: EV24_TABLE_LIMITS.single.maxBodyRows },
    twoGroups: {
      minColumns: EV24_TABLE_LIMITS.two_groups.minColumns,
      maxColumns: EV24_TABLE_LIMITS.two_groups.maxColumns,
      maxRows: EV24_TABLE_LIMITS.two_groups.maxBodyRows,
    },
  });
  expect(checkTable(tableRows(3, schema.limits.single.maxRows), "auto", schema.limits))
    .toEqual({ ok: true, layout: "single" });
  expect(checkTable(tableRows(3, schema.limits.single.maxRows + 1), "auto", schema.limits))
    .toEqual({ ok: true, layout: "two_groups" });
  expect(checkTable(tableRows(3, schema.limits.twoGroups.maxRows + 1), "auto", schema.limits).ok).toBe(false);

  const { $defs, ...values } = schema.values;
  expect(values).toEqual(scriptDocumentSchema.$defs.TableValuesV2);
  expect($defs).toEqual({
    WordInpointAnchor: scriptDocumentSchema.$defs.WordInpointAnchor,
    EntityId: scriptDocumentSchema.$defs.EntityId,
    EntityVersion: scriptDocumentSchema.$defs.EntityVersion,
    PositiveSafeInteger: scriptDocumentSchema.$defs.PositiveSafeInteger,
  });
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  formatsModule.default.default(ajv);
  const validate = ajv.compile(schema.values);
  expect(validate(singleTable())).toBe(true);
  expect(validate({ ...singleTable(), highlightWord: wordAnchor(2) })).toBe(true);
  expect(validate({ ...singleTable(), highlightWord: { ...wordAnchor(2), anchorVersion: 0 } })).toBe(false);
  expect(await host.handle(new Request(url, { method: "POST" }))).toBeUndefined();
  expect(await host.handle(new Request(url + "/"))).toBeUndefined();
  expect(projects).not.toHaveBeenCalled();
});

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
    movedSlotInHead.payload.sourceUsage = { sourceInFrame: 0 };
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

  it("#2239 restores the original cue in an authorized atomic batch; stale or denied replay writes nothing", async () => {
    const f = fixture();
    const row = f.head.document.activeDraft.blocks.find(block => block.id === f.source.id);
    if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("fixture narration missing");
    const slot = row.primaryVisualSequence.slots.find(item => item.kind === "content" && item.payload.kind === "visual");
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture visual missing");
    slot.payload.selectedSourceRange = { startFrame: 0, durationFrames: 1 };
    slot.payload.sourceUsage = { sourceInFrame: 0 };
    const stashRowId = randomUUID(), bundleId = randomUUID(), destinationSlotId = randomUUID();
    const stashed = applyRowEditV2(f.head.document, f.head.document.rowEditRevision ?? 0, {
      kind: "stash_visual", rowId: row.id, slotId: slot.id, bundleId, stashRowId,
      sectionId: null, parentRowId: null, afterRowId: null,
    });
    expect(stashed.ok, JSON.stringify(stashed.diagnostics)).toBe(true);
    const saved = checkedDocument(stashed.document, f.head.projectId);
    f.head.document = saved.document;
    f.head.digest = saved.digest;
    const before = structuredClone(saved.document);
    const originCue = before.stash?.find(bundle => bundle.id === bundleId)?.originalVisualCue;
    if (!originCue) throw new Error("original cue missing");
    expect(originCue.rowId).toBe(row.id);
    const receiving = before.activeDraft.blocks.find(block => block.id === row.id);
    if (receiving?.type !== "narration" || !receiving.primaryVisualSequence) throw new Error("receiver missing");
    const insert = { kind: "command", command: { kind: "insert_stash_visual", stashRowId,
      destinationRowId: row.id, destinationSlotId } };
    const attach = { kind: "visual", expectedSequenceVersion: receiving.primaryVisualSequence.version + 1,
      command: { kind: "attach_visual_to_words", blockId: row.id, slotId: destinationSlotId,
        startTokenId: originCue.startTokenId, endTokenId: originCue.endTokenId, restoreCutaways: originCue.cameraCutaways ?? [] } };
    const batch = { kind: "batch", operations: [insert, attach] };
    const body = { expectedRevision: f.head.revision, expectedDigest: f.head.digest, operations: [batch],
      action: "accept", outcome: "all" };
    const origin = "http://127.0.0.1:38429";
    let role = "viewer";
    const projects = vi.fn((request: Request) => {
      expect(request.method).toBe("GET");
      if (new URL(request.url).pathname.endsWith("/access")) return Promise.resolve(Response.json({ role }));
      expect(new URL(request.url).pathname).toBe(`/v1/projects/${f.head.projectId}/document`);
      return Promise.resolve(Response.json(f.head));
    });
    const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects, undefined, true);
    const post = async (payload: unknown) => {
      const response = await host.handle(new Request(`${origin}/authoring/${f.path}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1",
          "Sec-Fetch-Site": "same-origin", Origin: origin }, body: JSON.stringify(payload),
      }));
      if (!response) throw new Error("Missing account response");
      return response;
    };
    expect((await post(body)).status).toBe(403);
    expect(projects).toHaveBeenCalledTimes(1);
    role = "editor";
    expect((await post({ ...body, expectedRevision: f.head.revision - 1 })).status).toBe(409);
    const bad = await post({ ...body, operations: [{ ...batch, operations: [insert,
      { ...attach, expectedSequenceVersion: attach.expectedSequenceVersion + 1 }] }] });
    expect(await bad.json()).toMatchObject({ ok: false, diagnostics: [{ code: "SEQUENCE_VERSION_STALE" }] });
    expect(f.head.document).toEqual(before);
    const accepted = await (await post(body)).json() as CommandResult & { changed: boolean };
    expect(accepted.ok, JSON.stringify(accepted.diagnostics)).toBe(true);
    expect(matchesExtraCueRestore(before, batch, accepted)).toBe(true);
    expect(accepted.changed).toBe(true);
    expect(accepted.document.rowEditRevision).toBe((before.rowEditRevision ?? 0) + 1);
    expect(accepted.document.stash?.some(bundle => bundle.id === bundleId)).not.toBe(true);
    const cards = projectPrimarySequenceV2(accepted.document).rows.find(item => item.blockId === row.id)?.cards;
    const first = receiving.tokens.filter(token => token.spoken !== false).findIndex(token => token.id === originCue.startTokenId);
    const last = receiving.tokens.filter(token => token.spoken !== false).findIndex(token => token.id === originCue.endTokenId);
    expect(cards?.find(card => card.slotId === destinationSlotId)).toMatchObject({
      startTokenIndex: first, endTokenIndexExclusive: last + 1,
    });
    // No PUT was made by the replay and even the refused second operation left the source intact.
    expect(f.head.document).toEqual(before);
    role = "viewer";
    expect((await post(body)).status).toBe(403);
  });

  it("keeps an independently inserted Stash visual with sorting-only and restores it with edits-only", async () => {
    const f = fixture();
    const source = f.head.document.activeDraft.blocks.find((row) => row.id === f.source.id);
    if (!source || source.type !== "narration") throw new Error("fixture narration row is missing");
    const clip = source.primaryVisualSequence?.slots.find((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual");
    if (clip?.kind !== "content" || clip.payload.kind !== "visual") throw new Error("fixture has no clip");
    clip.payload.selectedSourceRange = { startFrame: 0, durationFrames: 1 };
    clip.payload.sourceUsage = { sourceInFrame: 0 };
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

  it("accepts the approved optional annotation setting through the existing saved export", async () => {
    const projects = vi.fn(() => Promise.resolve(Response.json(view)));
    const { authorized } = await authoringRequests(projects);
    const response = await authorized(path, { ...body, settings: { ...settings, includeNonSpokenAnnotations: false } });
    expect(response.status).toBe(200);
    const pair = await response.json() as { sidecarJson: string };
    const sidecar: unknown = JSON.parse(pair.sidecarJson);
    expect(sidecar).toHaveProperty("settings", { ...settings, includeNonSpokenAnnotations: false });
    expect(projects).toHaveBeenCalledTimes(1);
  });

  it("reads what still needs recording for a pickup script, of exactly the version on the page (#2012)", async () => {
    const status = { projectId, script: { documentId: saved.document.id, revision: 7, digest: view.digest }, lastShotOn: null,
      ...presenterRecordingStatusV2({ document: saved.document, recordings: [], readings: [] }) };
    let recording: unknown = status, code = 200;
    const projects = vi.fn((request: Request) => {
      expect(request.method).toBe("GET");
      expect(request.headers.get("authorization")).toBe(`Bearer ${privateToken}`);
      return Promise.resolve(request.url.endsWith("/presenter-recordings/status") ? Response.json(recording, { status: code }) : Response.json(view));
    });
    const { authorized } = await authoringRequests(projects);
    const asked = { ...body, settings: { ...settings, includeNonSpokenAnnotations: true }, pickups: { includeContext: true, choices: {} } };
    const response = await authorized(path, asked);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const script = await response.json() as { text: string; canCreate: boolean; needed: unknown[]; passages: { id: string; entries: { kind: string }[] }[] };
    expect(script).toMatchObject({ projectId, revision: 7, digest: view.digest, canCreate: true });
    expect(script.passages).toHaveLength(status.entries.length);
    expect(script.passages[0]!.entries[0]!.kind).toBe("never_recorded");
    // The page compares these with its own read, so they are that read's, unchanged.
    expect(JSON.stringify(script.needed)).toBe(JSON.stringify(status.entries));
    expect(script.text).toContain("hello");
    expect(projects.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
      `/v1/projects/${projectId}/document`, `/v1/projects/${projectId}/presenter-recordings/status`]);
    // Leaving every passage out makes nothing.
    const none = await authorized(path, { ...asked, pickups: { includeContext: true, choices: Object.fromEntries(script.passages.map(({ id }) => [id, { excluded: true }])) } });
    expect(await none.json()).toMatchObject({ canCreate: false, text: "" });

    const id = script.passages[0]!.id, reads = projects.mock.calls.length;
    for (const pickups of [null, {}, { includeContext: true }, { includeContext: 1, choices: {} }, { includeContext: true, choices: [] },
      { includeContext: true, choices: {}, text: "x" }, { includeContext: true, choices: { x: {} } }, { includeContext: true, choices: { [id]: { words: "x" } } },
      { includeContext: true, choices: { [id]: { before: -1 } } }, { includeContext: true, choices: { [id]: { after: 1e6 } } }, { includeContext: true, choices: { [id]: { excluded: 1 } } }]) {
      expect((await authorized(path, { ...asked, pickups })).status, JSON.stringify(pickups)).toBe(400);
    }
    expect((await authorized(path, { ...asked, settings })).status).toBe(400);
    expect((await authorized(path, { ...asked, settings: { ...asked.settings, includeBeatNumbers: true } })).status).toBe(400);
    expect((await authorized(path, { ...asked, settings: { ...asked.settings, simplifyCameraChanges: true } })).status).toBe(400);
    expect(projects.mock.calls.length).toBe(reads);

    // A row whose status can't be read is named, never left out silently.
    const rowId = status.entries[0]!.rowId;
    recording = { ...status, unreadableRowIds: [rowId], entries: status.entries.filter(entry => entry.rowId !== rowId), sentences: status.sentences.filter(sentence => sentence.rowId !== rowId) };
    expect(await (await authorized(path, asked)).json()).toMatchObject({ unlisted: 1,
      warnings: expect.arrayContaining([{ code: "PICKUP_ROW_UNREADABLE", blockId: rowId, message: expect.stringContaining("isn’t in this list") as string }]) as unknown[] });
    recording = { ...status, script: { ...status.script, revision: 8 } };
    const later = await authorized(path, asked);
    expect([later.status, await later.json()]).toEqual([409, { error: "saved_script_changed" }]);
    [recording, code] = [{ error: "private detail" }, 403];
    const refused = await authorized(path, asked);
    expect([refused.status, await refused.json()]).toEqual([403, { error: "saved_script_unavailable" }]);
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
      { ...body, settings: { ...settings, includeNonSpokenAnnotations: "false" } },
      { ...body, settings: { ...settings, simplifyCameraChanges: "true" } },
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

  it("preserves permission denials and refuses stale, inaccessible or corrupted saved heads without output, but not a missing camera choice", async () => {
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
    // A damaged script is refused even when its digest honestly describes the damage.
    const damaged = structuredClone(view.document);
    damaged.activeDraft.blocks.push(structuredClone(damaged.activeDraft.blocks[0]!));
    const damagedDigest = `sha256:${createHash("sha256").update(JSON.stringify(damaged)).digest("hex")}`;
    upstream = Response.json({ ...view, digest: damagedDigest, document: damaged });
    const unreadable = await authorized(path, { ...body, expectedDigest: damagedDigest });
    expect(unreadable.status).toBe(503);
    expect(await unreadable.json()).toEqual({ error: "saved_script_invalid" });

    // No camera choice is unfinished writing: the files are made, with a warning (TL#2009).
    const unfinished = structuredClone(view.document);
    const row = unfinished.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing fixture narration");
    row.primaryVisualSequence.slots = [];
    const savedOpen = checkedDocument(unfinished, projectId);
    const openView = { ...view, digest: savedOpen.digest, document: savedOpen.document };
    const openBody = { ...body, expectedDigest: savedOpen.digest };
    upstream = Response.json(openView);
    const made = await authorized(path, openBody);
    expect(made.status).toBe(200);
    const pair = await made.json() as { text: string; sidecarJson: string;
      warnings: Array<{ code: string; blockId: string }> };
    expect(pair.text).toMatch(/^\[OC\] \S/u);
    expect(pair.sidecarJson).toContain("prompter-export/v1");
    expect(pair.warnings).toContainEqual(expect.objectContaining({
      code: "PROMPTER_HOST_VISIBILITY_UNRESOLVED", blockId: row.id,
    }));
    // The same unfinished script gets no way around any other refusal.
    for (const [response, requested, status] of [
      [Response.json(openView), { ...openBody, expectedRevision: 6 }, 409],
      [Response.json(openView), body, 409],
      [Response.json(openView, { status: 401 }), openBody, 401],
      [Response.json(openView, { status: 403 }), openBody, 403],
      [Response.json(openView, { status: 404 }), openBody, 404],
      [Response.json({ ...openView, document: { ...openView.document, title: "tampered" } }), openBody, 503],
    ] as const) {
      upstream = response;
      const refusal = await authorized(path, requested);
      expect(refusal.status).toBe(status);
      expect(Object.keys(await refusal.json() as object)).toEqual(["error"]);
    }

    // Two recording passages with one ID could send a take to the wrong line, so the exporter still refuses.
    const savedInvalid = checkedDocument(withClashingPassage(view.document), projectId);
    upstream = Response.json({ ...view, digest: savedInvalid.digest, document: savedInvalid.document });
    const refused = await authorized(path, { ...body, expectedDigest: savedInvalid.digest });
    expect(refused.status).toBe(422);
    const validation = await refused.json() as { error: string; diagnostics: Array<{ code: string }>;
      text?: string; sidecarJson?: string };
    expect(validation.error).toBe("prompter_validation_failed");
    expect(validation.diagnostics.map(({ code }) => code)).toEqual(["PERFORMANCE_BEAT_ID_DUPLICATE"]);
    expect(validation).not.toHaveProperty("text");
    expect(validation).not.toHaveProperty("sidecarJson");
    expect(projects).toHaveBeenCalled();
  });
});

type CommandResult = { ok: boolean; document: ScriptDocumentV2; diagnostics: Array<{ code: string; message?: string }>;
  evidence?: { kind: string; blockIds: string[]; payloadIds: string[] } };

async function commandResult(response: Response): Promise<CommandResult> {
  expect(response.status).toBe(200);
  return await response.json() as CommandResult;
}

it("routes Table highlight edits only through the authorized exact revisioned command", async () => {
  const document = tableDocument({ ...singleTable(), highlightRows: [] });
  const { request, authorized, projects } = await authoringRequests();
  const command: TableHighlightCommandV2 = {
    kind: "edit_table_highlights", rowId: tableIds.row, overlayId: tableIds.overlay,
    expectedRowVersion: 1, expectedOverlayVersion: 1, edit: { kind: "set_rows", rows: [5, 2] },
  };
  const envelope = { document, command, expectedRowEditRevision: 0 };
  expect((await request("command", envelope)).status).toBe(401);
  expect((await authorized("command", envelope, { session: "f".repeat(64) })).status).toBe(401);
  expect((await authorized("command", envelope, { origin: "http://127.0.0.1:38430" })).status).toBe(403);
  expect((await authorized("command", envelope, { site: "cross-site" })).status).toBe(403);
  for (const bad of [
    { ...envelope, expectedRowEditRevision: undefined },
    { ...envelope, expectedRowEditRevision: -1 },
    { ...envelope, expectedRowEditRevision: 1.5 },
    { ...envelope, splitProof: "unexpected" },
    { ...envelope, command: { ...command, extra: true } },
    { ...envelope, command: { ...command, rowId: "not-uuid" } },
    { ...envelope, command: { ...command, overlayId: "not-uuid" } },
    { ...envelope, command: { ...command, expectedOverlayVersion: 0 } },
    { ...envelope, command: { ...command, expectedRowVersion: "1" } },
    { ...envelope, command: { ...command, edit: { kind: "set_rows", rows: [2, 2] } } },
    { ...envelope, command: { ...command, edit: { kind: "set_rows", rows: [0] } } },
    { ...envelope, command: { ...command, edit: { kind: "set_rows", rows: [1.5] } } },
    { ...envelope, command: { ...command, edit: { kind: "set_rows", rows: ["2"] } } },
    { ...envelope, command: { ...command, edit: { kind: "set_rows", rows: [2], extra: true } } },
    { ...envelope, command: { ...command, edit: { kind: "set_word", tokenId: "not-uuid" } } },
    { ...envelope, command: { ...command, edit: { kind: "set_word", tokenId: tokenId(2), quotedWord: "gamma" } } },
    { ...envelope, command: { ...command, edit: { kind: "clear_word", tokenId: tokenId(2) } } },
    { ...envelope, command: { ...command, edit: { kind: "unknown" } } },
  ]) {
    const response = await authorized("command", bad);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_command" });
  }

  const selected = await commandResult(await authorized("command", envelope));
  expect(selected.ok, JSON.stringify(selected.diagnostics)).toBe(true);
  expect(selected.document).toEqual(applyRowEditV2(document, 0, command).document);
  expect(selected.document.rowEditRevision).toBe(1);
  expect(selected.document.activeDraft.blocks[0]).toMatchObject({
    version: 1, overlayEvents: [{ version: 2, table: { values: { highlightRows: [2, 5] } } }],
  });
  const wordCommand: TableHighlightCommandV2 = {
    ...command, expectedOverlayVersion: 2, edit: { kind: "set_word", tokenId: tokenId(2) },
  };
  const next = { document: selected.document, command: wordCommand, expectedRowEditRevision: 1 };
  for (const { input, code } of [
    { input: { ...next, expectedRowEditRevision: 0 }, code: "ROW_REVISION_STALE" },
    { input: { ...next, command: { ...wordCommand, expectedRowVersion: 2 } }, code: "TABLE_HIGHLIGHT_STALE" },
    { input: { ...next, command: { ...wordCommand, expectedOverlayVersion: 1 } }, code: "TABLE_HIGHLIGHT_STALE" },
    { input: { ...next, command: { ...wordCommand, overlayId: randomUUID() } }, code: "TABLE_HIGHLIGHT_TARGET_INVALID" },
    { input: { ...next, command: { ...wordCommand, edit: { kind: "set_word", tokenId: tokenId(4) } } }, code: "TABLE_HIGHLIGHT_WORD_INVALID" },
    { input: { ...next, command: { ...wordCommand, edit: { kind: "set_rows", rows: [6] } } }, code: "TABLE_HIGHLIGHT_ROW_INVALID" },
  ]) {
    const refused = await commandResult(await authorized("command", input));
    expect(refused).toMatchObject({ ok: false, document: selected.document });
    expect(refused.diagnostics.map((item) => item.code)).toContain(code);
  }
  const word = await commandResult(await authorized("command", next));
  expect(word.ok, JSON.stringify(word.diagnostics)).toBe(true);
  expect(word.document).toEqual(applyRowEditV2(selected.document, 1, wordCommand).document);
  expect(word.document.rowEditRevision).toBe(2);
  expect(word.document.activeDraft.blocks[0]).toMatchObject({
    version: 1, overlayEvents: [{ version: 3, table: { values: {
      highlightRows: [2, 5], highlightWord: wordAnchor(2),
    } } }],
  });
  expect(projects).not.toHaveBeenCalled();
});

it("checks current account membership before computing a Table highlight candidate", async () => {
  const document = tableDocument({ ...singleTable(), highlightRows: [] });
  const origin = "http://127.0.0.1:38429";
  let role = "viewer";
  const projects = vi.fn((request: Request) => {
    expect(request.method).toBe("GET");
    expect(request.url).toBe(`${origin}/v1/projects/${document.projectId}/access`);
    return Promise.resolve(Response.json({ role }));
  });
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects, undefined, true);
  const command: TableHighlightCommandV2 = {
    kind: "edit_table_highlights", rowId: tableIds.row, overlayId: tableIds.overlay,
    expectedRowVersion: 1, expectedOverlayVersion: 1, edit: { kind: "set_rows", rows: [2] },
  };
  const post = async () => {
    const response = await host.handle(new Request(`${origin}/authoring/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": "same-origin", Origin: origin },
      body: JSON.stringify({ document, command, expectedRowEditRevision: 0 }),
    }));
    if (!response) throw new Error("Missing account response");
    return response;
  };
  const denied = await post();
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({ error: "action_not_allowed" });
  role = "editor";
  const accepted = await commandResult(await post());
  expect(accepted.ok, JSON.stringify(accepted.diagnostics)).toBe(true);
  expect(accepted.document).toEqual(applyRowEditV2(document, 0, command).document);
  role = "viewer";
  expect((await post()).status).toBe(403);
  expect(projects).toHaveBeenCalledTimes(3);
});

describe("browser transition commands (#677)", () => {
  it("projects the named pair through the enrolled host and removes only that intent", async () => {
    const { document, source, narrated, blank } = pictureMoveFixture();
    const root = source.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("missing clip root");
    narrated.primaryVisualSequence!.slots[0] = {
      ...structuredClone(root), id: randomUUID(),
      payload: { ...root.payload, payloadId: randomUUID() },
    };
    blank.state = "excluded";
    prepareTransitionFixture(document);
    const dir = await mkdtemp(join(tmpdir(), "transition-evidence-"));
    dirs.push(dir);
    const evidencePath = join(dir, "compiler-dependencies.json");
    const savedRevision = (input: ScriptDocumentV2) => (input.rowEditRevision ?? 0) + 1;
    const view = (input: ScriptDocumentV2): DocumentView => ({
      projectId: input.projectId, document: input, revision: savedRevision(input), digest: input.liveContentHash,
    });
    let current = document;
    const history = new Map<number, DocumentView>();
    const projects = vi.fn((request: Request) => {
      const path = new URL(request.url).pathname;
      const saved = path.endsWith("/document") ? view(current) : history.get(Number(path.split("/").at(-1)));
      return Promise.resolve(saved ? Response.json(saved) : Response.json({ error: "not_found" }, { status: 404 }));
    });
    const { authorized } = await authoringRequests(projects, {
      projectId: document.projectId, mediaRoot: dir, preparedInputs: dir, cwd: dir, python: "unused",
    });
    const refresh = async (input: ScriptDocumentV2) => {
      current = input;
      history.set(savedRevision(input), view(input));
      await writeFile(evidencePath, JSON.stringify(transitionEvidenceFixture(input, savedRevision(input))));
    };
    const absent = await authoringRequests();
    const command = { kind: "add_row_transition", transitionId: randomUUID(), fromRowId: source.id,
      toRowId: narrated.id, expectedFromVersion: source.version, expectedToVersion: narrated.version };
    const envelope = { document, command, expectedRowEditRevision: document.rowEditRevision ?? 0 };
    const unavailable = (result: CommandResult, unchanged = document) => {
      expect(result).toMatchObject({ ok: false, document: unchanged, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
    };
    unavailable(await commandResult(await absent.authorized("command", envelope)));
    unavailable(await commandResult(await authorized("command", envelope)));
    const staleEvidence = transitionEvidenceFixture(document, savedRevision(document));
    staleEvidence.document.liveHeadSequence += 1;
    await writeFile(evidencePath, JSON.stringify(staleEvidence));
    unavailable(await commandResult(await authorized("command", envelope)));
    const wrongRevision = transitionEvidenceFixture(document, savedRevision(document) + 1);
    await writeFile(evidencePath, JSON.stringify(wrongRevision));
    unavailable(await commandResult(await authorized("command", envelope)));
    const foreign = transitionEvidenceFixture(document, savedRevision(document));
    foreign.document.projectId = randomUUID();
    await writeFile(evidencePath, JSON.stringify(foreign));
    unavailable(await commandResult(await authorized("command", envelope)));
    await refresh(document);
    const forged = structuredClone(document);
    forged.title = "Not the saved head";
    expect(await commandResult(await authorized("command", { ...envelope, document: forged }))).toMatchObject({
      ok: false, document: forged, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }],
    });
    expect((await authorized("command", { ...envelope, command: { ...command, handles: 100 } })).status).toBe(400);
    const added = await commandResult(await authorized("command", envelope));
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.rowTransitions).toEqual([{ id: command.transitionId, fromRowId: source.id,
      toRowId: narrated.id, effect: "Cross Dissolve", settings: { durationFrames: 12, alignment: "center" }, state: "active" }]);
    expect(added.document.activeDraft).toEqual(document.activeDraft);
    expect(added.document.rowEditRevision).toBe(envelope.expectedRowEditRevision + 1);
    current = added.document;
    const edit = { ...command, kind: "edit_row_transition", settings: { durationFrames: 20, alignment: "left" } };
    const editEnvelope = { document: added.document, command: edit, expectedRowEditRevision: added.document.rowEditRevision };
    expect(await commandResult(await authorized("command", { ...editEnvelope, expectedRowEditRevision: envelope.expectedRowEditRevision })))
      .toMatchObject({ ok: false, document: added.document, diagnostics: [{ code: "ROW_REVISION_STALE" }] });
    unavailable(await commandResult(await authorized("command", envelope)));
    expect((await authorized("command", { ...editEnvelope, command: { ...edit, settings: { ...edit.settings, handles: 100 } } })).status).toBe(400);
    expect((await authorized("command", { document: added.document, command: edit })).status).toBe(400);
    const overlong = await commandResult(await authorized("command", {
      ...editEnvelope, command: { ...edit, settings: { durationFrames: 200, alignment: "center" } },
    }));
    expect(overlong).toMatchObject({ ok: false, document: added.document, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
    const edited = await commandResult(await authorized("command", editEnvelope));
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    expect(edited.document).toEqual({ ...added.document, rowEditRevision: (added.document.rowEditRevision ?? 0) + 1,
      rowTransitions: [{ ...added.document.rowTransitions![0]!, settings: edit.settings }] });

    const changed = { ...added.document, title: "Changed after preparation" };
    current = changed;
    unavailable(await commandResult(await authorized("command", { ...editEnvelope, document: changed })), changed);
    const changedClip = structuredClone(added.document);
    const row = changedClip.activeDraft.blocks[0];
    const clip = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
    if (clip?.kind !== "content" || clip.payload.kind !== "visual") throw new Error("missing clip root");
    clip.payload.sourceUsage = { sourceInFrame: 31 };
    current = changedClip;
    unavailable(await commandResult(await authorized("command", { ...editEnvelope, document: changedClip })), changedClip);
    current = added.document;
    history.delete(savedRevision(document));
    unavailable(await commandResult(await authorized("command", editEnvelope)), added.document);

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
    await refresh(sectioned);
    const across = await commandResult(await authorized("command", { ...envelope, document: sectioned }));
    expect(across.ok, JSON.stringify(across.diagnostics)).toBe(true);
    expect(across.document.rowTransitions).toEqual(added.document.rowTransitions);

    const opening = { kind: "add_row_transition", transitionId: randomUUID(), toRowId: source.id,
      expectedToVersion: source.version };
    current = across.document;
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
    expect(projects).toHaveBeenCalled();
  });
});

describe("browser transition menu commands (#1033)", () => {
  it.each(["keep-existing removal", "reorder"] as const)("#1196 edits a retained Cross Dissolve after %s without a Build adapter", async (curation) => {
    const { document, source, narrated, blank } = pictureMoveFixture();
    const root = source.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("missing clip root");
    narrated.primaryVisualSequence!.slots[0] = {
      ...structuredClone(root), id: randomUUID(),
      payload: { ...root.payload, payloadId: randomUUID() },
    };
    blank.state = "excluded";
    prepareTransitionFixture(document);
    const reorder = curation === "reorder";
    if (reorder) document.scriptSettings = { transitionMenu: [cross, wipe] };
    const dir = await mkdtemp(join(tmpdir(), "retained-transition-edit-"));
    dirs.push(dir);
    const saved = new Map<number, ScriptDocumentV2>([[7, document]]);
    let revision = 7;
    await writeFile(join(dir, "compiler-dependencies.json"), JSON.stringify(transitionEvidenceFixture(document, revision)));
    const projects = vi.fn((request: Request) => {
      const history = /\/history\/([0-9]+)$/u.exec(new URL(request.url).pathname);
      const at = history ? Number(history[1]) : revision;
      const head = saved.get(at);
      return Promise.resolve(head ? Response.json({ document: head, revision: at, digest: head.liveContentHash })
        : Response.json({ error: "not_found" }, { status: 404 }));
    });
    const evidence = { projectId: document.projectId, preparedInputs: dir };
    const qualified = await authoringRequests(projects, undefined, { ...evidence, resolveTarget: transitionTargetFixture });
    const { authorized } = await authoringRequests(projects, undefined, evidence);
    const pair = { transitionId: randomUUID(), fromRowId: source.id, toRowId: narrated.id,
      expectedFromVersion: source.version, expectedToVersion: narrated.version };
    const added = await commandResult(await qualified.authorized("command", { document, expectedRowEditRevision: document.rowEditRevision ?? 0,
      command: { ...pair, kind: "add_row_transition", choice: { menuId: cross, settings: { durationFrames: 24, alignment: "center" } } } }));
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    saved.set(++revision, added.document);
    const menu: TransitionMenuCommandV2 = reorder
      ? { kind: "set_transition_menu", expectedMenu: [cross, wipe], menu: [wipe, cross], removals: [] }
      : { kind: "set_transition_menu", expectedMenu: [cross], menu: [],
        removals: [{ menuId: cross, expectedUses: transitionUseSnapshotsV2(added.document, cross), actions: [] }] };
    const curated = await commandResult(await authorized("command", { document: added.document,
      expectedRowEditRevision: added.document.rowEditRevision, command: menu }));
    expect(curated.ok, JSON.stringify(curated.diagnostics)).toBe(true);
    expect(curated.document.scriptSettings?.transitionMenu).toEqual(menu.menu);
    expect(curated.document.rowTransitions).toEqual(added.document.rowTransitions);
    saved.set(++revision, curated.document);
    const settings = { durationFrames: 12, alignment: "center" };
    const envelope = { document: curated.document, expectedRowEditRevision: curated.document.rowEditRevision,
      command: { ...pair, kind: "edit_row_transition", settings } };
    const overlong = await commandResult(await authorized("command", { ...envelope,
      command: { ...envelope.command, settings: { ...settings, durationFrames: 200 } } }));
    expect(overlong).toMatchObject({ ok: false, document: curated.document, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
    const edited = await commandResult(await authorized("command", envelope));
    expect.soft(edited.ok, "retained edit: " + JSON.stringify(edited.diagnostics)).toBe(true);
    expect.soft(edited.document.rowTransitions).toEqual([{ ...added.document.rowTransitions![0]!, settings }]);
    const projection = await authorized("projection", { document: curated.document, includeTransitionMenu: true,
      transitionDivider: { transitionId: pair.transitionId, fromRowId: source.id, toRowId: narrated.id } });
    expect(projection.status).toBe(200);
    const { transitionMenu } = await projection.json() as { transitionMenu: {
      inMenu: Array<{ id: string; recoveries?: unknown[] }>; outsideMenu: Array<{ id: string; recoveries?: unknown[] }>;
    } };
    expect([...transitionMenu.inMenu, ...transitionMenu.outsideMenu].find(entry => entry.id === cross)?.recoveries,
      "retained edit recoveries").toContainEqual(settings);
    // #1178: the author hears why saved values stopped fitting, and nothing while they still fit.
    const fit = async (next: ScriptDocumentV2) => await (await authorized("projection", { document: next, includeTransitionMenu: true,
      transitionDivider: { transitionId: pair.transitionId, fromRowId: source.id, toRowId: narrated.id } })).json() as Record<string, unknown>;
    expect(await fit(curated.document)).not.toHaveProperty("transitionEditProblem");
    const tooLong = structuredClone(curated.document);
    tooLong.rowTransitions![0]!.settings = { durationFrames: 200, alignment: "center" };
    saved.set(++revision, tooLong);
    expect(await fit(tooLong)).toMatchObject({ transitionEditSettings: { durationFrames: 200, alignment: "center" },
      transitionEditProblem: expect.stringMatching(/^Insufficient source handles/u) as unknown });
  });

  it("refuses a geometry-legal edit that the current Build target cannot deliver", async () => {
    const { document, source, narrated, blank } = pictureMoveFixture();
    const root = source.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("missing clip root");
    narrated.primaryVisualSequence!.slots[0] = {
      ...structuredClone(root), id: randomUUID(), payload: { ...root.payload, payloadId: randomUUID() },
    };
    blank.state = "excluded";
    prepareTransitionFixture(document);
    document.scriptSettings = { transitionMenu: [cross] };
    const dir = await mkdtemp(join(tmpdir(), "transition-edit-target-"));
    dirs.push(dir);
    let head = document;
    let revision = 7;
    let build = "21.2.0.6";
    const refresh = async (next: ScriptDocumentV2) => {
      head = next;
      await writeFile(join(dir, "compiler-dependencies.json"), JSON.stringify(transitionEvidenceFixture(head, revision)));
    };
    const { authorized } = await authoringRequests(() => Promise.resolve(Response.json({
      document: head, revision, digest: head.liveContentHash,
    })), undefined, { projectId: document.projectId, preparedInputs: dir,
      resolveTarget: () => ({ ...transitionTargetFixture(), build }) });
    await refresh(document);
    const pair = { transitionId: randomUUID(), fromRowId: source.id, toRowId: narrated.id,
      expectedFromVersion: source.version, expectedToVersion: narrated.version };
    const add = await commandResult(await authorized("command", { document, expectedRowEditRevision: document.rowEditRevision ?? 0,
      command: { ...pair, kind: "add_row_transition", choice: { menuId: cross, settings: { durationFrames: 24, alignment: "center" } } } }));
    expect(add.ok, JSON.stringify(add.diagnostics)).toBe(true);
    revision++;
    await refresh(add.document);
    const edit = { ...pair, kind: "edit_row_transition", settings: { durationFrames: 12, alignment: "center" } };
    const envelope = { document: head, command: edit, expectedRowEditRevision: head.rowEditRevision };
    const denied = await commandResult(await authorized("command", envelope));
    expect(denied).toMatchObject({ ok: false, document: head, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
    expect(denied.diagnostics[0]?.message).toContain("24-frame");
    build = "21.1.1.10";
    const allowed = await commandResult(await authorized("command", envelope));
    expect(allowed.ok, JSON.stringify(allowed.diagnostics)).toBe(true);
    expect(allowed.document.rowTransitions?.[0]?.settings).toEqual(edit.settings);
    expect(allowed.document.activeDraft).toEqual(head.activeDraft);
  });

  it("carries timing evidence across transition-only saves when the saved basis is otherwise identical", async () => {
    const { document, source, narrated, blank } = pictureMoveFixture();
    const root = source.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("missing clip root");
    narrated.primaryVisualSequence!.slots[0] = {
      ...structuredClone(root), id: randomUUID(), payload: { ...root.payload, payloadId: randomUUID() },
    };
    blank.state = "excluded";
    prepareTransitionFixture(document);
    document.scriptSettings = { transitionMenu: [cross, wipe] };
    const dir = await mkdtemp(join(tmpdir(), "transition-menu-carry-"));
    dirs.push(dir);
    // Evidence was prepared once, for storage revision 7, and is not refreshed.
    await writeFile(join(dir, "compiler-dependencies.json"), JSON.stringify(transitionEvidenceFixture(document, 7)));
    const saved = new Map<number, ScriptDocumentV2>([[7, document]]);
    let revision = 7;
    const projects = vi.fn((request: Request) => {
      const history = /\/history\/([0-9]+)$/u.exec(new URL(request.url).pathname);
      const at = history ? Number(history[1]) : revision;
      const body = saved.get(at);
      return Promise.resolve(body ? Response.json({ document: body, revision: at, digest: body.liveContentHash })
        : Response.json({ error: "not_found" }, { status: 404 }));
    });
    const { authorized } = await authoringRequests(projects, undefined, {
      projectId: document.projectId, preparedInputs: dir, resolveTarget: () => ({ ...transitionTargetFixture(), build: "21.1.1.10" }),
    });
    const save = (next: ScriptDocumentV2) => saved.set(++revision, next);
    const reordered = await commandResult(await authorized("command", { document, expectedRowEditRevision: document.rowEditRevision ?? 0,
      command: { kind: "set_transition_menu", expectedMenu: [cross, wipe], menu: [wipe, cross], removals: [] } }));
    expect(reordered.ok, JSON.stringify(reordered.diagnostics)).toBe(true);
    save(reordered.document);
    // After reload the chooser still resolves current geometry for the divider.
    const divider = { transitionId: randomUUID(), fromRowId: source.id, toRowId: narrated.id };
    const projection = await (await authorized("projection", { document: reordered.document, includeTransitionMenu: true,
      transitionDivider: divider })).json() as { transitionMenu: { inMenu: Array<{ id: string; recoveries?: unknown[] }> } };
    expect(projection.transitionMenu.inMenu.find(entry => entry.id === cross)?.recoveries?.length).toBeGreaterThan(0);
    const add = { kind: "add_row_transition", ...divider, expectedFromVersion: source.version, expectedToVersion: narrated.version,
      choice: { menuId: cross, settings: { durationFrames: 24, alignment: "center" } } };
    const added = await commandResult(await authorized("command", { document: reordered.document,
      expectedRowEditRevision: reordered.document.rowEditRevision, command: add }));
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.rowTransitions).toEqual([{ id: divider.transitionId, fromRowId: source.id, toRowId: narrated.id,
      effect: "Cross Dissolve", state: "active", settings: { durationFrames: 24, alignment: "center" } }]);
    save(added.document);
    // A later transition-only save still reuses the same evidence.
    const edited = await commandResult(await authorized("command", { document: added.document,
      expectedRowEditRevision: added.document.rowEditRevision, command: { ...add, kind: "edit_row_transition", choice: undefined,
        settings: { durationFrames: 12, alignment: "center" } } }));
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);

    // Any other saved change since the evidence revision fails closed.
    const renamed = { ...reordered.document, title: "Changed after preparation" };
    saved.set(revision = 8, renamed);
    saved.delete(9);
    expect(await commandResult(await authorized("command", { document: renamed,
      expectedRowEditRevision: renamed.rowEditRevision, command: add }))).toMatchObject({
      ok: false, document: renamed, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
    // Unreadable history also fails closed.
    saved.set(8, reordered.document);
    saved.delete(7);
    expect(await commandResult(await authorized("command", { document: reordered.document,
      expectedRowEditRevision: reordered.document.rowEditRevision, command: add }))).toMatchObject({
      ok: false, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
  });

  it("binds qualification and all selected replacements to the current saved revision", async () => {
    const { document, source, narrated, blank } = pictureMoveFixture();
    const root = source.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("missing clip root");
    const visualPayload = root.payload;
    narrated.primaryVisualSequence!.slots[0] = {
      ...structuredClone(root), id: randomUUID(), payload: { ...visualPayload, payloadId: randomUUID() },
    };
    const extra = ["c0", "d0"].map(orderKey => {
      const row = structuredClone(narrated);
      row.id = randomUUID();
      row.orderKey = orderKey;
      row.tokens = row.tokens.map(token => ({ ...token, id: randomUUID() }));
      row.primaryVisualSequence!.id = randomUUID();
      row.primaryVisualSequence!.slots[0] = {
        ...structuredClone(root), id: randomUUID(), payload: { ...visualPayload, payloadId: randomUUID() },
      };
      return row;
    });
    blank.orderKey = "e0";
    blank.state = "excluded";
    document.activeDraft.blocks.splice(2, 0, ...extra);
    prepareTransitionFixture(document);
    document.scriptSettings = { ...document.scriptSettings, transitionMenu: [cross, wipe] };
    document.rowTransitions = [[source, narrated], extra].map(pair => ({
      id: randomUUID(), fromRowId: pair[0]!.id, toRowId: pair[1]!.id, effect: "Cross Dissolve",
      state: "active", settings: { durationFrames: 24, alignment: "center" },
    }));
    const original = structuredClone(document);
    const dir = await mkdtemp(join(tmpdir(), "transition-menu-evidence-"));
    dirs.push(dir);
    const path = join(dir, "compiler-dependencies.json");
    const revision = 7;
    let head = document;
    let racing = false;
    let reads = 0;
    const projects = vi.fn(() => Promise.resolve(Response.json({
      document: head, revision: revision + (racing && ++reads === 2 ? 1 : 0), digest: head.liveContentHash,
    })));
    const { authorized } = await authoringRequests(projects, undefined, {
      projectId: document.projectId, preparedInputs: dir, resolveTarget: transitionTargetFixture,
    });
    const absent = await authoringRequests(projects);
    const command: TransitionMenuCommandV2 = {
      kind: "set_transition_menu", expectedMenu: [cross, wipe], menu: [wipe],
      removals: [{ menuId: cross, expectedUses: transitionUseSnapshotsV2(document, cross),
        actions: document.rowTransitions.map(intent => ({ transitionId: intent.id, kind: "replace", menuId: wipe,
          settings: { durationFrames: 24, alignment: "center", angle: 180 } })) }],
    };
    const envelope = { document, command, expectedRowEditRevision: document.rowEditRevision ?? 0 };
    const post = async () => commandResult(await authorized("command", envelope));
    const refused = (result: CommandResult) => {
      expect(result).toMatchObject({ ok: false, document, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
    };
    await writeFile(path, JSON.stringify(transitionEvidenceFixture(document, revision)));
    const projection = await authorized("projection", { document, includeTransitionMenu: true });
    expect(projection.status).toBe(200);
    expect(await projection.json()).toMatchObject({ transitionMenuEditable: true,
      transitionMenu: { inMenu: [{ id: cross, availability: { available: true } }, { id: wipe, availability: { available: true } }] } });
    refused(await commandResult(await absent.authorized("command", envelope)));
    expect((await authorized("command", { ...envelope, command: { ...command, target: transitionTargetFixture() } })).status).toBe(400);
    head = { ...document, title: "New saved head" };
    refused(await post());
    head = document;
    racing = true;
    reads = 0;
    refused(await post());
    racing = false;
    await writeFile(path, JSON.stringify(transitionEvidenceFixture(document, revision + 1)));
    refused(await post());

    // First pair is qualified, but a second incoming clip has only two frames of lead-in.
    const short = structuredClone(document);
    const last = short.activeDraft.blocks.find(row => row.id === extra[1]!.id);
    if (last?.type !== "narration") throw new Error("missing second incoming row");
    const slot = last.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("missing incoming clip");
    slot.payload.sourceUsage = { sourceInFrame: 2 };
    head = short;
    await writeFile(path, JSON.stringify(transitionEvidenceFixture(short, revision)));
    const failed = await commandResult(await authorized("command", { ...envelope, document: short }));
    expect(failed).toMatchObject({ ok: false, document: short, diagnostics: [{ code: "ROW_TRANSITION_UNAVAILABLE" }] });
    head = document;
    await writeFile(path, JSON.stringify(transitionEvidenceFixture(document, revision)));
    const replaced = await post();
    expect(replaced.ok, JSON.stringify(replaced.diagnostics)).toBe(true);
    expect(replaced.document).toEqual({ ...document, rowEditRevision: envelope.expectedRowEditRevision + 1,
      scriptSettings: { ...document.scriptSettings, transitionMenu: [wipe] },
      rowTransitions: document.rowTransitions.map(intent => ({ ...intent, effect: "Edge Wipe",
        settings: { durationFrames: 24, alignment: "center", angle: 180 } })) });

    const cut = { ...command, removals: [{ ...command.removals[0]!,
      actions: [{ kind: "cut", transitionId: document.rowTransitions[0]!.id }] }] };
    const cutResult = await commandResult(await absent.authorized("command", { ...envelope, command: cut }));
    expect(cutResult.ok, JSON.stringify(cutResult.diagnostics)).toBe(true);
    expect(cutResult.document.rowTransitions).toEqual(document.rowTransitions.slice(1));
    expect(cutResult.document.scriptSettings?.transitionMenu).toEqual([wipe]);
    expect(document).toEqual(original);

    // An enrolled account editor cannot use the preview command as an atomic CRDT mutation.
    const origin = "http://127.0.0.1:38429";
    const live = createAuthoringHandler(origin, `Bearer ${privateToken}`,
      () => Promise.resolve(Response.json({ role: "producer" })), undefined, true);
    const liveResponse = await live.handle(new Request(`${origin}/authoring/command`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": "same-origin", Origin: origin }, body: JSON.stringify({ ...envelope, command: cut }),
    }));
    if (!liveResponse) throw new Error("missing account response");
    refused(await commandResult(liveResponse));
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
    // #2046: an Editor's edit asks whether the script is locked. These never were.
    if (sql.includes("FROM vera_script_locks")) return Promise.resolve({ rows: [] });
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
const OTHER_RESEARCH_PROJECT = researchId(710099);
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
    extraVisibleProjects: [] as Array<{ id: string; name: string }>,
    quoteDisplayText: "This is the spoken quotation.", quoteImage: "none",
    quoteImportProvenance: undefined as unknown, stillImportProvenance: undefined as unknown, audioImportProvenance: undefined as unknown,
    quoteLogger: undefined as string | undefined, quoteSourceSubtype: undefined as string | undefined,
    quoteAttachmentStatus: 0, quoteThumbnailStatus: 0, quoteThumbnailStalled: false, quoteProject: RESEARCH_PROJECT, missingQuote: false, missingQuoteSource: false,
    stillProject: RESEARCH_PROJECT, missingStill: false, corruptThumbnail: false, oversizedStill: false,
    transcriptVersion: 4, transcriptProject: RESEARCH_PROJECT, audioVersion: 3, audioOriginal: null as string | null,
    // #919: a revised current range and a fuller transcript workspace than the cue-only default.
    selectionOverride: undefined as undefined | Partial<ReturnType<typeof researchCandidate>["selection"]>,
    transcriptOverride: undefined as unknown, extraClips: [] as unknown[], members: [] as unknown, membersStatus: 0, membersOffline: false, membersMalformedJson: false,
    clipStatus: 0, labelStatus: 0, lateClipStatus: 0, olderResearch: false, clipWithoutCreator: false, clipExtras: {} as Record<string, unknown>, clipIncluded: true, extraClipsFirst: false, playerDetail: undefined as ReturnType<typeof playerResearchCandidate> | undefined, quoteTotal: 1,
    preLibraryCatalog: false, libraryClip: undefined as ReturnType<typeof libraryResearchCandidate> | undefined,
    missingClipPreview: false };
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
      ...state.extraVisibleProjects,
    ] : []));
    const project = `/api/projects/${RESEARCH_PROJECT}`;
    if (pathname === `${project}/members`) {
      if (state.membersOffline) return Promise.reject(new Error(RESEARCH_SECRET));
      if (state.membersStatus) return Promise.resolve(new Response(RESEARCH_SECRET, { status: state.membersStatus }));
      if (state.membersMalformedJson) return Promise.resolve(new Response("not JSON"));
      return Promise.resolve(Response.json(state.members));
    }
    if (state.clipStatus && (pathname === `/api/authoring/projects/${RESEARCH_PROJECT}/clip-catalog` || pathname === `${project}/clips/${RESEARCH_CLIP}`)) {
      return Promise.resolve(new Response(null, { status: state.clipStatus }));
    }
    const quote = { kind: "quote", id: RESEARCH_QUOTE, projectId: state.quoteProject,
      sourceId: RESEARCH_QUOTE_SOURCE, version: state.quoteVersion, createdBy: state.quoteLogger,
      importProvenance: state.quoteImportProvenance, content: {
        text: "This is the longer original quotation.", latestDisplayText: state.quoteDisplayText,
        speaker: "Sam Producer", hidden: RESEARCH_SECRET,
      } };
    const audio = { kind: "audio", id: RESEARCH_AUDIO, projectId: RESEARCH_PROJECT,
      sourceId: RESEARCH_AUDIO_SOURCE, version: state.audioVersion, importProvenance: state.audioImportProvenance, content: {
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
      origin: state.audioOriginal ? { kind: "file", originalSha256: state.audioOriginal } : { kind: "url" }, peaks: Array(256).fill(0.2),
    }));
    if (pathname === `${project}/audio/${RESEARCH_AUDIO_SOURCE}/playback`) return Promise.resolve(
      new Response(audioBytes, { headers: { "Content-Type": "audio/wav" } }));
    if (pathname === `${project}/items` && searchParams.get("kind") === "quote") {
      const offset = Number(searchParams.get("offset") ?? 0);
      const limit = Number(searchParams.get("limit") ?? 21);
      const all = Array.from({ length: state.quoteTotal }, (_, i) => i === 0 ? quote :
        { ...quote, id: researchId(711000 + i) });
      return Promise.resolve(Response.json(all.slice(offset, offset + limit)));
    }
    if (pathname === `${project}/items/${RESEARCH_QUOTE}`) {
      if (state.missingQuote) return Promise.resolve(new Response(null, { status: 404 }));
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
    if (pathname === `${project}/sources/${RESEARCH_QUOTE_SOURCE}` && state.missingQuoteSource) return Promise.resolve(new Response(null, { status: 404 }));
    if (pathname === `${project}/sources/${RESEARCH_QUOTE_SOURCE}`) return Promise.resolve(Response.json({
      id: RESEARCH_QUOTE_SOURCE, projectId: RESEARCH_PROJECT, kind: "offline", details: { subtype: state.quoteSourceSubtype },
      bibliography: { title: { value: "A synthetic source" } }, hidden: RESEARCH_SECRET,
    }));
    if (pathname.includes("/library-reference-pictures/")) {
      const picture = `${project}/library-reference-pictures/source/${RESEARCH_QUOTE_SOURCE}`;
      if (pathname === `${project}/library-reference-pictures/quote/${RESEARCH_QUOTE}` && state.quoteAttachmentStatus) {
        return Promise.resolve(new Response(RESEARCH_SECRET, { status: state.quoteAttachmentStatus }));
      }
      if (state.quoteImage === "none" || !pathname.startsWith(picture)) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      if (pathname === picture) return Promise.resolve(Response.json({ revisionId: RESEARCH_QUOTE_PICTURE,
        assets: { original: keptStillAsset, thumbnail: keptStillAsset } }));
      if (pathname === `${picture}/thumbnail` && state.quoteThumbnailStalled) {
        return new Promise<Response>(() => undefined);
      }
      if (pathname === `${picture}/thumbnail` && state.quoteThumbnailStatus) {
        return Promise.resolve(new Response(RESEARCH_SECRET, { status: state.quoteThumbnailStatus }));
      }
      return Promise.resolve(new Response(state.quoteImage === "valid" ? thumbnailBytes : Buffer.alloc(thumbnailBytes.length),
        { headers: { "Content-Type": "image/webp" } }));
    }
    if (pathname === `${project}/sources/${RESEARCH_STILL_SOURCE}`) return Promise.resolve(Response.json({
      id: RESEARCH_STILL_SOURCE, projectId: RESEARCH_PROJECT, kind: "image", details: {},
      bibliography: { title: { value: "Synthetic photo source" } },
    }));
    const still = { kind: "still", id: RESEARCH_STILL, projectId: state.stillProject,
      sourceId: RESEARCH_STILL_SOURCE, version: state.stillVersion, importProvenance: state.stillImportProvenance, content: { title: "Saved photo",
        credit: "Test photographer", licence: "Test permission", hiddenBearer: RESEARCH_SECRET } };
    if (pathname === `${project}/items`) return Promise.resolve(Response.json([
      still, { ...still, id: LEGACY_STILL },
    ]));
    if (pathname === `${project}/items/${RESEARCH_STILL}`) return Promise.resolve(Response.json(still));
    if (pathname.startsWith(`${project}/items/`)) return Promise.resolve(new Response(null, { status: 404 }));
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
    if (state.clipWithoutCreator) delete candidate.createdBy;
    const clip = { ...candidate, ...state.clipExtras, createdByName: RESEARCH_SECRET, hiddenBearer: RESEARCH_SECRET,
      video: { ...candidate.video, hiddenBearer: RESEARCH_SECRET },
      selection: { ...candidate.selection, hiddenBearer: RESEARCH_SECRET } };
    // Research before the compact catalog: no such route, and a list silently capped at 500.
    if (state.olderResearch && pathname.endsWith("/clip-catalog")) {
      return Promise.resolve(Response.json({ message: "Route not found" }, { status: 404 }));
    }
    if (state.olderResearch && pathname === `${project}/clips`) {
      return Promise.resolve(Response.json([clip, ...state.extraClips].slice(0, 500)));
    }
    if (pathname === `/api/authoring/projects/${RESEARCH_PROJECT}/clip-catalog`) {
      const includeLibrary = searchParams.get("includeLibraryClips") === "true";
      if (includeLibrary && state.preLibraryCatalog) return Promise.resolve(new Response(null, { status: 400 }));
      const rows = [
        ...(state.extraClipsFirst ? state.extraClips : []),
        ...(state.clipIncluded ? [clip] : []),
        ...(!state.extraClipsFirst ? state.extraClips : []),
        ...(includeLibrary && state.libraryClip ? [state.libraryClip] : []),
      ];
      const cursor = searchParams.get("cursor");
      const offset = cursor ? Number(cursor.slice("pageoffset".length)) : 0;
      if (cursor && state.lateClipStatus) return Promise.resolve(new Response(null, { status: state.lateClipStatus }));
      if (searchParams.get("limit") !== "50") return Promise.resolve(new Response(null, { status: 400 }));
      return Promise.resolve(Response.json({ projectId: RESEARCH_PROJECT, clips: rows.slice(offset, offset + 50),
        nextCursor: offset + 50 < rows.length ? "pageoffset" + (offset + 50) : null, syncCursor: "123" }));
    }
    if (state.libraryClip && pathname === `/api/authoring/projects/${RESEARCH_PROJECT}/library-clips/${state.libraryClip.id}`) {
      return Promise.resolve(searchParams.get("version") === String(state.libraryClip.version)
        ? Response.json(state.libraryClip) : new Response(null, { status: 409 }));
    }
    if (state.libraryClip && pathname === `${project}/local-files/${state.libraryClip.source.id}/preview`) {
      return Promise.resolve(state.missingClipPreview ? new Response(null, { status: 404 }) :
        new Response("synthetic preview bytes", { headers: { "Content-Type": "video/mp4" } }));
    }
    if (pathname === `/api/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}`) {
      if (init?.method === "PATCH") {
        if (state.labelStatus) return Promise.resolve(new Response(null, { status: state.labelStatus }));
        if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
        const edit = JSON.parse(init.body) as { expectedVersion: number; notes: string; tags: string[] };
        if (edit.expectedVersion !== clip.version) return Promise.resolve(new Response(null, { status: 409 }));
        state.clipExtras = { ...state.clipExtras, notes: edit.notes, tags: edit.tags, version: clip.version + 1 };
        return Promise.resolve(Response.json({ ...clip, ...state.clipExtras }));
      }
      return Promise.resolve(Response.json(clip));
    }
    if (state.playerDetail && pathname === `${project}/clips/${state.playerDetail.id}`) {
      return Promise.resolve(Response.json(state.playerDetail));
    }
    if (pathname.startsWith(`${project}/clips/`)) return Promise.resolve(new Response(null, { status: 404 }));
    return Promise.resolve(Response.json({ error: "unexpected_research_path" }, { status: 500 }));
  };
  const client = createResearchClient({ bearer: RESEARCH_SECRET, request });
  return { catalog: {
    ...client,
    quotePicture: async (projectId: string, quote: Awaited<ReturnType<typeof client.quote>>) =>
      (await client.readQuotePicture(projectId, quote))?.picture ?? null,
    quoteThumbnail: (projectId: string, quote: Awaited<ReturnType<typeof client.quote>>, signal?: AbortSignal) =>
      client.readQuotePicture(projectId, quote, true, signal),
    quotePassage: vi.fn<NonNullable<AuthoringResearchCatalog["quotePassage"]>>(() => Promise.resolve(null)),
    retainedQuotePicture: vi.fn(() => Promise.resolve(thumbnailBytes)),
  }, state, calls };
}

async function researchBrowserRequests(media?: ResearchMediaConfig, origin = "http://127.0.0.1:38429",
  omitMembers = false, separateSavedHead = false, youtubePresentation?: YouTubePresentationHostPort,
  saveFootageReplacement?: Parameters<typeof createAuthoringHandler>[7]) {
  const fake = fakeResearchCatalog();
  const authorizeTimelineProject = vi.fn((id: string, action: "view_document" | "work_beside_script" | "edit_document" = "view_document") =>
    id === TIMELINE_PROJECT && (action === "view_document" || action === "work_beside_script" || action === "edit_document")
      ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
  const projects = vi.fn<(request: Request) => Promise<Response>>((request) =>
    Promise.resolve(new URL(request.url).pathname === `/v1/projects/${TIMELINE_PROJECT}/quote-template-options`
      ? Response.json({ projectId: TIMELINE_PROJECT, settings: null, choices: [] })
      : new URL(request.url).pathname === `/v1/projects/${TIMELINE_PROJECT}/settings`
        ? Response.json({ settings: null })
        : Response.json({ error: "unexpected_project_route" }, { status: 500 })));
  const readSavedHead = vi.fn<(request: Request) => Promise<Response>>(() =>
    Promise.resolve(Response.json({ error: "unexpected_saved_head" }, { status: 500 })));
  // Keep the shared fake for tests that replace methods during a request.
  const catalog: AuthoringResearchCatalog = omitMembers ? { ...fake.catalog } : fake.catalog;
  if (omitMembers) delete catalog.members;
  const host = createAuthoringHandler(origin, `Bearer ${privateToken}`, projects, {
    catalog, authorizeTimelineProject,
  }, false, authorizeTimelineProject, media, saveFootageReplacement, undefined,
  separateSavedHead ? readSavedHead : undefined, youtubePresentation);
  const browser = async (path: string, opts: {
    method?: "GET" | "POST" | "PUT" | "DELETE"; session?: string; launch?: string;
    origin?: string; site?: string; marker?: string; body?: unknown; signal?: AbortSignal;
  } = {}) => await host.handle(new Request(`${origin}/authoring/${path}`, {
    method: opts.method ?? "GET",
    ...(opts.signal ? { signal: opts.signal } : {}),
    headers: {
      "X-VERA-Authoring": opts.marker ?? "1", "Sec-Fetch-Site": opts.site ?? "same-origin",
      Origin: opts.origin ?? origin,
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.session ? { "X-VERA-Session": opts.session } : {}),
      ...(opts.launch ? { "X-VERA-Launch": opts.launch } : {}),
    },
    ...(opts.method === "POST" || opts.method === "PUT" ? { body: JSON.stringify(opts.body ?? {}) } : {}),
  })) as Response;
  const session = await browser("session", { method: "POST", launch: host.launchCode });
  expect(session.status).toBe(200);
  const { sessionProof } = await session.json() as { sessionProof: string };
  const read = (path: string, opts: Parameters<typeof browser>[1] = {}) =>
    browser(path, { session: sessionProof, ...opts });
  return { browser, read, sessionProof, fake, authorizeTimelineProject, projects, readSavedHead, host };
}

describe("Library badge counts", () => {
  const path = `research/${TIMELINE_PROJECT}/library-counts`;
  const catalog = `research/${TIMELINE_PROJECT}/projects/${RESEARCH_PROJECT}`;
  async function setupCounts() {
    const h = await researchBrowserRequests(undefined, undefined, false, true);
    const { doc } = researchStashFixture(false);
    doc.projectId = TIMELINE_PROJECT;
    doc.activeDraft.blocks = [researchOccurrence(880098, false)];
    h.fake.state.extraVisibleProjects = [{ id: OTHER_RESEARCH_PROJECT, name: "Other field" }];
    const saved = checkedDocument(doc, TIMELINE_PROJECT);
    const head = { projectId: TIMELINE_PROJECT, revision: 7, digest: saved.digest, document: saved.document };
    h.readSavedHead.mockImplementation(() => Promise.resolve(Response.json(head)));
    return { h, head };
  }

  it("returns only the exact catalog cardinalities, including unplaced clips and later quote pages", async () => {
    const { h, head } = await setupCounts();
    h.fake.state.extraClips = [{ ...researchCandidate(), id: researchId(711900) }];
    h.fake.state.quoteTotal = 21;
    const before = structuredClone(head);
    const result = await h.read(path);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    const body: unknown = await result.json();
    expect(body).toEqual({ quotes: 21, clips: 2 });
    // Measure count-route work before issuing the independent parity reads.
    expect(h.projects).not.toHaveBeenCalled();
    expect(h.readSavedHead).toHaveBeenCalledTimes(2);
    expect(h.readSavedHead.mock.calls.every(([request]) => request.method === "GET" &&
      new URL(request.url).pathname === `/v1/projects/${TIMELINE_PROJECT}/document`)).toBe(true);
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(2);
    expect(h.fake.calls.filter(({ pathname }) => pathname === "/api/projects")).toHaveLength(2);
    const { clips } = await (await h.read(`${catalog}/clips`)).json() as { clips: unknown[] };
    const first = await (await h.read(`${catalog}/quotes?offset=0`)).json() as { quotes: unknown[]; nextOffset: number };
    expect(first.nextOffset).toBe(20);
    const last = await (await h.read(`${catalog}/quotes?offset=${first.nextOffset}`)).json() as { quotes: unknown[]; nextOffset: null };
    expect(last.nextOffset).toBeNull();
    expect(body).toEqual({ quotes: first.quotes.length + last.quotes.length, clips: clips.length });
    expect(head).toEqual(before);
    expect(h.projects).not.toHaveBeenCalled();
    expect(h.fake.calls.every(call => call.method === "GET")).toBe(true);
  });

  it("keeps the supported Footage catalog and badge available beside a player-marked row", async () => {
    const { h, head } = await setupCounts();
    const player = playerResearchCandidate();
    h.fake.state.extraClips = [player];
    const before = structuredClone(head);
    for (const [include, playerFirst] of [[true, false], [true, true], [false, true]] as const) {
      h.fake.state.clipIncluded = include;
      h.fake.state.extraClipsFirst = playerFirst;
      const list = await h.read(`${catalog}/clips`);
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual({ clips: include ? [researchCandidate()] : [], labelWrites: true,
        plainClips: [{ form: "player_range", transcriptEvidence: "none", researchProjectId: player.projectId,
          clipId: player.id, clipVersion: player.version, sourceId: player.catalogVideoId,
          source: { title: player.video.title, url: player.video.canonicalUrl, youtubeVideoId: player.video.youtubeVideoId },
          startMs: player.selection.sourceStartMs, endMs: player.selection.sourceEndMs }] });
      const badge = await h.read(path);
      expect(badge.status).toBe(200);
      expect(await badge.json()).toEqual({ quotes: 1, clips: include ? 2 : 1 });
    }
    expect(head).toEqual(before);
    expect(h.projects).not.toHaveBeenCalled();
  });

  it("returns exact badge and oldest identity after 500 supported clips, refusing late pages atomically", async () => {
    const { h } = await setupCounts();
    const oldest = { ...researchCandidate(), id: researchId(990001), version: 9,
      englishText: "Unique oldest testimony" };
    h.fake.state.extraClips = [
      ...Array.from({ length: 500 }, (_, i) => ({ ...researchCandidate(), id: researchId(991000 + i) })),
      playerResearchCandidate(), oldest,
    ];
    const list = await h.read(`${catalog}/clips`);
    expect(list.status).toBe(200);
    const { clips, plainClips } = await list.json() as { clips: unknown[]; plainClips: unknown[] };
    expect(clips).toHaveLength(502);
    expect(plainClips).toMatchObject([{ form: "player_range", clipId: playerResearchCandidate().id }]);
    expect(clips.at(-1)).toEqual(oldest);
    expect(await (await h.read(path)).json()).toEqual({ quotes: 1, clips: 503 });
    expect(h.fake.calls.filter(call => call.pathname.endsWith("/clip-catalog"))).toHaveLength(22);
    h.fake.state.lateClipStatus = 403;
    expect((await h.read(`${catalog}/clips`)).status).toBe(503);
    expect(await (await h.read(path)).json()).toEqual({ error: "library_counts_unavailable" });
  });

  it("reports footage unavailable, never a capped list or count, while Research is older than the compact catalog", async () => {
    const { h } = await setupCounts();
    h.fake.state.extraClips = Array.from({ length: 501 }, (_, i) => ({ ...researchCandidate(), id: researchId(991000 + i) }));
    h.fake.state.olderResearch = true;
    const list = await h.read(`${catalog}/clips`);
    expect(list.status).toBe(503);
    expect(await list.json()).toEqual({ error: "research_unavailable" });
    const count = await h.read(path);
    expect(count.status).toBe(503);
    expect(await count.json()).toEqual({ error: "library_counts_unavailable" });
    expect(h.fake.calls.map(call => call.pathname)).not.toContain(`/api/projects/${RESEARCH_PROJECT}/clips`);
    // Already placed footage reads one exact clip, which older Research still serves.
    expect((await h.read(`${catalog}/clips/${RESEARCH_CLIP}`)).status).toBe(200);
    // Once Research is updated, the next read is complete without restarting Authoring.
    h.fake.state.olderResearch = false;
    expect(await (await h.read(path)).json()).toEqual({ quotes: 1, clips: 502 });
  });

  it("rechecks Research and Timeline access after complete catalog pagination", async () => {
    const { h } = await setupCounts();
    const read = h.fake.catalog.placementCatalog.bind(h.fake.catalog);
    h.fake.catalog.placementCatalog = async (...args) => {
      const clips = await read(...args);
      h.fake.state.visible = false;
      return clips;
    };
    expect((await h.read(`${catalog}/clips`)).status).toBe(403);
    h.fake.state.visible = true;
    h.fake.catalog.placementCatalog = async (...args) => {
      const clips = await read(...args);
      h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
      return clips;
    };
    const denied = await h.read(`${catalog}/clips`);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "action_not_allowed" });
  });

  it("refuses malformed or foreign player-marked rows in both catalog and badge", async () => {
    const { h } = await setupCounts();
    const player = playerResearchCandidate();
    for (const bad of [
      { ...player, projectId: OTHER_RESEARCH_PROJECT },
      { ...player, selection: { ...player.selection, sourceEndMs: 1 } },
      { ...player, selection: { ...player.selection, speechStatus: "no_speech" } },
      { ...player, id: RESEARCH_CLIP.toUpperCase() },
      { ...player, version: 0 },
      { ...researchCandidate(), projectId: OTHER_RESEARCH_PROJECT },
      { ...researchCandidate(), selection: null },
    ]) {
      h.fake.state.extraClips = [bad];
      expect((await h.read(`${catalog}/clips`)).ok).toBe(false);
      const badge = await h.read(path);
      expect(badge.ok).toBe(false);
      expect(await badge.json()).toEqual({ error: "library_counts_unavailable" });
    }
  });

  it("refuses duplicate unsupported identities and denied mixed catalog reads without partial counts", async () => {
    const { h } = await setupCounts();
    const player = playerResearchCandidate();
    h.fake.state.extraClips = [player, { ...player, id: player.id.toUpperCase() }];
    for (const include of [true, false]) {
      h.fake.state.clipIncluded = include;
      expect((await h.read(`${catalog}/clips`)).status).toBe(503);
      const badge = await h.read(path);
      expect(badge.status).toBe(503);
      expect(await badge.json()).toEqual({ error: "library_counts_unavailable" });
    }
    h.fake.state.clipIncluded = true;
    h.fake.state.extraClips = [player];
    for (const status of [401, 403, 404]) {
      h.fake.state.clipStatus = status;
      expect((await h.read(`${catalog}/clips`)).status).toBe(503);
      const badge = await h.read(path);
      expect(badge.status).toBe(503);
      expect(await badge.json()).toEqual({ error: "library_counts_unavailable" });
    }
    h.fake.state.clipStatus = 0;
    h.fake.state.visible = false;
    expect((await h.read(`${catalog}/clips`)).status).toBe(403);
    expect((await h.read(path)).ok).toBe(false);
    h.fake.state.visible = true;
    h.fake.calls.length = 0;
    for (const route of [`${catalog}/clips`, path]) {
      h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
      expect((await h.read(route)).status).toBe(403);
    }
    expect(h.fake.calls).toHaveLength(0);
  });

  it("distinguishes a known empty catalog from an unavailable catalog", async () => {
    const { h } = await setupCounts();
    h.fake.state.clipIncluded = false;
    h.fake.state.quoteTotal = 0;
    const empty = await h.read(path);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ quotes: 0, clips: 0 });
    h.fake.state.visible = false;
    const unavailable = await h.read(path);
    expect(unavailable.ok).toBe(false);
    expect(await unavailable.json()).toEqual({ error: "library_counts_unavailable" });
  });

  it("uses the existing saved-project refusal and same-origin read contract", async () => {
    const { h } = await setupCounts();
    const foreign = researchId(900081);
    const denied = await h.read(`research/${foreign}/library-counts`);
    const old = await h.read(`research/${foreign}/projects/${RESEARCH_PROJECT}/clips`);
    expect(denied.status).toBe(old.status);
    expect(await denied.json()).toEqual(await old.json());
    for (const result of [
      await h.browser(path), await h.read(path, { site: "cross-site" }),
      await h.read(path, { method: "POST" }), await h.read(`${path}?offset=0`),
    ]) expect(result.ok).toBe(false);
    expect(h.fake.calls).toHaveLength(0);
    expect(h.readSavedHead).not.toHaveBeenCalled();
  });

  it("does not publish partial counts from an invalid catalog or an invalid later page", async () => {
    const { h } = await setupCounts();
    h.fake.state.extraClips = [{ ...researchCandidate(), id: RESEARCH_CLIP.toUpperCase() }];
    expect((await h.read(path)).ok).toBe(false);
    h.fake.state.extraClips = [];
    const quotes = h.fake.catalog.quotes.bind(h.fake.catalog);
    h.fake.catalog.quotes = async (id, offset) => {
      const result = await quotes(id, 0);
      return { ...result, nextOffset: offset === 0 ? 1 : null };
    };
    const duplicate = await h.read(path);
    expect(duplicate.ok).toBe(false);
    expect(await duplicate.json()).toEqual({ error: "library_counts_unavailable" });
    h.fake.catalog.quotes = async (id) => ({ ...await quotes(id, 0), nextOffset: 0 });
    expect((await h.read(path)).ok).toBe(false);
  });

  it("refuses unusable saved heads and redacts an upstream failure", async () => {
    const { h, head } = await setupCounts();
    for (const invalid of [
      { ...head, projectId: researchId(900081) },
      { ...head, document: { ...head.document, projectId: researchId(900081) } },
      { ...head, revision: -1 }, { ...head, digest: "not-a-digest" },
    ]) {
      h.readSavedHead.mockImplementation(() => Promise.resolve(Response.json(invalid)));
      const refused = await h.read(path);
      expect(refused.ok).toBe(false);
      expect(await refused.json()).toEqual({ error: "library_counts_unavailable" });
    }
    expect(h.fake.calls).toHaveLength(0);
    h.readSavedHead.mockImplementation(() => Promise.resolve(Response.json(head)));
    h.fake.state.offline = true;
    const unavailable = await h.read(path);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "library_counts_unavailable" });
  });

  it("preserves account mode's unavailable catalog without granting local Research access", async () => {
    const origin = "http://127.0.0.1:38429";
    const projects = vi.fn(() => Promise.resolve(Response.json({})));
    const host = createAuthoringHandler(origin, "synthetic-account", projects, undefined, true);
    const read = async (route: string) => (await host.handle(new Request(`${origin}/authoring/${route}`, {
      headers: { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin },
    })))!;
    const counts = await read(path);
    const clips = await read(`${catalog}/clips`);
    expect(counts.status).toBe(clips.status);
    expect(await counts.json()).toEqual(await clips.json());
    expect(projects).not.toHaveBeenCalled();
  });

  it("ignores unrelated Stash saves but refuses a changed selection or lost access during the catalog read", async () => {
    const { h, head } = await setupCounts();
    const quotes = h.fake.catalog.quotes.bind(h.fake.catalog);
    let afterRead = () => {
      head.revision++;
      head.digest = `sha256:${"b".repeat(64)}`;
      const stashRow = head.document.stash?.[0]?.rows[0];
      if (stashRow?.type !== "narration") throw new Error("Expected a Stash narration row");
      stashRow.notes = [...(stashRow.notes ?? []), "An unrelated Stash note edit"];
      h.fake.state.extraVisibleProjects.push({ id: researchId(710100), name: "New field" });
    };
    h.fake.catalog.quotes = async (...args) => {
      const page = await quotes(...args);
      afterRead();
      return page;
    };
    const unrelated = await h.read(path);
    expect(unrelated.status).toBe(200);
    expect(await unrelated.json()).toEqual({ quotes: 1, clips: 1 });
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(2);
    expect(h.fake.calls.filter(({ pathname }) => pathname === "/api/projects")).toHaveLength(2);

    const beforeSelectionChange = structuredClone(head);
    h.fake.state.extraVisibleProjects = [{ id: OTHER_RESEARCH_PROJECT, name: "Other field" }];
    h.authorizeTimelineProject.mockClear();
    h.fake.calls.length = 0;
    afterRead = () => {
      head.revision++;
      head.digest = `sha256:${"c".repeat(64)}`;
      head.document.activeDraft.blocks = [createResearchClipOccurrenceV2({
        rowId: researchId(880999), payloadId: researchId(881000), orderKey: "changed-project",
        candidate: { ...researchCandidate(), projectId: OTHER_RESEARCH_PROJECT },
      })];
    };
    const stale = await h.read(path);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "library_counts_stale" });
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(2);
    expect(h.fake.calls.filter(({ pathname }) => pathname === "/api/projects")).toHaveLength(2);

    h.authorizeTimelineProject.mockClear();
    h.fake.calls.length = 0;
    // Restore the original valid selection so the next independent requests
    // reach the catalog instead of attempting to read the other project's fixture.
    Object.assign(head, beforeSelectionChange);
    afterRead = () => { h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403)); };
    const denied = await h.read(path);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "action_not_allowed" });

    h.authorizeTimelineProject.mockClear();
    h.fake.calls.length = 0;
    afterRead = () => { h.fake.state.visible = false; };
    const revoked = await h.read(path);
    expect(revoked.status).toBe(403);
    expect(await revoked.json()).toEqual({ error: "research_project_forbidden" });
    expect(h.projects).not.toHaveBeenCalled();
  });

  it("propagates an aborted hidden count read instead of publishing an unavailable badge", async () => {
    const { h } = await setupCounts();
    const controller = new AbortController();
    h.fake.catalog.projects = () => {
      controller.abort();
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    };
    await expect(h.read(path, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("same-origin, independently authorized Research catalog", () => {
  it("allows just the isolated no-cookie frame, retaining same-origin API and no-referrer policy", async () => {
    const origin = "http://127.0.0.1:38429";
    const host = createAuthoringHandler(origin, `Bearer ${privateToken}`,
      vi.fn(() => Promise.resolve(Response.json({ error: "unexpected" }, { status: 500 }))));
    for (const path of ["/", "/research-panel.js", "/plain-research-card.js", "/footage-player.js", "/contracts/browser/authoring-v2-json.js"]) {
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

  const memberPath = `/api/projects/${RESEARCH_PROJECT}/members`;
  const member = (id: string, displayName: string) => ({
    projectId: RESEARCH_PROJECT, userId: id, role: "owner",
    user: { id, handle: RESEARCH_SECRET, displayName },
    displayName: "untrusted flat name", verifiedEmail: RESEARCH_SECRET,
  });

  it("includes only current project logger names on list and detail, once per request", async () => {
    const h = await researchBrowserRequests();
    const candidate = researchCandidate();
    const creator = candidate.createdBy!;
    const matched = { ...candidate, id: researchId(710081), createdBy: creator.toUpperCase() };
    const former = { ...candidate, id: researchId(710082), createdBy: researchId(710083) };
    const invalid = { ...candidate, id: researchId(710084), createdBy: researchId(710085) };
    const missing = { ...candidate, id: researchId(710086) };
    delete missing.createdBy;
    h.fake.state.extraClips = [matched, former, invalid, missing].map(clip => ({ ...clip, createdByName: RESEARCH_SECRET }));
    h.fake.state.members = [
      member(creator, "  Dana Pell  "), member(invalid.createdBy, "bad\u200bname"),
      member(researchId(710087), RESEARCH_SECRET),
    ];
    const list = await h.read(clipList);
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("no-store");
    expect(await list.json()).toEqual({ labelWrites: true, clips: [
      { ...candidate, createdByName: "Dana Pell" }, { ...matched, createdByName: "Dana Pell" },
      former, invalid, missing,
    ] });
    expect(h.fake.calls.map(call => call.pathname)).toEqual([
      "/api/projects", `/api/authoring/projects/${RESEARCH_PROJECT}/clip-catalog`, memberPath, "/api/projects",
    ]);
    // Current membership is fetched afresh rather than cached from the list.
    h.fake.state.members = [member(creator, "Renamed logger")];
    const one = await h.read(detail);
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ clip: { ...candidate, createdByName: "Renamed logger" } });
    h.fake.state.members = [];
    const removed = await h.read(detail);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ clip: candidate });
    expect(h.fake.calls.filter(call => call.pathname === memberPath)).toHaveLength(3);
  });

  it("enriches authorized quote presentation using the current project roster only", async () => {
    const h = await researchBrowserRequests();
    const logger = researchId(710081);
    h.fake.state.quoteLogger = logger;
    h.fake.state.quoteSourceSubtype = "book";
    h.fake.state.members = [member(logger, " Dana Pell "), member(researchId(710082), RESEARCH_SECRET)];
    const path = `${base}/${RESEARCH_PROJECT}/quotes?offset=0`;
    const first = await h.read(path);
    expect(first.status).toBe(200);
    const body = await first.json() as { quotes: unknown[] };
    expect(body).toMatchObject({ quotes: [{ loggerName: "Dana Pell", logger, sourceKind: "offline", sourceSubtype: "book", italicSpan: { start: 0, end: "A synthetic source".length } }] });
    expect(JSON.stringify(body)).not.toContain(RESEARCH_SECRET);
    expect(h.fake.calls.filter(call => call.pathname === memberPath)).toHaveLength(1);
    h.fake.state.membersStatus = 403;
    const second = await h.read(path);
    expect(second.status).toBe(200);
    expect((await second.json() as { quotes: unknown[] }).quotes[0]).not.toHaveProperty("loggerName");
    h.fake.state.visible = false;
    const denied = await h.read(path);
    expect(denied.status).toBe(403);
    expect(h.fake.calls.filter(call => call.pathname === memberPath)).toHaveLength(2);
  });

  it("publishes target import marks using only the target roster and never queries the origin", async () => {
    const h = await researchBrowserRequests();
    const importer = researchId(719090);
    const provenance = { originProjectId: OTHER_RESEARCH_PROJECT, originProjectName: "Stored origin name",
      originItemId: researchId(719091), originVersion: 7, importedBy: importer,
      importedAt: "2026-08-09T23:30:00Z", operationId: researchId(719092) };
    const raw = { ...provenance, privateField: RESEARCH_SECRET };
    h.fake.state.clipExtras = { importProvenance: raw, importedByName: RESEARCH_SECRET };
    h.fake.state.quoteImportProvenance = raw;
    h.fake.state.stillImportProvenance = raw;
    h.fake.state.audioImportProvenance = raw;
    h.fake.state.members = [member(importer, " Dana Pell ")];
    const target = `${base}/${RESEARCH_PROJECT}`;
    const marks = { importProvenance: provenance, importedByName: "Dana Pell" };
    const quotePath = `${target}/quotes?offset=0`;
    const stillPath = `${target}/stills?offset=0`;
    const audioPath = `${target}/audio?offset=12`;
    const audioDetail = `${target}/audio/${RESEARCH_AUDIO}?version=3`;
    for (const [path, expected] of [
      [clipList, { clips: [{ ...marks, id: RESEARCH_CLIP, projectId: RESEARCH_PROJECT, version: researchCandidate().version }] }],
      [detail, { clip: { ...marks, id: RESEARCH_CLIP, projectId: RESEARCH_PROJECT } }],
      [quotePath, { quotes: [{ ...marks, itemId: RESEARCH_QUOTE, researchProjectId: RESEARCH_PROJECT }] }],
      [stillPath, { stills: [{ ...marks, itemId: RESEARCH_STILL, researchProjectId: RESEARCH_PROJECT }] }],
      [audioPath, { audio: [{ ...marks, selection: { itemId: RESEARCH_AUDIO, researchProjectId: RESEARCH_PROJECT } }] }],
      [audioDetail, { ...marks, selection: { itemId: RESEARCH_AUDIO, researchProjectId: RESEARCH_PROJECT } }],
    ] as const) {
      const response = await h.read(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body: unknown = await response.json();
      expect(body).toMatchObject(expected);
      expect(JSON.stringify(body)).not.toContain(RESEARCH_SECRET);
    }
    expect(h.fake.calls.filter(call => call.pathname === memberPath)).toHaveLength(6);
    expect(h.fake.calls.every(call => !call.pathname.includes(OTHER_RESEARCH_PROJECT))).toBe(true);
    h.fake.state.members = [];
    const former = await (await h.read(quotePath)).json() as { quotes: unknown[] };
    expect(former.quotes[0]).toMatchObject({ importProvenance: provenance });
    expect(former.quotes[0]).not.toHaveProperty("importedByName");
    h.fake.state.quoteImportProvenance = { ...raw, originProjectId: RESEARCH_PROJECT };
    const invalid = await (await h.read(quotePath)).json() as { quotes: unknown[] };
    expect(invalid.quotes[0]).not.toHaveProperty("importProvenance");
    h.fake.state.visible = false;
    const before = h.fake.calls.length;
    expect((await h.read(quotePath)).status).toBe(403);
    expect(h.fake.calls.slice(before).map(call => call.pathname)).toEqual(["/api/projects"]);
    const beforeDenied = h.fake.calls.length;
    expect((await h.read(`research/${OTHER_RESEARCH_PROJECT}/projects/${RESEARCH_PROJECT}/quotes?offset=0`)).status).toBe(403);
    expect(h.fake.calls).toHaveLength(beforeDenied);
  });

  it("keeps every authorized clip unchanged when optional roster reads fail or are malformed", async () => {
    const h = await researchBrowserRequests();
    const candidate = researchCandidate();
    const extra = { ...candidate, id: researchId(710081) };
    h.fake.state.extraClips = [extra];
    const check = async () => {
      const list = await h.read(clipList);
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual({ labelWrites: true, clips: [candidate, extra] });
      const one = await h.read(detail);
      expect(one.status).toBe(200);
      expect(await one.json()).toEqual({ clip: candidate });
    };
    for (const status of [401, 403, 404, 500, 302]) {
      h.fake.state.membersStatus = status;
      await check();
    }
    h.fake.state.membersStatus = 0;
    h.fake.state.membersOffline = true;
    await check();
    h.fake.state.membersOffline = false;
    h.fake.state.membersMalformedJson = true;
    await check();
    h.fake.state.membersMalformedJson = false;
    const valid = member(candidate.createdBy!, "Dana Pell");
    for (const malformed of [
      { members: [valid] }, [valid, { ...valid, projectId: researchId(710099) }],
      [valid, valid], [valid, { ...member(researchId(710088), "Other"), user: { ...valid.user } }],
    ]) {
      h.fake.state.members = malformed;
      await check();
    }
  });

  it("does not require the optional members adapter or read members for a clip without a creator", async () => {
    const absent = await researchBrowserRequests(undefined, undefined, true);
    const candidate = researchCandidate();
    const list = await absent.read(clipList);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ labelWrites: true, clips: [candidate] });
    const detailWithoutAdapter = await absent.read(detail);
    expect(detailWithoutAdapter.status).toBe(200);
    expect(await detailWithoutAdapter.json()).toEqual({ clip: candidate });
    expect(absent.fake.calls.some(call => call.pathname === memberPath)).toBe(false);

    const h = await researchBrowserRequests();
    h.fake.state.clipWithoutCreator = true;
    const one = await h.read(detail);
    expect(one.status).toBe(200);
    delete candidate.createdBy;
    expect(await one.json()).toEqual({ clip: candidate });
    expect(h.fake.calls.some(call => call.pathname === memberPath)).toBe(false);
    h.fake.state.clipStatus = 403;
    expect((await h.read(clipList)).status).toBe(503);
    expect((await h.read(detail)).status).toBe(503);
    expect(h.fake.calls.some(call => call.pathname === memberPath)).toBe(false);
  });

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
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(4);
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT);
    expect(h.fake.calls.map((call) => call.pathname)).toEqual([
      "/api/projects", "/api/projects", `/api/authoring/projects/${RESEARCH_PROJECT}/clip-catalog`, memberPath, "/api/projects",
      "/api/projects", `/api/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}`, memberPath,
    ]);
    expect(h.fake.calls.every((call) => call.method === "GET" && call.redirect === "manual" &&
      call.bearer === `Bearer ${RESEARCH_SECRET}`)).toBe(true);
    expect(h.projects).not.toHaveBeenCalled();
    expect(JSON.stringify(clips)).not.toContain(RESEARCH_SECRET);
  });

  it("passes the clip's logged notes and labels (DF-41 card title and chips), bounded, and nothing else", async () => {
    const h = await researchBrowserRequests();
    h.fake.state.clipExtras = { notes: "  Harbor mouth, tide running out ", tags: ["Tide change", " Wide "] };
    const [listed] = (await (await h.read(clipList)).json() as { clips: Array<Record<string, unknown>> }).clips;
    expect(listed).toEqual({ ...researchCandidate(), notes: "Harbor mouth, tide running out", tags: ["Tide change", "Wide"] });
    expect((await (await h.read(detail)).json() as { clip: unknown }).clip).toEqual(listed);
    for (const clipExtras of [{ notes: 7, tags: "Tide change" }, { notes: "", tags: [] },
      { notes: "x".repeat(501), tags: ["ok", 3] }, { notes: "\u0000", tags: Array.from({ length: 51 }, (_, i) => `t${i}`) },
      { tags: ["x".repeat(81)] }]) {
      h.fake.state.clipExtras = clipExtras;
      const [clip] = (await (await h.read(clipList)).json() as { clips: unknown[] }).clips;
      expect(clip).toEqual(researchCandidate());
    }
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
    // Roster names are read only after authorization: a denied list or detail never touches members.
    h.fake.state.members = [member(researchCandidate().createdBy!, "Dana Pell")];
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.read(clipList)).status).toBe(403);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.read(detail)).status).toBe(403);
    expect(h.fake.calls.some((call) => call.pathname === memberPath)).toBe(false);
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
    expect(h.fake.calls.filter((call) => call.pathname.endsWith("/clip-catalog"))).toHaveLength(1);
    expect(h.fake.calls.filter((call) => call.pathname.endsWith(`/${RESEARCH_CLIP}`))).toHaveLength(0);
    expect(h.fake.calls.filter((call) => call.pathname === memberPath)).toHaveLength(1);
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

describe("catalog clip picture", () => {
  const path = `research/${TIMELINE_PROJECT}/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}/picture`;
  const picture = path + "?version=3";
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB2kAAAAASUVORK5CYII=", "base64");
  const pin = snapshotResearchCandidateV2(researchCandidate());
  const binding = { clipId: RESEARCH_CLIP, clipVersion: 3, mediaReferenceId: researchId(710008),
    loggedStartFrame: 0, loggedEndFrame: 96 };

  async function fixture(mode: "ok" | "error" | "wrong_binding" | "not_png" = "ok") {
    const dir = await mkdtemp(join(tmpdir(), "vera-catalog-picture-"));
    dirs.push(dir);
    const mediaRoot = join(dir, "media");
    const exportRoot = join(dir, "export");
    const log = join(dir, "commands.jsonl");
    const worker = join(dir, "worker");
    await mkdir(mediaRoot);
    await mkdir(exportRoot);
    await writeFile(log, "");
    await writeFile(worker, `#!${process.execPath}
const fs = require("node:fs");
const command = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(command) + "\\n");
if (${JSON.stringify(mode)} === "error") {
  console.error("private worker path");
  process.exit(4);
}
if (command.action === "resolve") {
  process.stdout.write(JSON.stringify({ binding: ${JSON.stringify(mode === "wrong_binding" ? { ...binding, clipVersion: 2 } : binding)} }));
} else if (command.action === "frame") {
  process.stdout.write(Buffer.from(${JSON.stringify(mode === "not_png" ? "bm90IGEgcG5n" : png.toString("base64"))}, "base64"));
} else process.exit(4);
`);
    await chmod(worker, 0o755);
    const config = { projectId: TIMELINE_PROJECT, mediaRoot, exportRoot, cwd: dir, python: worker };
    const h = await researchBrowserRequests(config);
    h.authorizeTimelineProject.mockImplementation((id, action) =>
      id === TIMELINE_PROJECT && action === "view_document"
        ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
    const commands = async () => (await readFile(log, "utf8")).trim().split("\n").filter(Boolean)
      .map(line => JSON.parse(line) as Record<string, unknown>);
    const assertReadOnly = async () => {
      expect(await readdir(mediaRoot)).toEqual([]);
      expect(await readdir(exportRoot)).toEqual([]);
      expect(h.projects).not.toHaveBeenCalled();
      expect(h.fake.calls.every(call => call.method === "GET")).toBe(true);
    };
    return { ...h, config, commands, assertReadOnly };
  }

  it("returns an unplaced logged clip's first frame to a viewer using only read-only worker actions", async () => {
    const h = await fixture();
    const response = await h.read(picture);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    const commands = await h.commands();
    expect(commands).toHaveLength(2);
    const { rowId, payloadId } = commands[0]!;
    expect(rowId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(payloadId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(commands).toEqual([
      { action: "resolve", pin, rowId, payloadId, materialize: false, includeTranscriptClock: false },
      { action: "frame", pin, rowId, payloadId, binding, startFrame: 0, endFrame: 1 },
    ]);
    expect(h.authorizeTimelineProject.mock.calls).toEqual([
      [TIMELINE_PROJECT, "view_document"], [TIMELINE_PROJECT, "view_document"],
    ]);
    const clip = `/api/projects/${RESEARCH_PROJECT}/clips/${RESEARCH_CLIP}`;
    expect(h.fake.calls.map(call => call.pathname)).toEqual(["/api/projects", clip, "/api/projects", clip]);
    await h.assertReadOnly();
  });

  it.each(["cache", "export"] as const)("decodes the actual first frame from a verified %s-only cut without persistent writes", async location => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vera-catalog-picture-proof-")));
    dirs.push(root);
    const clock: Omit<ResearchCutTranscriptClock, "mediaSha256"> = {
      schemaVersion: 1, transcriptVersionId: researchId(919901),
      trackId: pin.loggedSelection.trackId, trackVersion: pin.loggedSelection.transcriptVersion,
      trackContentSha256: "b".repeat(64), alignmentFingerprint: "c".repeat(64),
      alignmentAudioSha256: `sha256:${"d".repeat(64)}`,
      firstFrame: { numerator: 1, denominator: 2 },
      frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8,
    };
    const proof = await makeResearchBindingProofMedia(root, pin, researchId(919902), researchId(919903), clock);
    const mediaRoot = join(root, "media");
    const exportRoot = join(root, "exports");
    await mkdir(mediaRoot);
    await mkdir(exportRoot);
    const parent = location === "cache" ? join(mediaRoot, "Research Clips", RESEARCH_CLIP, "3") : exportRoot;
    await mkdir(parent, { recursive: true });
    const cut = join(parent, location === "cache" ? proof.digest.replace("sha256:", "") : `${RESEARCH_CLIP}-v3`);
    await rename(proof.folder, cut);
    const snapshot = async () => {
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      return Promise.all(entries.map(async entry => {
        const path = join(entry.parentPath, entry.name);
        return [path, entry.isFile() ? createHash("sha256").update(await readFile(path)).digest("hex") : null];
      })).then(items => items.sort((left, right) => String(left[0]).localeCompare(String(right[0]))));
    };
    const h = await researchBrowserRequests({
      projectId: TIMELINE_PROJECT, mediaRoot, ...(location === "export" ? { exportRoot } : {}),
      python: proof.python, cwd: fileURLToPath(new URL("../../../", import.meta.url)),
    });
    h.authorizeTimelineProject.mockImplementation((id, action) =>
      id === TIMELINE_PROJECT && action === "view_document"
        ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
    const before = await snapshot();
    const result = await h.read(picture);
    expect(result.status).toBe(200);
    expect(result.headers.get("Content-Type")).toBe("image/png");
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(result.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    const pixels = execFileSync("ffmpeg", [
      "-v", "error", "-f", "image2pipe", "-i", "pipe:0", "-frames:v", "1",
      "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1",
    ], { input: Buffer.from(await result.arrayBuffer()), timeout: 30_000 });
    // The fixture encodes the source frame number in three monochrome bits.
    // Frame zero is all dark bits, with a red body; frame one has a bright bit.
    expect(pixels.length).toBe(64 * 64 * 3);
    for (const x of [4, 12, 20]) {
      expect(pixels[(4 * 64 + x) * 3]).toBeLessThan(60);
    }
    const center = (32 * 64 + 32) * 3;
    expect(pixels[center]).toBeGreaterThan(170);
    expect(pixels[center + 1]).toBeLessThan(80);
    expect(pixels[center + 2]).toBeLessThan(80);
    expect(await snapshot()).toEqual(before);
    if (location === "export") expect(await readdir(mediaRoot)).toEqual([]);

    // Library media reuses the verified cut without placing or caching it.
    const identity = { timelineProjectId: TIMELINE_PROJECT, researchProjectId: RESEARCH_PROJECT,
      clipId: RESEARCH_CLIP, clipVersion: 3 };
    const library = (action: object) => h.read("research-library-media", {
      method: "POST", body: { ...identity, ...action },
    });
    const description = await library({ action: "describe" });
    expect(description.status).toBe(200);
    expect(await description.json()).toMatchObject({ totalFrames: 8, frameRate: { numerator: 24000, denominator: 1001 } });
    const frame = await library({ action: "frame", frame: 1 });
    expect(frame.status).toBe(200);
    const framePixels = execFileSync("ffmpeg", [
      "-v", "error", "-f", "image2pipe", "-i", "pipe:0", "-frames:v", "1",
      "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1",
    ], { input: Buffer.from(await frame.arrayBuffer()), timeout: 30_000 });
    expect(framePixels.length).toBe(64 * 64 * 3);
    expect(framePixels[center + 1]).toBeGreaterThan(170);
    const preview = await library({ action: "preview", startFrame: 1, endFrame: 3 });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("video/mp4");
    const previewPixels = execFileSync("ffmpeg", [
      "-v", "error", "-f", "mp4", "-i", "pipe:0", "-map", "0:v:0", "-pix_fmt", "rgb24",
      "-threads", "1", "-f", "rawvideo", "pipe:1",
    ], { input: Buffer.from(await preview.arrayBuffer()), timeout: 30_000 });
    expect(previewPixels.length).toBe(2 * 64 * 64 * 3);
    expect(previewPixels[center + 1]).toBeGreaterThan(170);
    expect(previewPixels[64 * 64 * 3 + center + 2]).toBeGreaterThan(170);
    expect(await snapshot()).toEqual(before);
    // Corrupt and then remove the real package; neither refusal may write anything.
    const manifest = join(cut, `${RESEARCH_CLIP}.json`);
    await writeFile(manifest, "private invalid manifest");
    const corrupt = await snapshot();
    const refused = await h.read(picture);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: "research_clip_picture_unavailable" });
    expect(await snapshot()).toEqual(corrupt);
    await rm(cut, { recursive: true });
    const missing = await snapshot();
    const absent = await h.read(picture);
    expect(absent.status).toBe(404);
    expect(await absent.json()).toEqual({ error: "research_clip_picture_unavailable" });
    expect(await snapshot()).toEqual(missing);
    expect(h.projects).not.toHaveBeenCalled();
    expect(h.fake.calls.every(call => call.method === "GET")).toBe(true);
  }, 120_000);

  it("normalizes mixed-case catalog identifiers before authorizing and pinning", async () => {
    const h = await fixture();
    const response = await h.read(picture.replace(TIMELINE_PROJECT, TIMELINE_PROJECT.toUpperCase())
      .replace(RESEARCH_PROJECT, RESEARCH_PROJECT.toUpperCase()).replace(RESEARCH_CLIP, RESEARCH_CLIP.toUpperCase()));
    expect(response.status).toBe(200);
    expect((await h.commands())[0]?.pin).toEqual(pin);
    await h.assertReadOnly();
  });

  it("refuses malformed requests, denied readers, stale versions and absent media before any worker call", async () => {
    const h = await fixture();
    for (const request of [path, path + "?version=0", path + "?version=-1", path + "?version=1.5",
      path + "?version=9007199254740992", picture + "&version=3", picture + "&path=private",
      picture.replace(RESEARCH_CLIP, "invalid"), picture.replace(TIMELINE_PROJECT, "invalid"),
      picture.replace(RESEARCH_PROJECT, "invalid")]) {
      expect((await h.read(request)).status).toBe(404);
    }
    for (const method of ["POST", "DELETE"] as const) expect((await h.read(picture, { method })).status).toBe(404);
    expect((await h.browser(picture)).status).toBe(401);
    expect((await h.read(picture, { site: "cross-site" })).status).toBe(403);
    expect(h.authorizeTimelineProject).not.toHaveBeenCalled();
    expect(h.fake.calls).toHaveLength(0);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.read(picture)).status).toBe(403);
    expect(h.fake.calls).toHaveLength(0);
    h.fake.state.visible = false;
    expect((await h.read(picture)).status).toBe(403);
    expect(h.fake.calls.map(call => call.pathname)).toEqual(["/api/projects"]);
    h.fake.state.visible = true;
    expect((await h.read(path + "?version=2")).status).toBe(409);
    const missing = await h.read(picture.replace(RESEARCH_CLIP, researchId(999001)));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "research_clip_picture_unavailable" });
    const readClip = h.fake.catalog.clip.bind(h.fake.catalog);
    vi.spyOn(h.fake.catalog, "clip").mockImplementationOnce(async (...args) => ({
      ...await readClip(...args), id: researchId(999003),
    }));
    expect((await h.read(picture)).status).toBe(404);
    const absent = await researchBrowserRequests();
    expect((await absent.read(picture)).status).toBe(404);
    const foreign = await researchBrowserRequests({ ...h.config, projectId: researchId(999002) });
    expect((await foreign.read(picture)).status).toBe(404);
    expect(await h.commands()).toEqual([]);
    await h.assertReadOnly();
  });

  it.each(["error", "wrong_binding", "not_png"] as const)("bounds %s worker failures without reflecting details", async mode => {
    const h = await fixture(mode);
    const result = await h.read(picture);
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ error: "research_clip_picture_unavailable" });
    expect(await h.commands()).toHaveLength(mode === "not_png" ? 2 : 1);
    await h.assertReadOnly();
  });

  it.each(["version", "pin", "timeline", "visibility"] as const)("refuses bytes after a %s race", async race => {
    const h = await fixture();
    if (race === "timeline") {
      h.authorizeTimelineProject.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    } else if (race === "visibility") {
      const projects = h.fake.catalog.projects.bind(h.fake.catalog);
      vi.spyOn(h.fake.catalog, "projects").mockImplementationOnce(projects).mockResolvedValueOnce([]);
    } else {
      const clip = h.fake.catalog.clip.bind(h.fake.catalog);
      vi.spyOn(h.fake.catalog, "clip").mockImplementationOnce(clip).mockImplementationOnce(async (...args) => {
        const candidate = await clip(...args);
        return race === "version" ? { ...candidate, version: candidate.version + 1 }
          : { ...candidate, selection: { ...candidate.selection, exportEndMs: candidate.selection.exportEndMs + 1 } };
      });
    }
    const result = await h.read(picture);
    expect(result.status).toBe(race === "version" || race === "pin" ? 409 : 403);
    expect(result.headers.get("Content-Type")).toContain("application/json");
    expect(await h.commands()).toHaveLength(2);
    await h.assertReadOnly();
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
    h.fake.state.audioOriginal = audioHash;
    expect(await (await h.read(detail)).json()).toEqual({ status: "candidate", selection: {
      ...selection, sourceVersion: 2, playbackHash: "sha256:" + audioHash,
    } });
    h.fake.state.audioOriginal = "b".repeat(64);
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

  it("places an exact kept still in a gap and rejects stale, forged or forbidden placements", async () => {
    const h = await researchBrowserRequests();
    const request = requestFixture();
    const before = request.document.activeDraft.blocks[0]!;
    const after = researchNote(880200);
    request.document.activeDraft.blocks.push(after);
    const destination = { sectionId: null, afterRowId: before.id, beforeRowId: after.id };
    const body = { ...request, placement: { kind: "gap", destination } };
    const send = (value: unknown = body) => h.read("research-still-insert", { method: "POST", body: value });

    for (const code of ["action_not_allowed", "script_locked"] as const) {
      h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError(code, 403));
      expect((await send()).status).toBe(403);
    }
    expect(h.fake.calls).toHaveLength(0);
    expect((await send({ ...body, itemId: researchId(880300) })).status).toBe(404);
    for (const invalid of [
      { ...body, expectedDocumentRevision: body.expectedDocumentRevision + 1 },
      { ...body, placement: { kind: "gap", destination: { ...destination, beforeRowId: researchId(880301) } } },
    ]) {
      expect(await (await send(invalid)).json()).toMatchObject({ ok: false, document: body.document });
    }
    const result = await (await send()).json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.rowEditRevision).toBe(body.expectedDocumentRevision + 1);
    const [first, placed, last] = result.document.activeDraft.blocks;
    expect([first?.id, last?.id]).toEqual([before.id, after.id]);
    expect(placed).toMatchObject({
      type: "visual_only", visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      payload: { pictureKind: "image", source: { kind: "media_reference" }, audioPolicy: "mute",
        researchStill: { itemId: RESEARCH_STILL, itemVersion: 3, sourceId: RESEARCH_STILL_SOURCE, original: keptStillAsset } },
    });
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
    h.projects.mockImplementation(() => Promise.resolve(Response.json({ projectId: TIMELINE_PROJECT, document: saved.document })));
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
    // The saved head carries collaboration stamps, and perhaps newer words, that the page's own copy does not.
    const ahead = structuredClone(saved.document);
    Object.assign(ahead, { liveHeadSequence: 9, liveStateVector: "AQID", liveContentHash: "sha256:" + "9".repeat(64) });
    h.projects.mockImplementation(() => Promise.resolve(Response.json({ projectId: TIMELINE_PROJECT, document: ahead })));
    expect((await (await send(place)).json() as CommandResult).ok).toBe(true);
    const other = structuredClone(ahead), otherItem = other.stashResearchItems![0]!;
    if (otherItem.kind !== "quote") throw new Error("Expected quote");
    otherItem.quote.displayText = "Another saved wording";
    h.projects.mockImplementation(() => Promise.resolve(Response.json({ projectId: TIMELINE_PROJECT, document: other })));
    expect((await send(place)).status).toBe(409);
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
    if (item.kind !== "quote" || !item.originalQuoteCue) throw new Error("Historical quote expected");
    const cue = item.originalQuoteCue;
    const head = { projectId: TIMELINE_PROJECT, document: captured.document, revision: 17,
      digest: "sha256:" + "a".repeat(64) };
    h.projects.mockImplementation(() => Promise.resolve(Response.json(head)));
    const common = { timelineProjectId: TIMELINE_PROJECT, document: captured.document,
      expectedDocumentRevision: captured.document.rowEditRevision, itemId: item.id };
    const reviewRequest = { ...common, action: "review_quote" };
    const placement = { kind: "selected_words", rowId: after.id, expectedRowVersion: after.version,
      expectedSequenceVersion: after.primaryVisualSequence!.version, startTokenId: cue.startTokenId, endTokenId: cue.endTokenId };
    const seed = researchId(991201);
    const place = { ...common, action: "place", placement, seed };
    expect((await send(place)).status).toBe(400);
    const forged = structuredClone(captured.document);
    const forgedItem = forged.stashResearchItems![0]!;
    if (forgedItem.kind !== "quote") throw new Error("Expected quote");
    delete forgedItem.originalQuoteCue;
    delete forgedItem.backgroundEffect;
    expect((await send({ ...common, document: forged, action: "place", placement })).status).toBe(409);
    const response = await send(reviewRequest);
    expect(response.status).toBe(200);
    const comparison = await response.json() as { kind: string; version: number; proof: string };
    expect(comparison).toMatchObject({ kind: "changed", version: 8,
      saved: { displayText: "Edited display" }, current: { displayText: "New Library wording" } });
    const keep = { kind: "changed", version: 8, choice: "keep_saved", proof: comparison.proof };
    const use = { ...keep, choice: "use_current" };
    expect((await send({ ...place, review: { ...keep, choice: "forged" } })).status).toBe(400);
    expect((await send({ ...place, review: { ...keep, version: 9 } })).status).toBe(409);
    const wrongProof = (keep.proof[0] === "0" ? "1" : "0") + keep.proof.slice(1);
    expect((await send({ ...place, review: { ...keep, proof: wrongProof } })).status).toBe(409);
    h.fake.state.quoteDisplayText = "Changed without a version bump";
    expect((await send({ ...place, review: keep })).status).toBe(409);
    h.fake.state.quoteDisplayText = "New Library wording";
    expect(cue.tokenIds.length).toBeGreaterThan(1);
    expect((await send({ ...place, placement: { ...placement, endTokenId: cue.startTokenId }, review: keep })).status).toBe(409);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await send({ ...place, review: keep })).status).toBe(403);
    expect(h.authorizeTimelineProject).toHaveBeenLastCalledWith(TIMELINE_PROJECT, "edit_document");
    h.fake.catalog.retainedQuotePicture.mockResolvedValueOnce(null as never);
    expect((await send({ ...place, review: keep })).status).toBe(404);
    const replaced = await (await send({ ...place, review: keep })).json() as CommandResult;
    expect(replaced.ok, JSON.stringify(replaced.diagnostics)).toBe(true);
    const newRow = replaced.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(newRow.tokens).toEqual(before.tokens);
    expect(replaced.document.activeDraft.blocks).toHaveLength(1);
    expect(newRow.overlayEvents[0]!.quoteBox).toMatchObject({ displayText: "Edited display",
      speakerName: "Edited speaker", speakerTitle: "Edited title", citationText: "Edited citation" });
    expect(replaced.document.stashResearchItems).toBeUndefined();
    const changed = await (await send({ ...place, review: use })).json() as CommandResult;
    expect(changed.ok, JSON.stringify(changed.diagnostics)).toBe(true);
    expect((changed.document.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!.quoteBox)
      .toMatchObject({ displayText: "New Library wording", researchQuoteVersion: 8 });
    const sorting = (action: string, operations: unknown[]) => h.read(`projects/${TIMELINE_PROJECT}/sorting-trial`, {
      method: "POST", body: { expectedRevision: head.revision, expectedDigest: head.digest, action, operations },
    });
    const operation = { kind: "restore_quote", itemId: item.id, placement, review: use, seed };
    const preview = await (await sorting("preview", [operation])).json() as CommandResult;
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    expect(preview.document).toEqual(changed.document);
    const accepted = await (await sorting("accept", [operation])).json() as CommandResult;
    expect(accepted.document).toEqual(preview.document);
    const undone = await (await sorting("preview", [operation, { kind: "undo" }])).json() as CommandResult;
    expect(undone.ok).toBe(true);
    expect(undone.document.stashResearchItems).toEqual(captured.document.stashResearchItems);
    expect((undone.document.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents).toEqual([]);
    h.fake.state.quoteVersion++;
    expect((await sorting("accept", [operation])).status).toBe(409);
    const discarded = await (await sorting("discard", [operation])).json() as CommandResult;
    expect(discarded.document).toEqual(captured.document);
    h.fake.state.missingQuoteSource = true;
    expect((await send(reviewRequest)).status).toBe(404);
    h.fake.state.missingQuoteSource = false;
    h.fake.state.missingQuote = true;
    const removed = await (await send(reviewRequest)).json() as { kind: string; proof: string };
    expect(removed.kind).toBe("removed");
    const restoredRemoved = await (await send({ ...place, review: { kind: "removed", proof: removed.proof } })).json() as CommandResult;
    expect(restoredRemoved.ok, JSON.stringify(restoredRemoved)).toBe(true);
    expect((restoredRemoved.document.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!.quoteBox)
      .toMatchObject({ sourceRemoved: true, displayText: "Edited display" });
    h.fake.state.missingQuote = false;
    h.fake.state.quoteVersion = 7;
    const current = await (await send(reviewRequest)).json() as { kind: string; version: number; proof: string };
    expect(current.kind).toBe("current");
    const unchanged = await (await send({ ...place, review: { kind: "current", version: current.version, proof: current.proof } })).json() as CommandResult;
    expect(unchanged.ok).toBe(true);
    expect((unchanged.document.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!.quoteBox)
      .toMatchObject({ displayText: "Edited display", researchQuoteVersion: 7 });
    expect(h.fake.calls.every(({ method }) => method === "GET")).toBe(true);
  });

  it("#647 forwards only authenticated quote settings routes and pins the exact new-use revision", async () => {
    const h = await researchBrowserRequests();
    const route = `projects/${TIMELINE_PROJECT}/quote-template-options`;
    const settingsRoute = `projects/${TIMELINE_PROJECT}/settings`;
    expect((await h.browser(route)).status).toBe(401);
    expect((await h.read(route, { site: "cross-site" })).status).toBe(403);
    expect((await h.read(route, { method: "PUT" })).status).toBe(404);
    expect((await h.read(route + "?other=1")).status).toBe(404);
    expect((await h.read(settingsRoute, { method: "POST" })).status).toBe(404);
    expect(h.projects).not.toHaveBeenCalled();
    const choice = { projectId: TIMELINE_PROJECT, projectRevisionId: "revision_" + "a".repeat(24),
      settingSha256: "sha256:" + "b".repeat(64), displayName: "Separate", revisionLabel: "2", attribution: "separate" };
    const settings = { projectId: TIMELINE_PROJECT, quoteTemplateProjectRevisionId: choice.projectRevisionId };
    const options = { projectId: TIMELINE_PROJECT, settings: { settings }, choices: [choice] };
    h.projects.mockResolvedValueOnce(Response.json(options));
    expect(await (await h.read(route)).json()).toEqual(options);
    expect(h.projects.mock.calls[0]![0].headers.get("authorization")).toBe(`Bearer ${privateToken}`);
    h.projects.mockResolvedValueOnce(Response.json({ revision: 2 }));
    expect((await h.read(settingsRoute, { method: "PUT", body: { settings } })).status).toBe(200);
    h.projects.mockResolvedValueOnce(Response.json(options));
    h.projects.mockResolvedValueOnce(Response.json({ settings: { schemaVersion: "authoring-project-settings/v2", graphicBackgroundAppearance: { blur: .025, darken: .6 } } }));
    const response = await h.read("research-quote-insert", { method: "POST", body: quoteRequest() });
    expect(response.status).toBe(200);
    const result = await response.json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const row = result.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(row.overlayEvents[0]!.quoteBox).toMatchObject({
      templateRevision: choice.settingSha256, templateProjectRevisionId: choice.projectRevisionId,
    });
    expect(row.overlayEvents[0]!.backgroundEffect).toEqual({ enabled: true, blur: .025, darken: .6 });
    h.projects.mockResolvedValueOnce(Response.json({ ...options, choices: [] }));
    const refused = await h.read("research-quote-insert", { method: "POST", body: quoteRequest() });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "quote_template_unavailable" });
    h.projects.mockResolvedValueOnce(Response.json({ ...options, choices: [{ ...choice, projectId: randomUUID() }] }));
    expect((await h.read("research-quote-insert", { method: "POST", body: quoteRequest() })).status).toBe(409);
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
    // DF-42 explicitly exposes just the safe presentation metadata.
    expect(page).toMatchObject({ quotes: [{ sourceKind: "offline", italicSpan: null }] });
    expect(JSON.stringify(page)).not.toContain("citationOverridden");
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
    // #2461: the speaker belongs to this use too, and either line can be empty. One field at a time.
    const named = await (await editOverlay(editResult, { speakerName: "S. Producer" })).json() as CommandResult;
    const untitled = await (await editOverlay(named, { speakerTitle: "" })).json() as CommandResult;
    expect(untitled.ok, JSON.stringify(untitled.diagnostics)).toBe(true);
    const speaker = (untitled.document.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!;
    expect(speaker).toEqual({ ...editedRow.overlayEvents[0]!, version: editedRow.overlayEvents[0]!.version + 2,
      quoteBox: { ...editedRow.overlayEvents[0]!.quoteBox, speakerName: "S. Producer", speakerTitle: "" } });
    for (const edit of [{ speakerName: 7 }, { speakerTitle: "\u0000" }, { speakerName: "A", speakerTitle: "B" }]) {
      expect((await editOverlay(editResult, edit)).status).toBe(400);
    }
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
    // The quote-only generated placeholder no longer has its build-slate exception.
    expect(row.primaryVisualSequence?.slots).toMatchObject([{
      kind: "content", payload: { kind: "visual", payloadId: event.quoteBox!.backgroundPayloadId,
        pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description: "Find a picture for this Research quote." } },
    }]);
    expect(afterDelete.primaryVisualSequence).toMatchObject({
      id: row.primaryVisualSequence!.id, version: rangedRow.primaryVisualSequence!.version + 1,
      slots: [{ kind: "content", boundaryBefore: { kind: "row_start" }, relation: { kind: "base" },
        payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval" }],
    });
    expect(afterDelete.text).toBe(row.text);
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
    expect((await h.read(preview)).status).toBe(503);
    expect(await place()).not.toContain(RESEARCH_QUOTE_PICTURE);
  });

  it("maps actual upstream thumbnail failure, absence, refusal and recovery without exposing restricted bytes", async () => {
    const h = await researchBrowserRequests();
    const { state, calls } = h.fake;
    const preview = `${base}/${RESEARCH_QUOTE}/thumbnail?version=7`;
    const pictureCalls = () => calls.filter(({ pathname }) => pathname.includes("/library-reference-pictures/"));
    const refuse = async (status: number, error: string, path = preview) => {
      const response = await h.read(path);
      expect(response.status).toBe(status);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ error });
    };
    await refuse(404, "research_quote_picture_unavailable");
    state.quoteImage = "valid";
    state.quoteThumbnailStatus = 503;
    await refuse(503, "research_unavailable");
    const list = await h.read(`${base}?offset=0`);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ quotes: [{ itemId: RESEARCH_QUOTE,
      displayText: state.quoteDisplayText, sourceTitle: "A synthetic source" }], nextOffset: null });
    // A missing advertised asset is a failed retrieval, not an absent picture.
    state.quoteThumbnailStatus = 404;
    await refuse(503, "research_unavailable");
    state.quoteThumbnailStatus = 0;
    // A failed higher-priority lookup may still resolve a verified source picture.
    state.quoteAttachmentStatus = 503;
    const recovered = await h.read(preview);
    expect(recovered.status).toBe(200);
    expect(recovered.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(Buffer.from(await recovered.arrayBuffer())).toEqual(thumbnailBytes);
    for (const status of [401, 403]) {
      calls.length = 0;
      state.quoteAttachmentStatus = status;
      await refuse(403, "research_project_forbidden");
      expect(pictureCalls()).toHaveLength(1);
      expect(pictureCalls()[0]!.pathname).toContain(`/quote/${RESEARCH_QUOTE}`);
    }
    state.quoteAttachmentStatus = 0;
    state.quoteThumbnailStatus = 403;
    await refuse(403, "research_project_forbidden");
    state.quoteThumbnailStatus = 0;
    calls.length = 0;
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    await refuse(403, "action_not_allowed");
    expect(calls).toHaveLength(0);
    state.visible = false;
    await refuse(403, "research_project_forbidden");
    expect(calls.map(({ pathname }) => pathname)).toEqual(["/api/projects"]);
    state.visible = true;
    calls.length = 0;
    await refuse(409, "research_quote_changed", preview.replace("version=7", "version=6"));
    expect(pictureCalls()).toHaveLength(0);
    state.quoteProject = OTHER_RESEARCH_PROJECT;
    await refuse(503, "research_unavailable");
    expect(pictureCalls()).toHaveLength(0);
    state.quoteProject = RESEARCH_PROJECT;
    const restored = await h.read(preview);
    expect(restored.status).toBe(200);
    expect(Buffer.from(await restored.arrayBuffer())).toEqual(thumbnailBytes);
    expect(calls.every(({ method, redirect }) => method === "GET" && redirect === "manual")).toBe(true);
    expect(h.projects).not.toHaveBeenCalled();
  });

  it("returns a sanitized 503 before the browser deadline for a stalled upstream thumbnail", async () => {
    const h = await researchBrowserRequests();
    const preview = `${base}/${RESEARCH_QUOTE}/thumbnail?version=7`;
    h.fake.state.quoteImage = "valid";
    h.fake.state.quoteThumbnailStalled = true;
    const response = await h.read(preview);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "research_unavailable" });
    expect(h.fake.calls.filter(({ pathname }) => pathname.includes("/library-reference-pictures/")))
      .toHaveLength(3); // absent quote, source manifest, stalled asset; no recheck
    h.fake.state.quoteThumbnailStalled = false;
    const recovered = await h.read(preview);
    expect(recovered.status).toBe(200);
    expect(Buffer.from(await recovered.arrayBuffer())).toEqual(thumbnailBytes);
  }, 11_000);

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

  it.each(["pinned at placement", "looked up on request"])("switches a quote picture to its passage (%s) and back", async evidence => {
    const h = await researchBrowserRequests();
    h.fake.state.quoteImage = "valid";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQQsAAAAASUVORK5CYII=", "base64");
    h.fake.catalog.retainedQuotePicture.mockResolvedValueOnce(png);
    const passage = { picture: { researchProjectId: RESEARCH_PROJECT, ownerKind: "quote" as const,
      ownerId: RESEARCH_QUOTE, revisionId: researchId(739001), original: { ...keptStillAsset, mimeType: "image/png" as const, byteCount: png.length,
        sha256: createHash("sha256").update(png).digest("hex") } },
      rectangles: [{ x: 0, y: 0, width: 1, height: 1 }] } satisfies ResearchQuotePassageV2;
    if (evidence === "pinned at placement") h.fake.catalog.quotePassage.mockResolvedValueOnce(passage);
    const placed = await h.read("research-quote-insert", { method: "POST", body: quoteRequest() });
    const { document } = await placed.json() as CommandResult;
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const overlay = row.overlayEvents[0]!;
    const payloadId = overlay.quoteBox!.backgroundPayloadId;
    expect(overlay.quoteBox?.passage).toEqual(evidence === "pinned at placement" ? passage : undefined);
    expect(overlay.quoteBox?.highlightPassage).toBeUndefined();
    const route = `research/${TIMELINE_PROJECT}/quote-pictures/${payloadId}`;
    const toggle = async (current: ScriptDocumentV2, enabled: boolean) => {
      const response = await h.read("command", { method: "POST", body: {
        document: current, expectedRowEditRevision: current.rowEditRevision ?? 0,
        command: { kind: "set_quote_passage_highlight", rowId: row.id, overlayId: overlay.id, payloadId, enabled },
      } });
      return await response.json() as CommandResult;
    };
    if (evidence === "looked up on request") {
      const refused = await toggle(document, true);
      expect(refused.ok).toBe(false);
      expect(refused.document).toEqual(document);
      expect(refused.diagnostics[0]?.message).toContain("saved passage picture and highlight rectangles");
      h.fake.catalog.quotePassage.mockResolvedValueOnce(passage);
    }
    const enabled = await toggle(document, true);
    expect(enabled.ok, JSON.stringify(enabled.diagnostics)).toBe(true);
    const on = enabled.document;
    h.projects.mockResolvedValueOnce(Response.json({ document: on }));
    expect((await h.read(route + "?revision=" + passage.picture.revisionId)).status).toBe(200);
    expect(h.fake.catalog.retainedQuotePicture).toHaveBeenLastCalledWith(passage.picture);
    const disabled = await toggle(on, false);
    expect(disabled.ok, JSON.stringify(disabled.diagnostics)).toBe(true);
    const off = disabled.document;
    h.projects.mockResolvedValueOnce(Response.json({ document: off }));
    expect((await h.read(route + "?revision=" + passage.picture.revisionId)).status).toBe(404);
    h.projects.mockResolvedValueOnce(Response.json({ document: off }));
    expect((await h.read(route + "?revision=" + RESEARCH_QUOTE_PICTURE)).status).toBe(200);
    expect(h.fake.catalog.retainedQuotePicture).toHaveBeenLastCalledWith(expect.objectContaining({ revisionId: RESEARCH_QUOTE_PICTURE }));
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
    const replacement = { ...picture, revisionId: randomUUID() };
    await retainResearchQuotePicture(replacement, thumbnailBytes, home);
    expect(await readRetainedResearchQuotePicture(replacement, home)).toEqual(thumbnailBytes);
    expect(await readRetainedResearchQuotePicture(picture, home)).toEqual(thumbnailBytes);
    await writeFile(path, Buffer.alloc(thumbnailBytes.length));
    expect(await readRetainedResearchQuotePicture(picture, home)).toBeNull();
    expect(await readRetainedResearchQuotePicture(replacement, home)).toEqual(thumbnailBytes);
  });
});

describe("protected Research clip insertion", () => {
  it("aborts the actual authoring cut worker on TCP disconnect without saving a binding", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-research-disconnect-"));
    dirs.push(directory);
    const marker = join(directory, "started");
    const worker = join(directory, "worker");
    await writeFile(worker, `#!/usr/bin/env node
const fs = require("node:fs");
process.stdin.resume();
process.stdin.on("end", () => {
  fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));
  setTimeout(() => process.exit(1), 10000);
});
`, { mode: 0o700 });
    const port = await unusedLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const h = await researchBrowserRequests({ projectId: TIMELINE_PROJECT,
      mediaRoot: directory, cwd: directory, python: worker }, origin);
    const { doc: document } = researchStashFixture(false);
    document.projectId = TIMELINE_PROJECT;
    const row = researchOccurrence(886500, false);
    document.activeDraft.blocks = [row];
    const head = { document, revision: 1, digest: `sha256:${"a".repeat(64)}` };
    h.projects.mockImplementation(() => Promise.resolve(Response.json(head)));
    let handled: ReturnType<typeof h.host.handle> | undefined;
    const server = await listenQaHttp("127.0.0.1", port, async request => {
      handled = h.host.handle(request);
      return (await handled) ?? new Response(null, { status: 404 });
    });
    const client = nodeRequest({ hostname: "127.0.0.1", port, path: "/authoring/research-media", method: "POST",
      headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1",
        "X-VERA-Session": h.sessionProof } });
    client.on("error", () => undefined);
    let pid: number | undefined;
    try {
      client.end(JSON.stringify({ timelineProjectId: TIMELINE_PROJECT, clipRowId: row.id, action: "bind",
        expectedRevision: head.revision, expectedDigest: head.digest, expectedRowEditRevision: 0 }));
      await vi.waitFor(async () => {
        const startedPid = Number(await readFile(marker, "utf8"));
        expect(Number.isSafeInteger(startedPid) && startedPid > 0).toBe(true);
        pid = startedPid;
      }, { timeout: 4000 });
      client.destroy();
      await vi.waitFor(() => {
        expect(() => process.kill(pid!, 0)).toThrow(/ESRCH/);
      }, { timeout: 2000 });
      pid = undefined;
      await expect(handled).rejects.toMatchObject({ name: "AbortError" });
      expect(h.projects.mock.calls.map(([request]) => request.method)).toEqual(["GET"]);
    } finally {
      client.destroy();
      if (pid !== undefined) {
        try { process.kill(pid, "SIGTERM"); } catch { /* already exited */ }
      }
      await new Promise<void>(resolve => server.close(() => resolve()));
      await handled?.catch(() => undefined);
    }
  }, 10000);

  it("refuses forged or stale Footage replacement and checks both authorizations before resolving any media", async () => {
    const saveFootageReplacement = vi.fn(() => Promise.reject(new Error("Unexpected Footage save")));
    const h = await researchBrowserRequests({
      projectId: TIMELINE_PROJECT, mediaRoot: "/unused", python: "/unused", cwd: "/unused",
    }, undefined, false, false, undefined, saveFootageReplacement);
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
    expect(saveFootageReplacement).not.toHaveBeenCalled();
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

  it("lists both plain clip forms, leaves out a hidden item, and reads a catalog that predates opt-in", async () => {
    const h = await researchBrowserRequests();
    const player = playerResearchCandidate();
    h.fake.state.extraClips = [player];
    h.fake.state.libraryClip = libraryResearchCandidate();
    const path = `research/${TIMELINE_PROJECT}/projects/${RESEARCH_PROJECT}/clips`;
    const list = async (): Promise<unknown> => {
      const result = await h.read(path);
      expect(result.status).toBe(200);
      return result.json();
    };
    expect(await list()).toMatchObject({ clips: [researchCandidate()], plainClips: [
      { form: "player_range", clipId: player.id, startMs: 1200, endMs: 1800 },
      plainLibraryClip(),
    ] });
    h.fake.state.libraryClip.hidden = true;
    expect(await list()).toMatchObject({ plainClips: [{ form: "player_range", clipId: player.id }] });
    h.fake.state.preLibraryCatalog = true;
    expect(await list()).toMatchObject({ clips: [researchCandidate()], plainClips: [{ clipId: player.id }] });
  });

  it.each(["library_item", "player_range"] as const)("places and reloads a %s clip, keeping its pin if Research changes", async (form) => {
    const player = playerResearchCandidate();
    const library = libraryResearchCandidate();
    const clip = form === "library_item" ? library : player;
    const h = await researchBrowserRequests();
    const f = insertionFixture();
    h.fake.state.libraryClip = library;
    const attached = { ...player, englishText: "Attached transcript text",
      selection: { ...player.selection, speechStatus: "speech",
        transcriptAttachment: { ...researchCandidate().selection, transcriptStartMs: 1300, transcriptEndMs: 1700,
          exportStartMs: 1000, exportEndMs: 2000 } } };
    h.fake.state.playerDetail = attached;
    const storage = await harness();
    try {
      await storage.service.createProject(storage.owner, { projectId: TIMELINE_PROJECT, document: f.document,
        title: "Synthetic plain clips", clientRequestId: randomUUID() });
      await storage.auth.changeMembership(TIMELINE_PROJECT, storage.owner, storage.viewer.principalId, "viewer");
      let actor = storage.viewer;
      h.projects.mockImplementation(createProjectApiHandler({ authorization: storage.auth, documents: storage.service,
        identity: { authenticate: () => Promise.resolve(actor === storage.viewer
          ? { issuer: "https://trusted.suite.test", subject: "viewer" }
          : { issuer: "https://trusted.suite.test", subject: "owner" }) } }));
      h.authorizeTimelineProject.mockImplementation(async (project, action = "view_document") => {
        await storage.auth.authorizeRequest(project, actor, action);
      });
      const path = `projects/${TIMELINE_PROJECT}/document`;
      const loaded = await h.read(path);
      expect(loaded.status).toBe(200);
      const head = await loaded.json() as DocumentView;
      const insert = { ...f.common, document: head.document, clipId: clip.id, clipVersion: clip.version, form, placement: f.gap };
      const request = () => h.read("research-insert", { method: "POST", body: insert });
      const refused = await request();
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: "action_not_allowed" });
      expect(h.fake.calls).toHaveLength(0);
      actor = storage.owner;
      const placed = await commandResult(await request());
      expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
      expect(placed.document.rowEditRevision).toBe(1);
      const row = placed.document.activeDraft.blocks[1]!;
      expect(row).toMatchObject({ type: "visual_only",
        payload: { pictureKind: "unresolved_visual", source: { kind: "unresolved_visual" } },
        visualOnlyTiming: { kind: "visual_only" },
        researchClip: { form, transcriptEvidence: "none", clipId: clip.id, clipVersion: clip.version } });
      expect(row).not.toHaveProperty("frameBinding");
      expect(JSON.stringify(row)).not.toContain("Attached transcript text");
      const saved = await h.read(path, { method: "PUT", body: {
        document: placed.document, expectedRevision: head.revision, clientMutationId: randomUUID(),
      } });
      expect(saved.status, await saved.clone().text()).toBe(200);
      const reload = await (await h.read(path)).json() as DocumentView;
      expect(reload.document.activeDraft.blocks[1]).toEqual(row);
      const preview = () => h.read("research-media", { method: "POST", body: {
        timelineProjectId: TIMELINE_PROJECT, clipRowId: row.id, expectedRevision: reload.revision,
        expectedDigest: reload.digest, expectedRowEditRevision: 1, action: "saved",
      } });
      if (form === "library_item") {
        library.source.title = "Source renamed without changing the clip";
        const ready = await preview();
        expect(ready.status).toBe(200);
        expect(await ready.text()).toBe("synthetic preview bytes");
        library.hidden = true;
        expect((await request()).status).toBe(404);
        const hidden = await preview();
        expect(hidden.status).toBe(200);
        expect(await hidden.text()).toBe("synthetic preview bytes");
        h.fake.state.missingClipPreview = true;
        const missing = await preview();
        expect(missing.status).toBe(404);
        expect(await missing.json()).toEqual({ error: "relink_required" });
        library.endMs++;
        expect((await preview()).status).toBe(409);
        library.endMs--;
        library.version++;
      } else {
        h.fake.state.playerDetail.version++;
      }
      const changed = await preview();
      expect(changed.status).toBe(409);
      expect(await changed.json()).toEqual({ error: "research_pin_changed" });
      expect(await (await h.read(path)).json()).toEqual(reload);
    } finally {
      await storage.db.close();
    }
  });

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

  it("#2476/#2569 preserves the verified audio default for a pretrimmed Draft gap, not a browser claim", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-trimmed-gap-audio-"));
    try {
      const worker = join(root, "worker");
      const mediaReferenceId = researchId(990888);
      const hash = "sha256:" + "a".repeat(64);
      const f = insertionFixture();
      const original = structuredClone(f.document);
      for (const mode of ["audible", "silent", "missing", "wrong owner", "wrong probe"] as const) {
        await writeFile(worker, `#!/usr/bin/env node
const { pin, rowId, payloadId } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const mode = ${JSON.stringify(mode)}, hash = ${JSON.stringify(hash)};
const binding = { clipId: pin.clipId, clipVersion: pin.clipVersion, mediaReferenceId: ${JSON.stringify(mediaReferenceId)}, loggedStartFrame: 0, loggedEndFrame: 96 };
const sourceFrameMap = { decodedPackageFrameCount: 96, probeHash: hash, sourceAudioStreamMappings: mode === "missing" ? undefined : mode === "silent" ? [] : [{ streamIndex: 1, sampleRate: 48000, audioHash: hash, probeHash: hash }] };
const descriptor = { owner: { kind: "visual_only_block", blockId: mode === "wrong owner" ? payloadId : rowId }, payloadId, mediaReferenceId: binding.mediaReferenceId, sourceSnapshot: { system: "research", snapshotId: pin.clipId, version: pin.clipVersion, probeHash: mode === "wrong probe" ? "sha256:" + "b".repeat(64) : hash }, sourceFrameMap };
console.log(JSON.stringify({ binding, sourceFrameMap, descriptor }));
`, { mode: 0o700 });
        const h = await researchBrowserRequests({ projectId: TIMELINE_PROJECT, cwd: root, mediaRoot: root, python: worker });
        const body = { ...f.common, placement: f.gap, trim: { mediaReferenceId, startFrame: 12, endFrame: 72 } };
        const post = (value: unknown) => h.read("research-insert", { method: "POST", body: value });
        expect((await post({ ...body, gapAudio: "full" })).status).toBe(400);
        const result = await post(body);
        if (mode === "audible" || mode === "silent") {
          expect(result.status, await result.clone().text()).toBe(200);
          const placed = await result.json() as CommandResult;
          expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
          expect(placed.document.activeDraft.blocks[1]).toMatchObject({ type: "visual_only", payload: { audioPolicy: mode === "audible" ? "full" : "mute" },
            frameBinding: { mediaReferenceId }, visualOnlyTiming: { selectedSourceRange: { startFrame: 12, durationFrames: 60 } } });
          expect(placed.document.activeDraft.blocks[1]).not.toHaveProperty("researchGapAudioDefaultPending");
        } else expect(result.status, await result.clone().text()).toBe(422);
        expect(h.projects).not.toHaveBeenCalled();
        expect(f.document).toEqual(original);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("inserts exact supported catalog evidence from a mixed list but refuses direct player detail and insertion", async () => {
    const h = await researchBrowserRequests();
    const f = insertionFixture();
    const player = playerResearchCandidate();
    h.fake.state.extraClips = [player];
    h.fake.state.extraClipsFirst = true;
    h.fake.state.playerDetail = player;
    const catalog = `research/${TIMELINE_PROJECT}/projects/${RESEARCH_PROJECT}/clips`;
    const response = await h.read(catalog);
    expect(response.status).toBe(200);
    const { clips } = await response.json() as { clips: ReturnType<typeof researchCandidate>[] };
    expect(clips).toEqual([researchCandidate()]);
    const listed = clips[0]!;
    const original = structuredClone(f.document);
    const post = (body: unknown) => h.read("research-insert", { method: "POST", body });
    const request = { ...f.common, clipId: listed.id, clipVersion: listed.version, placement: f.gap };
    const inserted = await post(request);
    expect(inserted.status).toBe(200);
    const result = await inserted.json() as CommandResult;
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.activeDraft.blocks[1]).toMatchObject({
      type: "visual_only", researchClip: snapshotResearchCandidateV2(listed),
    });
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
    const stale = await post({ ...request, clipVersion: listed.version + 1 });
    expect(stale.status).toBe(200);
    expect(await stale.json()).toMatchObject({ ok: false, document: original,
      diagnostics: [{ code: "RESEARCH_CLIP_STALE" }] });
    const unsupportedDetail = await h.read(`${catalog}/${player.id}`);
    expect(unsupportedDetail.status).toBe(503);
    const unsupported = await post({ ...request, clipId: player.id, clipVersion: player.version });
    expect(unsupported.status).toBe(503);
    expect(await unsupported.json()).toEqual({ error: "research_unavailable" });
    expect(h.fake.calls.filter(call => call.pathname.endsWith(`/clips/${player.id}`))).toHaveLength(2);
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT, "edit_document");
    expect(f.document).toEqual(original);
    expect(h.projects).not.toHaveBeenCalled();
  });

  it("reauthorizes each DF-53 waiting drop and refuses stale row or revoked catalog without a document write", async () => {
    const h = await researchBrowserRequests();
    const f = insertionFixture();
    const placement = { kind: "unattached", rowId: f.first.id, expectedRowVersion: f.first.version,
      expectedSequenceVersion: f.first.primaryVisualSequence!.version };
    const post = (body: unknown) => h.read("research-insert", { method: "POST", body });
    const original = structuredClone(f.document);
    const response = await post({ ...f.common, placement });
    expect(response.status).toBe(200);
    const first = await response.json() as CommandResult;
    expect(first.ok, JSON.stringify(first.diagnostics)).toBe(true);
    const row = first.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(row.tokens).toEqual(f.first.tokens);
    expect(row.primaryVisualSequence!.slots).toEqual(f.first.primaryVisualSequence!.slots);
    expect(row.unattachedVisuals).toHaveLength(1);
    expect(row.unattachedVisuals![0]!.payload).toMatchObject({ researchClip: {
      researchProjectId: RESEARCH_PROJECT, clipId: RESEARCH_CLIP, clipVersion: f.common.clipVersion,
    } });
    const next = { ...f.common, document: first.document, expectedDocumentRevision: first.document.rowEditRevision };
    const stale = await (await post({ ...next, placement })).json() as CommandResult;
    expect(stale.ok).toBe(false);
    expect(stale.document).toEqual(first.document);
    const current = { ...placement, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence!.version };
    h.fake.state.visible = false;
    expect((await post({ ...next, placement: current })).status).toBe(403);
    h.fake.state.visible = true;
    const repeated = await (await post({ ...next, placement: current })).json() as CommandResult;
    expect(repeated.ok, JSON.stringify(repeated.diagnostics)).toBe(true);
    const uses = (repeated.document.activeDraft.blocks[0] as NarrationBlockV2).unattachedVisuals!;
    expect(uses).toHaveLength(2);
    expect(uses[0]).toEqual(row.unattachedVisuals![0]);
    expect(uses[1]!.slotId).not.toBe(uses[0]!.slotId);
    expect(f.document).toEqual(original);
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(4);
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

  it("accepts only exact revisioned Wall of Text add and copy commands", async () => {
    const { document, source, blank } = pictureMoveFixture();
    const { authorized, projects } = await authoringRequests();
    const add = { kind: "add_visual_to_wordless_row", rowId: blank.id,
      payloadId: randomUUID(), slotId: randomUUID(), visualType: "wall_of_text" };
    const envelope = { document, command: add, expectedRowEditRevision: 0 };
    for (const command of [
      { ...add, visualType: "unknown" }, { ...add, visualType: ["wall_of_text"] },
      { ...add, source: { kind: "wall_of_text", text: "forged" } },
    ]) expect((await authorized("command", { ...envelope, command })).status).toBe(400);
    for (const command of [
      { kind: "add_visual_on_selection", blockId: source.id, slotId: randomUUID(),
        payloadId: randomUUID(), startTokenId: source.tokens[0]!.id,
        endTokenId: source.tokens[0]!.id, visualType: "wall_of_text" },
      { kind: "change_visual_type", blockId: source.id, slotId: source.primaryVisualSequence!.slots[0]!.id,
        to: { type: "wall_of_text" } },
    ]) expect((await authorized("command", { document, command,
      expectedSequenceVersion: source.primaryVisualSequence!.version })).status).toBe(400);
    const added = await commandResult(await authorized("command", envelope));
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.activeDraft.blocks.find(row => row.id === blank.id)).toMatchObject({
      type: "visual_only", payload: { payloadId: add.payloadId, pictureKind: "wall_of_text",
        source: { kind: "wall_of_text", text: "" } }, visualOnlyTiming: { durationOverrideMs: 4000 },
    });
    const copy = { kind: "set_wall_of_text_copy", rowId: blank.id, payloadId: add.payloadId,
      text: "  first paragraph\n\n第二段 🐈\n " };
    const edit = { document: added.document, command: copy, expectedRowEditRevision: 1 };
    for (const bad of [
      { ...edit, expectedRowEditRevision: undefined }, { ...edit, expectedRowEditRevision: -1 },
      { ...edit, expectedRowEditRevision: 1.5 }, { ...edit, expectedRowEditRevision: "1" },
      { ...edit, expectedSequenceVersion: 1 }, { ...edit, extra: true },
      { ...edit, command: { ...copy, text: undefined } },
      { ...edit, command: { ...copy, text: null } },
      { ...edit, command: { ...copy, text: ["forged"] } },
      { ...edit, command: { ...copy, rowId: "bad" } },
      { ...edit, command: { ...copy, payloadId: "bad" } },
      { ...edit, command: { ...copy, source: { kind: "wall_of_text", text: "forged" } } },
      { ...edit, command: { ...copy, kind: "unknown_wall_command" } },
    ]) expect((await authorized("command", bad)).status).toBe(400);
    for (const bad of [
      { ...edit, expectedRowEditRevision: 0 },
      { ...edit, command: { ...copy, payloadId: randomUUID() } },
      { ...edit, command: { ...copy, rowId: source.id } },
      { ...edit, command: { ...add, payloadId: randomUUID(), slotId: randomUUID() } },
    ]) {
      const refused = await commandResult(await authorized("command", bad));
      expect(refused).toMatchObject({ ok: false, document: added.document });
    }
    const edited = await commandResult(await authorized("command", edit));
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    expect(edited.document.rowEditRevision).toBe(2);
    expect(edited.document.activeDraft.blocks.find(row => row.id === blank.id)).toMatchObject({
      payload: { payloadId: add.payloadId, source: { kind: "wall_of_text", text: copy.text } },
    });
    expect(projects).not.toHaveBeenCalled();
  });

  it("persists verbatim Wall of Text through authenticated document PUT and fresh GET", async () => {
    const h = await harness();
    try {
      const { document, blank } = pictureMoveFixture();
      await h.service.createProject(h.owner, { projectId: document.projectId, document,
        title: "Synthetic wall", clientRequestId: randomUUID() });
      const api = createProjectApiHandler({ authorization: h.auth, documents: h.service,
        identity: { authenticate: (request) => {
          expect(request.headers.get("authorization")).toBe(`Bearer ${privateToken}`);
          return Promise.resolve({ issuer: "https://trusted.suite.test", subject: "owner" });
        } } });
      const { authorized, host, sessionProof } = await authoringRequests(api);
      const path = `http://127.0.0.1:38429/authoring/projects/${document.projectId}/document`;
      const headers = { "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": "same-origin", Origin: "http://127.0.0.1:38429", "X-VERA-Session": sessionProof };
      const read = await host.handle(new Request(path, { headers }));
      expect(read?.status).toBe(200);
      const head = await read!.json() as DocumentView;
      const payloadId = randomUUID();
      const added = await commandResult(await authorized("command", { document: head.document,
        expectedRowEditRevision: head.document.rowEditRevision ?? 0,
        command: { kind: "add_visual_to_wordless_row", rowId: blank.id, payloadId,
          slotId: randomUUID(), visualType: "wall_of_text" } }));
      expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
      const text = "  First paragraph\r\n\r\n第二段 🐈\n" + "long copy ".repeat(600) + "\n  ";
      const edited = await commandResult(await authorized("command", { document: added.document,
        expectedRowEditRevision: added.document.rowEditRevision,
        command: { kind: "set_wall_of_text_copy", rowId: blank.id, payloadId, text } }));
      expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
      expect(await h.service.getDocument(document.projectId, h.owner)).toEqual(head);
      const saved = await host.handle(new Request(path, { method: "PUT", headers,
        body: JSON.stringify({ expectedRevision: head.revision, clientMutationId: randomUUID(),
          document: edited.document }) }));
      expect(saved?.status).toBe(200);
      const fresh = await authoringRequests(api);
      const reloaded = await fresh.host.handle(new Request(path, {
        headers: { ...headers, "X-VERA-Session": fresh.sessionProof },
      }));
      expect(reloaded?.status).toBe(200);
      const view = await reloaded!.json() as DocumentView;
      expect(view.revision).toBe(head.revision + 1);
      expect(view.document.activeDraft.blocks).toEqual(edited.document.activeDraft.blocks);
      expect(view.document.activeDraft.blocks.find(row => row.id === blank.id)).toMatchObject({
        payload: { payloadId, source: { kind: "wall_of_text", text } },
      });
      expect(view).toEqual(await h.service.getDocument(document.projectId, h.owner));
    } finally {
      await h.db.close();
    }
  }, 90_000);

  it("saves and reloads a Still Image with no picture chosen, and refuses every other unpicked media type but a Web Capture", async () => {
    const h = await harness();
    try {
      const { document, source } = pictureMoveFixture();
      await h.service.createProject(h.owner, { projectId: document.projectId, document,
        title: "Synthetic still", clientRequestId: randomUUID() });
      const api = createProjectApiHandler({ authorization: h.auth, documents: h.service,
        identity: { authenticate: () => Promise.resolve({ issuer: "https://trusted.suite.test", subject: "owner" }) } });
      const { authorized, host, sessionProof } = await authoringRequests(api);
      const path = `http://127.0.0.1:38429/authoring/projects/${document.projectId}/document`;
      const headers = { "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": "same-origin", Origin: "http://127.0.0.1:38429", "X-VERA-Session": sessionProof };
      const head = await (await host.handle(new Request(path, { headers })))!.json() as DocumentView;
      const row = head.document.activeDraft.blocks.find((block) => block.id === source.id) as NarrationBlockV2;
      const slotId = randomUUID();
      const payloadId = randomUUID();
      const added = await commandResult(await authorized("command", { document: head.document,
        expectedSequenceVersion: row.primaryVisualSequence!.version,
        command: { kind: "add_visual_on_selection", blockId: row.id, slotId, payloadId,
          startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id, visualType: "need_to_find" } }));
      expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
      const retype = (to: unknown) => ({ document: added.document,
        expectedSequenceVersion: row.primaryVisualSequence!.version + 1,
        command: { kind: "change_visual_type", blockId: row.id, slotId, to } });
      // Every media type that needs a pick is still refused with nothing picked or with a pick
      // (the media pickers own those). Only the picture-less Still Image is let through, and since
      // #1179 a Web Capture, whose page is added on its own card by a page command.
      const media = { kind: "media_reference", mediaId: randomUUID() };
      for (const to of [{ type: "footage" }, { type: "web_capture", source: media }, { type: "web_capture", extra: true }, { type: "graphic" },
        { type: "still_image", source: media }, { type: "footage", source: media },
        { type: "still_image", extra: true }, { type: "still_image", source: undefined, description: "x" }]) {
        expect((await authorized("command", retype(to))).status, JSON.stringify(to)).toBe(400);
      }
      const capture = await commandResult(await authorized("command", retype({ type: "web_capture" })));
      expect(capture.ok, JSON.stringify(capture.diagnostics)).toBe(true);
      expect(validateScriptDocumentV2(capture.document).valid).toBe(true);
      expect((capture.document.activeDraft.blocks.find((block) => block.id === row.id) as NarrationBlockV2)
        .primaryVisualSequence!.slots.find((slot) => slot.id === slotId)).toMatchObject({ payload: { payloadId,
          pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", wantedPictureKind: "capture" } } });
      const still = await commandResult(await authorized("command", retype({ type: "still_image" })));
      expect(still.ok, JSON.stringify(still.diagnostics)).toBe(true);
      expect(validateScriptDocumentV2(still.document).valid).toBe(true);
      const saved = await host.handle(new Request(path, { method: "PUT", headers,
        body: JSON.stringify({ expectedRevision: head.revision, clientMutationId: randomUUID(), document: still.document }) }));
      expect(saved?.status).toBe(200);
      const fresh = await authoringRequests(api);
      const reloaded = await fresh.host.handle(new Request(path, {
        headers: { ...headers, "X-VERA-Session": fresh.sessionProof },
      }));
      expect(reloaded?.status).toBe(200);
      const view = await reloaded!.json() as DocumentView;
      const card = (view.document.activeDraft.blocks.find((block) => block.id === row.id) as NarrationBlockV2)
        .primaryVisualSequence!.slots.find((slot) => slot.id === slotId);
      // Still Image, with an empty picture: no media, waiting for an image to be chosen.
      expect(card).toMatchObject({ kind: "content", payload: { kind: "visual", payloadId, pictureKind: "unresolved_visual",
        source: { kind: "unresolved_visual", wantedPictureKind: "image" }, sourceUsage: null } });
      expect(view.document.activeDraft.blocks).toEqual(still.document.activeDraft.blocks);
    } finally {
      await h.db.close();
    }
  }, 90_000);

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
  it("checks the size of saved history at startup and keeps serving when that check fails", async () => {
    const config = await setup();
    const h = infra(); // Refuses the size queries, like a database that cannot answer.
    const lines: string[] = [];
    const server = await startQaServer(config, { ...h, historySize: { diskPath: tmpdir(), write: line => lines.push(line) } });
    running.push(server);
    await vi.waitFor(() => { expect(lines).toEqual(["The size of saved history could not be checked. Try: npm run history:size"]); });
    expect(h.query).toHaveBeenCalledWith("BEGIN READ ONLY");
    expect((await fetch(`http://127.0.0.1:${config.port}/v1/projects/${randomUUID()}/document`)).status).toBe(401);
    expect(lines).toHaveLength(1);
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

describe("range-aware Library footage counts (#919, #997)", () => {
  // Without a verified audio start offset, trims remain unknown. Full-range counts use frozen bounds.
  const OLD_VERSION = 2;
  const MEDIA = researchId(710008);
  const binding = { clipId: RESEARCH_CLIP, clipVersion: OLD_VERSION, mediaReferenceId: MEDIA, loggedStartFrame: 0, loggedEndFrame: 8 };
  const range = (startMs: number, endMs: number) =>
    ({ exportStartMs: startMs, exportEndMs: endMs, transcriptStartMs: startMs, transcriptEndMs: endMs });

  interface Scenario { trims?: number; full?: number }

  /** A saved script with `trims` trimmed and `full` untrimmed occurrences, plus the Stash's untrimmed footage. */
  function fixture({ trims = 0, full = 0 }: Scenario = {}, verifiedBinding = binding) {
    const { doc } = researchStashFixture(false);
    doc.projectId = TIMELINE_PROJECT;
    const trim = (rowNumber: number, startFrame: number, durationFrames: number) => {
      const row = researchOccurrence(rowNumber);
      row.researchClip!.clipVersion = OLD_VERSION;
      row.frameBinding = { ...verifiedBinding };
      row.payload.source = { kind: "media_reference", mediaReferenceId: verifiedBinding.mediaReferenceId };
      row.visualOnlyTiming.selectedSourceRange = { startFrame, durationFrames };
      return row;
    };
    const trimmed = Array.from({ length: trims }, (_, index) => trim(919100 + 100 * index, index === 0 ? 1 : 5, index === 0 ? 2 : 3));
    const untrimmed = Array.from({ length: full }, (_, index) => researchOccurrence(919300 + index, false));
    doc.activeDraft.blocks = [...trimmed, ...untrimmed];
    expect(validateScriptDocumentV2(doc).valid).toBe(true);
    const saved = checkedDocument(doc, TIMELINE_PROJECT);
    const head = { projectId: TIMELINE_PROJECT, revision: 7, digest: saved.digest, document: saved.document };
    const body = { timelineProjectId: TIMELINE_PROJECT, researchProjectId: RESEARCH_PROJECT,
      expectedRevision: head.revision, expectedDigest: head.digest, expectedRowEditRevision: doc.rowEditRevision ?? 0 };
    return { doc, head, body, trimmed, untrimmed };
  }

  type Surface = { count: number | null; confirmedUses: Array<{ rowId: string }> };

  async function overlapSetup(scenario: Scenario = {}, media?: ResearchMediaConfig, verifiedBinding = binding, origin?: string) {
    const h = await researchBrowserRequests(media, origin);
    const f = fixture(scenario, verifiedBinding);
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    const read = (body: unknown = f.body) => h.read("research-footage-overlap", { method: "POST", body });
    const candidateOf = async (body: unknown = f.body) => {
      const response = await read(body);
      expect(response.status).toBe(200);
      const result = await response.json() as {
        basis: unknown; candidates: Array<{ clipId: string; clipVersion: number; script: Surface; stash: Surface }>;
      };
      return { result, entry: result.candidates[0]! };
    };
    return { h, f, read, candidateOf };
  }
  const noticePath = "research-clip-prior-use";
  const notice = { timelineProjectId: TIMELINE_PROJECT, researchProjectId: RESEARCH_PROJECT, clipId: RESEARCH_CLIP };
  const post = { method: "POST" as const, body: notice };

  it("returns only prior-use eligibility even for disjoint revisions and parked pins", async () => {
    for (const full of [0, 1]) {
      const { h, candidateOf } = await overlapSetup({ full });
      h.fake.state.selectionOverride = range(4500, 4600);
      expect((await candidateOf()).entry.script.count).toBe(0);
      const response = await h.read(noticePath, post);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ priorUse: full ? "confirmed" : "none" });
      expect(h.projects.mock.calls.every(([req]) => req.method === "GET")).toBe(true);
    }
  });

  it("requires the authoring session and checks project access before reading private data", async () => {
    const { h } = await overlapSetup();
    expect((await h.browser(noticePath, post)).status).toBe(401);
    expect((await h.read(noticePath, { ...post, site: "cross-site" })).status).toBe(403);
    const denied = await h.read(noticePath, { ...post, body: { ...notice, timelineProjectId: randomUUID() } });
    expect(await denied.json()).toEqual({ priorUse: "indeterminate" });
    expect(h.projects).not.toHaveBeenCalled();
    expect(h.fake.calls).toEqual([]);
  });

  it.each(["revoked", "hidden", "offline", "clip", "head", "wrong project", "lost visibility"])(
    "keeps prior use indeterminate for %s", async failure => {
      const { h, f } = await overlapSetup();
      if (failure === "revoked") h.authorizeTimelineProject.mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
      if (failure === "hidden") h.fake.state.visible = false;
      if (failure === "lost visibility") h.projects.mockImplementationOnce(() => {
        h.fake.state.visible = false;
        return Promise.resolve(Response.json(f.head));
      });
      if (failure === "offline") h.fake.state.offline = true;
      if (failure === "clip") h.fake.state.clipStatus = 403;
      if (failure === "head") h.projects.mockResolvedValueOnce(new Response(null, { status: 503 }));
      if (failure === "wrong project") h.projects.mockResolvedValueOnce(Response.json({ ...f.head, projectId: randomUUID() }));
      expect(await (await h.read(noticePath, post)).json()).toEqual({ priorUse: "indeterminate" });
    });


  const clock: Omit<ResearchCutTranscriptClock, "mediaSha256"> = {
    schemaVersion: 1, transcriptVersionId: researchId(919901),
    trackId: researchCandidate().selection.trackId, trackVersion: 4,
    trackContentSha256: "b".repeat(64), alignmentFingerprint: "c".repeat(64),
    alignmentAudioSha256: `sha256:${"d".repeat(64)}`,
    firstFrame: { numerator: 2, denominator: 1 },
    frameDuration: { numerator: 1001, denominator: 24000 }, frameCount: 8,
  };
  const offset = { numerator: -1, denominator: 2 };

  async function pinnedCut(legacy = false, timed = true) {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vera-overlap-proof-")));
    dirs.push(root);
    const row = fixture({ trims: 1 }).trimmed[0]!;
    const proof = await makeResearchBindingProofMedia(root, row.researchClip!, row.id,
      row.payload.payloadId, timed ? clock : undefined, legacy || !timed ? undefined : offset);
    const mediaRoot = join(root, "project");
    const version = join(mediaRoot, "Research Clips", RESEARCH_CLIP, String(OLD_VERSION));
    await mkdir(version, { recursive: true });
    const cut = join(version, proof.digest.replace("sha256:", ""));
    await rename(proof.folder, cut);
    const manifest = join(cut, `${RESEARCH_CLIP}.json`);
    const config = { projectId: TIMELINE_PROJECT, mediaRoot, python: proof.python,
      cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      exportRoot: join(root, "unused-export") };
    const snapshot = async () => {
      const files = await readdir(mediaRoot, { recursive: true, withFileTypes: true });
      const paths = files.map(file => join(file.parentPath, file.name)).sort();
      const bytes = await Promise.all(files.filter(file => file.isFile())
        .map(async file => [join(file.parentPath, file.name),
          (await readFile(join(file.parentPath, file.name))).toString("hex")]));
      return { paths, bytes: bytes.sort() };
    };
    return { root, manifest, config, proof, snapshot };
  }

  function confirmTranscript(h: { fake: ReturnType<typeof fakeResearchCatalog> }) {
    const candidate = researchCandidate();
    h.fake.state.transcriptOverride = {
      schemaVersion: 1, catalogState: "active_verified", transcriptVersionId: clock.transcriptVersionId,
      projectId: RESEARCH_PROJECT, catalogVideoId: candidate.catalogVideoId, youtubeVideoId: candidate.video.youtubeVideoId,
      english: {
        track: { id: clock.trackId, version: clock.trackVersion, videoId: candidate.video.youtubeVideoId,
          contentSha256: clock.trackContentSha256, alignment: { fingerprint: clock.alignmentFingerprint,
            audio: { hash: clock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 64000 } } },
        segments: [
          { id: candidate.selection.firstSegmentId, trackId: clock.trackId, startMs: 1000, endMs: 2000, text: "First cue" },
          { id: candidate.selection.lastSegmentId, trackId: clock.trackId, startMs: 2000, endMs: 4000, text: "Second cue" },
        ], tokens: [],
      },
    };
    // Player origin = 2 - 1/2 s; trim 1 = [1541.708...,1625.125) ms,
    // trim 2 = [1708.541...,1833.666...) ms. Neither uses package-local PTS.
    h.fake.state.selectionOverride = range(1550, 1600);
  }

  it.each([false, true])("real QA host presentation ports: injected=%s", async injected => {
    const cut = await pinnedCut();
    const f = fixture({ trims: 1 }, cut.proof.binding);
    const row = f.trimmed[0]!;
    row.payload.audioPolicy = "full";
    const initial = checkedDocument(f.doc, TIMELINE_PROJECT);
    f.head.document = initial.document;
    f.head.digest = initial.digest;
    const hash = "sha256:" + "a".repeat(64);
    const raster = captureFixture({ captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash });
    const pins = { capture: raster.pin, template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
    const selectedPins = vi.fn<NonNullable<YouTubePresentationHostPort["selectedPins"]>>().mockResolvedValue(pins);
    const readCapture = vi.fn<NonNullable<YouTubePresentationHostPort["readCapture"]>>().mockResolvedValue(raster);
    const fake = fakeResearchCatalog();
    fake.state.clipExtras = { version: OLD_VERSION };
    confirmTranscript({ fake });
    fake.state.selectionOverride = undefined;
    const tokenId = researchId(919905);
    (fake.state.transcriptOverride as { english: { tokens: unknown[] } }).english.tokens = [
      { id: tokenId, segmentId: researchCandidate().selection.lastSegmentId,
        startMs: 2010, endMs: 2040, text: "Again", alignmentStatus: "acoustic" },
    ];
    const config = await setup();
    const h = infra();
    const member = h.query.getMockImplementation()!;
    const settingsId = researchId(990004);
    const settingsJson = JSON.stringify({ schemaVersion: "authoring-project-settings/v2", id: settingsId,
      projectId: TIMELINE_PROJECT, version: 1, settingsHash: hash,
      videoFormat: { frameRate: "30", resolution: "3840x2160", audioSampleRateHz: 48000 },
    });
    let active = false;
    h.query.mockImplementation((sql: string) => sql.includes("SELECT m.role") ? Promise.resolve({
      rows: active ? [{ id: randomUUID(), role: "editor", active: true, version: 1, disabled_at: null }] : [],
    }) : sql.includes("FROM stt_projects WHERE id") ? Promise.resolve({ rows: [{ id: TIMELINE_PROJECT }] as never[]
    }) : sql.includes("FROM stt_project_settings") ? Promise.resolve({ rows: [{
      settings_id: settingsId, settings_revision: "1", settings_json: settingsJson,
      content_digest: "sha256:" + createHash("sha256").update(settingsJson).digest("hex"),
    }] as never[]
    }) : sql.includes("FROM stt_project_build_agents a LEFT JOIN stt_resolve_computers") ? Promise.resolve({ rows: []
    }) : sql.includes("FROM stt_document_heads") ? Promise.resolve({ rows: [{
      document_id: f.head.document.id, revision: String(f.head.revision),
      document_json: JSON.stringify(f.head.document), content_digest: f.head.digest,
    }] as never[] }) : member(sql));
    const server = await startQaServer({ ...config, authoringToken: privateToken }, {
      ...h, researchCatalog: fake.catalog, researchMedia: cut.config,
      ...(injected ? { youtubePresentationSelection: selectedPins, youtubePresentationCapture: readCapture } : {}),
    });
    running.push(server);
    const origin = `http://127.0.0.1:${config.port}`;
    const headers = { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin };
    const enrollment = await fetch(`${origin}/authoring/session`, { method: "POST",
      headers: { ...headers, "X-VERA-Launch": server.authoringLaunchCode! } });
    expect(enrollment.status).toBe(200);
    const { sessionProof } = await enrollment.json() as { sessionProof: string };
    const read = () => fetch(`${origin}/authoring/research-media`, { method: "POST",
      headers: { ...headers, "X-VERA-Session": sessionProof }, body: JSON.stringify({
        timelineProjectId: TIMELINE_PROJECT, expectedRevision: f.head.revision,
        expectedDigest: f.head.digest, expectedRowEditRevision: f.head.document.rowEditRevision ?? 0,
        rowId: row.id, payloadId: row.payload.payloadId, action: "presentation",
      }) });
    expect((await read()).status).toBe(403);
    expect(selectedPins).not.toHaveBeenCalled();
    expect(readCapture).not.toHaveBeenCalled();
    active = true;
    const before = await read();
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      identity: { rowId: row.id, payloadId: row.payload.payloadId, revision: f.head.revision, digest: f.head.digest },
      timing: { status: "word" }, saved: null, canEnable: injected, canDisable: false, capture: null,
      captureStatus: injected ? "unavailable" : "selection_unavailable",
      ...(injected ? { timeline: { words: [{ id: tokenId, text: "Again" }] } } : { timeline: null }),
    });
    if (injected) expect(selectedPins).toHaveBeenCalledExactlyOnceWith(f.head.document, row.id, row.payload.payloadId);
    else expect(selectedPins).not.toHaveBeenCalled();
    expect(readCapture).not.toHaveBeenCalled();
    // An already enabled occurrence in the synthetic database head; this is
    // read forwarding, not a simulated production save authority.
    const enabled = structuredClone(f.head.document);
    const savedRow = enabled.activeDraft.blocks[0]!;
    if (savedRow.type !== "visual_only") throw new Error("expected visual-only fixture");
    savedRow.payload.youtubePresentation = { ...pins, enabled: true, frames: [], groups: [] };
    const checked = checkedDocument(enabled, TIMELINE_PROJECT);
    f.head.document = checked.document;
    f.head.digest = checked.digest;
    f.head.revision++;
    const after = await read();
    expect(after.status).toBe(200);
    const projection = await after.json() as { outputRaster?: unknown };
    expect(projection).toMatchObject({ saved: { ...pins, enabled: true }, canEnable: false, canDisable: true,
      captureStatus: injected ? "ready" : "unavailable",
      capture: injected ? { pin: raster.pin, width: 1280, height: 2880, base64: raster.png.toString("base64") } : null,
    });
    expect(projection.outputRaster).toEqual(injected ? { width: 3840, height: 2160 } : undefined);
    if (injected) {
      expect(selectedPins).toHaveBeenCalledTimes(1);
      expect(readCapture).toHaveBeenCalledExactlyOnceWith(f.head.document, row.id, row.payload.payloadId, raster.pin, expect.any(AbortSignal));
    } else expect(readCapture).not.toHaveBeenCalled();
  }, 120_000);

  it("accepts a saved YouTube gesture only with the verified cut and trusted selected pins", async () => {
    const cut = await pinnedCut();
    const f = fixture({ trims: 1 }, cut.proof.binding);
    const row = f.trimmed[0]!;
    row.payload.audioPolicy = "full";
    const initial = checkedDocument(f.doc, TIMELINE_PROJECT);
    f.head.document = initial.document;
    f.head.digest = initial.digest;
    const hash = "sha256:" + "a".repeat(64);
    const pins = { capture: { captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash },
      template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
    const measured = { revisionId: pins.capture.revisionId, x: 0, y: 112, width: 1280, height: 960 };
    const measuredComment = { revisionId: pins.capture.revisionId, x: 32, y: 1750, width: 1200, height: 324, textRight: 968 };
    const save: YouTubePresentationHostPort["save"] = (_projectId, input) => {
      const result = applyRowEditV2(f.head.document, input.expectedRowEditRevision, input.command,
        undefined, undefined, [], undefined, undefined, undefined, input.evidence);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      const next = checkedDocument(result.document, TIMELINE_PROJECT);
      f.head.document = next.document;
      f.head.digest = next.digest;
      f.head.revision++;
      return Promise.resolve({ ...f.head, clientMutationId: input.clientMutationId, duplicateDelivery: false });
    };
    const readMeasurements = vi.fn<NonNullable<YouTubePresentationHostPort["readMeasurements"]>>()
      .mockResolvedValue({ measuredPlayer: measured, measuredComment });
    const h = await researchBrowserRequests(cut.config, undefined, false, false,
      { save, selectedPins: () => Promise.resolve(pins), readMeasurements });
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    h.fake.state.clipExtras = { version: OLD_VERSION };
    confirmTranscript(h);
    h.fake.state.selectionOverride = undefined;
    const workspace = h.fake.state.transcriptOverride as { english: { tokens: unknown[] } };
    const tokenId = researchId(919905);
    workspace.english.tokens = [{ id: tokenId, segmentId: researchCandidate().selection.lastSegmentId,
      startMs: 2010, endMs: 2040, text: "Again", alignmentStatus: "acoustic" }];
    const post = (edit: unknown) => {
      const savedRow = f.head.document.activeDraft.blocks[0]!;
      return h.read("youtube-presentation", { method: "POST", body: {
        timelineProjectId: TIMELINE_PROJECT, expectedRevision: f.head.revision,
        expectedDigest: f.head.digest, expectedRowEditRevision: f.head.document.rowEditRevision ?? 0,
        clientMutationId: randomUUID(), command: { kind: "edit_youtube_presentation", rowId: row.id,
          payloadId: row.payload.payloadId, expectedRowVersion: savedRow.version, expectedSequenceVersion: null,
          expectedSlotVersion: null, edit },
      } });
    };
    const readPresentation = () => h.read("research-media", { method: "POST", body: {
      timelineProjectId: TIMELINE_PROJECT, expectedRevision: f.head.revision,
      expectedDigest: f.head.digest, expectedRowEditRevision: f.head.document.rowEditRevision ?? 0,
      rowId: row.id, payloadId: row.payload.payloadId, action: "presentation",
    } });
    const bytes = await cut.snapshot();
    const before = await readPresentation();
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      identity: { rowId: row.id, payloadId: row.payload.payloadId, revision: f.head.revision, digest: f.head.digest },
      saved: null, canEnable: true, captureStatus: "unavailable", capture: null,
      timeline: { footage: { startSeconds: 1.5 }, words: [{ id: tokenId, text: "Again" }] },
      staticPreview: { crop: { x: 0, y: 0, width: 1280 } },
    });
    // Reading it is not an edit, so a lock (#2046) leaves it alone; turning it on is one.
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT, "work_beside_script");
    expect(h.authorizeTimelineProject).not.toHaveBeenCalledWith(TIMELINE_PROJECT, "edit_document");
    expect((await post({ kind: "set_enabled", enabled: true })).status).toBe(200);
    expect(readMeasurements).toHaveBeenCalledExactlyOnceWith(initial.document, row.payload.payloadId, pins.capture);
    expect(h.authorizeTimelineProject).toHaveBeenCalledWith(TIMELINE_PROJECT, "edit_document");
    const enabled = await readPresentation();
    expect(enabled.status).toBe(200);
    const projection = await enabled.json() as import("../src/youtube-presentation-projection.js").YouTubePresentationProjection;
    expect(projection).toMatchObject({
      saved: { enabled: true, ...pins, player: { measured }, topComment: measuredComment, frames: [], groups: [] }, canDisable: true, canEnable: false,
      captureStatus: "unavailable", resolution: { status: "ready" },
      framings: [
        { key: "whole_player" },
        { key: "video" },
        { key: "details", crop: { x: 0, y: 890, width: 1280 } },
        { key: "top_comment" },
      ],
      videoCenterY: 592,
    });
    const video = projection.framings[1]?.crop;
    expect(video?.x).toBeCloseTo(-213.333);
    expect(video?.y).toBeCloseTo(112);
    expect(video?.width).toBeCloseTo(1706.667);
    const comment = projection.framings[3]?.crop;
    expect(comment?.x).toBeCloseTo(-102.857);
    expect(comment?.y).toBeCloseTo(1654.857);
    expect(comment?.width).toBeCloseTo(1118.857);
    const word = { ref: { transcriptVersionId: clock.transcriptVersionId, trackId: clock.trackId,
      trackVersion: clock.trackVersion, tokenId }, text: "Again", ordinal: 0 };
    const frame = { id: researchId(990003), first: word, last: word, crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" };
    expect((await post({ kind: "set_authored", frames: [frame], groups: [] })).status).toBe(200);
    expect(f.head.document.activeDraft.blocks[0]).toMatchObject({
      payload: { youtubePresentation: { ...pins, enabled: true, frames: [frame], groups: [] } },
    });
    // An older save without measurements keeps the default until the exact capture supplies them.
    const older = (f.head.document.activeDraft.blocks[0] as typeof row).payload.youtubePresentation!;
    delete older.player;
    delete older.topComment;
    f.head.digest = checkedDocument(f.head.document, TIMELINE_PROJECT).digest;
    expect(await (await readPresentation()).json()).toMatchObject({ framings: [
      { key: "whole_player" }, { key: "video", crop: { x: 0, y: 112, width: 1280 } },
      { key: "details", crop: { x: 0, y: 650, width: 1280 } }, { key: "top_comment", crop: null },
    ] });
    expect((await post({ kind: "set_enabled", enabled: false })).status).toBe(200);
    expect(readMeasurements).toHaveBeenCalledTimes(1);
    expect(f.head.document.activeDraft.blocks[0]).not.toHaveProperty("payload.youtubePresentation.topComment");
    expect((await post({ kind: "set_enabled", enabled: true })).status).toBe(200);
    expect(f.head.document.activeDraft.blocks[0]).toMatchObject({ payload: { youtubePresentation: {
      enabled: true, player: { measured }, topComment: measuredComment, frames: [frame] } } });
    const rect = { x: 0, y: 130, width: 1280, height: 720 };
    expect((await post({ kind: "set_player", rect: { ...rect, revisionId: researchId(990009) } })).status).toBe(400);
    expect((await post({ kind: "set_player", rect })).status).toBe(200);
    expect(f.head.document.activeDraft.blocks[0]).toMatchObject({ payload: { youtubePresentation: {
      player: { measured, correction: { revisionId: pins.capture.revisionId, ...rect } }, frames: [frame] } } });
    expect(await cut.snapshot()).toEqual(bytes);
    expect(h.projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  }, 120_000); // Real pinned-cut generation and repeated media verification, as in the adjacent tests.

  it("turns on the default YouTube page for a real cut whose words are not timed", async () => {
    const cut = await pinnedCut(false, false);
    const f = fixture({ trims: 1 }, cut.proof.binding);
    const row = f.trimmed[0]!;
    row.payload.audioPolicy = "full";
    const adopt = (document: typeof f.doc) => {
      const checked = checkedDocument(document, TIMELINE_PROJECT);
      f.head.document = checked.document;
      f.head.digest = checked.digest;
    };
    adopt(f.doc);
    const hash = "sha256:" + "a".repeat(64);
    const raster = pageFixture(64, 144);
    const pins = { capture: raster.pin,
      template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
    const save: YouTubePresentationHostPort["save"] = (_projectId, input) => {
      const result = applyRowEditV2(f.head.document, input.expectedRowEditRevision, input.command,
        undefined, undefined, [], undefined, undefined, undefined, input.evidence);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      adopt(result.document);
      f.head.revision++;
      return Promise.resolve({ ...f.head, clientMutationId: input.clientMutationId, duplicateDelivery: false });
    };
    const h = await researchBrowserRequests(cut.config, undefined, false, false, { save, selectedPins: () => Promise.resolve(pins) });
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    h.fake.state.clipExtras = { version: OLD_VERSION };
    const basis = () => ({ timelineProjectId: TIMELINE_PROJECT, expectedRevision: f.head.revision,
      expectedDigest: f.head.digest, expectedRowEditRevision: f.head.document.rowEditRevision ?? 0 });
    const read = async (): Promise<unknown> => (await h.read("research-media", { method: "POST", body: {
      ...basis(), rowId: row.id, payloadId: row.payload.payloadId, action: "presentation" } })).json();
    const untimed = { timing: { status: "unavailable", reason: "missing_clock" }, timeline: null };
    expect(await read()).toMatchObject({ ...untimed, saved: null, canEnable: true });
    expect((await h.read("youtube-presentation", { method: "POST", body: { ...basis(), clientMutationId: randomUUID(),
      command: { kind: "edit_youtube_presentation", rowId: row.id, payloadId: row.payload.payloadId,
        expectedRowVersion: f.head.document.activeDraft.blocks[0]!.version, expectedSequenceVersion: null,
        expectedSlotVersion: null, edit: { kind: "set_enabled", enabled: true } } } })).status).toBe(200);
    expect(await read()).toMatchObject({ ...untimed, canDisable: true,
      saved: { enabled: true, ...pins, frames: [], groups: [] }, staticPreview: { crop: { x: 0, y: 0, width: 1280 } } });

    // Build reads that same saved script and cut, and gets the page to package, never a placeholder.
    const prepare = frozenWatchPagePreparer({ mediaFor: () => cut.config, readCapture: () => Promise.resolve(raster),
      researchFor: () => Promise.resolve({ catalog: h.fake.catalog, authorizeTimelineProject: () => Promise.resolve() }) });
    const built = await prepare({ ...f.head, projectId: TIMELINE_PROJECT, payloadId: row.payload.payloadId,
      principal: { principalKind: "user", principalId: researchId(990003) }, signal: new AbortController().signal,
      settings: { schemaVersion: "authoring-project-settings/v2", id: researchId(990004), projectId: TIMELINE_PROJECT, version: 1,
        settingsHash: hash, videoFormat: PROJECT_SETTINGS_DEFAULTS.videoFormat } }, () => Promise.resolve(cut.root));
    expect(built?.handoff).toMatchObject({ youtubePage: { payloadId: row.payload.payloadId, capture: raster.pin,
      framing: { x: 0, y: 0, width: 1280 } } });
    expect(built?.handoff).not.toHaveProperty("youtubeSlate");
    expect(await readFile((built!.handoff as { rasterPath: string }).rasterPath)).toEqual(raster.png);
  }, 120_000);

  it.each([false, true])("describes exact saved presentation timing with legacy offset=%s", async legacy => {
    const cut = await pinnedCut(legacy);
    const { h, f } = await overlapSetup({ trims: 1 }, cut.config, cut.proof.binding);
    const row = f.trimmed[0]!;
    const save = () => {
      const saved = checkedDocument(f.doc, TIMELINE_PROJECT);
      f.head.document = saved.document;
      f.head.digest = saved.digest;
      f.body.expectedDigest = saved.digest;
    };
    row.payload.audioPolicy = "full";
    save();
    h.fake.state.clipExtras = { version: OLD_VERSION };
    confirmTranscript(h);
    h.fake.state.selectionOverride = undefined;
    const workspace = h.fake.state.transcriptOverride as { english: { tokens: unknown[] }; original?: unknown; transcriptVersionId: string };
    const tokenId = researchId(919905);
    workspace.english.tokens = [
      { id: tokenId, segmentId: researchCandidate().selection.lastSegmentId,
        startMs: 2010, endMs: 2040, text: "Again", alignmentStatus: "acoustic" },
      { id: researchId(919906), segmentId: researchCandidate().selection.lastSegmentId,
        startMs: 2100, endMs: 2150, text: "Again", alignmentStatus: "acoustic" },
    ];
    const post = () => h.read("research-media", { method: "POST", body: {
      timelineProjectId: TIMELINE_PROJECT, expectedRevision: f.head.revision,
      expectedDigest: f.head.digest, expectedRowEditRevision: f.body.expectedRowEditRevision,
      clipRowId: row.id, action: "describe",
    } });
    const before = await cut.snapshot();
    const first = await post();
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const result = await first.json() as {
      transcriptTiming: { precision: unknown; entries: unknown };
      presentationTiming: unknown;
    };
    expect(result).toMatchObject({ bound: true, savedRange: { startFrame: 1, durationFrames: 2 },
      transcriptTiming: { precision: "word" } });
    expect(Object.keys(result.transcriptTiming).sort()).toEqual(["entries", "precision"]);
    expect(result.presentationTiming).toMatchObject(legacy
      ? { status: "unavailable", reason: "missing_offset" }
      : { status: "word", sourceTrackRole: "english_only", sourceBasis: {
        playerRange: { start: { numerator: 37001, denominator: 24000 }, end: { numerator: 13001, denominator: 8000 } },
        holds: [
          { ref: { tokenId, transcriptVersionId: clock.transcriptVersionId },
            acousticOnsetMs: 2010, visibleElapsed: { start: { numerator: 0, denominator: 1 }, end: { numerator: 1399, denominator: 24000 } } },
          { ref: { tokenId: researchId(919906) }, acousticOnsetMs: 2100 },
        ],
      } });
    expect(JSON.stringify(result)).not.toContain(cut.root);
    if (!legacy) {
      row.payload.audioPolicy = "mute";
      save();
      expect(await (await post()).json()).toMatchObject({ presentationTiming: {
        status: "needs_choice", reason: "source_audio_not_full" } });
      row.payload.audioPolicy = "full";
      save();
      workspace.original = { track: { id: researchId(919908) } };
      expect(await (await post()).json()).toMatchObject({ presentationTiming: {
        status: "needs_choice", reason: "distinct_original_track" } });
      delete workspace.original;
      const manifest = await readFile(cut.manifest);
      await writeFile(cut.manifest, JSON.stringify({ ...JSON.parse(manifest.toString()), audioStartOffset: { numerator: 1, denominator: 2 } }));
      expect(await (await post()).json()).toMatchObject({ transcriptTiming: { precision: "word" },
        presentationTiming: { status: "unavailable", reason: "missing_offset" } });
      await writeFile(cut.manifest, manifest);
    }
    const tokens = workspace.english.tokens;
    workspace.english.tokens = [];
    expect(await (await post()).json()).toMatchObject({ transcriptTiming: { precision: "cue" },
      presentationTiming: { status: "cue_only" } });
    workspace.english.tokens = tokens;
    workspace.transcriptVersionId = researchId(919909);
    expect(await (await post()).json()).toMatchObject({ transcriptTiming: null,
      presentationTiming: { status: "unavailable", reason: "unmatched_transcript" } });
    workspace.transcriptVersionId = clock.transcriptVersionId;
    h.fake.state.clipStatus = 403;
    expect((await post()).status).toBe(403);
    h.fake.state.clipStatus = 0;
    const confirm = h.fake.catalog.matchedCutTranscript.bind(h.fake.catalog);
    h.fake.catalog.matchedCutTranscript = async (...args) => {
      const verified = await confirm(...args);
      h.fake.state.clipStatus = 403;
      return verified;
    };
    expect((await post()).status).toBe(403);
    h.fake.state.clipStatus = 0;
    h.fake.catalog.matchedCutTranscript = confirm;
    h.projects.mockResolvedValueOnce(Response.json(f.head))
      .mockResolvedValueOnce(Response.json({ ...f.head, revision: 8 }));
    expect((await post()).status).toBe(409);
    row.frameBinding = { ...row.frameBinding!, mediaReferenceId: MEDIA };
    row.payload.source = { kind: "media_reference", mediaReferenceId: MEDIA };
    save();
    expect((await post()).status).toBe(409);
    expect(await cut.snapshot()).toEqual(before);
    expect(h.projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  }, 120_000);

  it("counts two trims of a real older fractional-rate pinned cut, refuses tampered offset and preserves saved bytes and gates", async () => {
    const cut = await pinnedCut();
    const { h, f, candidateOf, read } = await overlapSetup({ trims: 2 }, cut.config, cut.proof.binding);
    confirmTranscript(h);
    const before = await cut.snapshot();
    const saved = structuredClone(f.head);
    const { entry, result } = await candidateOf();
    expect(entry.clipVersion).toBeGreaterThan(OLD_VERSION);
    expect(entry.script).toMatchObject({ count: 1, confirmedUses: [{ rowId: f.trimmed[0]!.id }] });
    expect(entry.stash.count).toBe(1);
    expect(h.fake.calls.filter(call => call.pathname.endsWith("/transcript"))).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(cut.root);
    expect(JSON.stringify(result)).not.toContain("transcriptClock");
    h.fake.state.selectionOverride = range(1650, 1700);
    expect((await candidateOf()).entry.script).toEqual({ count: 0, confirmedUses: [] });
    h.fake.state.selectionOverride = range(1710, 1750);
    expect((await candidateOf()).entry.script).toMatchObject({ count: 1, confirmedUses: [{ rowId: f.trimmed[1]!.id }] });
    // Refuse results even after the real worker and transcript decoder have supplied evidence.
    const confirm = h.fake.catalog.matchedCutTranscript.bind(h.fake.catalog);
    h.fake.catalog.matchedCutTranscript = async (...args) => {
      const verified = await confirm(...args);
      expect(verified).not.toBeNull();
      h.fake.state.visible = false;
      return verified;
    };
    const denied = await read();
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "research_project_forbidden" });
    h.fake.state.visible = true;
    h.fake.catalog.matchedCutTranscript = async (...args) => {
      const verified = await confirm(...args);
      expect(verified).not.toBeNull();
      h.projects.mockImplementation(() => Promise.resolve(Response.json({ ...f.head, revision: 8 })));
      return verified;
    };
    const stale = await read();
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "research_overlap_stale" });
    h.projects.mockImplementation(() => Promise.resolve(Response.json(f.head)));
    h.fake.catalog.matchedCutTranscript = async (...args) => {
      h.fake.state.failStatus = 403;
      try { return await confirm(...args); } finally { h.fake.state.failStatus = 0; }
    };
    const transcriptDenied = await read();
    expect(transcriptDenied.status).toBe(403);
    expect(await transcriptDenied.json()).toEqual({ error: "research_project_forbidden" });
    h.fake.catalog.matchedCutTranscript = confirm;
    expect(await cut.snapshot()).toEqual(before);
    const manifest = await readFile(cut.manifest);
    const parsedManifest = JSON.parse(manifest.toString()) as Record<string, unknown>;
    const tampered = { ...parsedManifest, audioStartOffset: { numerator: 1, denominator: 2 } };
    await writeFile(cut.manifest, JSON.stringify(tampered));
    const tamperedBefore = await cut.snapshot();
    expect((await candidateOf()).entry.script).toEqual({ count: null, confirmedUses: [] });
    expect(await cut.snapshot()).toEqual(tamperedBefore);
    await writeFile(cut.manifest, manifest);
    expect(await cut.snapshot()).toEqual(before);
    expect(f.head).toEqual(saved);
    expect(h.projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
    expect(h.fake.calls.every(call => (call.method ?? "GET") === "GET")).toBe(true);
    expect(await readdir(cut.root)).not.toContain("unused-export");
  }, 120_000);

  it("keeps an independently generated legacy clock-only cut unknown even for a disjoint candidate", async () => {
    const cut = await pinnedCut(true);
    const { h, candidateOf } = await overlapSetup({ trims: 2 }, cut.config, cut.proof.binding);
    confirmTranscript(h);
    const before = await cut.snapshot();
    expect((await candidateOf()).entry.script).toEqual({ count: null, confirmedUses: [] });
    h.fake.state.selectionOverride = range(1650, 1700);
    expect((await candidateOf()).entry.script).toEqual({ count: null, confirmedUses: [] });
    expect(await cut.snapshot()).toEqual(before);
  }, 120_000);

  it("reaps the real pinned-cut worker and active probe on TCP disconnect, then retries exactly", async () => {
    const cut = await pinnedCut();
    const bin = join(cut.root, "bin");
    await mkdir(bin);
    const marker = join(cut.root, "probe-started");
    const probe = join(bin, "ffprobe");
    await writeFile(probe, `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(marker + ".tmp")}, JSON.stringify({ worker: process.ppid, probe: process.pid }));
fs.renameSync(${JSON.stringify(marker + ".tmp")}, ${JSON.stringify(marker)});
setTimeout(() => process.exit(1), 15000);
`, { mode: 0o700 });
    // exec retains the actual Python PID; only this request gets a deliberately slow ffprobe.
    const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
    const wrapper = join(cut.root, "python");
    await writeFile(wrapper, `#!/bin/sh
if [ -x ${quote(probe)} ]; then export PATH=${quote(bin)}:"$PATH"; fi
exec ${quote(cut.config.python)} "$@"
`, { mode: 0o700 });
    const port = await unusedLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const { h, f, candidateOf } = await overlapSetup({ trims: 2 }, { ...cut.config, python: wrapper }, cut.proof.binding, origin);
    confirmTranscript(h);
    const before = await cut.snapshot();
    let handled: Promise<Response | undefined> | undefined;
    const server = await listenQaHttp("127.0.0.1", port, async request => {
      handled = h.host.handle(request);
      return (await handled) ?? new Response(null, { status: 404 });
    });
    const client = nodeRequest({ hostname: "127.0.0.1", port, path: "/authoring/research-footage-overlap",
      method: "POST", headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1",
        "X-VERA-Session": h.sessionProof } });
    client.on("error", () => undefined);
    let owned: { worker: number; probe: number } | undefined;
    try {
      client.end(JSON.stringify(f.body));
      await vi.waitFor(async () => {
        const pids = JSON.parse(await readFile(marker, "utf8")) as NonNullable<typeof owned>;
        expect(Number.isSafeInteger(pids.worker) && pids.worker > 1).toBe(true);
        expect(Number.isSafeInteger(pids.probe) && pids.probe > 1).toBe(true);
        owned = pids;
      }, { timeout: 5000 });
      const aborted = expect(handled).rejects.toMatchObject({ name: "AbortError" });
      client.destroy();
      await aborted;
      await vi.waitFor(() => {
        expect(() => process.kill(owned!.worker, 0)).toThrow(/ESRCH/);
        expect(() => process.kill(owned!.probe, 0)).toThrow(/ESRCH/);
      }, { timeout: 5000 });
      owned = undefined;
      expect(h.projects.mock.calls.map(([request]) => request.method)).toEqual(["GET"]);
      expect(h.fake.calls.some(call => call.pathname.endsWith("/transcript"))).toBe(false);
      expect(await cut.snapshot()).toEqual(before);
      await chmod(probe, 0o600);
      expect((await candidateOf()).entry.script).toMatchObject({ count: 1, confirmedUses: [{ rowId: f.trimmed[0]!.id }] });
      expect(await cut.snapshot()).toEqual(before);
    } finally {
      client.destroy();
      if (owned) {
        // Only the PIDs emitted by this disposable probe are eligible for cleanup.
        for (const pid of [owned.worker, owned.probe]) {
          try { process.kill(pid, "SIGTERM"); } catch { /* already exited */ }
        }
      }
      await handled?.catch(() => undefined);
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 120_000);

  it("counts full-range occurrences exactly, including an exact zero for a disjoint candidate", async () => {
    const { h, f, candidateOf } = await overlapSetup({ full: 1 });
    const before = structuredClone(f.head.document);
    h.fake.state.selectionOverride = range(600, 700);
    const { result, entry } = await candidateOf();
    expect(result.basis).toEqual({ revision: 7, digest: f.head.digest, rowEditRevision: f.doc.rowEditRevision ?? 0 });
    expect(entry).toMatchObject({ clipId: RESEARCH_CLIP, clipVersion: researchCandidate().version });
    expect(entry.script).toMatchObject({ count: 1, confirmedUses: [{ rowId: f.untrimmed[0]!.id }] });
    expect(entry.stash.count).toBe(1);
    h.fake.state.selectionOverride = range(5000, 6000);
    expect((await candidateOf()).entry.script).toEqual({ count: 0, confirmedUses: [] });
    expect((await candidateOf()).entry.stash.count).toBe(0);
    // The exact frozen edges: [500, 4500) touches nothing at 4500 and nothing ending at 500.
    h.fake.state.selectionOverride = range(4500, 4600);
    expect((await candidateOf()).entry.script.count).toBe(0);
    h.fake.state.selectionOverride = range(4499, 4600);
    expect((await candidateOf()).entry.script.count).toBe(1);
    expect(f.head.document).toEqual(before);
  }, 120_000);

  it("reports trims without verified cut evidence as unknown, never a guessed overlap or zero, and leaves the Stash exact", async () => {
    const { h, candidateOf } = await overlapSetup({ trims: 2 });
    for (const selection of [range(600, 700), range(900, 1000), range(5000, 6000)]) {
      h.fake.state.selectionOverride = selection;
      const { entry } = await candidateOf();
      expect(entry.script).toEqual({ count: null, confirmedUses: [] });
    }
    h.fake.state.selectionOverride = range(600, 700);
    expect((await candidateOf()).entry.stash.count).toBe(1);
  }, 120_000);

  it("keeps an unknown trim from hiding an untrimmed use: the count is unknown but the confirmed use is listed", async () => {
    const { h, f, candidateOf } = await overlapSetup({ trims: 1, full: 1 });
    h.fake.state.selectionOverride = range(600, 700);
    const { entry } = await candidateOf();
    expect(entry.script.count).toBeNull();
    expect(entry.script.confirmedUses.map(use => use.rowId)).toEqual([f.untrimmed[0]!.id]);
  }, 120_000);

  it("keeps a player-marked catalog clip from suppressing the supported counts and gives it an unknown result alone", async () => {
    const { h, f, candidateOf } = await overlapSetup({ full: 1 });
    h.fake.state.selectionOverride = range(600, 700);
    const playerClip = { ...noSpeechResearchCandidate(), id: researchId(919500), version: 2 };
    h.fake.state.extraClips = [playerClip];
    const { result } = await candidateOf();
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]!.script.count).toBe(1);
    expect(result.candidates[1]).toEqual({ clipId: researchId(919500), clipVersion: 2,
      script: { count: null, confirmedUses: [] }, stash: { count: null, confirmedUses: [] } });
    // The ordinary clip detail route still refuses what it cannot read, and garbage is still an error.
    h.fake.state.extraClips = [{ ...playerClip, selection: { selectionType: "nonsense" } }];
    expect((await h.read("research-footage-overlap", { method: "POST", body: f.body })).status).toBe(503);
  }, 120_000);

  it("stays bound to the authorized project and exact saved head and returns no usage when a gate refuses", async () => {
    const { h, f, read } = await overlapSetup({ full: 1 });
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

    // A stale basis is refused before Research is touched.
    await refused(await read({ ...f.body, expectedRevision: 6 }), 409);
    await refused(await read({ ...f.body, expectedDigest: `sha256:${"b".repeat(64)}` }), 409);
    await refused(await read({ ...f.body, expectedRowEditRevision: 11 }), 409);
    expect(h.fake.calls).toEqual([]);

    // An unreadable Research project is refused before the catalog candidates are read.
    h.fake.state.visible = false;
    await refused(await read(), 403);
    expect(h.fake.calls.map(call => call.pathname)).toEqual(["/api/projects"]);
    h.fake.state.visible = true;

    // The head can change while the candidates are read; the old result is never published.
    h.projects.mockImplementation(vi.fn()
      .mockResolvedValueOnce(Response.json(f.head))
      .mockResolvedValueOnce(Response.json({ ...f.head, revision: 8 })));
    await refused(await read(), 409);
    // Permission can be revoked while the candidates are read.
    h.projects.mockImplementation(vi.fn()
      .mockResolvedValueOnce(Response.json(f.head))
      .mockResolvedValueOnce(Response.json({ error: "action_not_allowed" }, { status: 403 })));
    await refused(await read(), 403);
  }, 120_000);

  it("makes the authorized saved-head check the last awaited step, after the final Research request", async () => {
    const { h, f, read } = await overlapSetup({ full: 1 });
    const refused = async (response: Response, status: number) => {
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain("confirmedUses");
    };
    const projects = h.fake.catalog.projects.bind(h.fake.catalog);
    let calls = 0;
    let whenPending: () => void = () => undefined;
    h.fake.catalog.projects = async () => {
      // The second call is the final Research visibility request.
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
    // Research access is revoked while it is pending: an error-only 403 and no usage.
    calls = 0;
    whenPending = () => { h.fake.state.visible = false; };
    const revoked = await read();
    expect(revoked.status).toBe(403);
    expect(await revoked.json()).toEqual({ error: "research_project_forbidden" });
    h.fake.state.visible = true;
    // Neither change: the same request still succeeds.
    calls = 0;
    whenPending = () => undefined;
    expect((await read()).status).toBe(200);
  }, 120_000);

  it("counts a recoverable saved document and matches Research UUIDs in any case, never a false exact zero", async () => {
    const { h, f, read, candidateOf } = await overlapSetup({ full: 1 });
    h.fake.state.selectionOverride = range(600, 700);
    const row = f.head.document.activeDraft.blocks[0] as (typeof f.untrimmed)[0];
    // A removed matched music cue (MUSIC_MATCH_INVALID) is recoverable authoring state, not an outage.
    row.visualOnlyTiming.matchAudioDuration = { cueId: researchId(919901) };
    expect(validateScriptDocumentV2(f.head.document).diagnostics.map(item => item.code)).toContain("MUSIC_MATCH_INVALID");
    expect((await candidateOf()).entry.script.count).toBe(1);
    const pin = row.researchClip!;
    Object.assign(pin, { researchProjectId: pin.researchProjectId.toUpperCase(), clipId: pin.clipId.toUpperCase(),
      catalogVideoId: pin.catalogVideoId.toUpperCase() });
    expect((await candidateOf()).entry.script).toMatchObject({ count: 1, confirmedUses: [{ rowId: row.id }] });
    // A YouTube ID stays case-sensitive.
    pin.video.youtubeVideoId = pin.video.youtubeVideoId.replace(/[a-z]/u, letter => letter.toUpperCase());
    expect((await candidateOf()).entry.script.count).toBe(0);
    // Mixed project-ID casing is the same project; a genuinely different saved project is refused.
    f.head.projectId = f.head.document.projectId = TIMELINE_PROJECT.toUpperCase();
    const mixed = await candidateOf({ ...f.body, timelineProjectId: TIMELINE_PROJECT.toUpperCase(),
      researchProjectId: RESEARCH_PROJECT.toUpperCase() });
    expect(mixed.result).toMatchObject({ timelineProjectId: TIMELINE_PROJECT, researchProjectId: RESEARCH_PROJECT });
    f.head.projectId = f.head.document.projectId = researchId(919902);
    expect((await read()).status).toBe(503);
  }, 120_000);

  it("never flushes a pending live edit: startQaServer reads the plain saved head for the count", async () => {
    const config = await setup();
    const h = infra();
    const fake = fakeResearchCatalog();
    const f = fixture();
    const row = { document_id: f.head.document.id, revision: String(f.head.revision),
      document_json: JSON.stringify(f.head.document), content_digest: f.head.digest };
    const member = h.query.getMockImplementation()!;
    h.query.mockImplementation((sql: string) => sql.includes("SELECT m.role") ? Promise.resolve({
      rows: [{ id: randomUUID(), role: "viewer", active: true, version: 1, disabled_at: null }] })
      : sql.includes("FROM stt_document_heads") ? Promise.resolve({ rows: [row] as never[] }) : member(sql));
    const pending = vi.spyOn(ProjectCollaborationService.prototype, "hasPending").mockReturnValue(true);
    const flush = vi.spyOn(ProjectCollaborationService.prototype, "flush").mockResolvedValue(null);
    try {
      const server = await startQaServer({ ...config, authoringToken: privateToken }, { ...h, researchCatalog: fake.catalog });
      running.push(server);
      const origin = `http://127.0.0.1:${config.port}`;
      const headers = { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", Origin: origin };
      const { sessionProof } = await (await fetch(`${origin}/authoring/session`, { method: "POST",
        headers: { ...headers, "X-VERA-Launch": server.authoringLaunchCode! } })).json() as { sessionProof: string };
      const session = { ...headers, "X-VERA-Session": sessionProof };
      const counted = await fetch(`${origin}/authoring/research-footage-overlap`, { method: "POST", headers: session,
        body: JSON.stringify(f.body) });
      expect(counted.status).toBe(200);
      expect(await counted.json()).toMatchObject({ basis: { revision: f.head.revision, digest: f.head.digest } });
      expect(h.query.mock.calls.some(([sql]) => /stt_documents|document_json/u.test(sql))).toBe(true);
      expect(flush).not.toHaveBeenCalled();
      const badge = await fetch(`${origin}/authoring/research/${TIMELINE_PROJECT}/library-counts`, { headers: session });
      expect(badge.status).toBe(200);
      expect(await badge.json()).toEqual({ quotes: 1, clips: 1 });
      expect(flush).not.toHaveBeenCalled();
      // Control: an ordinary document read through the same server flushes the pending edit.
      await fetch(`${origin}/authoring/projects/${TIMELINE_PROJECT}/document`, { headers: session });
      expect(flush).toHaveBeenCalled();
    } finally {
      pending.mockRestore();
      flush.mockRestore();
    }
  });

  it("validates the request shape and never accepts documents, pins, clocks or paths from the browser", async () => {
    const { h, f, read } = await overlapSetup({ full: 1 });
    for (const extra of [{ document: f.head.document }, { pin: {} }, { transcriptClock: {} }, { path: "/etc" }, { clipId: RESEARCH_CLIP }]) {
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
    const { h, f, candidateOf } = await overlapSetup({ trims: 1, full: 1 });
    const saved = structuredClone(f.head);
    h.fake.state.selectionOverride = range(600, 700);
    await candidateOf();
    await candidateOf();
    expect(h.projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
    expect(h.fake.calls.every(call => (call.method ?? "GET") === "GET")).toBe(true);
    expect(f.head).toEqual(saved);
  }, 120_000);
});

it("forwards only exact revisioned settings PATCH after local browser proof", async () => {
  const projectId = randomUUID();
  const origin = "http://127.0.0.1:38429";
  const path = "/projects/" + projectId + "/settings";
  const projects = vi.fn<(request: Request) => Promise<Response>>();
  const { host, sessionProof } = await authoringRequests(projects);
  const body = { baseSettingsRevision: 0, setting: "highlightAppearance", value: { dimPercent: 0, featherPageUnits: 0 }, clientMutationId: randomUUID() };
  const request = (target = path, headers = {}, method = "PATCH") => host.handle(new Request(origin + "/authoring" + target, {
    method, headers: { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin", "X-VERA-Session": sessionProof,
      Origin: origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }));
  expect((await request(path, { "X-VERA-Session": "bad" }))?.status).toBe(401);
  expect((await request(path, { Origin: "https://wrong.test" }))?.status).toBe(403);
  for (const target of [path + "?x=1", path + "/extra", path.replace("/settings", "/document"), path.replace("/settings", "/quote-template-options")]) {
    expect((await request(target))?.status).toBe(404);
  }
  expect((await request(path, {}, "POST"))?.status).toBe(404);
  expect(projects).not.toHaveBeenCalled();
  projects.mockResolvedValueOnce(Response.json({ error: "conflict" }, { status: 409 }));
  expect((await request())?.status).toBe(409);
  const forwarded = projects.mock.calls[0]![0];
  expect(forwarded.url).toBe(origin + "/v1" + path);
  expect(forwarded.method).toBe("PATCH");
  expect(forwarded.headers.get("authorization")).toBe("Bearer " + privateToken);
  expect(await forwarded.json()).toEqual(body);
});

it("fences saved YouTube gestures by role, exact request and current saved head", async () => {
  const origin = "http://127.0.0.1:38429";
  const { doc } = researchStashFixture();
  const row = researchOccurrence(990100);
  doc.activeDraft.blocks = [row];
  const hash = "sha256:" + "a".repeat(64);
  row.payload.youtubePresentation = { enabled: true,
    capture: { captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash },
    template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash }, frames: [], groups: [] };
  const head = { projectId: doc.projectId, document: doc, revision: 3, digest: checkedDocument(doc, doc.projectId).digest };
  const projects = vi.fn(() => Promise.resolve(Response.json(head)));
  let denied = false;
  const authorize = vi.fn(() => denied ? Promise.reject(new ProjectAuthError("action_not_allowed", 403)) : Promise.resolve());
  const save = vi.fn((_projectId: string, input: import("@vera/project-documents").YouTubePresentationSave) => {
    const result = applyRowEditV2(doc, input.expectedRowEditRevision, input.command);
    expect(result.ok).toBe(true);
    return Promise.resolve({ projectId: doc.projectId, revision: 4, clientMutationId: input.clientMutationId,
      digest: checkedDocument(result.document, doc.projectId).digest, document: result.document, duplicateDelivery: false });
  });
  const host = createAuthoringHandler(origin, "Bearer synthetic", projects, undefined, false, authorize,
    undefined, undefined, undefined, projects, { save });
  const post = (path: string, body: unknown, proof?: string) => host.handle(new Request(origin + "/authoring/" + path, {
    method: "POST", headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1",
      "Sec-Fetch-Site": "same-origin", ...(proof ? { "X-VERA-Session": proof } : { "X-VERA-Launch": host.launchCode }) },
    body: JSON.stringify(body),
  }));
  const enrolled = await post("session", {});
  const { sessionProof } = await enrolled!.json() as { sessionProof: string };
  const input = { timelineProjectId: doc.projectId, expectedRevision: head.revision, expectedDigest: head.digest,
    expectedRowEditRevision: 0, clientMutationId: randomUUID(), command: { kind: "edit_youtube_presentation",
      rowId: row.id, payloadId: row.payload.payloadId, expectedRowVersion: row.version, expectedSequenceVersion: null,
      expectedSlotVersion: null, edit: { kind: "set_enabled", enabled: false } } };
  const request = (body: unknown) => post("youtube-presentation", body, sessionProof);
  denied = true;
  const readsBeforeDenial = projects.mock.calls.length;
  expect((await request(input))?.status).toBe(403);
  expect(projects.mock.calls.length).toBe(readsBeforeDenial);
  denied = false;
  authorize.mockImplementationOnce(() => Promise.resolve());
  authorize.mockImplementationOnce(() => Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
  expect((await request(input))?.status).toBe(403);
  projects.mockImplementationOnce(() => Promise.resolve(Response.json(head)));
  projects.mockImplementationOnce(() => Promise.resolve(Response.json({ ...head, revision: head.revision + 1 })));
  expect((await request(input))?.status).toBe(409);
  expect((await request({ ...input, expectedDigest: hash }))?.status).toBe(409);
  expect((await request({ ...input, evidence: {} }))?.status).toBe(400);
  expect((await request({ ...input, command: { ...input.command, capture: {} } }))?.status).toBe(400);
  expect(save).not.toHaveBeenCalled();
  const reply = await request(input);
  expect(reply?.status).toBe(200);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]?.[1]).not.toHaveProperty("evidence");
  const saved = await reply!.json() as { document: ScriptDocumentV2 };
  expect(saved.document.activeDraft.blocks[0]).toMatchObject({ payload: { youtubePresentation: {
    ...row.payload.youtubePresentation, enabled: false } } });
});

describe("versioned Library Research label edits (#2227)", () => {
  it("requires exact input, Timeline edit permission and current Research scope; preserves canonical metadata and reverses only its label", async () => {
    const h = await researchBrowserRequests();
    const body = { timelineProjectId: TIMELINE_PROJECT, researchProjectId: RESEARCH_PROJECT, clipId: RESEARCH_CLIP,
      expectedVersion: researchCandidate().version, action: "add", label: "Harbor" };
    const post = (edit: unknown) => h.read("research-clip-label", { method: "POST", body: edit });
    const notes = "Full canonical note ".repeat(100).trim();
    const tags = Array.from({ length: 45 }, (_, i) => "Tag " + i);
    h.fake.state.clipExtras = { notes, tags };
    for (const bad of [{ ...body, notes: "forged" }, { ...body, tags: [] }, { ...body, label: " " },
      { ...body, expectedVersion: 0 }, { ...body, action: "replace" }, { ...body, clipId: "bad" }]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect(h.fake.calls).toHaveLength(0);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await post(body)).status).toBe(403);
    expect(h.fake.calls).toHaveLength(0);
    h.fake.state.visible = false;
    expect((await post(body)).status).toBe(403);
    expect(h.fake.calls.filter(call => call.method === "PATCH")).toHaveLength(0);
    h.fake.state.visible = true;
    h.authorizeTimelineProject.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await post(body)).status).toBe(403);
    expect(h.fake.calls.filter(call => call.method === "PATCH")).toHaveLength(0);
    h.fake.state.labelStatus = 403;
    expect((await post(body)).status).toBe(403);
    h.fake.state.labelStatus = 0;
    const accepted = await post(body);
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    expect(await accepted.json()).toEqual({ researchProjectId: RESEARCH_PROJECT, clipId: RESEARCH_CLIP,
      version: body.expectedVersion + 1, label: "Harbor" });
    expect(h.fake.state.clipExtras).toMatchObject({ notes, tags: [...tags, "Harbor"] });
    const writes = h.fake.calls.filter(call => call.method === "PATCH").length;
    expect((await post(body)).status).toBe(409);
    expect(h.fake.calls.filter(call => call.method === "PATCH")).toHaveLength(writes);
    expect((await post({ ...body, expectedVersion: body.expectedVersion + 1, action: "remove" })).status).toBe(200);
    expect(h.fake.state.clipExtras).toMatchObject({ notes, tags, version: body.expectedVersion + 2 });
    expect(h.fake.calls.filter(call => call.method === "PATCH").every(call => call.bearer === "Bearer " + RESEARCH_SECRET)).toBe(true);
  });
});
