import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectAuthError } from "@vera/project-authorization";
import { researchCandidate, researchId } from "../../contracts/test/issue-367-fixture.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { ResearchReadError } from "@vera/contracts/research-clip-client";

const timelineProjectId = researchId(900080);
const candidate = researchCandidate();
const identity = { timelineProjectId, researchProjectId: candidate.projectId, clipId: candidate.id, clipVersion: candidate.version };
const origin = "http://127.0.0.1:38429";
const path = "research-library-media";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB2kAAAAASUVORK5CYII=", "base64");
const mp4 = Buffer.from("000000186674797069736f6d00000000", "hex");
const cutId = "00000000-0000-4000-8000-000000000001";
const segment = { ...identity, action: "segment", startFrame: 2, endFrame: 74, mediaReferenceId: cutId };
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function fixture(mode = "ok", projectId = timelineProjectId) {
  const cwd = await mkdtemp(join(tmpdir(), "vera-library-media-"));
  dirs.push(cwd);
  const mediaRoot = join(cwd, "media");
  const exportRoot = join(cwd, "exports");
  const log = join(cwd, "commands");
  const python = join(cwd, "worker");
  await Promise.all([mkdir(mediaRoot), mkdir(exportRoot), writeFile(log, "")]);
  await writeFile(python, `#!${process.execPath}
const fs = require("node:fs");
const req = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(req) + "\\n");
const mode = ${JSON.stringify(mode)};
const cut = fs.existsSync(${JSON.stringify(join(cwd, "replaced"))}) ? "replaced" : "original";
const stale = req.receipt && req.receipt.cut !== cut;
if (mode === "missing") process.exit(3);
if (mode === "denied") process.exit(5);
if (mode === "wait" || (mode === "wait-segment" && req.action === "library_segment")) { setTimeout(() => process.exit(4), 10000); }
else if (stale && req.action !== "resolve") process.exit(6);
else if (req.action === "resolve" && req.receipt && !stale) console.log(JSON.stringify({ receiptCurrent: true }));
else if (req.action === "resolve") console.log(JSON.stringify({
  ...(mode.startsWith("receipt") && req.includeReceipt ? { receipt: { cut } } : {}),
  binding: { clipId: req.pin.clipId, clipVersion: mode === "wrong" ? 2 : req.pin.clipVersion,
    mediaReferenceId: cut === "replaced" && mode === "receipt" ? "00000000-0000-4000-8000-000000000002" :
      "00000000-0000-4000-8000-000000000001", loggedStartFrame: 0, loggedEndFrame: 96 },
  sourceFrameMap: { decodedPackageFrameCount: 96, decodedPackageFrameRate: { numerator: 24000, denominator: 1001 } },
  descriptor: { privatePath: "/private/fixture" },
}));
else if (req.action === "library_frame") process.stdout.write(Buffer.from(${JSON.stringify(png.toString("base64"))}, "base64"));
else if (req.action === "library_segment" && mode === "changed-cut") process.exit(4);
else if (req.action === "library_segment" && mode === "corrupt-segment") process.stdout.write("not mp4");
else if (req.action === "library_preview" || req.action === "library_segment") process.stdout.write(Buffer.from(${JSON.stringify(mp4.toString("base64"))}, "base64"));
else process.exit(4);
`, { mode: 0o700 });
  const authorizeTimelineProject = vi.fn((id: string, action?: string) => {
    if (id !== timelineProjectId || action !== "view_document") return Promise.reject(new ProjectAuthError("action_not_allowed", 403));
    return Promise.resolve();
  });
  const catalog = {
    projects: vi.fn(() => Promise.resolve([{ id: candidate.projectId, name: "Synthetic project" }])),
    clips: vi.fn(() => Promise.resolve([candidate])),
    clip: vi.fn(() => Promise.resolve(structuredClone(candidate))),
  };
  const projects = vi.fn(() => Promise.resolve(Response.json({ error: "unexpected_document_access" }, { status: 500 })));
  const host = createAuthoringHandler(origin, "Bearer synthetic", projects, { catalog, authorizeTimelineProject },
    false, authorizeTimelineProject, { cwd, mediaRoot, exportRoot, projectId, python });
  const request = async (route: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal, method = "POST") =>
    await host.handle(new Request(origin + "/authoring/" + route, {
      method, headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": "same-origin", Origin: origin, ...headers },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}),
    })) as Response;
  const session = await request("session", {}, { "X-VERA-Launch": host.launchCode });
  const { sessionProof } = await session.json() as { sessionProof: string };
  const read = (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    request(path, body, { "X-VERA-Session": sessionProof, ...headers }, signal);
  const commands = async () => (await readFile(log, "utf8")).trim().split("\n").filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
  const assertReadOnly = async () => {
    expect(await readdir(mediaRoot)).toEqual([]);
    expect(await readdir(exportRoot)).toEqual([]);
    expect(projects).not.toHaveBeenCalled();
    expect(catalog.clips).not.toHaveBeenCalled();
  };
  // The worker sees a different, equally verified package from now on.
  const replaceCut = () => writeFile(join(cwd, "replaced"), "");
  return { read, request, catalog, replaceCut, authorizeTimelineProject, commands, assertReadOnly, sessionProof };
}

describe("authorized unplaced Library media", () => {
  it("describes only cut-local metadata and returns exact half-open preview and frame bytes", async () => {
    const h = await fixture();
    const desc = await h.read({ ...identity, action: "describe" });
    expect(desc.status).toBe(200);
    expect(await desc.json()).toEqual({ clipId: identity.clipId, clipVersion: identity.clipVersion,
      mediaReferenceId: "00000000-0000-4000-8000-000000000001", totalFrames: 96, frameRate: { numerator: 24000, denominator: 1001 }, transcriptTiming: null });
    for (const [body, bytes, mime] of [
      [{ action: "frame", frame: 95 }, png, "image/png"],
      [{ action: "preview", startFrame: 2, endFrame: 96 }, mp4, "video/mp4"],
    ] as const) {
      const result = await h.read({ ...identity, ...body });
      expect(result.status).toBe(200);
      expect(result.headers.get("content-type")).toBe(mime);
      expect(result.headers.get("X-VERA-Library-Cut")).toBe("00000000-0000-4000-8000-000000000001");
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect(result.headers.get("x-content-type-options")).toBe("nosniff");
      expect(result.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
    }
    const commands = await h.commands();
    expect(commands.map(command => command.action)).toEqual(["resolve", "resolve", "library_frame", "resolve", "library_preview"]);
    expect(commands.filter(command => command.action === "resolve").every(command => command.materialize === false)).toBe(true);
    expect(commands[2]).toMatchObject({ startFrame: 95, endFrame: 96, rowId: commands[1]?.rowId, payloadId: commands[1]?.payloadId });
    expect(commands[4]).toMatchObject({ startFrame: 2, endFrame: 96, rowId: commands[3]?.rowId, payloadId: commands[3]?.payloadId });
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(6);
    expect(h.catalog.clip).toHaveBeenCalledTimes(6);
    await h.assertReadOnly();
  });

  it("returns exact bounded segments with fresh proof and authority on every read", async () => {
    const h = await fixture();
    for (const body of [segment, { ...segment, startFrame: 74, endFrame: 96 }, segment]) {
      const result = await h.read(body);
      expect(result.status).toBe(200);
      expect(result.headers.get("content-type")).toBe("video/mp4");
      expect(result.headers.get("X-VERA-Library-Cut")).toBe(cutId);
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect(result.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(Buffer.from(await result.arrayBuffer())).toEqual(mp4);
    }
    const commands = await h.commands();
    expect(commands.map(command => command.action)).toEqual(["resolve", "library_segment", "resolve", "library_segment", "resolve", "library_segment"]);
    for (const [index, startFrame, endFrame] of [[1, 2, 74], [3, 74, 96], [5, 2, 74]] as const) {
      expect(commands[index]).toMatchObject({ startFrame, endFrame, rowId: commands[index - 1]?.rowId,
        payloadId: commands[index - 1]?.payloadId, binding: { mediaReferenceId: cutId } });
    }
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(6);
    expect(h.catalog.projects).toHaveBeenCalledTimes(6);
    expect(h.catalog.clip).toHaveBeenCalledTimes(6);
    await h.assertReadOnly();
  });

  it("fully inspects a cut once, then re-verifies its bytes and authority for every read", async () => {
    const h = await fixture("receipt");
    const describe = { ...identity, action: "describe" };
    const first = await (await h.read(describe)).json() as object;
    expect(JSON.stringify(first)).not.toContain("receipt");
    expect((await h.read({ ...identity, action: "frame", frame: 90 })).status).toBe(200);
    for (let startFrame = 0; startFrame < 96; startFrame += 24) {
      expect((await h.read({ ...segment, startFrame, endFrame: startFrame + 24 })).status).toBe(200);
    }
    expect(await (await h.read(describe)).json()).toEqual(first);
    const commands = await h.commands();
    expect(commands.map(command => command.action))
      .toEqual(["resolve", "library_frame", ...Array<string>(4).fill("library_segment"), "resolve"]);
    // Every read after the proof hands the worker a receipt to re-verify.
    expect(commands.map(command => (command.receipt as { cut: string } | undefined)?.cut))
      .toEqual([undefined, ...Array<string>(6).fill("original")]);
    expect(h.authorizeTimelineProject).toHaveBeenCalledTimes(14);
    expect(h.catalog.clip).toHaveBeenCalledTimes(14);
    await h.assertReadOnly();
  });

  it("refuses a replaced cut mid-playback and never reuses a receipt for another pin", async () => {
    const h = await fixture("receipt");
    expect((await h.read(segment)).status).toBe(200);
    await h.replaceCut();
    const refused = await h.read({ ...segment, startFrame: 74, endFrame: 96 });
    expect(refused.status).toBe(409);
    expect(refused.headers.get("content-type")).not.toBe("video/mp4");
    expect((await h.commands()).map(command => command.action))
      .toEqual(["resolve", "library_segment", "library_segment", "resolve"]);
    // A changed catalog pin at the same version must be proved from scratch.
    h.catalog.clip.mockImplementation(() => Promise.resolve({ ...structuredClone(candidate), englishText: "changed" }));
    expect((await h.read({ ...identity, action: "describe" })).status).toBe(200);
    expect((await h.commands()).at(-1)?.receipt).toBeUndefined();
    await h.assertReadOnly();
  });

  it("keeps playing when only the package manifest was rewritten around the same cut", async () => {
    const h = await fixture("receipt-same-cut");
    expect((await h.read(segment)).status).toBe(200);
    await h.replaceCut();
    expect((await h.read({ ...segment, startFrame: 74, endFrame: 96 })).status).toBe(200);
    expect((await h.commands()).map(command => command.action))
      .toEqual(["resolve", "library_segment", "library_segment", "resolve", "library_segment"]);
    await h.assertReadOnly();
  });

  it("rejects malformed segment schema, stale IDs and invalid bounds before encoding", async () => {
    const h = await fixture();
    for (const body of [{ ...segment, binding: {} }, { ...segment, rate: 24 }, { ...segment, receipt: { cut: "original" } },
      { ...segment, mediaReferenceId: undefined }, { ...segment, mediaReferenceId: "invalid" },
      { ...segment, endFrame: 2.5 }, { ...segment, startFrame: "2" }]) {
      expect((await h.read(body)).status).toBe(400);
    }
    expect(await h.commands()).toEqual([]);
    expect((await h.read({ ...segment, mediaReferenceId: researchId(99) })).status).toBe(409);
    for (const bounds of [{ startFrame: 2, endFrame: 75 }, { startFrame: -1, endFrame: 1 },
      { startFrame: 74, endFrame: 74 }, { startFrame: 95, endFrame: 97 }]) {
      const result = await h.read({ ...segment, ...bounds });
      expect(result.status).toBe(422);
      expect(await result.json()).toEqual({ error: "research_library_media_range_invalid" });
    }
    expect((await h.commands()).map(command => command.action)).toEqual(Array(5).fill("resolve"));
    await h.assertReadOnly();
  });

  it.each(["changed-cut", "corrupt-segment"])("refuses %s worker output", async mode => {
    const h = await fixture(mode);
    const result = await h.read(segment);
    expect(result.status).toBe(422);
    expect(result.headers.get("X-VERA-Library-Cut")).toBeNull();
    expect(result.headers.get("content-type")).not.toBe("video/mp4");
    await h.assertReadOnly();
  });

  it.each(["version", "pin", "membership", "visibility"] as const)("withholds warm segment bytes after a %s race", async race => {
    const h = await fixture();
    expect((await h.read(segment)).status).toBe(200);
    if (race === "version" || race === "pin") {
      h.catalog.clip.mockResolvedValueOnce(candidate).mockResolvedValueOnce(race === "version"
        ? { ...candidate, version: 4 } : { ...candidate, englishText: "changed" });
    } else if (race === "membership") {
      h.authorizeTimelineProject.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    } else {
      h.catalog.projects.mockResolvedValueOnce([{ id: candidate.projectId, name: "Synthetic project" }]).mockResolvedValueOnce([]);
    }
    const result = await h.read({ ...segment, startFrame: 74, endFrame: 96 });
    expect(result.status).toBe(race === "version" || race === "pin" ? 409 : 403);
    expect(result.headers.get("X-VERA-Library-Cut")).toBeNull();
    expect(result.headers.get("content-type")).not.toBe("video/mp4");
    expect((await h.commands()).map(command => command.action)).toEqual(["resolve", "library_segment", "resolve", "library_segment"]);
    await h.assertReadOnly();
  });

  it("rechecks authority before even resolving a repeated segment", async () => {
    const h = await fixture();
    expect((await h.read(segment)).status).toBe(200);
    h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.read(segment)).status).toBe(403);
    h.catalog.projects.mockResolvedValueOnce([]);
    expect((await h.read(segment)).status).toBe(403);
    h.catalog.clip.mockResolvedValueOnce({ ...candidate, version: 4 });
    expect((await h.read(segment)).status).toBe(409);
    expect((await h.commands()).map(command => command.action)).toEqual(["resolve", "library_segment"]);
    await h.assertReadOnly();
  });

  it("rejects malformed, cross-origin, foreign, denied, missing and stale identities before decoding", async () => {
    const h = await fixture();
    const body = { ...identity, action: "describe" };
    for (const invalid of [{ ...body, path: "/private" }, { ...body, action: "bind" },
      { ...body, clipVersion: 0 }, { ...body, clipVersion: "3" }, { ...body, clipId: "bad" },
      { ...body, action: "frame", frame: 1.5 }, { ...body, action: "preview", startFrame: 0 }]) {
      expect((await h.read(invalid)).status).toBe(400);
    }
    expect((await h.request(path, body)).status).toBe(401);
    expect((await h.read(body, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await h.request(path, body, { "X-VERA-Session": h.sessionProof }, undefined, "GET")).status).toBe(404);
    expect(h.authorizeTimelineProject).not.toHaveBeenCalled();
    expect((await h.read({ ...body, timelineProjectId: researchId(99) })).status).toBe(403);
    expect((await h.read({ ...body, researchProjectId: researchId(99) })).status).toBe(403);
    expect((await h.read({ ...body, clipVersion: 2 })).status).toBe(409);
    expect((await h.read({ ...body, clipId: researchId(99) })).status).toBe(404);
    h.catalog.clip.mockRejectedValueOnce(new ResearchReadError(404, "private missing clip"));
    expect((await h.read(body)).status).toBe(404);
    expect(await h.commands()).toEqual([]);
    await h.assertReadOnly();
    const foreign = await fixture("ok", researchId(99));
    expect((await foreign.read(body)).status).toBe(404);
    expect(await foreign.commands()).toEqual([]);
  });

  it("rejects invalid bounds without calling the decoder", async () => {
    const h = await fixture();
    for (const body of [{ action: "frame", frame: -1 }, { action: "frame", frame: 96 },
      { action: "preview", startFrame: 3, endFrame: 3 }, { action: "preview", startFrame: 0, endFrame: 97 }]) {
      expect((await h.read({ ...identity, ...body })).status).toBe(422);
    }
    expect((await h.commands()).map(command => command.action)).toEqual(Array(4).fill("resolve"));
    await h.assertReadOnly();
  });

  it.each(["missing", "denied", "wrong"] as const)("bounds %s worker errors", async mode => {
    const h = await fixture(mode);
    const result = await h.read({ ...identity, action: "describe" });
    expect(result.status).toBe(mode === "missing" ? 404 : mode === "denied" ? 403 : 422);
    expect((await result.text())).not.toContain("/private");
    await h.assertReadOnly();
  });

  it.each(["version", "pin", "membership", "visibility"] as const)("withholds decoded bytes after a %s race", async race => {
    const h = await fixture();
    if (race === "version" || race === "pin") {
      h.catalog.clip.mockResolvedValueOnce(candidate).mockResolvedValueOnce(race === "version"
        ? { ...candidate, version: 4 } : { ...candidate, englishText: "changed" });
    } else if (race === "membership") {
      h.authorizeTimelineProject.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    } else {
      h.catalog.projects.mockResolvedValueOnce([{ id: candidate.projectId, name: "Synthetic project" }]).mockResolvedValueOnce([]);
    }
    const response = await h.read({ ...identity, action: "frame", frame: 0 });
    expect(response.status).toBe(race === "version" || race === "pin" ? 409 : 403);
    expect(response.headers.get("content-type")).not.toBe("image/png");
    expect(await h.commands()).toHaveLength(2);
    await h.assertReadOnly();
  });

  it("does not release media after aborting an in-flight worker", async () => {
    const h = await fixture("wait");
    const controller = new AbortController();
    const result = h.read({ ...identity, action: "describe" }, {}, controller.signal);
    const rejection = expect(result).rejects.toMatchObject({ name: "AbortError" });
    try {
      await vi.waitFor(async () => expect(await h.commands()).toHaveLength(1), { timeout: 2000 });
    } finally {
      controller.abort();
      await rejection;
    }
    await h.assertReadOnly();
  });

  it("aborts a segment encoder after resolving its current binding", async () => {
    const h = await fixture("wait-segment");
    const controller = new AbortController();
    const result = h.read(segment, {}, controller.signal);
    const rejection = expect(result).rejects.toMatchObject({ name: "AbortError" });
    try {
      await vi.waitFor(async () => expect((await h.commands()).map(command => command.action))
        .toEqual(["resolve", "library_segment"]), { timeout: 2000 });
    } finally {
      controller.abort();
      await rejection;
    }
    expect(h.catalog.clip).toHaveBeenCalledTimes(1);
    await h.assertReadOnly();
  });
});
