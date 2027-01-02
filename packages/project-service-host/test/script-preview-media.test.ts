import { ProjectAuthError } from "@vera/project-authorization";
import type { ResearchStillSnapshotV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { AuthoringResearchAccess } from "../src/authoring.js";
import { createScriptPreviewPort } from "../src/script-preview-port.js";
import { createScriptPreviewHttp, PREVIEW_ROUTE, PreviewRefusal, type ScriptPreviewPort } from "../src/script-preview-http.js";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectPreviewBytes } from "../src/script-preview-range.js";
import { describe, expect, it, vi } from "vitest";
import { ScriptPreviewQueue, previewKey, streamPreviewArtifact } from "../src/script-preview-media.js";
import type { CachedPreview, VerifiedPreviewSource } from "../src/script-preview-media.js";

const source = (digit: string): VerifiedPreviewSource => ({
  kind: "photo",
  original: { path: "/private/original.png", contentHash: "sha256:" + digit.repeat(64), sizeBytes: 200 },
  proof: {},
});
const result = (s: VerifiedPreviewSource): CachedPreview => ({
  key: previewKey(s), artifacts: { "photo.webp": { path: "/private/cache/photo.webp", contentHash: s.original.contentHash, sizeBytes: 20 } },
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
};
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

describe("script preview background queue", () => {
  it("returns original while preparing, shares one encode and rechecks each consumer", async () => {
    const s = source("a"), pending = deferred<CachedPreview>();
    const worker = { lookup: vi.fn(() => Promise.resolve(null)), prepare: vi.fn(() => pending.promise) };
    const queue = new ScriptPreviewQueue(worker);
    const verifyA = vi.fn(() => Promise.resolve(s)), verifyB = vi.fn(() => Promise.resolve(s));
    const [a, b] = await Promise.all([queue.request("a", 9, verifyA), queue.request("b", 1, verifyB)]);
    expect(a.original).toEqual(s.original);
    await tick();
    expect(worker.prepare).toHaveBeenCalledTimes(1);
    queue.cancel("a");
    expect(await a.completion).toEqual({ kind: "cancelled" });
    pending.resolve(result(s));
    expect(await b.completion).toEqual({ kind: "ready", preview: result(s) });
    expect(verifyB).toHaveBeenCalledTimes(2);
    queue.close();
  });

  it("reuses a cache hit without encoding and queues a new source hash", async () => {
    const a = source("a"), b = source("b");
    const worker = {
      lookup: vi.fn((s: VerifiedPreviewSource) => Promise.resolve(s === a ? result(a) : null)),
      prepare: vi.fn((s: VerifiedPreviewSource) => Promise.resolve(result(s))),
    };
    const queue = new ScriptPreviewQueue(worker);
    const first = await queue.request("a", 0, () => Promise.resolve(a));
    expect(await first.completion).toEqual({ kind: "ready", preview: result(a) });
    expect(worker.prepare).not.toHaveBeenCalled();
    const second = await queue.request("a", 0, () => Promise.resolve(b));
    expect(first.key).not.toBe(second.key);
    expect(await second.completion).toEqual({ kind: "ready", preview: result(b) });
    expect(worker.prepare).toHaveBeenCalledTimes(1);
  });

  it("prioritizes nearest queued jobs and aborts only when the last consumer leaves", async () => {
    const a = source("a"), b = source("b"), c = source("c");
    const hold = deferred<CachedPreview>();
    const worker = {
      lookup: vi.fn(() => Promise.resolve(null)),
      prepare: vi.fn((s: VerifiedPreviewSource, signal: AbortSignal) => {
        signal.throwIfAborted();
        return s === a ? hold.promise : Promise.resolve(result(s));
      }),
    };
    const queue = new ScriptPreviewQueue(worker);
    const first = await queue.request("a", 0, () => Promise.resolve(a));
    await tick();
    const same = await queue.request("same", 0, () => Promise.resolve(a));
    const signal = worker.prepare.mock.calls[0]![1];
    const farther = await queue.request("b", 9, () => Promise.resolve(b));
    const nearer = await queue.request("c", 5, () => Promise.resolve(c));
    queue.reprioritize("b", 1);
    queue.cancel("a");
    expect(signal.aborted).toBe(false);
    queue.cancel("same");
    expect(signal.aborted).toBe(true);
    expect(await first.completion).toEqual({ kind: "cancelled" });
    expect(await same.completion).toEqual({ kind: "cancelled" });
    hold.resolve(result(a));
    await Promise.all([nearer.completion, farther.completion]);
    expect(worker.prepare.mock.calls.map(call => call[0])).toEqual([a, b, c]);
  });

  it("does not give stale or revoked consumers readiness or fallback", async () => {
    const a = source("a"), b = source("b");
    const hold = deferred<CachedPreview>();
    const queue = new ScriptPreviewQueue({ lookup: () => Promise.resolve(null), prepare: () => hold.promise });
    let current = a;
    let allowed = true;
    const [changed, revoked] = await Promise.all([
      queue.request("changed", 1, () => Promise.resolve(current)),
      queue.request("revoked", 1, () => allowed ? Promise.resolve(a) : Promise.reject(new Error("revoked"))),
    ]);
    current = b;
    allowed = false;
    hold.resolve(result(a));
    expect(await changed.completion).toEqual({ kind: "unavailable" });
    expect(await revoked.completion).toEqual({ kind: "unavailable" });
  });

  it("falls back after a worker failure and bounds consumers including verification", async () => {
    const a = source("a"), hold = deferred<VerifiedPreviewSource>();
    const queue = new ScriptPreviewQueue({
      lookup: () => Promise.resolve(null), prepare: () => Promise.reject(new Error("disk full")),
    }, 1);
    const first = queue.request("a", 1, () => hold.promise);
    await expect(queue.request("b", 1, () => Promise.resolve(a))).rejects.toThrow("queue full");
    hold.resolve(a);
    const ticket = await first;
    expect(await ticket.completion).toEqual({ kind: "original", reason: "preparation-failed" });
    queue.close();
    await expect(queue.request("c", 1, () => Promise.resolve(a))).rejects.toThrow("Invalid preview request");
  });

  it("does not join a cancelled generation even if its worker finishes late", async () => {
    const a = source("a"), hold = deferred<CachedPreview>();
    const worker = {
      lookup: vi.fn(() => Promise.resolve(null)),
      prepare: vi.fn<() => Promise<CachedPreview>>().mockImplementationOnce(() => hold.promise).mockImplementation(() => Promise.resolve(result(a))),
    };
    const queue = new ScriptPreviewQueue(worker);
    const first = await queue.request("a", 1, () => Promise.resolve(a));
    await tick();
    const second = await queue.request("a", 1, () => Promise.resolve(a));
    expect(await first.completion).toEqual({ kind: "cancelled" });
    hold.resolve(result(a));
    expect(await second.completion).toEqual({ kind: "ready", preview: result(a) });
    expect(worker.prepare).toHaveBeenCalledTimes(2);
  });
});

describe("script preview session lifecycle", () => {
  it("binds cookie-free shared commands and bytes to the verified session without relaxing direct cookies", async () => {
    const dir = await mkdtemp(join(tmpdir(), "script-preview-session-"));
    const path = join(dir, "file.mp4"), data = Buffer.alloc(200, 17);
    const projectId = "12345678-1234-1234-1234-123456789abc";
    const media: VerifiedPreviewSource = { kind: "clip", mime: "video/mp4", proof: {},
      original: { path, sizeBytes: data.length, contentHash: "sha256:" + createHash("sha256").update(data).digest("hex") } };
    let allowed = true;
    let current = media;
    const port: ScriptPreviewPort = {
      projectId,
      verify: () => allowed ? Promise.resolve(current) : Promise.reject(new PreviewRefusal(403, "preview_access_unavailable")),
      lookup: () => Promise.resolve({ key: previewKey(media), artifacts: {} }),
      prepare: () => Promise.resolve({ key: previewKey(media), artifacts: {} }),
      lease: () => Promise.resolve({ artifact: media.original, release: () => Promise.resolve() }),
    };
    const origin = "https://authoring.synthetic.test", owner = "verified-session", other = "another-verified-session";
    const shared = createScriptPreviewHttp(port, origin, undefined, owner);
    const direct = createScriptPreviewHttp(port, origin);
    const prepare = { action: "prepare", timelineProjectId: projectId, expectedRevision: 1,
      expectedDigest: "sha256:" + "a".repeat(64), expectedRowEditRevision: 0, payloadId: projectId, distanceFrames: 0 };
    const command = (body: unknown, cookie?: string) => new Request(origin + PREVIEW_ROUTE, {
      method: "POST", headers: { "content-type": "application/json", ...(cookie && { cookie }) }, body: JSON.stringify(body),
    });
    const bytes = (url: string, cookie?: string) => new Request(origin + url, {
      headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "video", range: "bytes=0-15", ...(cookie && { cookie }) },
    });
    type Handle = { handle: string; originalUrl: string };
    try {
      await writeFile(path, data);
      expect((await shared.command(command(prepare))).status).toBe(404);
      expect((await shared.command(command(prepare), other)).status).toBe(404);
      expect((await shared.command(command({ ...prepare, timelineProjectId: "22345678-1234-1234-1234-123456789abc" }), owner)).status).toBe(404);
      const started = await shared.command(command(prepare), owner);
      expect(started.status).toBe(200);
      expect(started.headers.get("set-cookie")).toBeNull();
      const handle = await started.json() as Handle;
      const describe = { action: "describe", handle: handle.handle };
      const cancel = { action: "cancel", handle: handle.handle };
      expect((await shared.command(command(describe), owner)).status).toBe(200);
      expect((await shared.command(command(describe), other)).status).toBe(404);
      expect((await shared.command(command(cancel), other)).status).toBe(404);
      expect((await shared.media(bytes(handle.originalUrl), other)).status).toBe(404);
      expect((await shared.media(bytes(handle.originalUrl))).status).toBe(404);
      const delivery = await shared.media(bytes(handle.originalUrl), owner);
      expect(delivery.status).toBe(206);
      expect(Buffer.from(await delivery.arrayBuffer())).toEqual(data.subarray(0, 16));
      allowed = false;
      expect((await shared.command(command(describe), owner)).status).toBe(403);
      expect((await shared.media(bytes(handle.originalUrl), owner)).status).toBe(403);
      allowed = true;
      current = { ...media, original: { ...media.original, contentHash: "sha256:" + "b".repeat(64) } };
      expect((await shared.command(command(describe), owner)).status).toBe(409);
      expect((await shared.media(bytes(handle.originalUrl), owner)).status).toBe(409);
      current = media;
      expect((await shared.command(command(cancel), owner)).status).toBe(200);
      expect((await shared.media(bytes(handle.originalUrl), owner)).status).toBe(404);

      const enrolled = await direct.command(command(prepare), owner);
      expect(enrolled.status).toBe(200);
      const cookie = enrolled.headers.get("set-cookie")!.split(";")[0]!;
      const localHandle = await enrolled.json() as Handle;
      expect((await direct.command(command({ action: "describe", handle: localHandle.handle }), owner)).status).toBe(404);
      expect((await direct.media(bytes(localHandle.originalUrl), owner)).status).toBe(404);
      const enrolledDelivery = await direct.media(bytes(localHandle.originalUrl, cookie));
      expect(enrolledDelivery.status).toBe(206);
      expect(Buffer.from(await enrolledDelivery.arrayBuffer())).toEqual(data.subarray(0, 16));
    } finally { shared.close(); direct.close(); await rm(dir, { recursive: true, force: true }); }
  });
});

