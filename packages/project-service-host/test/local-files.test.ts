import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { copyFile, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ProjectAuthError } from "@vera/project-authorization";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkLocalFile, type CheckedLocalFile } from "../src/local-file-check.js";
import { createLocalFileAuthoring, isLocalFileRoute, localFilesFromEnvironment, type LocalFilesAccess } from "../src/local-file-authoring.js";
import { createLocalFileRegistrar } from "../src/local-file-research.js";
import { LocalFileStore } from "../src/local-file-store.js";
import { accountFixture } from "./account-fixture.js";

const tools = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
const never = new AbortController().signal;
const RESEARCH = "22222222-2222-4222-8222-222222222222";
let media: string;
const at = (name: string) => join(media, name);
const make = (...args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args]);
const sha = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");

beforeAll(async () => {
  // macOS reaches its temporary folder through a link; the app always checks the real folder.
  media = await mkdtemp(join(await realpath(tmpdir()), "vera-local-files-"));
  make("-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=2", "-f", "lavfi", "-i", "sine=duration=2",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", at("harbor.mov"));
  make("-i", at("harbor.mov"), "-c", "copy", at("harbor.mkv"));
  make("-f", "lavfi", "-i", "testsrc=size=64x48", "-frames:v", "1", at("still.png"));
  make("-f", "lavfi", "-i", "testsrc=size=64x48", "-frames:v", "1", at("photo.jpg"));
  make("-f", "lavfi", "-i", "sine=duration=1", at("tone.wav"));
  make("-f", "lavfi", "-i", "sine=duration=1", "-vn", at("voice.mp4"));
  await writeFile(at("notes.txt"), "not media");
  await writeFile(at("fake.mov"), "#EXTM3U\n/etc/passwd\n");
  await copyFile(at("harbor.mov"), at("cut-short.mov"));
  await truncate(at("cut-short.mov"), 3000);
});
afterAll(async () => { await rm(media, { recursive: true, force: true }); });

describe("checking the chosen file", () => {
  it("measures a video, a picture and a sound without changing the original", async () => {
    for (const [name, facts] of [
      ["harbor.mov", { kind: "video", format: "mov", width: 320, height: 180, frameCount: 50 }],
      ["harbor.mkv", { kind: "video", format: "mkv", frameCount: 50 }],
      ["still.png", { kind: "picture", format: "png", width: 64, height: 48 }],
      ["photo.jpg", { kind: "picture", format: "jpeg" }],
      ["tone.wav", { kind: "sound", format: "wav", durationMs: 1000 }],
      ["voice.mp4", { kind: "sound", format: "m4a" }],
    ] as const) {
      const before = { hash: await sha(at(name)), mtime: statSync(at(name)).mtimeMs };
      const { facts: found, derivatives } = await checkLocalFile(at(name), tools, never);
      expect(found, name).toMatchObject({ ...facts, sha256: before.hash, byteSize: statSync(at(name)).size });
      expect(Boolean(derivatives.thumbnail)).toBe(facts.kind !== "sound");
      expect(Boolean(derivatives.preview)).toBe(facts.kind !== "picture");
      expect({ hash: await sha(at(name)), mtime: statSync(at(name)).mtimeMs }).toEqual(before);
    }
  });

  it("stands a sideways camera photo up", async () => {
    const jpeg = await readFile(at("photo.jpg"));
    // A minimal Exif block: Orientation (0x0112) = 6.
    const exif = Buffer.from("4578696600004d4d002a00000008000101120003000000010006000000000000", "hex");
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif]);
    await writeFile(at("sideways.jpg"), Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]));
    const { facts, derivatives } = await checkLocalFile(at("sideways.jpg"), tools, never);
    expect(facts).toMatchObject({ width: 48, height: 64 });
    expect([derivatives.thumbnail!.readUInt32BE(16), derivatives.thumbnail!.readUInt32BE(20)]).toEqual([48, 64]);
  });

  it("reads every camera direction, whichever way this FFmpeg reports it", async () => {
    // Red in the top left corner only, so each turn and mirror puts it somewhere different.
    make("-f", "lavfi", "-i", "color=blue:size=64x48,drawbox=0:0:24:16:red:fill", "-frames:v", "1", at("corner.jpg"));
    const jpeg = await readFile(at("corner.jpg"));
    const corners = ["", "top left", "top right", "bottom right", "bottom left", "top left", "top right", "bottom right", "bottom left"];
    for (let orientation = 1; orientation <= 8; orientation += 1) {
      const exif = Buffer.from(`4578696600004d4d002a00000008000101120003000000010${orientation.toString(16).padStart(3, "0")}000000000000`, "hex");
      const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif]);
      await writeFile(at("turned.jpg"), Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]));
      const { facts, derivatives } = await checkLocalFile(at("turned.jpg"), tools, never);
      const [width, height] = orientation >= 5 ? [48, 64] : [64, 48];
      expect(facts, `orientation ${orientation}`).toMatchObject({ width, height });
      // The copy is already upright, and must not carry the note that would turn it again.
      expect(derivatives.thumbnail!.includes("eXIf")).toBe(false);
      await writeFile(at("turned.png"), derivatives.thumbnail!);
      const pixels = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", at("turned.png"), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      const red = (x: number, y: number) => pixels[(y * width + x) * 3]! > 128;
      const found = [["top left", 4, 4], ["top right", width - 5, 4], ["bottom left", 4, height - 5],
        ["bottom right", width - 5, height - 5]].filter(([, x, y]) => red(x as number, y as number)).map(([name]) => name);
      expect(found, `orientation ${orientation}`).toEqual([corners[orientation]]);
    }
  });

  it("makes a square-pixel preview no longer than the original, as Research requires", async () => {
    make("-i", at("harbor.mov"), "-vf", "scale=720:576,setsar=64/45", "-an", at("wide.mov"));
    const { facts, derivatives } = await checkLocalFile(at("wide.mov"), tools, never);
    expect(facts).toMatchObject({ width: 1024, height: 576 });
    await writeFile(at("wide-preview.mp4"), derivatives.preview!);
    const seen = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries",
      "stream=width,height,sample_aspect_ratio,duration", "-of", "csv=p=0", at("wide-preview.mp4")], { encoding: "utf8" });
    expect(seen).toContain("320,180,1:1");
    // Research allows a preview at most a tenth of a second longer than its original.
    expect(Number(seen.trim().split(",")[3])).toBeLessThanOrEqual(facts.durationMs! / 1000 + 0.1);
  });

  it("takes a phone's 10-bit video and makes an ordinary 8-bit thumbnail", async () => {
    make("-f", "lavfi", "-i", "testsrc2=size=720x720:rate=25:duration=1,noise=alls=40:allf=t",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le", at("ten-bit.mov"));
    const { facts, derivatives } = await checkLocalFile(at("ten-bit.mov"), tools, never);
    expect(facts).toMatchObject({ kind: "video", width: 720, height: 720 });
    // PNG header: bit depth, then colour type 2 (RGB).
    expect([...derivatives.thumbnail!.subarray(24, 26)]).toEqual([8, 2]);
  });

  it("refuses files that are not usable media, and links", async () => {
    await symlink(at("still.png"), at("link.png"));
    for (const [name, code] of [["notes.txt", "unsupported_file"], ["fake.mov", "unreadable_file"],
      ["cut-short.mov", "unreadable_file"], ["link.png", "original_missing"], ["absent.png", "original_missing"]]) {
      await expect(checkLocalFile(at(name!), tools, never), name).rejects.toMatchObject({ code });
    }
  });
});

