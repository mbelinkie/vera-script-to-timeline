import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createPage, oneBoxFromLines, pageRevisionHash, readPageRevision } from "@vera/contracts/page-revision";
import { createResearchClient } from "@vera/contracts/research-clip-client";
import type { SavedPage } from "@vera/contracts/saved-page";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2";
import { AGENT_PROTOCOL_VERSION } from "@vera/project-builds";
import { ProjectCollaborationService } from "@vera/project-collaboration";
import type { PrincipalRef } from "@vera/contracts";
import { sha256 as settingsHash, type DocumentView, type PageForwardCommand } from "@vera/project-documents";
import { applyPublicCaptureMigration, CAPTURE_PROFILE_V2, CapabilitySigner, CaptureService,
  CaptureServiceError, MemoryImmutableObjectStore,
  OUTPUT_HEIGHT, OUTPUT_WIDTH, PooledCaptureDatabase, readPinnedLocalCapture, RestrictedRequestCipher, sha256 } from "@vera/public-page-capture";
import { createPageAuthoringReferencePort, preparePageBuildInputs, type PageAuthoringInfrastructure } from "../src/page-authoring.js";
import type { LocalPageCaptureIdentityV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { accountFixture } from "./account-fixture.js";
import { raster, stageForCommit } from "./page-capture-worker-fixture.js";
import { createPageCaptureSeed } from "./page-capture-seed-fixture.js";
import { serveQaFromEnvironment } from "../src/serve.js";
import { unusedLoopbackPort } from "./loopback-port.js";

it("ordinary QA launcher forwards trusted disposable Page capture infrastructure", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, true);
  const directory = await mkdtemp(join(tmpdir(), "vera-page-launcher-"));
  let host: Awaited<ReturnType<typeof serveQaFromEnvironment>> | undefined;
  try {
    const seed = createPageCaptureSeed(h.pool);
    const migrationClient = await h.pool.connect();
    try { await seed.migrate(migrationClient); } finally { migrationClient.release?.(); }
    const identityFile = join(directory, "identity.json");
    const token = h.qaToken;
    await writeFile(identityFile, JSON.stringify({ version: 1, credentials: [{
      tokenSha256: createHash("sha256").update(token).digest("hex"),
      issuer: "urn:vera:stt:development-qa", subject: "editor",
    }] }), { mode: 0o600 });
    const occurrenceId = randomUUID(), document = structuredClone(h.document);
    document.activeDraft.blocks.push({ type: "visual_only", id: randomUUID(), orderKey: "zzzz", version: 1,
      payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "url", url: "https://capture.example.org/story" } },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const head = await h.documents.getDocument(h.projectId, h.actors.editor!);
    const writeSessionId = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const port = await unusedLoopbackPort();
    const env = { VERA_STT_MODE: "development-qa", VERA_STT_QA_HOST: "127.0.0.1", VERA_STT_QA_PORT: String(port),
      VERA_STT_SOURCE_SHA: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      VERA_STT_QA_IDENTITY_FILE: identityFile, VERA_STT_QA_DATABASE_URL: "postgresql://qa:synthetic@127.0.0.1:5432/vera_stt_qa_account" };
    const parts = { createPool: () => ({ ...h.pool, close: () => Promise.resolve() }), migrate: () => Promise.resolve([]),
      pageAuthoring: seed.infrastructure };
    // A capture file that is named but can't be used refuses the start; without one, it starts.
    await expect(serveQaFromEnvironment({ ...env, VERA_PAGE_CAPTURE_FILE: join(directory, "absent.json") }, false, parts)).rejects.toThrow();
    host = await serveQaFromEnvironment(env, false, parts);
    const post = (route: string, command: unknown) => fetch(`http://127.0.0.1:${port}/v1/projects/${h.projectId}/document/page-authoring/${route}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-vera-write-session": writeSessionId },
      body: JSON.stringify({ occurrenceId, expectedRevision: head.revision, expectedDigest: head.digest, command }),
    });
    const acquired = await post("acquire", { kind: "acquire", commandId: randomUUID(), url: "https://capture.example.org/story",
      regionIntent: { kind: "full_viewport" } });
    expect(acquired.status).toBe(200);
    const job = await acquired.json() as { jobId: string; state: string };
    expect(job.state).toBe("queued");
    await seed.complete(job.jobId);
    const preview = await post("preview", { kind: "preview", jobId: job.jobId });
    expect(preview.status).toBe(200);
    const ready = await preview.json() as { state: string; identity: { revisionId: unknown }; rasterBase64: unknown };
    expect(ready.state).toBe("committed_ready");
    expect(typeof ready.identity.revisionId).toBe("string");
    expect(typeof ready.rasterBase64).toBe("string");
    expect(await h.documents.getDocument(h.projectId, h.actors.editor!)).toEqual(head);
  } finally {
    try { await host?.stop(); }
    finally { await h.stop(); await rm(directory, { recursive: true, force: true }); }
  }
}, 90_000);

it("forwards the frozen project's explicit Spotlight settings to the leased build", async () => {
  const bytes = raster();
  const at = "2026-12-15T01:00:00.000Z";
  const history = createPage({ pageId: randomUUID(), sourceId: randomUUID(), savedAt: at,
    capture: { captureId: randomUUID(), width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT,
      rasterDigest: "sha256:" + createHash("sha256").update(bytes).digest("hex") } });
  const groupId = randomUUID(), base = history.revisions[0]!;
  const lineBoxes = Array.from({ length: 200 }, (_, i) => ({ x: 100, y: 100 + i * 10, width: 600, height: 8 }));
  const large: typeof base = { ...base, groups: [{ id: groupId, name: "Marked text",
    regions: Array.from({ length: 260 }, () => ({ id: randomUUID(), kind: "text", shape: "lines",
      box: oneBoxFromLines(lineBoxes, base.capture), lineBoxes })) }] };
  const revision = readPageRevision({ ...large, revisionHash: pageRevisionHash(large) });
  expect(Buffer.byteLength(JSON.stringify(revision))).toBeGreaterThan(2 * 1024 * 1024);
  expect(Buffer.byteLength(JSON.stringify(revision))).toBeLessThan(4 * 1024 * 1024);
  const researchFor = vi.fn().mockResolvedValue({
    latestPage: vi.fn().mockResolvedValue(revision),
    exactPageRaster: vi.fn().mockResolvedValue({ revision, bytes }),
  });
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, { researchFor });
  try {
    const { projectId } = h;
    const owner = h.actors.owner!;
    const draft = structuredClone(h.document);
    const row = draft.activeDraft.blocks[0];
    const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
    if (row?.type !== "narration" || slot?.kind !== "content" || slot.payload.kind !== "visual")
      throw new Error("Expected a narrated visual");
    slot.payload = { ...slot.payload, pictureKind: "capture", sourceUsage: null,
      source: { kind: "url", url: "https://example.com/spotlight" } };
    await h.documents.putDocument(projectId, owner, { expectedRevision: 0, clientMutationId: randomUUID(), document: draft });
    const occurrenceId = slot.payload.payloadId;
    const word = row.tokens[0]!;
    const sessionId = await h.auth.openWriteSession(projectId, owner);
    const place = async (command: PageForwardCommand) => {
      const current = await h.documents.getDocument(projectId, owner);
      const response = await h.request(`/authoring/projects/${projectId}/document/page-authoring/operations`,
        "owner", { method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": sessionId },
          body: JSON.stringify({ occurrenceId, expectedRevision: current.revision, expectedDigest: current.digest,
            clientMutationId: randomUUID(), command }) });
      expect(response.status, await response.text()).toBe(200);
    };
    await place({ kind: "insert_research", target: { researchProjectId: randomUUID(), sourceId: revision.sourceId,
      pageId: revision.pageId, revision: revision.revision, revisionHash: revision.revisionHash },
      framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } });
    await place({ kind: "cues", expectedPin: { revision: revision.revision, revisionHash: revision.revisionHash,
      placementVersion: 1, cuedGroupIds: [] }, cues: [{ id: randomUUID(), anchor: { blockId: row.id, tokenId: word.id,
        affinity: "before", quotedWord: word.value, anchorVersion: 1 }, changes: [{ groupId, direction: "on" }] }] });
    researchFor.mockClear();
    const head = await h.documents.getDocument(projectId, owner);
    const settingsId = randomUUID();
    const appearance = { dimPercent: 31, featherPageUnits: 17 };
    const saveSettings = (version: number, highlightAppearance?: typeof appearance) => h.documents.putSettings(projectId, owner, {
      expectedSettingsRevision: version - 1, clientMutationId: randomUUID(),
      settings: { schemaVersion: "authoring-project-settings/v2", id: settingsId, projectId, version,
        settingsHash: settingsHash(String(version)), ...(highlightAppearance && { highlightAppearance }) },
    });
    const post = async <T>(path: string, body: unknown) => {
      const response = await fetch(h.origin + path, { method: "POST",
        headers: { authorization: h.bearers.owner!, "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as T;
      expect(response.ok, JSON.stringify(result)).toBe(true);
      return result;
    };
    const project = `/v1/projects/${projectId}`;
    const { offerToken } = await post<{ offerToken: string }>(`${project}/agent-pairing-offers`, {
      agentLabel: "Synthetic Spotlight agent", protocolVersion: AGENT_PROTOCOL_VERSION,
    });
    const { agentToken, credentialVersion } = await post<{ agentToken: string; credentialVersion: number }>("/v1/agent-pairing/consume", {
      projectId, offerToken, protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"],
    });
    const headers = { authorization: `Bearer ${agentToken}`, "x-agent-credential-version": String(credentialVersion) };
    const claimBuild = async () => {
      const { jobId } = await post<{ jobId: string }>(`${project}/builds`, {
        buildClass: "preview", mode: "free", expectedRevision: head.revision, expectedDigest: head.digest,
        idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false,
      });
      const base = `${h.origin}/v1/agent/projects/${projectId}/jobs/${jobId}`;
      const claim = await fetch(`${base}/claim`, { method: "POST", headers });
      const { leaseEpoch } = await claim.json() as { leaseEpoch: number };
      expect(claim.ok).toBe(true);
      return (resource = "frozen") => fetch(`${base}/leases/${leaseEpoch}/${resource}`, { headers });
    };

    await saveSettings(1);
    const missing = await claimBuild();
    expect((await missing()).status).toBe(200);
    const pageRoute = `page-inputs/${occurrenceId}`;
    expect((await missing(pageRoute)).status).toBe(409);
    expect((await missing("countdown/0")).status).toBe(404);
    expect(researchFor).not.toHaveBeenCalled();

    await saveSettings(2, appearance);
    const frozen = await claimBuild();
    const manifest = await (await frozen()).json() as Record<string, unknown>;
    expect(manifest.settingsRevision).toBe(2);
    expect(manifest).not.toHaveProperty("pageInputs");
    expect((await frozen(`page-inputs/${randomUUID()}`)).status).toBe(404);
    expect(researchFor).not.toHaveBeenCalled();
    const response = await frozen(pageRoute);
    expect(response.status).toBe(200);
    const transfer: unknown = await response.json();
    expect(transfer).toMatchObject({ snapshotDigest: manifest.snapshotDigest, pageInputs: { handoff: {
      contentHash: head.document.liveContentHash,
      captures: [{ payloadId: occurrenceId, rasterDigest: revision.capture.rasterDigest,
        spotlight: { revision, appearance } }],
    } } });
    expect(researchFor).toHaveBeenLastCalledWith(owner);
    const recheck = await frozen();
    expect(await recheck.json()).toEqual(manifest);
    expect(researchFor).toHaveBeenCalledTimes(1);
    // The retry uses the same frozen inputs even after the raster has entered the cache.
    const reread = await frozen(pageRoute);
    expect(reread.ok).toBe(true);
    expect(await reread.json()).toEqual(transfer);
  } finally { await h.stop(); }
}, 90_000);

function responseBarrier() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  return { entered, release, hold: async <T>(result: T): Promise<T> => {
    enter();
    await released;
    return result;
  } };
}

// A premature HTTP response is a test failure, not an indefinite barrier wait.
async function whileResponseHeld<T>(barrier: ReturnType<typeof responseBarrier>,
  request: Promise<Response>, work: () => Promise<T>) {
  try {
    await Promise.race([barrier.entered, request.then(response => {
      throw new Error(`Page request returned ${response.status} before reaching response barrier`);
    })]);
    return await work();
  } finally {
    barrier.release();
    await request;
  }
}

/** The host step that hands saved captures to Prep Media (#319). */
function buildInputs(documents: Parameters<typeof preparePageBuildInputs>[0], infrastructure: PageAuthoringInfrastructure,
  projectId: string) {
  const root = mkdtempSync(join(tmpdir(), "vera-319-"));
  return { root,
    prepare: (head: DocumentView, principal: PrincipalRef) => preparePageBuildInputs(documents, infrastructure, {
      projectId, principal, expectedRevision: head.revision, expectedDigest: head.digest, projectRoot: root, inputDirectory: root }),
    read: () => JSON.parse(readFileSync(join(root, "page-captures.json"), "utf8")) as { captures: unknown[] } };
}

it("routes strict Page commands through authenticated account host and verifies actual Research raster bytes", async () => {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC", "base64");
  const researchProjectId = randomUUID(), sourceId = randomUUID(), pageId = randomUUID();
  const revision = createPage({ pageId, sourceId, capture: { captureId: randomUUID(), width: 1, height: 1,
    rasterDigest: "sha256:" + createHash("sha256").update(bytes).digest("hex") }, savedAt: "2026-12-15T01:00:00.000Z" }).revisions[0]!;
  const read = vi.fn().mockResolvedValue({ revision, bytes });
  const researchFor = vi.fn().mockResolvedValue({ latestPage: vi.fn().mockResolvedValue(revision), exactPageRaster: read });
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, { researchFor });
  try {
    const occurrenceId = randomUUID();
    const document = structuredClone(h.document);
    document.activeDraft.blocks.push({ type: "visual_only", id: randomUUID(), orderKey: "zzzz", version: 1,
      payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "url", url: "https://example.com/article" } }, visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const writeSessionId = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const route = `/authoring/projects/${h.projectId}/document/page-authoring/operations`;
    const input = { occurrenceId, expectedRevision: before.revision, expectedDigest: before.digest, clientMutationId: randomUUID(),
      command: { kind: "insert_research", target: { researchProjectId, sourceId, pageId, revision: revision.revision, revisionHash: revision.revisionHash },
        framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } } };
    const post = (who: string, body: unknown) => h.request(route, who, { method: "POST",
      headers: { "content-type": "application/json", "x-vera-write-session": writeSessionId }, body: JSON.stringify(body) });
    expect((await post("viewer", input)).status).toBe(403);
    expect((await post("outsider", input)).status).toBe(403);
    expect((await post("editor", { ...input, authorized: true })).status).toBe(400);
    expect(researchFor).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({ revision, bytes: Buffer.from("forged") });
    expect((await post("editor", input)).status).toBe(503);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    const response = await post("editor", input);
    expect(response.status).toBe(200);
    const receipt: unknown = await response.json();
    expect(receipt).toMatchObject({ revision: before.revision + 1 });
    expect(researchFor).toHaveBeenLastCalledWith(h.actors.editor);
    expect((await post("editor", input)).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(2);
    await h.restart();
    const reloaded = await h.request(`/authoring/projects/${h.projectId}/document`, "editor");
    expect(reloaded.status).toBe(200);
    const saved = await reloaded.json() as { revision: number; document: ScriptDocumentV2 };
    expect(saved.revision).toBe(before.revision + 1);
    const block = saved.document.activeDraft.blocks.find(b => b.type === "visual_only" && b.payload.payloadId === occurrenceId);
    expect(block).toMatchObject({ payload: {
      payloadId: occurrenceId, source: { kind: "research_page_revision", researchProjectId, sourceId, pageId,
        revision: revision.revision, revisionHash: revision.revisionHash, captureId: revision.capture.captureId,
        rasterDigest: revision.capture.rasterDigest, width: 1, height: 1 },
      pageFraming: input.command.framing,
    } });
    const { root, prepare, read: readHandoff } = buildInputs(h.documents, { researchFor }, h.projectId);
    try {
      const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
      await prepare(head, h.actors.editor!);
      expect(readHandoff().captures).toMatchObject([{ payloadId: occurrenceId, status: "ready",
        rasterDigest: revision.capture.rasterDigest }]);
      const forged = () => {
        read.mockResolvedValueOnce({ revision, bytes: Buffer.from("forged") });
        return prepare(head, h.actors.editor!);
      };
      for (const [refuse, status] of [[() => prepare(before, h.actors.editor!), 409],
        [() => prepare(head, h.actors.outsider!), 403], [forged, 503]] as const) {
        await prepare(head, h.actors.editor!);
        await expect(refuse()).rejects.toMatchObject({ status });
        expect(readHandoff).toThrow("ENOENT");
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    expect((await post("editor", input)).status).toBe(403);
  } finally { await h.stop(); }
}, 90_000);

it("reads one exact saved page for an editor of the script, through that person's own Research access", async () => {
  const fixture = JSON.parse(readFileSync(new URL("../../contracts/test/fixtures/research-saved-page-v1.json", import.meta.url), "utf8")) as
    { details: SavedPage; words: string; strips: string[] };
  const { details } = fixture, base = `/api/projects/${details.projectId}/saved-pages/${details.id}`;
  let refused = 0;
  const asked: string[] = [];
  const request = (url: URL | RequestInfo) => {
    const { pathname } = new URL(url instanceof Request ? url.url : url);
    asked.push(pathname);
    if (refused) return Promise.resolve(new Response(null, { status: refused }));
    const strip = details.strips.find(({ index }) => pathname === `${base}/strips/${index}`);
    return Promise.resolve(pathname === base ? Response.json(details) :
      pathname === base + "/words" ? new Response(fixture.words, { headers: { "content-type": "application/json" } }) :
        strip ? new Response(new Uint8Array(Buffer.from(fixture.strips[strip.index]!, "base64")), { headers: { "content-type": strip.mimeType } }) :
          new Response(null, { status: 404 }));
  };
  const researchFor = vi.fn(() => Promise.resolve(createResearchClient({ bearer: "synthetic", request })));
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, { researchFor });
  try {
    const occurrenceId = randomUUID(), placed = structuredClone(h.document);
    placed.activeDraft.blocks.push({ type: "visual_only", id: randomUUID(), orderKey: "zzzz", version: 1,
      payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "url", url: "https://example.com/article" } }, visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document: placed });
    const writeSessionId = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const pin = { researchProjectId: details.projectId, sourceId: details.sourceId, savedPageId: details.id, digest: "sha256:" + details.sha256 };
    const post = (who: string, body: unknown) => h.request(`/authoring/projects/${h.projectId}/document/page-authoring/saved-page`, who,
      { method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": writeSessionId }, body: JSON.stringify(body) });
    for (const who of ["viewer", "outsider"]) expect((await post(who, { pin })).status).toBe(403);
    expect((await post("editor", { pin, latest: true })).status).toBe(400);
    expect((await post("editor", { pin: { ...pin, digest: "latest" } })).status).toBe(400);
    expect(researchFor).not.toHaveBeenCalled();

    const read = await post("editor", { pin });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ page: details, text: JSON.parse(fixture.words) as unknown });
    expect(researchFor).toHaveBeenLastCalledWith(h.actors.editor);
    for (const strip of details.strips) {
      const picture = await post("editor", { pin, strip: strip.index });
      expect(await picture.json()).toEqual({ mimeType: strip.mimeType, base64: fixture.strips[strip.index] });
    }

    // Another project, or another version of this page.
    expect((await post("editor", { pin: { ...pin, researchProjectId: randomUUID() } })).status).toBe(404);
    asked.length = 0;
    expect((await post("editor", { pin: { ...pin, digest: "sha256:" + "a".repeat(64) } })).status).toBe(409);
    expect(asked).toEqual([base]);

    // The script takes the page only through a command that read every strip.
    const operate = (who: string, body: unknown) => h.request(`/authoring/projects/${h.projectId}/document/page-authoring/operations`, who,
      { method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": writeSessionId }, body: JSON.stringify(body) });
    const visual = async () => {
      const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const block = head.document.activeDraft.blocks.find(b => b.type === "visual_only" && b.payload.payloadId === occurrenceId);
      if (block?.type !== "visual_only") throw new Error("missing visual");
      return { head, payload: block.payload };
    };
    const insert = async (framing: unknown, use = pin) => {
      const { head } = await visual();
      return { occurrenceId, expectedRevision: head.revision, expectedDigest: head.digest, clientMutationId: randomUUID(),
        command: { kind: "insert_saved_page", pin: use, framing } };
    };
    const framing = { startPercent: 0, endPercent: 100, target: { kind: "box", rect: { x: 0, y: 30, width: 150, height: 84 } } };
    expect((await operate("viewer", await insert(framing))).status).toBe(403);
    expect((await operate("editor", await insert(framing, { ...pin, digest: "sha256:" + "a".repeat(64) }))).status).toBe(409);
    const outside = { ...framing, target: { kind: "box", rect: { x: 0, y: 100, width: 150, height: 84 } } };
    expect((await operate("editor", await insert(outside))).status).toBe(400);
    expect((await visual()).payload.source.kind).toBe("url");
    const command = await insert(framing);
    expect((await operate("editor", command)).status).toBe(200);
    const inserted = await visual();
    expect(inserted.payload).toMatchObject({ pageFraming: framing, source: { kind: "research_saved_page", savedPageId: details.id,
      savedPageDigest: pin.digest, pictureWidth: 150, pictureHeight: 150, width: 150, height: 150 } });
    const build = buildInputs(h.documents, {}, h.projectId);
    try {
      // The picture-strip route verifies this saved page when building it.
      expect(await build.prepare(inserted.head, h.actors.editor!)).toEqual([]);
      expect(build.read().captures).toEqual([]);
    } finally { rmSync(build.root, { recursive: true, force: true }); }
    // An ordinary save cannot name another version or move the framing.
    for (const edit of [(p: typeof inserted.payload) => { Object.assign(p.source, { savedPageDigest: "sha256:" + "c".repeat(64) }); },
      (p: typeof inserted.payload) => { p.pageFraming = { startPercent: 0, endPercent: 100, target: { kind: "auto" } }; }]) {
      const document = structuredClone(inserted.head.document);
      for (const block of document.activeDraft.blocks) if (block.type === "visual_only" && block.payload.payloadId === occurrenceId) edit(block.payload);
      await expect(h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: inserted.head.revision,
        clientMutationId: randomUUID(), document })).rejects.toMatchObject({ status: 400, metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
    }
    const undo = await operate("editor", { ...await insert(framing), command: { kind: "undo", originalRevision: command.expectedRevision,
      originalMutationId: command.clientMutationId, originalCommand: command.command } });
    expect(undo.status).toBe(200);
    expect((await visual()).payload.source).toEqual({ kind: "url", url: "https://example.com/article" });

    // Research's own refusal stands.
    refused = 403;
    expect((await post("editor", { pin })).status).toBe(403);
  } finally { await h.stop(); }
}, 90_000);

it("acquires, previews and places a local URL, then explicitly switches recapture and undoes across reload", async () => {
  const infrastructure: PageAuthoringInfrastructure = {};
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, infrastructure);
  try {
    await applyPublicCaptureMigration(h.db);
    await h.db.query("UPDATE public_page_capture_settings SET enabled=true WHERE setting_name='public_page_capture_execution'");
    const workerId = randomUUID(), occurrenceId = randomUUID(), siblingId = randomUUID();
    const document = structuredClone(h.document);
    for (const id of [occurrenceId, siblingId]) {
      document.activeDraft.blocks.push({ type: "visual_only", id: randomUUID(), orderKey: id === occurrenceId ? "zzzy" : "zzzz", version: 1,
        payload: { kind: "visual", payloadId: id, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
          source: { kind: "url", url: "https://capture.example.org/story?edition=public" } },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    }
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const references = createPageAuthoringReferencePort(h.documents);
    const service = new CaptureService({
      authorization: h.auth, database: new PooledCaptureDatabase(h.pool),
      objects: new MemoryImmutableObjectStore(), capabilities: new CapabilitySigner(Buffer.alloc(32, 2)),
      cipher: new RestrictedRequestCipher(Buffer.alloc(32, 1)), denialFingerprintKey: Buffer.alloc(32, 3),
      workerAuthorization: { authorize: id => id === workerId ? Promise.resolve() : Promise.reject(new Error("Unknown worker")) },
      references,
      now: () => new Date("2026-09-08T16:00:05.000Z"),
    });
    infrastructure.capture = service;
    const initial = await saved();
    const initialRef = { projectId: h.projectId, kind: "draft_occurrence" as const,
      resourceId: initial.document.id, resourceVersionDigest: initial.document.liveContentHash, occurrenceId };
    await expect(service.validateAuthoringReference(h.projectId, initialRef, h.actors.editor!)).resolves.toBeUndefined();
    for (const reference of [
      { ...initialRef, projectId: randomUUID() },
      { ...initialRef, resourceId: randomUUID() },
      { ...initialRef, resourceVersionDigest: sha256("unknown stamp") },
      { ...initialRef, resourceVersionDigest: initial.digest },
      { ...initialRef, occurrenceId: randomUUID() },
    ]) {
      await expect(service.validateAuthoringReference(h.projectId, reference, h.actors.editor!))
        .rejects.toMatchObject({ code: "resource_not_found", status: 404 });
    }
    await expect(references.validate(randomUUID(), initialRef, "read"))
      .rejects.toMatchObject({ code: "resource_not_found", status: 404 });
    await expect(references.validate(h.projectId, { projectId: h.projectId, kind: "document_revision",
      resourceId: initial.document.id, resourceVersionDigest: initial.digest }, "read"))
      .rejects.toMatchObject({ code: "resource_not_found", status: 404 });
    expect(await saved()).toEqual(initial);
    const writeSessionId = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const base = `/authoring/projects/${h.projectId}/document`;
    const post = (route: string, head: DocumentView, command: unknown, who = "editor", clientMutationId?: string) =>
      h.request(`${base}/page-authoring/${route}`, who, { method: "POST",
        headers: { "content-type": "application/json", "x-vera-write-session": writeSessionId },
        body: JSON.stringify({ occurrenceId, expectedRevision: head.revision, expectedDigest: head.digest, command, ...(clientMutationId && { clientMutationId }) }) });
    const acquire = { kind: "acquire", commandId: randomUUID(), url: "https://capture.example.org/story?edition=public",
      regionIntent: { kind: "full_viewport" } };
    const denied = await post("acquire", initial, { ...acquire, commandId: randomUUID(), url: "http://127.0.0.1/private" });
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ operationCode: "capture_request_denied" });
    expect((await post("acquire", initial, acquire, "viewer")).status).toBe(403);
    expect((await post("acquire", initial, acquire, "outsider")).status).toBe(403);
    // Exercise error mapping at the injected capture-service boundary. The
    // real queue accepts work independently of worker availability.
    const fault = vi.spyOn(service, "requestCaptureJob").mockRejectedValueOnce(
      new CaptureServiceError("capture_worker_unavailable", "Unavailable", true));
    const unavailable = await post("acquire", initial, acquire);
    fault.mockRestore();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ error: "service_unavailable", operationCode: "capture_worker_unavailable" });
    expect(await saved()).toEqual(initial);
    const saveNarration = async (head: DocumentView, insertedText: string) => {
      const row = head.document.activeDraft.blocks.find(b => b.type === "narration");
      if (!row) throw new Error("Missing synthetic narration");
      const edit = applyRowEditV2(head.document, head.document.rowEditRevision ?? 0, {
        kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: row.text.length,
        insertedText, editId: randomUUID(),
      });
      expect(edit.ok, JSON.stringify(edit.diagnostics)).toBe(true);
      expect(edit.document.activeDraft.blocks.filter(b => b.type === "visual_only"))
        .toEqual(head.document.activeDraft.blocks.filter(b => b.type === "visual_only"));
      edit.document.liveContentHash = sha256(insertedText);
      await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: head.revision,
        clientMutationId: randomUUID(), document: edit.document });
      const next = await saved();
      expect(next.revision).toBe(head.revision + 1);
      expect(next.digest).not.toBe(head.digest);
      expect(next.document.liveContentHash).not.toBe(head.document.liveContentHash);
      expect(next.document.activeDraft.blocks.find(b => b.id === row.id)).toMatchObject({ text: insertedText });
      return next;
    };
    const durableJobs = async () => (await h.db.query<{ job_id: string; capture_id: string }>(
      "SELECT job_id, capture_id FROM capture_jobs WHERE project_id=$1", [h.projectId])).rows;
    // Hold only after the real transaction has queued its durable job. The
    // capture service and all host authorization/receipt logic still execute.
    const queueBarrier = responseBarrier();
    const requestJob = service.requestCaptureJob.bind(service);
    const holdQueue = vi.spyOn(service, "requestCaptureJob").mockImplementationOnce(async (...args) =>
      queueBarrier.hold(await requestJob(...args)));
    const pendingAcquire = post("acquire", initial, acquire);
    const afterQueueSave = await whileResponseHeld(queueBarrier, pendingAcquire, async () => {
      expect(await durableJobs()).toHaveLength(1);
      return saveNarration(initial, "Chapter one");
    });
    holdQueue.mockRestore();
    const response = await pendingAcquire;
    expect(response.status).toBe(200);
    const job = await response.json() as { jobId: string; captureId: string; state: string };
    expect(job.state).toBe("queued");
    expect(await durableJobs()).toEqual([{ job_id: job.jobId, capture_id: job.captureId }]);
    expect(await saved()).toEqual(afterQueueSave);
    const replay = await post("acquire", afterQueueSave, acquire);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ jobId: job.jobId, captureId: job.captureId });
    expect(await durableJobs()).toEqual([{ job_id: job.jobId, capture_id: job.captureId }]);
    const queued = await post("job", afterQueueSave, { kind: "job", jobId: job.jobId });
    expect(queued.status).toBe(200);
    expect(await queued.json()).toMatchObject({ jobId: job.jobId, captureId: job.captureId, state: "queued", revisionId: null });
    const pendingPreview = await post("preview", afterQueueSave, { kind: "preview", jobId: job.jobId });
    expect(pendingPreview.status).toBe(404);
    expect(await pendingPreview.json()).toMatchObject({ error: "not_found", operationCode: "resource_not_found" });
    expect(await saved()).toEqual(afterQueueSave);
    const publish = async (jobId: string, red: number) => {
      const bytes = raster(red);
      const staged = await stageForCommit(service, bytes, workerId, jobId);
      return { revision: (await service.commitAttempt(staged.request)).revision, bytes };
    };
    const first = await publish(job.jobId, 255);
    const readPreview = async (result: Response, jobId: string, published: typeof first) => {
      expect(result.status).toBe(200);
      const candidate = await result.json() as { jobId: string; captureId: string; revisionId: string;
        identity: LocalPageCaptureIdentityV2; rasterBase64: string;
        expectedPreviousSelectionId: string | null; captureRowVersion: number };
      expect(candidate).toMatchObject({ jobId, captureId: job.captureId, revisionId: published.revision.revisionId });
      expect(candidate.identity).toMatchObject({ projectId: h.projectId, captureId: job.captureId,
        revisionId: published.revision.revisionId, artifactId: published.revision.artifact.artifactId,
        rasterDigest: sha256(published.bytes), profileVersion: 2, profileDigest: CAPTURE_PROFILE_V2.profileDigest,
        width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT, status: "ready" });
      expect(Buffer.from(candidate.rasterBase64, "base64").equals(published.bytes)).toBe(true);
      return candidate;
    };
    const preview = async (head: DocumentView, jobId: string, published: typeof first) => {
      const status = await post("job", head, { kind: "job", jobId });
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({ state: "committed_ready", revisionId: published.revision.revisionId });
      return readPreview(await post("preview", head, { kind: "preview", jobId }), jobId, published);
    };
    // Independent preview barrier: the real host has already verified raster
    // and provenance and read the predecessor for the original saved stamp.
    const previewBarrier = responseBarrier();
    const selectionHead = service.getAuthoringSelectionHead.bind(service);
    const holdPreview = vi.spyOn(service, "getAuthoringSelectionHead").mockImplementationOnce(async (...args) =>
      previewBarrier.hold(await selectionHead(...args)));
    const pendingExactPreview = post("preview", afterQueueSave, { kind: "preview", jobId: job.jobId });
    const afterPreviewSave = await whileResponseHeld(previewBarrier, pendingExactPreview, async () =>
      saveNarration(afterQueueSave, "Chapter two"));
    expect(holdPreview).toHaveBeenCalledWith(h.projectId, { ...initialRef,
      resourceVersionDigest: afterQueueSave.document.liveContentHash }, h.actors.editor);
    holdPreview.mockRestore();
    const heldPreview = await readPreview(await pendingExactPreview, job.jobId, first);
    expect(await saved()).toEqual(afterPreviewSave);
    const currentSelectionHead = vi.spyOn(service, "getAuthoringSelectionHead");
    const one = await preview(afterPreviewSave, job.jobId, first);
    expect(currentSelectionHead).toHaveBeenCalledWith(h.projectId, { ...initialRef,
      resourceVersionDigest: afterPreviewSave.document.liveContentHash }, h.actors.editor);
    currentSelectionHead.mockRestore();
    expect(one).toEqual(heldPreview);
    expect(await durableJobs()).toEqual([{ job_id: job.jobId, capture_id: job.captureId }]);
    expect(await saved()).toEqual(afterPreviewSave);
    const command = (jobId: string, candidate: typeof one): Extract<PageForwardCommand, { kind: "insert_local" }> => ({
      kind: "insert_local", jobId, revisionId: candidate.identity.revisionId, rasterDigest: candidate.identity.rasterDigest,
      expectedPreviousSelectionId: candidate.expectedPreviousSelectionId, acknowledgeWarnings: false,
      framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } },
    });
    const insert = command(job.jobId, one);
    const stalePlacement = await post("operations", afterQueueSave, command(job.jobId, heldPreview), "editor", randomUUID());
    expect(stalePlacement.status).toBe(409);
    expect(await stalePlacement.json()).toMatchObject({ error: "version_conflict" });
    expect(await saved()).toEqual(afterPreviewSave);
    const placed = await post("operations", afterPreviewSave, insert, "editor", randomUUID());
    expect(placed.status).toBe(200);
    const placedHead = await saved();
    // A later saved collaboration stamp must not invalidate the original
    // selection reference. Ordinary Page commands preserve the stamp.
    expect(placedHead.document.liveContentHash).toBe(afterPreviewSave.document.liveContentHash);
    expect(placedHead.document.activeDraft.blocks.filter(b => b.type === "narration"))
      .toEqual(afterPreviewSave.document.activeDraft.blocks.filter(b => b.type === "narration"));
    const nextDocument = structuredClone(placedHead.document);
    nextDocument.liveContentHash = sha256("later saved collaboration stamp");
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: placedHead.revision,
      clientMutationId: randomUUID(), document: nextDocument });
    const afterFirst = await saved();
    const currentRef = { ...initialRef, resourceVersionDigest: afterFirst.document.liveContentHash };
    expect(currentRef.resourceVersionDigest).not.toBe(initialRef.resourceVersionDigest);
    await expect(service.validateAuthoringReference(h.projectId, initialRef, h.actors.editor!)).resolves.toBeUndefined();
    await expect(service.validateAuthoringReference(h.projectId, currentRef, h.actors.editor!)).resolves.toBeUndefined();
    expect(await saved()).toEqual(afterFirst);
    const payload = (head: DocumentView, id: string) => {
      const block = head.document.activeDraft.blocks.find(b => b.type === "visual_only" && b.payload.payloadId === id);
      if (block?.type !== "visual_only") throw new Error("Missing test occurrence");
      return block.payload;
    };
    const identity = (head: DocumentView) => {
      const source = payload(head, occurrenceId).source;
      if (source.kind !== "capture_revision" || !source.identity) throw new Error("Missing pinned capture");
      return source.identity;
    };
    expect(identity(afterFirst)).toMatchObject(one.identity);
    expect(payload(afterFirst, siblingId)).toEqual(payload(initial, siblingId));
    const reload = async (expected: DocumentView) => {
      await h.restart();
      const response = await h.request(base, "editor");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ revision: expected.revision, document: expected.document });
    };
    await reload(afterFirst);
    const selectedPicture = await post("current", afterFirst, { kind: "current" });
    expect(selectedPicture.status).toBe(200);
    const selectedView = await selectedPicture.json() as { identity: LocalPageCaptureIdentityV2; rasterBase64: string; captureRowVersion: number };
    expect(selectedView.identity).toEqual(identity(afterFirst));
    expect(Buffer.from(selectedView.rasterBase64, "base64").equals(first.bytes)).toBe(true);
    expect(selectedView.captureRowVersion).toBe(one.captureRowVersion);
    expect((await post("current", afterFirst, { kind: "current" }, "viewer")).status).toBe(403);
    expect((await post("current", afterFirst, { kind: "current" }, "outsider")).status).toBe(403);
    expect(await saved()).toEqual(afterFirst);
    const refresh = await post("acquire", afterFirst, { kind: "refresh", commandId: randomUUID(),
      captureId: job.captureId, expectedCaptureRowVersion: one.captureRowVersion });
    expect(refresh.status).toBe(200);
    const secondJob = await refresh.json() as { jobId: string; captureId: string };
    expect(secondJob.captureId).toBe(job.captureId);
    expect(secondJob.jobId).not.toBe(job.jobId);
    const second = await publish(secondJob.jobId, 64);
    const two = await preview(afterFirst, secondJob.jobId, second);
    expect(two.identity.revisionId).not.toBe(one.identity.revisionId);
    expect(two.identity.rasterDigest).not.toBe(one.identity.rasterDigest);
    expect(await saved()).toEqual(afterFirst);
    const switchCommand = command(secondJob.jobId, two);
    const mutationId = randomUUID();
    expect((await post("operations", afterFirst, { ...switchCommand, rasterDigest: one.identity.rasterDigest }, "editor", randomUUID())).status).toBe(409);
    expect(await saved()).toEqual(afterFirst);
    const switched = await post("operations", afterFirst, switchCommand, "editor", mutationId);
    expect(switched.status).toBe(200);
    const afterSecond = await saved();
    expect(identity(afterSecond)).toMatchObject(two.identity);
    expect(payload(afterSecond, siblingId)).toEqual(payload(initial, siblingId));
    const replaySwitch = await post("operations", afterFirst, switchCommand, "editor", mutationId);
    expect(replaySwitch.status).toBe(200);
    expect(await saved()).toEqual(afterSecond);
    const undo = { kind: "undo", originalRevision: afterFirst.revision,
      originalMutationId: mutationId, originalCommand: switchCommand };
    expect((await post("operations", afterSecond, undo, "editor", randomUUID())).status).toBe(200);
    const restored = await saved();
    expect(identity(restored)).toEqual(identity(afterFirst));
    expect(payload(restored, siblingId)).toEqual(payload(initial, siblingId));
    expect(restored.document.activeDraft.blocks.filter(b => b.type === "narration"))
      .toEqual(afterPreviewSave.document.activeDraft.blocks.filter(b => b.type === "narration"));
    const ref = { projectId: h.projectId, kind: "draft_occurrence" as const, resourceId: restored.document.id,
      resourceVersionDigest: restored.document.liveContentHash, occurrenceId };
    expect((await readPinnedLocalCapture(service, identity(restored), ref, h.actors.editor!)).equals(first.bytes)).toBe(true);
    expect((await readPinnedLocalCapture(service, identity(afterSecond), ref, h.actors.editor!)).equals(second.bytes)).toBe(true);
    await reload(restored);
    const build = buildInputs(h.documents, { capture: service }, h.projectId);
    try {
      // The sibling still holds only an address; its shared page capture is prepared too.
      const captures = await build.prepare(restored, h.actors.editor!);
      expect(captures.find(item => item.payloadId === occurrenceId)).toMatchObject({ status: "ready",
        revisionId: one.identity.revisionId, artifactDigest: one.identity.rasterDigest, selectedPage: identity(restored) });
      expect(captures.find(item => item.payloadId === siblingId)).toMatchObject({ status: "pending", rasterPath: null });
      expect(await saved()).toEqual(restored);
    } finally { rmSync(build.root, { recursive: true, force: true }); }
    // The ordinary editor history path writes a document snapshot, not a
    // Page-specific command. Exercise that same HTTP boundary for deletion Undo.
    const deletedDocument = structuredClone(restored.document);
    deletedDocument.activeDraft.blocks = deletedDocument.activeDraft.blocks.filter(
      row => row.type !== "visual_only" || row.payload.payloadId !== occurrenceId);
    const put = async (who: string, document: ScriptDocumentV2, expectedRevision: number, clientMutationId = randomUUID()) => {
      // Account writes require the actual acknowledged live head, including
      // when no browser is connected. A viewer open cannot acquire a lease.
      const collaboration = new ProjectCollaborationService(h.pool, h.auth, h.documents);
      try {
        const { status } = await collaboration.open(h.projectId, h.actors.viewer!);
        return await h.request(base, who, { method: "PUT", headers: { "content-type": "application/json",
          "x-vera-write-session": writeSessionId }, body: JSON.stringify({ document, expectedRevision, clientMutationId,
          liveHead: { digest: status.documentDigest, liveSequence: status.liveSequence } }) });
      } finally { await collaboration.close(); }
    };
    expect((await put("editor", deletedDocument, restored.revision)).status).toBe(200);
    const deleted = await saved();
    expect(deleted.document).toEqual(deletedDocument);
    expect((await put("viewer", restored.document, deleted.revision)).status).toBe(403);
    expect((await put("editor", restored.document, restored.revision)).status).toBe(409);
    const forged = structuredClone(restored.document);
    const forgedRow = forged.activeDraft.blocks.find(
      row => row.type === "visual_only" && row.payload.payloadId === occurrenceId)!;
    forgedRow.id = randomUUID();
    const refused = await put("editor", forged, deleted.revision);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ operationCode: "PAGE_COMMAND_REQUIRED" });
    expect(await saved()).toEqual(deleted);
    const restoreMutation = randomUUID();
    expect((await put("editor", restored.document, deleted.revision, restoreMutation)).status).toBe(200);
    const deletionUndo = await saved();
    expect(deletionUndo.document).toEqual(restored.document);
    expect((await put("editor", restored.document, deleted.revision, restoreMutation)).status).toBe(200);
    expect(await saved()).toEqual(deletionUndo);
    await reload(deletionUndo);
    expect((await readPinnedLocalCapture(service, identity(deletionUndo), ref, h.actors.editor!)).equals(first.bytes)).toBe(true);
  } finally { await h.stop(); }
}, 120_000);