describe("script preview descriptor delivery", () => {
  it("parses inclusive, open-ended and suffix ranges without numeric overflow", () => {
    expect(selectPreviewBytes(10, null)).toEqual({ kind: "full", length: 10 });
    for (const [header, start, end] of [["bytes=0-0", 0, 0], ["bytes=5-", 5, 9], ["bytes=-3", 7, 9],
      ["bytes=-99", 0, 9], ["bytes=8-999", 8, 9]] as const) {
      expect(selectPreviewBytes(10, header)).toEqual({ kind: "partial", start, end, length: end - start + 1 });
    }
    for (const header of ["bytes=10-", "bytes=7-6", "bytes=-0", "bytes=-", "bytes=0-1,3-4",
      "items=0-1", "bytes=" + "9".repeat(130) + "-", "bytes=999999999999999999999-"]) {
      expect(selectPreviewBytes(10, header)).toEqual({ kind: "unsatisfiable" });
    }
    expect(selectPreviewBytes(0, "bytes=0-")).toEqual({ kind: "unsatisfiable" });
  });

  it("releases the descriptor and pin on HEAD, invalid range, cancellation, changed bytes and denied reauthorization", async () => {
    const dir = await mkdtemp(join(tmpdir(), "script-preview-descriptor-"));
    const path = join(dir, "file.mp4");
    const bytes = Buffer.alloc(160_000, 7);
    const artifact = { path, sizeBytes: bytes.length, contentHash: "sha256:" + createHash("sha256").update(bytes).digest("hex") };
    const release = vi.fn(() => Promise.resolve());
    const allowed = () => Promise.resolve();
    try {
      await writeFile(path, bytes);
      const request = (init?: RequestInit) => new Request("http://localhost/preview", init);
      const head = await streamPreviewArtifact(request({ method: "HEAD" }), { artifact, release }, "video/mp4", allowed);
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(bytes.length));
      expect(head.body).toBeNull();
      const invalid = await streamPreviewArtifact(request({ headers: { range: "bytes=999999-" } }), { artifact, release }, "video/mp4", allowed);
      expect(invalid.status).toBe(416);
      const ranged = await streamPreviewArtifact(request({ headers: { range: "bytes=100-109" } }), { artifact, release }, "video/mp4", allowed);
      expect(ranged.status).toBe(206);
      expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(new Uint8Array(10).fill(7));
      const full = await streamPreviewArtifact(request(), { artifact, release }, "video/mp4", allowed);
      const reader = full.body!.getReader();
      expect((await reader.read()).value?.length).toBeLessThan(bytes.length);
      await reader.cancel();
      const abort = new AbortController();
      const aborted = await streamPreviewArtifact(request({ signal: abort.signal }), { artifact, release }, "video/mp4", allowed);
      abort.abort();
      await expect(aborted.arrayBuffer()).rejects.toThrow();
      await expect(streamPreviewArtifact(request(), { artifact, release }, "video/mp4",
        () => Promise.reject(new Error("revoked")))).rejects.toThrow("revoked");
      await writeFile(path, Buffer.alloc(bytes.length, 8));
      await expect(streamPreviewArtifact(request(), { artifact, release }, "video/mp4", allowed)).rejects.toThrow("changed");
      const link = join(dir, "link.mp4");
      await symlink(path, link);
      await expect(streamPreviewArtifact(request(), { artifact: { ...artifact, path: link }, release }, "video/mp4", allowed)).rejects.toThrow();
      expect(release).toHaveBeenCalledTimes(8);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe("production saved source resolver", () => {
  it("keeps the whole-source clock for an out-pinned narrated clip (#2476)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "script-preview-out-pin-"));
    try {
      const { document } = JSON.parse(await readFile(new URL(
        "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks.find(block => block.type === "narration");
      const slot = row?.primaryVisualSequence?.slots.find(item => item.kind === "content" && item.payload.kind === "visual");
      if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a narrated fixture picture");
      const mediaReferenceId = slot.id;
      slot.payload = { ...slot.payload, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId },
        selectedSourceRange: { startFrame: 0, durationFrames: 180 }, sourceUsage: { sourceOutFrame: 180 } };
      delete slot.payload.researchClip;
      delete slot.payload.researchStill;
      const original = join(dir, "original.mp4"), python = join(dir, "worker");
      await writeFile(python, `#!${process.execPath}
const fs = require("node:fs");
JSON.parse(fs.readFileSync(0, "utf8"));
console.log(JSON.stringify({path:${JSON.stringify(original)}, kind:"clip", content_hash:"sha256:"+"b".repeat(64), size_bytes:100, clock:{frame_count:240,rate:"24/1"}}));
`, { mode: 0o700 });
      const digest = "sha256:" + "c".repeat(64);
      const port = createScriptPreviewPort({ projectId: document.projectId, cwd: dir, mediaRoot: dir,
        cacheRoot: dir, python, protectedRoots: [dir],
        localApproval: () => Promise.resolve({ approval: {}, stateRoot: dir }) }, undefined,
      () => Promise.resolve(), () => Promise.resolve(Response.json({ document, revision: 2, digest })),
      "http://127.0.0.1:38429", "Bearer synthetic");
      const basis = { timelineProjectId: document.projectId, payloadId: slot.payload.payloadId,
        expectedRevision: 2, expectedRowEditRevision: document.rowEditRevision ?? 0, expectedDigest: digest };
      const signal = new AbortController().signal;
      expect((await port.verify(basis, signal)).clock).toEqual({ frameCount: 240, rateNumerator: 24, rateDenominator: 1 });
      slot.payload.sourceUsage = { sourceInFrame: 24 };
      slot.payload.selectedSourceRange = { startFrame: 24, durationFrames: 156 };
      expect((await port.verify(basis, signal)).clock).toEqual({ frameCount: 240, rateNumerator: 24, rateDenominator: 1, sourceInFrame: 24 });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("does not consult the worker for a stale, waiting or forbidden occurrence and rechecks the catalog after resolution", async () => {
    const dir = await mkdtemp(join(tmpdir(), "script-preview-port-"));
    try {
      const { document } = JSON.parse(await readFile(new URL(
        "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks.find(b => b.type === "narration");
      if (!row || row.type !== "narration") throw new Error("Expected narration fixture");
      const slot = row.primaryVisualSequence!.slots.find(s => s.kind === "content" && s.payload.kind === "visual");
      if (!slot || slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
      const still: ResearchStillSnapshotV2 = {
        researchProjectId: "12345678-1234-1234-1234-123456789abc", itemId: "12345678-1234-1234-1234-123456789abd",
        sourceId: "12345678-1234-1234-1234-123456789abe", itemVersion: 1, title: "Fixture",
        provenance: { kind: "file", inputSha256: "a".repeat(64) },
        original: { versionId: "v1", sha256: "b".repeat(64), byteCount: 10, mimeType: "image/png", width: 8, height: 8 },
      };
      slot.payload = { ...slot.payload, pictureKind: "image", researchStill: still, sourceUsage: null };
      delete slot.payload.researchClip;
      delete slot.payload.frameBinding;
      const digest = "sha256:" + "c".repeat(64);
      const basis = { timelineProjectId: document.projectId, payloadId: slot.payload.payloadId,
        expectedRevision: 2, expectedRowEditRevision: document.rowEditRevision ?? 0, expectedDigest: digest };
      const log = join(dir, "worker.log"), python = join(dir, "worker"), original = join(dir, "original.png");
      await writeFile(log, "");
      await writeFile(python, `#!${process.execPath}
const fs = require("node:fs");
const command = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(command) + "\\n");
console.log(JSON.stringify({path:${JSON.stringify(original)}, kind:"photo", content_hash:"sha256:"+"b".repeat(64), size_bytes:10, clock:null}));
`, { mode: 0o700 });
      let allowed = true, member = true, revision = 2, catalogReads = 0, changeOnSecondRead = false;
      const authorize = vi.fn(() => allowed ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
      const read = vi.fn((request: Request) => {
        expect(request.method).toBe("GET");
        expect(request.headers.get("authorization")).toBe("Bearer synthetic");
        return Promise.resolve(Response.json({ document, revision, digest }));
      });
      const catalog = {
        projects: () => Promise.resolve(member ? [{ id: still.researchProjectId, name: "Fixture" }] : []),
        clips: () => Promise.reject(new Error("Unexpected clip listing")),
        clip: () => Promise.reject(new Error("Unexpected clip read")),
        still: () => Promise.resolve({ ...still, itemVersion: changeOnSecondRead && ++catalogReads === 2 ? 2 : 1 }),
      };
      const port = createScriptPreviewPort({ projectId: document.projectId, cwd: dir, mediaRoot: dir,
        cacheRoot: join(tmpdir(), "unused-preview-cache"), python }, { catalog, authorizeTimelineProject: authorize },
      authorize, read, "http://127.0.0.1:38429", "Bearer synthetic");
      const signal = new AbortController().signal;
      allowed = false;
      await expect(port.verify(basis, signal)).rejects.toMatchObject({ status: 403 });
      allowed = true; revision = 3;
      await expect(port.verify(basis, signal)).rejects.toMatchObject({ status: 409 });
      revision = 2; member = false;
      await expect(port.verify(basis, signal)).rejects.toMatchObject({ status: 403 });
      member = true;
      await expect(port.verify({ ...basis, payloadId: "12345678-1234-1234-1234-123456789aff" }, signal)).rejects.toMatchObject({ status: 404 });
      expect(await readFile(log, "utf8")).toBe("");
      changeOnSecondRead = true;
      await expect(port.verify(basis, signal)).rejects.toMatchObject({ status: 409 });
      changeOnSecondRead = false;
      expect(await port.verify(basis, signal)).toMatchObject({ kind: "photo", original: { path: original }, mime: "image/png" });
      expect(authorize).toHaveBeenCalledWith(document.projectId, "view_document");
      expect((await readFile(log, "utf8")).trim().split("\n")).toHaveLength(2);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("serves a placed cue's kept WAV to a viewer, and nothing once access, the Research item or the bytes change", async () => {
    const dir = await mkdtemp(join(tmpdir(), "script-preview-audio-"));
    try {
      const { document } = JSON.parse(await readFile(new URL(
        "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks.find(block => block.type === "narration")!;
      const cueId = "12345678-1234-1234-1234-123456789ab1", artifactId = "12345678-1234-1234-1234-123456789ab2", wav = Buffer.alloc(4_844, 7);
      const folder = join(dir, "Research Music", document.projectId), path = join(folder, artifactId + ".wav");
      await mkdir(folder, { recursive: true });
      await writeFile(path, wav);
      const selection = { researchProjectId: "12345678-1234-1234-1234-123456789abc", sourceId: "12345678-1234-1234-1234-123456789abe", sourceVersion: 1,
        itemId: "12345678-1234-1234-1234-123456789abd", itemVersion: 1, title: "Theme", startMs: 0, endMs: 50, playbackHash: "sha256:" + "a".repeat(64) };
      document.rowAudioSpans = [{ id: cueId, startRowId: row.id, endRowId: row.id, settings: {}, source: { mediaReferenceId: artifactId, artifactId, artifactVersion: 1,
        contentHash: "sha256:" + createHash("sha256").update(wav).digest("hex"), researchSelection: selection } }];
      let allowed = true, member = true, current: object = selection;
      const authorize = vi.fn(() => allowed ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)));
      const digest = "sha256:" + "c".repeat(64), origin = "http://127.0.0.1:38429", session = "verified-session";
      const catalog = { projects: () => Promise.resolve(member ? [{ id: selection.researchProjectId, name: "Fixture" }] : []),
        clips: () => Promise.reject(new Error("Unexpected clip listing")), clip: () => Promise.reject(new Error("Unexpected clip read")),
        audioPreparationSelection: () => Promise.resolve({ role: "music", mimeType: "audio/mpeg", selection: current }) } as unknown as AuthoringResearchAccess["catalog"];
      // No worker exists at this path: a finished WAV needs none.
      const port = createScriptPreviewPort({ projectId: null, cwd: dir, mediaRoot: dir, cacheRoot: dir, python: join(dir, "no-worker") }, { catalog, authorizeTimelineProject: authorize },
        authorize, () => Promise.resolve(Response.json({ document, revision: 2, digest })), origin, "Bearer synthetic");
      const http = createScriptPreviewHttp(port, origin, undefined, session);
      const prepare = () => http.command(new Request(origin + PREVIEW_ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "prepare",
        timelineProjectId: document.projectId, expectedRevision: 2, expectedDigest: digest, expectedRowEditRevision: document.rowEditRevision ?? 0, payloadId: cueId, distanceFrames: 0 }) }), session);
      const answer = await prepare();
      expect(answer.status).toBe(200);
      const { audioUrl, videoUrl } = await answer.json() as { audioUrl: string; videoUrl: string | null };
      expect(videoUrl).toBeNull();
      const read = () => http.media(new Request(origin + audioUrl, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", range: "bytes=0-43" } }), session);
      const head = await read();
      expect([head.status, head.headers.get("content-type"), head.headers.get("content-range")]).toEqual([206, "audio/wav", "bytes 0-43/4844"]);
      expect(Buffer.from(await head.arrayBuffer())).toEqual(wav.subarray(0, 44));
      expect(authorize).toHaveBeenCalledWith(document.projectId, "view_document");
      current = { ...selection, itemVersion: 2 };
      expect((await read()).status).toBe(409);
      current = selection; member = false;
      expect((await read()).status).toBe(403);
      member = true; allowed = false;
      expect((await read()).status).toBe(403);
      allowed = true;
      await writeFile(path, Buffer.alloc(wav.length, 8));
      expect((await read()).status, "the bytes no longer match the script's hash").toBe(503);
      await rm(path);
      expect((await prepare()).status).toBe(404);
      http.close();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