async function harness() {
  const folder = await mkdtemp(join(media, "store-"));
  const picks: (string | null)[] = [];
  const registered: { title: string; file: CheckedLocalFile }[] = [];
  let chooserOpened = 0;
  const projectId = randomUUID();
  const state: { allowed: boolean; refusal?: "script_locked" } = { allowed: true };
  const access: LocalFilesAccess = {
    authorize: (_project, action) => state.refusal && action === "edit_document" ? Promise.reject(new ProjectAuthError(state.refusal, 403)) :
      state.allowed ? Promise.resolve() : Promise.reject(new ProjectAuthError("action_not_allowed", 403)),
    researchProjects: () => Promise.resolve([{ id: RESEARCH }]),
  };
  const store = new LocalFileStore(folder);
  const handler = createLocalFileAuthoring({ store, tools,
    choose: () => { chooserOpened += 1; return Promise.resolve(picks.shift() ?? null); },
    registrar: {
      requireWriter: () => Promise.resolve(),
      register: (_project, title, file) => { registered.push({ title, file }); return Promise.resolve({ sourceId: randomUUID() }); },
    } }, access);
  const call = async (path: string, body?: unknown) => {
    const url = `/projects/${projectId}/local-files${path}`;
    const response = await handler(new Request("http://127.0.0.1" + url, body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), url);
    const text = await response.clone().text();
    // Whatever the outcome, no answer names a place on the disk.
    expect(text).not.toContain(media);
    return { status: response.status, body: (response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null) as {
      token: string; error: string; message: string; alreadyAdded: boolean; cancelled: boolean;
      file: Record<string, unknown> & { fileId: string }; files: { fileId: string; original: string; name: string }[] } };
  };
  const add = async (path: string) => {
    picks.push(path);
    const { token } = (await call("/choose", {})).body;
    expect((await call("/check", { token })).status).toBe(200);
    return await call("/add", { token, researchProjectId: RESEARCH });
  };
  return { call, add, picks, registered, state, store, folder, projectId, opened: () => chooserOpened };
}

