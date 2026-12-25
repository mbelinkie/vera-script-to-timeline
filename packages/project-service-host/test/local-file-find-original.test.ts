import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, beforeEach, expect, it } from "vitest";

import { LocalFileStore } from "../src/local-file-store.js";
import { accountFixture } from "./account-fixture.js";

/** #592: a Stash clip with a trim, its file moved, through the running local service. */
const RESEARCH = "22222222-2222-4222-8222-222222222222";
const TRIM = { startFrame: 12, durationFrames: 20 };
// Nothing here waits on time. Starting the host and its database, encoding two videos and starting the host
// again are slow by themselves: on a busy machine the start alone took 8 of the default 10 seconds.
// The same limit as the test in local-files.test.ts that starts this host.
const SLOW = 30_000;
const picks: (string | null)[] = [];
let temp: string, whileChoosing: () => Promise<unknown>;
let h: Awaited<ReturnType<typeof accountFixture>>;
let proof: string;

interface Answer {
  error?: string; message?: string; cancelled?: boolean; undo?: string; token?: string;
  file?: { fileId: string; name: string; original: string }; files?: { fileId: string; name: string; original: string }[];
}
async function call(path: string, body?: unknown): Promise<{ status: number; body: Answer; text: string }> {
  const response = await fetch(`${h.origin}/authoring/projects/${h.projectId}/local-files${path}`, {
    method: body === undefined ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { Origin: h.origin, "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1", "X-VERA-Session": proof,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
  });
  const text = await response.text();
  // Whatever the outcome, no answer names a place on the disk.
  expect(text).not.toContain(temp);
  return { status: response.status, body: JSON.parse(text) as Answer, text };
}
const sha = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");
const script = () => h.documents.getDocument(h.projectId, h.actors.owner!);
const original = async () => (await call("")).body.files![0]!.original;

/** A clip in Stash, with a trim, that uses the added file. */
function withStashClip(fileId: string): ScriptDocumentV2 {
  const { document } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/visual-only-image-still-25fps-default.input.golden.json",
    import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const row = document.activeDraft.blocks[0]!;
  if (row.type !== "visual_only") throw new Error("Expected a visual row.");
  row.payload.pictureKind = "clip";
  row.payload.source = { kind: "media_reference", mediaReferenceId: fileId };
  row.visualOnlyTiming = { kind: "visual_only", selectedSourceRange: TRIM };
  const stashed = applyRowEditV2({ ...document, id: h.document.id, projectId: h.projectId }, document.rowEditRevision ?? 0,
    { kind: "stash_rows", rowIds: [row.id], bundleId: randomUUID() });
  if (!stashed.ok) throw new Error(JSON.stringify(stashed.diagnostics));
  return stashed.document;
}

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "vera-find-original-"));
  await mkdir(join(temp, "private"), { mode: 0o700 });
  await mkdir(join(temp, "elsewhere"));
  picks.length = 0;
  whileChoosing = () => Promise.resolve();
  const unused = () => Promise.reject(new Error("unused"));
  h = await accountFixture(false, undefined, undefined, { catalog: {
    projects: () => Promise.resolve([{ id: RESEARCH, name: "Synthetic research" }]), clips: () => Promise.resolve([]), clip: unused,
  } }, undefined, undefined, undefined, undefined, true, undefined, undefined, undefined, undefined, {
    store: new LocalFileStore(join(temp, "private")), tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    choose: async () => { await whileChoosing(); return picks.shift() ?? null; },
    registrar: { requireWriter: () => Promise.resolve(), register: () => Promise.resolve({ sourceId: RESEARCH }) },
  });
  const enrolled = await fetch(h.origin + "/authoring/session", { method: "POST", headers: { Origin: h.origin,
    "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1", "X-VERA-Launch": h.host.authoringLaunchCode! } });
  proof = ((await enrolled.json()) as { sessionProof: string }).sessionProof;
}, SLOW);
afterEach(async () => {
  await h.stop();
  await rm(temp, { recursive: true, force: true });
});

