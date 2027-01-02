import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createResearchClient } from "@vera/contracts/research-clip-client";
import type { PlaceRowAudioV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";
import { createProjectApiHandler } from "@vera/project-documents";
import { harness } from "../../project-documents/test/helpers.js";
import { createAuthoringHandler, placePreparedRowAudioV2 } from "../src/authoring.js";
import { resolveResearchAudioSource, resolveResearchMusicSource } from "../src/research-music-authoring.js";

const timelineId = "10000000-0000-4000-8000-000000000001";
const researchId = "20000000-0000-4000-8000-000000000001";
const sourceId = "20000000-0000-4000-8000-000000000002";
const itemId = "20000000-0000-4000-8000-000000000003";
const clipId = "20000000-0000-4000-8000-000000000004";
const origin = "http://127.0.0.1:42117";
const editorBearer = "Bearer editor-fixture";
const project = "/api/projects/" + researchId;
const list = origin + "/authoring/research/" + timelineId + "/projects/" + researchId + "/music";
const browserHeaders = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin };
const cwd = fileURLToPath(new URL("../../../", import.meta.url));
const requestUrl = (input: Parameters<typeof fetch>[0]) => new URL(input instanceof Request ? input.url : input);

function generatedWav(samples = 5 * 48_000) {
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

function setup(projects: (request: Request) => Promise<Response> = () => Promise.resolve(new Response(null, { status: 500 })), samples?: number) {
  const wav = generatedWav(samples);
  const playbackHash = "sha256:" + createHash("sha256").update(wav).digest("hex");
  const item = {
    id: itemId, projectId: researchId, sourceId, version: 3, kind: "audio",
    content: { title: "Harbor score", role: "music" as string | undefined, startMs: 1000, endMs: 4000 },
  };
  const source = { id: sourceId, projectId: researchId, kind: "audio", version: 2, bibliography: {}, details: {} };
  const manifest = { durationMs: 5000, playbackDurationMs: 5000,
    mimeType: "audio/wav", peaks: Array<number>(256).fill(0), playbackSha256: playbackHash.slice(7), origin: { kind: "url" } };
  const state = { visible: true, corrupt: false, denyEdit: false, denyView: false,
    changeDuringPlayback: false, absent: false, manifestDown: false };
  function respond(url: URL): Response {
    if (url.pathname === "/api/projects") return Response.json(state.visible ? [{ id: researchId, name: "Research fixture" }] : []);
    if (url.pathname === project + "/items") {
      expect(url.search).toBe("?kind=audio&limit=13&offset=0");
      return Response.json([item, { ...item, id: clipId, content: { ...item.content, role: "speech" } },
        { ...item, id: "20000000-0000-4000-8000-000000000005", content: null }]);
    }
    if (url.pathname === project + "/items/" + itemId) {
      return state.absent ? new Response(null, { status: 404 }) : Response.json(item);
    }
    if (url.pathname === project + "/sources/" + sourceId) return Response.json(source);
    if (url.pathname === project + "/audio/" + sourceId) {
      return state.manifestDown ? new Response(null, { status: 503 }) : Response.json(manifest);
    }
    if (url.pathname === project + "/audio/" + sourceId + "/playback") {
      if (state.changeDuringPlayback) item.version++;
      return new Response(state.corrupt ? new Uint8Array([0]) : new Uint8Array(wav), {
        headers: { "Content-Type": "audio/wav" },
      });
    }
    return new Response(null, { status: 404 });
  }
  const request = vi.fn<typeof fetch>((input, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer research-fixture");
    return Promise.resolve(respond(requestUrl(input)));
  });
  const catalog = createResearchClient({ bearer: "research-fixture", request });
  const authorizeTimelineProject = vi.fn((_id: string, action = "view_document") =>
    state.denyView || state.denyEdit && action === "edit_document"
      ? Promise.reject(new ProjectAuthError("action_not_allowed", 403))
      : Promise.resolve());
  const research = { catalog, authorizeTimelineProject };
  const config = { projectId: timelineId, mediaRoot: "/unused", cwd, python: join(cwd, ".venv/bin/python") };
  const host = createAuthoringHandler(origin, editorBearer, projects,
    research, false, authorizeTimelineProject, config);
  const listChoices = async () => {
    const enrolled = await host.handle(new Request(origin + "/authoring/session", {
      method: "POST", headers: { ...browserHeaders, "x-vera-launch": host.launchCode },
    }));
    const { sessionProof } = await enrolled!.json() as { sessionProof: string };
    return host.handle(new Request(list, { headers: { ...browserHeaders, "x-vera-session": sessionProof } }));
  };
  const selection = { researchProjectId: researchId, sourceId, itemId, itemVersion: 3, sourceVersion: 2,
    title: "Harbor score", startMs: 1000, endMs: 4000, playbackHash };
  return { config, host, item, listChoices, manifest, request, research, selection, source, state };
}

describe("project Research Music", () => {
  it("lists only named Music and checks the editor and both project permissions", async () => {
    const { host, listChoices, manifest, request, selection, state } = setup();
    expect((await host.handle(new Request(list, { headers: browserHeaders })))?.status).toBe(401);
    state.denyView = true;
    expect((await listChoices())?.status).toBe(403);
    expect(request).not.toHaveBeenCalled();
    state.denyView = false;
    expect(await (await listChoices())?.json()).toEqual({
      music: [{ status: "candidate", selection }], nextOffset: null,
    });
    expect(request.mock.calls.some(([input]) => requestUrl(input).pathname.endsWith("/playback"))).toBe(false);
    state.manifestDown = true;
    expect(await (await listChoices())?.json()).toMatchObject({
      music: [{ status: "unavailable", selection: { itemId } }],
    });
    state.manifestDown = false;
    manifest.origin.kind = "file";
    expect(await (await listChoices())?.json()).toMatchObject({
      music: [{ status: "relink_required", selection: { itemId, title: "Harbor score" } }],
    });
    state.visible = false;
    expect((await listChoices())?.status).toBe(403);
  });

  it("#617 saves the command-created Music pin through authenticated document revisions", async () => {
    const h = await harness();
    const scratch = await realpath(await mkdtemp(join(tmpdir(), "vera-music-save-")));
    try {
      const projects = createProjectApiHandler({
        identity: { authenticate: (request) => {
          expect(request.headers.get("authorization")).toBe(editorBearer);
          return Promise.resolve({ issuer: "https://trusted.suite.test", subject: "owner" });
        } },
        authorization: h.auth, documents: h.service,
      });
      const { host, config, selection, state, item } = setup(projects);
      config.mediaRoot = scratch;
      const fixture = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
      const document = fixture.document;
      document.projectId = timelineId;
      delete document.rowAudioSpans;
      const row = document.activeDraft.blocks.find(block => block.type === "narration");
      if (!row) throw new Error("Expected a timed narration row");
      const session = await host.handle(new Request(origin + "/authoring/session", {
        method: "POST", headers: { ...browserHeaders, "x-vera-launch": host.launchCode },
      }));
      const { sessionProof } = await session!.json() as { sessionProof: string };
      const send = async (path: string, method: string, body?: unknown) => {
        const response = await host.handle(new Request(origin + "/authoring" + path, {
          method, headers: { ...browserHeaders, "x-vera-session": sessionProof, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }));
        if (!response) throw new Error("Expected an authoring response");
        return response;
      };
      const route = "/projects/" + timelineId + "/document";
      const created = await send("/projects", "POST", {
        projectId: timelineId, title: document.title, document, clientRequestId: randomUUID(),
      });
      expect(created.status, await created.clone().text()).toBe(201);
      const read = async () => {
        const response = await send(route, "GET");
        expect(response.status).toBe(200);
        return await response.json() as { document: ScriptDocumentV2; revision: number; digest: string };
      };
      const original = await read();
      const command = { kind: "create_row_audio_span", cueId: randomUUID(), rowId: row.id,
        expectedRowVersion: row.version, selection };
      const submit = (candidate: unknown, doc = original.document, expectedRowEditRevision = doc.rowEditRevision ?? 0) =>
        send("/command", "POST", { document: doc, command: candidate, expectedRowEditRevision });
      const save = (candidate: ScriptDocumentV2, expectedRevision: number) =>
        send(route, "PUT", { document: candidate, expectedRevision, clientMutationId: randomUUID() });
      const unchanged = async () => { expect(await read()).toEqual(original); };
      expect((await submit(command, original.document, (original.document.rowEditRevision ?? 0) + 1)).status).toBe(409);
      await unchanged();
      expect((await submit({ ...command, expectedRowVersion: row.version + 1 })).status).toBe(409);
      await unchanged();
      state.denyEdit = true;
      expect((await submit(command)).status).toBe(403);
      await unchanged();
      state.denyEdit = false;
      item.version++;
      expect((await submit(command)).status).toBe(409);
      await unchanged();
      item.version--;
      state.absent = true;
      expect((await submit(command)).status).toBe(404);
      await unchanged();
      state.absent = false;
      const response = await submit(command);
      expect(response.status, await response.clone().text()).toBe(200);
      const added = await response.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(added.ok, JSON.stringify(added)).toBe(true);
      const pin = added.document.rowAudioSpans![0]!;
      expect(added.document.rowAudioSpans).toHaveLength(1);
      expect(pin).toMatchObject({ id: command.cueId, startRowId: row.id, endRowId: row.id,
        source: { researchSelection: selection }, settings: { gainDb: -12 } });
      const bytes = await readFile(join(scratch, "Research Music", timelineId, pin.source.artifactId + ".wav"));
      expect(pin.source.contentHash).toBe("sha256:" + createHash("sha256").update(bytes).digest("hex"));
      expect(added.document.activeDraft).toEqual(original.document.activeDraft);
      // Command returns a candidate, not a hidden storage mutation.
      await unchanged();
      expect((await save(added.document, original.revision)).status).toBe(200);
      const saved = await read();
      expect(saved.revision).toBe(original.revision + 1);
      expect(saved.digest).not.toBe(original.digest);
      expect(saved.document).toEqual(added.document);
      expect(saved.document.rowAudioSpans).toEqual([pin]);
      const duplicate = await submit(command, saved.document);
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toMatchObject({ ok: false, document: saved.document });
      expect((await save(original.document, original.revision)).status).toBe(409);
      expect(await read()).toEqual(saved);
      const token = row.tokens[0]!;
      const point = { kind: "word", anchor: { blockId: row.id, tokenId: token.id, quotedWord: token.value,
        affinity: "after", anchorVersion: row.version } };
      const move = { kind: "move_music_cue_endpoint", cueId: pin.id, endpoint: "timelineOut",
        expectedRevision: saved.document.rowEditRevision, point };
      const moved = await submit(move, saved.document);
      expect(moved.status).toBe(200);
      const bracket = await moved.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(bracket.ok, JSON.stringify(bracket)).toBe(true);
      expect(bracket.document.rowAudioSpans).toEqual([{ ...pin, timing: { sourceInFrame: 0,
        timelineIn: { kind: "row_edge", blockId: row.id, edge: "start" }, timelineOut: point } }]);
      expect((await save(bracket.document, saved.revision)).status).toBe(200);
      const pinned = await read();
      expect(pinned.document).toEqual(bracket.document);
      expect(pinned.revision).toBe(saved.revision + 1);
      const staleMove = await submit(move, pinned.document);
      expect(await staleMove.json()).toMatchObject({ ok: false, document: pinned.document });
      const noTiming = await submit({ kind: "set_music_cue_fade_out", cueId: pin.id,
        expectedRevision: pinned.document.rowEditRevision, fadeOutMs: 500 }, pinned.document);
      expect(noTiming.status).toBe(422);
      expect(await read()).toEqual(pinned);
      const remove = { kind: "delete_row_audio_span", cueId: pin.id };
      // The existing structural deletion route uses the document's own row
      // revision, not the revisioned command envelope for endpoint edits.
      expect((await submit(remove, pinned.document)).status).toBe(400);
      expect(await read()).toEqual(pinned);
      const removed = await send("/command", "POST", { document: pinned.document, command: remove });
      expect(removed.status, await removed.clone().text()).toBe(200);
      const deletion = await removed.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(deletion.ok).toBe(true);
      expect(deletion.document.rowAudioSpans).toBeUndefined();
      expect(deletion.document.activeDraft).toEqual(saved.document.activeDraft);
      expect((await save(deletion.document, pinned.revision)).status).toBe(200);
      const final = await read();
      expect(final.document).toEqual(deletion.document);
      expect(final.revision).toBe(pinned.revision + 1);
      expect(await h.service.getDocumentRevision(timelineId, h.owner, saved.revision)).toMatchObject(saved);
      expect(await h.service.getDocumentRevision(timelineId, h.owner, pinned.revision)).toMatchObject(pinned);
    } finally {
      await h.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  }, 90_000);

  it("resolves the exact kept bytes and refuses stale, missing, corrupt or unauthorized choices", async () => {
    const { config, manifest, request, research, selection, source, state } = setup();
    const scratch = await realpath(await mkdtemp(join(tmpdir(), "vera-music-")));
    try {
      config.mediaRoot = scratch;
      const resolve = () => resolveResearchMusicSource(research, config, timelineId, researchId, selection);
      state.denyEdit = true;
      await expect(resolve()).rejects.toMatchObject({ status: 403 });
      expect(request).not.toHaveBeenCalled();
      state.denyEdit = false;
      state.absent = true;
      await expect(resolve()).rejects.toMatchObject({ status: 404 });
      state.absent = false;
      state.manifestDown = true;
      await expect(resolve()).rejects.toMatchObject({ status: 503 });
      state.manifestDown = false;
      source.version++;
      await expect(resolve()).rejects.toMatchObject({ status: 409 });
      source.version--;
      manifest.origin.kind = "file";
      await expect(resolve()).rejects.toThrow("Only a short preview was kept");
      manifest.origin.kind = "url";
      state.corrupt = true;
      await expect(resolve()).rejects.toMatchObject({ status: 422 });
      state.corrupt = false;
      const prepared = await resolve();
      expect(prepared.durationSamples).toBe(144000);
      expect(prepared.source.researchSelection).toEqual(selection);
      const preparedBytes = await readFile(join(scratch, "Research Music", timelineId, prepared.source.artifactId + ".wav"));
      expect(prepared.source.contentHash).toBe("sha256:" + createHash("sha256").update(preparedBytes).digest("hex"));
      state.changeDuringPlayback = true;
      await expect(resolve()).rejects.toMatchObject({ status: 409 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("prepared Speech command", () => {
  it("keeps the verified named source separate from serialized intent and requires overlap consent", async () => {
    const fixture = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
    const document = fixture.document;
    const row = document.activeDraft.blocks.find((block) => block.type === "narration");
    if (!row) throw new Error("Expected a narration row");
    const token = row.tokens[0]!;
    const anchor = { blockId: row.id, tokenId: token.id, quotedWord: token.value, anchorVersion: row.version };
    const source = { mediaReferenceId: sourceId, artifactId: clipId, artifactVersion: 1,
      contentHash: "sha256:" + "b".repeat(64), researchSelection: {
        researchProjectId: researchId, itemId, itemVersion: 3, sourceId, sourceVersion: 2,
        title: "Named speech", startMs: 1000, endMs: 4000, playbackHash: "sha256:" + "a".repeat(64),
      } };
    const revision = document.rowEditRevision ?? 0;
    const command = JSON.parse(JSON.stringify({ kind: "place_row_audio", role: "dialogue", cueId: timelineId,
      expectedRevision: revision, point: { kind: "word", anchor: { ...anchor, affinity: "before" } },
      endPoint: { kind: "word", anchor: { ...anchor, affinity: "after" } },
      sourceInFrame: 12, sourceOutFrame: 24 })) as Extract<PlaceRowAudioV2, { role: "dialogue" }>;
    const warning = placePreparedRowAudioV2(document, revision, command, source);
    expect(warning.ok).toBe(false);
    expect(warning.diagnostics).toMatchObject([{ code: "SPEECH_NARRATION_OVERLAP", severity: "warning" }]);
    expect(warning.document).toEqual(document);
    const accepted = placePreparedRowAudioV2(document, revision, { ...command, acknowledgeNarrationOverlap: true }, source);
    expect(accepted.ok, JSON.stringify(accepted.diagnostics)).toBe(true);
    expect(accepted.document.activeDraft).toEqual(document.activeDraft);
    expect(accepted.document.rowAudioSpans?.at(-1)).toMatchObject({ source, role: "dialogue",
      timing: { timelineIn: command.point, timelineOut: command.endPoint, sourceInFrame: 12, sourceOutFrame: 24 } });
    expect(placePreparedRowAudioV2(accepted.document, revision + 1, { ...command, acknowledgeNarrationOverlap: true }, source).ok).toBe(false);
    expect(placePreparedRowAudioV2(document, revision, { ...command, acknowledgeNarrationOverlap: true, source } as PlaceRowAudioV2, source).ok).toBe(false);
  });
});

describe("#804 authorized kept Audio", () => {
  it("#2635 ends at the sound's real end when the saved end is under 1 ms past it", async () => {
    // The saved range ends at 4,000 ms, which is sample 192,000.
    const scratch = await realpath(await mkdtemp(join(tmpdir(), "vera-audio-end-")));
    const resolve = (samples: number) => {
      const { config, item, research } = setup(undefined, samples);
      item.content.role = "sound_effect";
      config.mediaRoot = scratch;
      return resolveResearchAudioSource(research, config, timelineId, researchId, itemId, 3, "effects", 2);
    };
    try {
      const prepared = await resolve(192_000 - 47);
      expect(prepared.durationSamples).toBe(144_000 - 47);
      const bytes = await readFile(join(scratch, "Research Music", timelineId, prepared.source.artifactId + ".wav"));
      expect(bytes.readUInt32LE(bytes.indexOf("data") + 4)).toBe((144_000 - 47) * 2);
      await expect(resolve(192_000 - 48)).rejects.toMatchObject({ status: 422 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 60_000);

  it("pins named and per-use roles, refuses stale source/role and verifies exact bytes", async () => {
    const { config, item, research, selection, source, state } = setup();
    const scratch = await realpath(await mkdtemp(join(tmpdir(), "vera-audio-")));
    config.mediaRoot = scratch;
    try {
      item.content.role = "speech";
      const resolve = () => resolveResearchAudioSource(research, config, timelineId, researchId, itemId, 3, "dialogue", 2);
      await expect(resolveResearchAudioSource(research, config, timelineId, researchId, itemId, 3, "effects", 2)).rejects.toMatchObject({ status: 409 });
      source.version++;
      await expect(resolve()).rejects.toMatchObject({ status: 409 });
      source.version--;
      const prepared = await resolve();
      expect(prepared.durationSamples).toBe(144000);
      expect(prepared.source.researchSelection).toEqual(selection);
      item.content.role = "sound_effect";
      await expect(resolve()).rejects.toMatchObject({ status: 409 });
      item.content.role = undefined;
      const placeUnassigned = () => resolveResearchAudioSource(research, config, timelineId, researchId, itemId, 3, "effects", 2);
      source.version++;
      await expect(placeUnassigned()).rejects.toMatchObject({ status: 409 });
      source.version--;
      const unassigned = await placeUnassigned();
      expect(unassigned.source).toEqual(prepared.source);
      expect(item.content.role).toBeUndefined();
      state.changeDuringPlayback = true;
      await expect(placeUnassigned()).rejects.toMatchObject({ status: 409 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});