describe("adding a file", () => {
  it("chooses, checks, adds once, and lists it", async () => {
    const h = await harness();
    const first = await h.add(at("harbor.mov"));
    expect(first).toMatchObject({ status: 201, body: { alreadyAdded: false,
      file: { name: "harbor.mov", kind: "video", frameCount: 50, original: "available" } } });
    expect(h.registered[0]!.title).toBe("harbor");
    const again = await h.add(at("harbor.mov"));
    expect(again.body.alreadyAdded).toBe(true);
    expect(again.body.file.fileId).toBe(first.body.file.fileId);
    expect((await h.call("")).body.files).toHaveLength(1);
    const names = await readdir(join(h.folder, h.projectId));
    for (const name of names) expect(statSync(join(h.folder, h.projectId, name)).mode & 0o777).toBe(0o600);
    // Only the record and the small picture: never a copy of the original.
    expect(names.map((name) => name.split(".")[1]).sort()).toEqual(["json", "png"]);
  });

  it("never lets a request name a path", async () => {
    const h = await harness();
    for (const [path, body] of [
      ["/choose", { path: at("still.png") }], ["/check", { token: at("still.png") }],
      ["/check", { token: randomUUID(), path: at("still.png") }],
      ["/add", { token: randomUUID(), researchProjectId: RESEARCH, path: at("still.png") }], ["/choose", []], ["/choose", null],
    ] as const) expect((await h.call(path, body)).status, JSON.stringify(body)).toBe(400);
    expect(h.opened()).toBe(0);
    expect(isLocalFileRoute(`/projects/${h.projectId}/local-files/..%2Fsecret/thumbnail`, "GET")).toBe(false);
    expect((await h.call("/check", { token: randomUUID() })).body.error).toBe("choose_again");
  });

  it("refuses someone who may not edit, before the chooser opens and after it closes", async () => {
    const h = await harness();
    h.state.allowed = false;
    for (const path of ["/choose", "/check", "/add", "/discard", `/${randomUUID()}/relink`]) {
      expect((await h.call(path, {})).status).toBe(403);
    }
    expect(h.opened()).toBe(0);
    h.state.allowed = true;
    h.picks.push(at("still.png"));
    const { token } = (await h.call("/choose", {})).body;
    await h.call("/check", { token });
    h.state.allowed = false;
    expect((await h.call("/add", { token, researchProjectId: RESEARCH })).status).toBe(403);
    expect(h.registered).toHaveLength(0);
  });

  it("refuses an Editor while the script is locked, says why, and still lists the files (#2046)", async () => {
    const h = await harness();
    h.state.refusal = "script_locked";
    for (const path of ["/choose", "/check", "/add", "/discard", `/${randomUUID()}/relink`, `/${randomUUID()}/relink/undo`]) {
      expect(await h.call(path, {}), path).toMatchObject({ status: 403,
        body: { error: "script_locked", message: "The script is locked. You can read and comment." } });
    }
    expect(h.opened()).toBe(0);
    expect((await h.call("")).status).toBe(200);
  });

  it("adds nothing after Cancel, before the check, to another Research project, or once the file changed", async () => {
    const h = await harness();
    expect((await h.call("/choose", {})).body.cancelled).toBe(true);
    const moving = at("moving.png");
    await copyFile(at("still.png"), moving);
    h.picks.push(moving);
    const { token } = (await h.call("/choose", {})).body;
    expect((await h.call("/add", { token, researchProjectId: RESEARCH })).body.error).toBe("choose_again");
    await h.call("/check", { token });
    expect((await h.call("/add", { token, researchProjectId: randomUUID() })).status).toBe(403);
    await copyFile(at("photo.jpg"), moving);
    expect((await h.call("/add", { token, researchProjectId: RESEARCH })).body.error).toBe("file_changed");
    expect(h.registered).toHaveLength(0);
    expect((await h.call("")).body.files).toEqual([]);
  });

  it("finds a moved original by its content alone", async () => {
    const h = await harness();
    const original = at("ferry.png"), moved = at("ferry renamed.png");
    await copyFile(at("still.png"), original);
    const { fileId } = (await h.add(original)).body.file;
    await rename(original, moved);
    expect((await h.call("")).body.files[0]).toMatchObject({ fileId, original: "missing" });
    // Same name, different content.
    await copyFile(at("sideways.jpg"), original);
    h.picks.push(original);
    expect((await h.call(`/${fileId}/relink`, {})).body).toMatchObject({ error: "content_mismatch",
      message: expect.stringContaining("Nothing changed") as string });
    await expect.poll(async () => (await h.call("")).body.files[0]!.original).toBe("missing");
    h.picks.push(moved);
    expect((await h.call(`/${fileId}/relink`, {})).body.file).toMatchObject({ fileId, name: "ferry renamed.png", original: "available" });
    // Touched but unchanged: its content still proves it, without a new choice.
    await utimes(moved, new Date(), new Date(0));
    await expect.poll(async () => (await h.call("")).body.files[0]!.original).toBe("available");
    // A host restart reads the same record.
    expect(await new LocalFileStore(h.folder).get(h.projectId, fileId)).toMatchObject({ path: expect.stringContaining("renamed") as string });
  });

  it("offers Find original when the file is still named but can no longer be read", async () => {
    const h = await harness();
    const original = at("emptied.png");
    await copyFile(at("still.png"), original);
    await h.add(original);
    await truncate(original, 0);
    await expect.poll(async () => (await h.call("")).body.files[0]!.original).toBe("missing");
  });

  it("stays out of the account pilot, even on a computer that has it", async () => {
    let opened = 0;
    const root = await mkdtemp(join(media, "pilot-"));
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false, undefined,
      undefined, undefined, undefined, {
      store: new LocalFileStore(root), tools, choose: () => { opened += 1; return Promise.resolve(at("still.png")); },
      registrar: { requireWriter: () => Promise.resolve(), register: () => Promise.resolve({ sourceId: randomUUID() }) },
    });
    try {
      const base = `/authoring/projects/${h.projectId}`;
      // The same request shape is accepted for the script itself, so the refusals below are about local files.
      expect((await h.request(base + "/document", "editor")).status).toBe(200);
      const answers = await Promise.all([h.request(base + "/local-files", "editor"),
        h.request(base + "/local-files/choose", "editor", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })]);
      for (const answer of answers) expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(opened).toBe(0);
    } finally { await h.stop(); }
  }, 30_000);

  it("says it is switched off without a Mac install", async () => {
    const handler = createLocalFileAuthoring(undefined, undefined);
    const base = `/projects/${randomUUID()}/local-files`;
    expect(await (await handler(new Request("http://127.0.0.1/"), base)).json()).toEqual({ available: false });
    expect((await handler(new Request("http://127.0.0.1/", { method: "POST" }), base + "/choose")).status).toBe(503);
    const identity = at("identity.json");
    await writeFile(identity, "{}");
    const env = { VERA_RESEARCH_BEARER: "synthetic" };
    expect(localFilesFromEnvironment(env, identity, "vera_stt_qa_x", [], "linux")).toBeUndefined();
    expect(localFilesFromEnvironment({}, identity, "vera_stt_qa_x", [], "darwin")).toBeUndefined();
    expect(localFilesFromEnvironment(env, identity, "vera_stt_qa_x", [], "darwin")).toBeDefined();
    expect(localFilesFromEnvironment(env, identity, "vera_stt_qa_x", [media], "darwin")).toBeUndefined();
    mkdirSync(at("local-files-vera_stt_qa_open"), { mode: 0o755 });
    expect(localFilesFromEnvironment(env, identity, "vera_stt_qa_open", [], "darwin")).toBeUndefined();
  });
});