/** Adds a small video, saves the Stash clip, and moves the video to another folder. */
async function movedClip() {
  const make = (name: string, source: string) => {
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", `${source}=size=160x90:rate=25:duration=2`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", join(temp, name)]);
    return join(temp, name);
  };
  const first = make("ferry.mov", "testsrc"), other = make("other.mov", "testsrc2");
  const moved = join(temp, "elsewhere", "ferry.mov");
  picks.push(first);
  const { token } = (await call("/choose", {})).body;
  expect((await call("/check", { token })).status).toBe(200);
  const { fileId } = (await call("/add", { token, researchProjectId: RESEARCH })).body.file!;
  const { revision } = await script();
  await h.documents.putDocument(h.projectId, h.actors.owner!,
    { expectedRevision: revision, clientMutationId: randomUUID(), document: withStashClip(fileId) });
  const saved = await script();
  expect(saved.document.stash![0]!.rows[0]).toMatchObject({ visualOnlyTiming: { selectedSourceRange: TRIM },
    payload: { source: { mediaReferenceId: fileId } } });
  await rename(first, moved);
  expect(await original()).toBe("missing");
  return { fileId, first, moved, other, saved, relink: `/${fileId}/relink` };
}

it("restores a moved Stash clip with its identity and trim as one Undo, across reopening", async () => {
  const { fileId, first, moved, other, saved, relink } = await movedClip();
  const before = await sha(moved);

  // A different file with the same name, in the old place.
  await copyFile(other, first);
  picks.push(first);
  const wrong = await call(relink, {});
  expect(wrong).toMatchObject({ status: 409, body: { error: "content_mismatch",
    message: expect.stringContaining("Nothing changed") as string } });
  expect(wrong.body.undo).toBeUndefined();
  await expect.poll(original).toBe("missing");

  picks.push(moved);
  const found = await call(relink, {});
  expect(found).toMatchObject({ status: 200, body: { file: { fileId, original: "available" } } });
  // The clip's identity and trim were never touched, so there is no script edit to take back.
  expect(await script()).toEqual(saved);
  await h.restart();
  expect(await original()).toBe("available");
  expect(await script()).toEqual(saved);

  // One Undo, still there after reopening: the clip is as it was before, missing. No chooser opens.
  const { undo } = found.body;
  whileChoosing = () => Promise.reject(new Error("Undo must not open the chooser"));
  const undone = await call(relink + "/undo", { undo });
  expect(undone).toMatchObject({ status: 200, body: { file: { fileId, name: "ferry.mov" } } });
  await expect.poll(original).toBe("missing");
  await h.restart();
  await expect.poll(original).toBe("missing");
  // It works once, and what it hands back is the Redo.
  expect(await call(relink + "/undo", { undo })).toMatchObject({ status: 409, body: { error: "undo_expired" } });
  expect((await call(relink + "/undo", { undo: undone.body.undo })).status).toBe(200);
  expect(await original()).toBe("available");
  expect(await script()).toEqual(saved);
  expect(await sha(moved)).toBe(before);
}, SLOW);

it("lets only someone who may edit find a file or undo it, and takes no path", async () => {
  const { moved, relink } = await movedClip();
  const role = (name: "viewer" | "researcher" | "editor") =>
    h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, name);
  // Access lost while the Mac's window is open.
  whileChoosing = () => role("viewer");
  picks.push(moved);
  expect((await call(relink, {})).status).toBe(403);
  whileChoosing = () => Promise.resolve();
  await role("editor");
  expect(await original()).toBe("missing");
  picks.push(moved);
  const { undo } = (await call(relink, {})).body;
  for (const name of ["viewer", "researcher"] as const) {
    await role(name);
    expect((await call(relink + "/undo", { undo })).status, name).toBe(403);
  }
  await role("editor");
  for (const body of [{}, { undo, path: moved }, { undo: moved }, { undo: [undo] }]) {
    expect((await call(relink + "/undo", body)).status).toBe(400);
  }
  expect(await call(relink + "/undo", { undo: randomUUID() })).toMatchObject({ status: 409, body: { error: "undo_expired" } });
  expect(await original()).toBe("available");
}, SLOW);

it("undoes only the latest find", async () => {
  const { moved, relink } = await movedClip();
  const second = join(temp, "elsewhere", "renamed.mov");
  picks.push(moved);
  const first = (await call(relink, {})).body.undo;
  await rename(moved, second);
  picks.push(second);
  const latest = (await call(relink, {})).body.undo;
  expect((await call(relink + "/undo", { undo: first })).status).toBe(409);
  expect(await original()).toBe("available");
  expect((await call(relink + "/undo", { undo: latest })).body.file!.name).toBe("ferry.mov");
  expect(await original()).toBe("missing");
}, SLOW);