describe("registering with Research", () => {
  it("sends identity and small copies, never the location, and checks the answer", async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    let answer: (body: Record<string, unknown>) => Response;
    const registrar = createLocalFileRegistrar({ bearer: "synthetic", request: (url, init) => {
      const body = JSON.parse(init!.body as string) as Record<string, unknown>;
      sent.push({ url: url as string, body });
      return Promise.resolve(answer(body));
    } });
    const file = await checkLocalFile(at("harbor.mov"), tools, never);
    const source = (body: Record<string, unknown>) => ({ id: randomUUID(), projectId: RESEARCH, kind: "local_video", details: { localFile: body.identity } });
    answer = (body) => Response.json(source(body), { status: 201 });
    await registrar.register(RESEARCH, "harbor", file, never);
    expect(sent[0]!.url).toBe(`http://127.0.0.1:43111/api/projects/${RESEARCH}/local-files`);
    expect(JSON.stringify(sent[0]!.body)).not.toContain(media);
    answer = (body) => Response.json({ ...source(body), details: { localFile: { sha256: "0".repeat(64), byteSize: 1 } } });
    await expect(registrar.register(RESEARCH, "harbor", file, never)).rejects.toMatchObject({ code: "research_unavailable" });
    for (const [status, code] of [[403, "research_forbidden"], [422, "research_refused"], [500, "research_unavailable"]] as const) {
      answer = () => new Response(null, { status });
      await expect(registrar.register(RESEARCH, "harbor", file, never)).rejects.toMatchObject({ code });
    }
    expect(() => createLocalFileRegistrar({ bearer: "synthetic", url: "https://research.example" })).toThrow();
  });
});
