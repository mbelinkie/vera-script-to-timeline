import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { presenterEdit } from "@vera/contracts/presenter-edit";
import type { NarrationBlockV2, PresenterAnalysisSubmissionV1, PresenterAnalysisV1, PresenterRecordingsV1,
  ScriptDocumentV2 } from "@vera/contracts/v2";
import { MAX_PROJECT_API_BODY_BYTES } from "@vera/project-documents";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { nudgedAnalysis, type PresenterImport, presenterScriptInput } from "../src/presenter-import.js";
import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });
vi.mock(import("node:fs"), async (load) => {
  const actual = await load();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");
const worker = fileURLToPath(new URL("./presenter-import-worker.py", import.meta.url));
const LINES = ["The gate opened at dawn. Nobody came back.", "We never found out why."];

type View = Awaited<ReturnType<PresenterImport["view"]>> & { chosen?: { added: number; alreadyListed: string[] } };
type FileView = View["files"][number];

/** Two rows: the first covered by a picture, the second on camera. */
function twoRows(document: ScriptDocumentV2, lines: readonly string[] = LINES): void {
  const first = document.activeDraft.blocks[0] as NarrationBlockV2;
  const second = structuredClone(first);
  Object.assign(second, { id: randomUUID(), orderKey: "zz" });
  second.primaryVisualSequence!.id = randomUUID();
  second.primaryVisualSequence!.slots = [{ id: randomUUID(), kind: "content", relation: { kind: "base" },
    boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
    playoutPolicy: "match_structural_interval", version: 1 }];
  [first, second].forEach((row, index) => {
    const token = row.tokens[0]!;
    row.text = lines[index]!;
    row.tokens = [...row.text.matchAll(/\S+/gu)].map((word, at) => ({ ...token,
      id: at || index ? randomUUID() : token.id, value: word[0], startOffset: word.index, endOffset: word.index + word[0].length }));
  });
  document.activeDraft.blocks.push(second);
}

let media: string;
const ffmpeg = (...args: string[]) => { execFileSync("ffmpeg", ["-v", "error", "-y", ...args]); };
/** Loud and silent stretches, first loud at 2.5 seconds; never the same twice. */
const noise = (seconds: number, seed: number) => ["-f", "lavfi", "-i",
  `anoisesrc=d=${seconds}:r=48000:a=0.3:seed=${seed},volume=0:enable='lt(t,2.5)+gt(mod(t,3),2.4)'`];
const picture = (seconds: number) => ["-f", "lavfi", "-i", `color=s=64x36:r=25:d=${seconds}`];
const encoded = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-shortest",
  "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];

beforeAll(async () => {
  media = await realpath(await mkdtemp(join(tmpdir(), "vera-1966-media-")));
  const at = (name: string) => join(media, name);
  ffmpeg(...noise(20, 5), at("ZOOM0001.wav"));
  // The recorder started half a second before the camera.
  ffmpeg(...picture(19), "-ss", "0.5", "-i", at("ZOOM0001.wav"), "-t", "19", ...encoded, at("A001.mov"));
  ffmpeg(...picture(26), ...noise(26, 77), ...encoded, at("other day.mov"));
  ffmpeg(...noise(14, 31), at("pickups.wav"));
  await writeFile(at("damaged.mov"), "this is not a recording");
});
afterAll(async () => { await rm(media, { recursive: true, force: true }); });

async function importHost(edit: (document: ScriptDocumentV2) => void = twoRows, localIdentity = true) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "vera-1966-")));
  const root = join(directory, "imports"), originals = join(directory, "shoot");
  await mkdir(root, { mode: 0o700 });
  await mkdir(originals);
  vi.stubEnv("VERA_TEST_ENGINES", directory);
  vi.stubEnv("OPENROUTER_API_KEY", "stand-in"); // The worker refuses to run if it is passed on.
  let picked: string[] = [];
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, localIdentity, undefined, undefined, undefined, undefined, undefined, undefined, {
    imports: { root, python, cwd: repository, worker: [worker], chooseFiles: () => Promise.resolve(picked) }, edit });
  const base = `${h.origin}/v1/projects/${h.projectId}`;
  const call = (path: string, who = "editor", body?: object | "POST") => fetch(base + path, {
    headers: { authorization: h.bearers[who]!, ...(typeof body === "object" && { "content-type": "application/json" }) },
    ...(body && { method: "POST" }), ...(typeof body === "object" && { body: JSON.stringify(body) }) });
  const json = async <T>(response: Promise<Response>) => {
    const answer = await response, text = await answer.text();
    expect(answer.status, text).toBe(200);
    // Nothing the page or the catalogue is told may say where a file is.
    expect(text).not.toContain(directory);
    return JSON.parse(text) as T;
  };
  const view = () => json<View>(call("/presenter-import"));
  const act = (action: string, body: object | "POST" = "POST") => json<View>(call("/presenter-import/" + action, "editor", body));
  const pick = async (...names: string[]) => {
    for (const name of names) if (!existsSync(join(originals, name))) await copyFile(join(media, name), join(originals, name));
    picked = names.map((name) => join(originals, name));
    return await act("choose");
  };
  const named = (from: View, name: string): FileView => from.files.find((file) => file.name === name)!;
  /** An unexpected failure says why. */
  const statusOf = (file?: FileView) => file?.status === "failed" ? `failed: ${file.reason}` : file?.status;
  /** Waits until each named file has the given status. */
  const until = async (expected: Record<string, string>) => {
    let last!: View;
    await expect.poll(async () => {
      last = await view();
      return Object.fromEntries(Object.keys(expected).map((name) => [name, statusOf(named(last, name))]));
    }, { timeout: 90_000, interval: 100 }).toEqual(expected);
    return last;
  };
  const catalogue = () => json<PresenterRecordingsV1>(call("/presenter-recordings"));
  const analysis = (id: string) => json<PresenterAnalysisV1>(call("/presenter-recordings/analyses/" + id));
  const runs = () => existsSync(join(directory, "runs")) ? readFileSync(join(directory, "runs"), "utf8").trim().split("\n").length : 0;
  /** The stand-in engine's process, once it has started waiting. */
  const engine = async () => {
    await expect.poll(() => existsSync(join(directory, "engine.pid")) && readFileSync(join(directory, "engine.pid"), "utf8") !== "",
      { timeout: 60_000 }).toBe(true);
    return Number(readFileSync(join(directory, "engine.pid"), "utf8"));
  };
  const hang = async (on: boolean) => {
    if (on) await writeFile(join(directory, "hang"), "");
    else await rm(join(directory, "hang"));
  };
  /** Makes the stand-in engines hear the first line this many times. */
  const reads = (count: number) => writeFile(join(directory, "takes"), String(count));
  return { h, base, root, originals, reads, call, act, pick, view, named, until, catalogue, analysis, runs, engine, hang,
    stop: async () => { await h.stop(); vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); } };
}

/** Gone, or finished and not yet collected by the system. */
const ended = (pid: number) => {
  try { return /^\s*Z/u.test(execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" })); } catch { return true; }
};
const fingerprint = async (path: string) => {
  const { mtimeMs, size, ino } = await stat(path);
  return { mtimeMs, size, ino, sha256: createHash("sha256").update(await readFile(path)).digest("hex") };
};
const readingIds = ({ takes }: PresenterAnalysisV1) => takes.flatMap(({ readings }) => readings.map(({ readingId }) => readingId));

it("lists what it finds while one file is unreadable, one matches nothing and one needs its sync checked", async () => {
  const t = await importHost();
  try {
    const first = await t.pick("damaged.mov", "A001.mov", "ZOOM0001.wav", "other day.mov");
    expect(first.chosen).toEqual({ added: 4, alreadyListed: [] });
    const originals = await Promise.all(["A001.mov", "ZOOM0001.wav", "other day.mov"].map((name) => fingerprint(join(t.originals, name))));
    let view = await t.until({ "damaged.mov": "cant_read", "A001.mov": "done", "ZOOM0001.wav": "done", "other day.mov": "check_sync" });
    expect(t.named(view, "damaged.mov").reason).toBe("unreadable");
    expect(t.named(view, "ZOOM0001.wav").role).toBe("separate_sound");
    const clip = t.named(view, "A001.mov");
    expect(clip).toMatchObject({ available: true, sync: { state: "paired", soundName: "ZOOM0001.wav", frameRate: "25/1" }, published: { takes: 1 } });
    expect(clip.sync!.offsetMs).toBeCloseTo(500, 0);
    expect(clip.previewProblem).toBeNull();
    expect(view.remainingBasis).toBe("this_project");

    // Only the finished recording is listed, against this script's own words.
    const listed = await t.catalogue();
    expect(listed.recordings.map(({ file }) => file.name)).toEqual(["A001.mov"]);
    const published = await t.analysis(clip.published!.analysisId);
    expect(published.sentences.map(({ words }) => words.map(({ text }) => text).join(" ")))
      .toEqual(["The gate opened at dawn.", "Nobody came back.", "We never found out why."]);
    expect(published.takes[0]!.readings.map(({ words }) => new Set(words.map(({ camera }) => camera)))).toEqual([new Set(["off"]), new Set(["off"])]);

    // Nothing in the script was said in this one, whichever sound it uses.
    const other = t.named(view, "other day.mov");
    await t.act(`files/${other.fileId}/sync`, { sound: "camera", nudgeFrames: 0, syncVersion: other.sync!.version });
    await t.until({ "other day.mov": "not_matched" });
    expect((await t.catalogue()).recordings).toHaveLength(1);
    expect((await t.act(`files/${other.fileId}/remove`)).files.some(file => file.fileId === other.fileId)).toBe(false);

    // Each file has its own way on: this one was replaced and tried again.
    const damaged = t.named(view, "damaged.mov");
    ffmpeg("-i", join(media, "A001.mov"), "-t", "15", ...encoded, join(t.originals, "damaged.mov"));
    await t.act(`files/${damaged.fileId}/retry`);
    view = await t.until({ "damaged.mov": "done" });
    expect((await t.catalogue()).recordings.map(({ file }) => file.name)).toEqual(["A001.mov", "damaged.mov"]);

    // Originals were read where they are, and nothing here is one of them.
    expect(await Promise.all(["A001.mov", "ZOOM0001.wav", "other day.mov"].map((name) => fingerprint(join(t.originals, name))))).toEqual(originals);
    const written = readdirSync(t.root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => createHash("sha256").update(readFileSync(join(entry.parentPath, entry.name))).digest("hex"));
    expect(written.length).toBeGreaterThan(5);
    for (const { sha256 } of originals) expect(written).not.toContain(sha256);
    await t.h.restart();
    expect((await t.view()).files.some(file => file.fileId === other.fileId)).toBe(false);
  } finally { await t.stop(); }
});

it("lists the takes from a later paired clip once, keeping the sound analysis addressable", async () => {
  const t = await importHost();
  try {
    await t.pick("ZOOM0001.wav");
    const sound = t.named(await t.until({ "ZOOM0001.wav": "done" }), "ZOOM0001.wav");
    const { document } = await t.h.documents.getDocument(t.h.projectId, t.h.actors.owner!);
    const rows = async () => {
      const { recordings } = await t.catalogue();
      const analyses = await Promise.all(recordings.map(({ latestAnalysisId }) => t.analysis(latestAnalysisId)));
      return presenterEdit(document, { recordings, analyses }).rows;
    };
    expect((await rows())[0]!.takes.map(({ recordingId }) => recordingId)).toEqual([sound.published!.recordingId]);

    await t.pick("A001.mov", "ZOOM0001.wav");
    const clip = t.named(await t.until({ "A001.mov": "done" }), "A001.mov");
    expect(clip.sync).toMatchObject({ state: "paired", soundFileId: sound.fileId });
    const expected = [clip.published!.recordingId];
    expect((await rows())[0]!.takes.map(({ recordingId }) => recordingId)).toEqual(expected);
    await t.h.restart();
    expect((await rows())[0]!.takes.map(({ recordingId }) => recordingId)).toEqual(expected);
    expect((await t.analysis(sound.published!.analysisId)).takes).toHaveLength(1);
  } finally { await t.stop(); }
});

it("clears the saved sound-only shortlist entry using the paired clip take", async () => {
  const t = await importHost();
  try {
    await t.pick("ZOOM0001.wav");
    const sound = t.named(await t.until({ "ZOOM0001.wav": "done" }), "ZOOM0001.wav");
    const { document } = await t.h.documents.getDocument(t.h.projectId, t.h.actors.owner!);
    const rowId = document.activeDraft.blocks[0]!.id;
    const soundTakeId = (await t.analysis(sound.published!.analysisId)).takes[0]!.takeId;
    const session = await t.h.request("/authoring/session", "editor", {
      method: "POST", headers: { "x-vera-launch": t.h.host.authoringLaunchCode! },
    });
    expect(session.status).toBe(200);
    const { sessionProof } = await session.json() as { sessionProof: string };
    const shortlist = async (current: ScriptDocumentV2, takeId: string, shortlisted: boolean) => {
      const response = await t.h.request("/authoring/command", "editor", {
        method: "POST", headers: { "content-type": "application/json", "x-vera-session": sessionProof },
        body: JSON.stringify({ document: current, expectedRowEditRevision: current.rowEditRevision ?? 0,
          command: { kind: "edit_presenter_choices", changes: [{ kind: "set_shortlist", rowId, takeId, shortlisted }] } }),
      });
      const result = await response.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return result.document;
    };
    const listed = await shortlist(document, soundTakeId, true);
    expect((listed.activeDraft.blocks[0] as NarrationBlockV2).presenterShortlist).toEqual([{ id: soundTakeId }]);

    await t.pick("A001.mov", "ZOOM0001.wav");
    const clip = t.named(await t.until({ "A001.mov": "done" }), "A001.mov");
    const { recordings } = await t.catalogue();
    const analyses = await Promise.all(recordings.map(({ latestAnalysisId }) => t.analysis(latestAnalysisId)));
    const clipTakeId = (await t.analysis(clip.published!.analysisId)).takes[0]!.takeId;
    const takes = { recordings, analyses };
    expect(presenterEdit(listed, takes).rows[0]!.takes).toMatchObject([{ takeId: clipTakeId, shortlisted: true }]);
    const cleared = await shortlist(listed, clipTakeId, false);
    expect((cleared.activeDraft.blocks[0] as NarrationBlockV2).presenterShortlist).toBeUndefined();
    expect(presenterEdit(cleared, takes).rows[0]!.takes).toMatchObject([{ takeId: clipTakeId, shortlisted: false }]);
  } finally { await t.stop(); }
});

it.each([
  ["pickups.wav", ["sound"]],
  ["A001.mov", ["a".repeat(64), "audio", "bundles"]],
] as const)("cleans unfinished previews after cancelling %s during preparation", async (name, previewPath) => {
  const t = await importHost();
  try {
    const parent = join(t.root, t.h.projectId, "previews", ...previewPath);
    const finished = join(parent, "b".repeat(32), "audio.m4a");
    await mkdir(join(finished, ".."), { recursive: true });
    await writeFile(finished, "finished preview");
    await writeFile(join(t.root, "..", "hang-prepare"), "");
    await t.pick(name);
    await t.until({ [name]: "preparing" });
    const marker = join(t.root, "..", "prepare.json");
    await expect.poll(() => existsSync(marker), { timeout: 30_000 }).toBe(true);
    const { pending, pid } = JSON.parse(await readFile(marker, "utf8")) as { pending: string; pid: number };
    const neighbor = join(pending, "..", `.pending-${randomUUID()}-${process.pid}-other`);
    await mkdir(neighbor);
    expect(await readFile(join(pending, "samples.wav"), "utf8")).toBe("unfinished decoded speech");
    expect(t.named(await t.act("cancel"), name).status).toBe("cancelled");
    await expect.poll(() => existsSync(pending), { timeout: 15_000 }).toBe(false);
    expect(ended(pid)).toBe(true);
    expect(existsSync(neighbor)).toBe(true);
    expect(await readFile(finished, "utf8")).toBe("finished preview");
  } finally { await t.stop(); }
});

it("removes a stopped worker's unfinished preview when the service starts", async () => {
  const t = await importHost();
  try {
    await t.pick("damaged.mov");
    await t.until({ "damaged.mov": "cant_read" });
    await t.h.host.stop();
    const parent = join(t.root, t.h.projectId, "previews", "sound");
    const pending = join(parent, ".pending-leftover");
    const active = join(parent, `.pending-${randomUUID()}-${process.pid}-active`);
    for (const folder of [pending, active]) {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "samples.wav"), "unfinished decoded speech");
    }
    await t.h.restart();
    expect(existsSync(pending)).toBe(false);
    expect(existsSync(active)).toBe(true);
  } finally { await t.stop(); }
});

it("recognizes an unchanged original after its modification time changes", async () => {
  const t = await importHost();
  try {
    await t.pick("pickups.wav");
    const original = join(t.originals, "pickups.wav");
    const before = t.named(await t.until({ "pickups.wav": "done" }), "pickups.wav");
    const { atime, mtimeMs } = await stat(original);
    await utimes(original, atime, new Date(mtimeMs + 10_000));
    const touched = await fingerprint(original);
    expect(touched.mtimeMs).not.toBe(mtimeMs);
    expect(t.named(await t.view(), "pickups.wav")).toMatchObject({ available: true, published: before.published });

    const edited = await readFile(original);
    edited[edited.length - 1] = edited[edited.length - 1]! ^ 1;
    await writeFile(original, edited);
    await utimes(original, atime, new Date(touched.mtimeMs));
    expect(t.named(await t.view(), "pickups.wav").available).toBe(false);
    expect(t.runs()).toBe(1);
  } finally { await t.stop(); }
});

it("retries the original's checksum after a temporary read error", async () => {
  const t = await importHost();
  try {
    await t.pick("pickups.wav");
    const before = t.named(await t.until({ "pickups.wav": "done" }), "pickups.wav");
    const original = join(t.originals, "pickups.wav");
    const { atime, mtimeMs } = await stat(original);
    await utimes(original, atime, new Date(mtimeMs + 10_000));
    await t.h.restart();

    const read = vi.mocked(createReadStream);
    read.mockImplementationOnce(() => {
      const stream = new Readable({ read() { this.destroy(Object.assign(new Error("Temporary read error"), { code: "EIO" })); } });
      return stream as ReturnType<typeof createReadStream>;
    });
    expect(t.named(await t.view(), "pickups.wav").available).toBe(false);
    expect(t.named(await t.view(), "pickups.wav")).toMatchObject({ available: true, published: before.published });
    expect(t.runs()).toBe(1);
  } finally {
    vi.mocked(createReadStream).mockReset();
    await t.stop();
  }
});

it("moves the sound without touching a choice, and can go back", async () => {
  const t = await importHost();
  try {
    await t.pick("A001.mov", "ZOOM0001.wav");
    const clip = t.named(await t.until({ "A001.mov": "done" }), "A001.mov");
    const before = await t.analysis(clip.published!.analysisId);
    const script = await t.h.documents.getDocument(t.h.projectId, t.h.actors.owner!);
    let syncVersion = clip.sync!.version;
    const nudge = async (nudgeFrames: number) => {
      await t.act(`files/${clip.fileId}/sync`, { sound: "separate", nudgeFrames, syncVersion });
      const { published, sync } = t.named(await t.until({ "A001.mov": "done" }), "A001.mov");
      syncVersion = sync!.version;
      const { recordings } = await t.catalogue();
      expect(recordings).toHaveLength(1);
      expect(recordings[0]!.latestAnalysisId).toBe(published!.analysisId);
      return await t.analysis(published!.analysisId);
    };
    const moved = await nudge(3);
    expect(moved.recordings[0].sync.offsetMs).toBeCloseTo(before.recordings[0].sync.offsetMs! - 120, 6);
    expect(readingIds(moved)).toEqual(readingIds(before));
    expect(moved.takes[0]!.takeId).toBe(before.takes[0]!.takeId);
    const [was, is] = [before, moved].map(({ takes }) => takes[0]!.readings[0]!.cut!);
    expect([is!.startFrame, is!.endFrame]).toEqual([was!.startFrame + 3, was!.endFrame + 3]);

    // Going back is in force again, although the catalogue has seen it before.
    const back = await nudge(0);
    expect(back.recordings[0].sync).toEqual(before.recordings[0].sync);
    expect(back.takes).toEqual(before.takes);
    expect(await t.h.documents.getDocument(t.h.projectId, t.h.actors.owner!)).toEqual(script);
    expect(t.runs()).toBe(1); // Nothing was recognised again.
    const far = await t.call(`/presenter-import/files/${clip.fileId}/sync`, "editor", { sound: "separate", nudgeFrames: -200, syncVersion });
    expect([far.status, await far.json()]).toEqual([409, { error: "nudge_out_of_range" }]);

    // The camera's own sound means listening again, and the pairing is still on record.
    await t.act(`files/${clip.fileId}/sync`, { sound: "camera", nudgeFrames: 0, syncVersion });
    await t.until({ "A001.mov": "done" });
    expect(t.runs()).toBe(2);
    expect((await t.catalogue()).recordings[0]).toMatchObject({ sync: { state: "own_sound", offsetMs: null }, separateSound: { name: "ZOOM0001.wav" } });
  } finally { await t.stop(); }
});

it("stops the speech engines on cancel, and carries on after a restart without redoing or relisting", async () => {
  const t = await importHost();
  try {
    await t.pick("A001.mov", "ZOOM0001.wav");
    const done = t.named(await t.until({ "A001.mov": "done" }), "A001.mov");
    expect(t.runs()).toBe(1);

    // With a clip in the list it might be that clip's sound, so VERA asks first.
    await t.pick("pickups.wav");
    const asked = t.named(await t.until({ "pickups.wav": "unused_sound" }), "pickups.wav");
    await t.hang(true);
    await t.act(`files/${asked.fileId}/use-as-recording`);
    const cancelled = await t.engine();
    await t.until({ "pickups.wav": "finding_takes" });
    const { fileId } = t.named(await t.view(), "pickups.wav");
    const finding = join(t.root, t.h.projectId, fileId, "finding");
    expect(readdirSync(finding, { recursive: true }).some((path) => String(path).endsWith(".wav"))).toBe(true);
    expect(t.named(await t.act("cancel"), "pickups.wav").status).toBe("cancelled");
    await expect.poll(() => ended(cancelled)).toBe(true);
    await expect.poll(() => existsSync(finding), { timeout: 2_000 }).toBe(false);
    expect(t.named(await t.view(), "A001.mov")).toMatchObject({ status: "done", published: done.published });

    await rm(join(t.root, "..", "engine.pid"));
    await t.act(`files/${fileId}/retry`);
    const interrupted = await t.engine();
    const list = join(t.root, t.h.projectId, "import.json");
    await t.hang(false);
    await t.h.restart();
    expect(ended(interrupted)).toBe(true);
    const view = await t.until({ "A001.mov": "done", "ZOOM0001.wav": "done", "pickups.wav": "done" });
    expect(t.named(view, "A001.mov").published).toEqual(done.published);
    expect(t.runs()).toBe(2);
    let listed = await t.catalogue();
    expect(listed.recordings.map(({ file, frameRate, hasPicture }) => [file.name, frameRate, hasPicture]))
      .toEqual([["A001.mov", "25/1", true], ["pickups.wav", "24000/1001", false]]);
    expect(listed.analyses).toHaveLength(2);

    // As if it stopped after publishing but before writing that down.
    const saved = JSON.parse(readFileSync(list, "utf8")) as { files: { name: string; stage: string; published: unknown }[] };
    Object.assign(saved.files.find(({ name }) => name === "pickups.wav")!, { stage: "publish", published: null });
    await t.h.host.stop();
    await writeFile(list, JSON.stringify(saved));
    await t.h.restart();
    expect(t.named(await t.until({ "pickups.wav": "done" }), "pickups.wav").published).toEqual(t.named(view, "pickups.wav").published);
    listed = await t.catalogue();
    expect([listed.recordings.length, listed.analyses.length, t.runs()]).toEqual([2, 2, 2]);

    // The same recording under another name, and again under its own, is listed once.
    await copyFile(join(t.originals, "pickups.wav"), join(t.originals, "copy.wav"));
    expect((await t.pick("copy.wav", "A001.mov")).chosen).toEqual({ added: 1, alreadyListed: ["A001.mov"] });
    await expect.poll(async () => (await t.view()).files.map(({ name }) => name)).toEqual(["A001.mov", "ZOOM0001.wav", "pickups.wav"]);
    await rename(join(t.originals, "A001.mov"), join(t.originals, "elsewhere.mov"));
    expect(t.named(await t.view(), "A001.mov").available).toBe(false);
    expect((await t.catalogue()).recordings).toHaveLength(2);
  } finally { await t.stop(); }
});

it("never settles for the camera's sound when the sound chosen with it was lost, late or already listed", async () => {
  const t = await importHost();
  try {
    await writeFile(join(t.originals, "ZOOM0001.wav"), "still copying");
    await t.pick("A001.mov", "ZOOM0001.wav");
    let view = await t.until({ "A001.mov": "check_sync", "ZOOM0001.wav": "cant_read" });
    expect(t.named(view, "A001.mov").reason).toBe("sound_unavailable");
    expect((await t.catalogue()).recordings).toEqual([]);

    // The sound arrives on its own, and is not taken for a recording.
    await copyFile(join(media, "ZOOM0001.wav"), join(t.originals, "ZOOM0001.wav"));
    expect((await t.pick("ZOOM0001.wav")).chosen).toEqual({ added: 0, alreadyListed: ["ZOOM0001.wav"] });
    await t.until({ "ZOOM0001.wav": "waiting" });
    await expect.poll(async () => t.named(await t.view(), "ZOOM0001.wav").kind).toBe("sound");
    await t.act(`files/${t.named(view, "A001.mov").fileId}/retry`);
    await t.until({ "A001.mov": "done", "ZOOM0001.wav": "done" });

    // One sound file serves another clip chosen with it later.
    ffmpeg("-i", join(media, "A001.mov"), "-t", "16", ...encoded, join(t.originals, "A002.mov"));
    expect((await t.pick("A002.mov", "ZOOM0001.wav")).chosen).toEqual({ added: 1, alreadyListed: ["ZOOM0001.wav"] });
    view = await t.until({ "A002.mov": "done" });
    expect(t.named(view, "A002.mov").sync).toMatchObject({ state: "paired", soundName: "ZOOM0001.wav" });
    expect((await t.catalogue()).recordings.map(({ file, sync }) => [file.name, sync.state]))
      .toEqual([["A001.mov", "paired"], ["A002.mov", "paired"]]);
  } finally { await t.stop(); }
});

it("reads sound-only recordings without asking, even when one is added while another is being prepared", async () => {
  const t = await importHost();
  try {
    await t.pick("pickups.wav");
    await t.until({ "pickups.wav": "done" });
    await copyFile(join(media, "ZOOM0001.wav"), join(t.originals, "ZOOM0001.wav"));
    // The moment after the first was prepared, with the second listed but not looked at yet.
    const list = join(t.root, t.h.projectId, "import.json");
    const saved = JSON.parse(readFileSync(list, "utf8")) as { files: Record<string, unknown>[] };
    const [first] = saved.files, path = join(t.originals, "ZOOM0001.wav"), { size, mtimeMs } = await stat(path);
    Object.assign(first!, { stage: "pair", role: null, analysed: null, published: null });
    saved.files.push({ ...first, fileId: randomUUID(), pickIds: [randomUUID()], path, name: "ZOOM0001.wav", size, mtimeMs,
      stage: "check", facts: null, previews: null });
    await t.h.host.stop();
    await writeFile(list, JSON.stringify(saved));
    await t.h.restart();
    const view = await t.until({ "pickups.wav": "done", "ZOOM0001.wav": "done" });
    expect(view.files.map(({ role }) => role)).toEqual(["recording", "recording"]);
  } finally { await t.stop(); }
});

it("imports a whole shoot over 512 KB, then a pickup of a row that already has more than eleven takes", async () => {
  // Five sentences of 24 different words, each said in one loud stretch.
  const syllables = ["ba", "do", "fi", "gu", "ka", "lo", "mi", "nu", "pa", "ro", "si"];
  const words = syllables.flatMap((a) => syllables.map((b) => a + b + "x")).slice(0, 120);
  const line = Array.from({ length: 5 }, (_, at) => words.slice(at * 24, at * 24 + 24).join(" ") + ".").join(" ");
  const t = await importHost((document) => { twoRows(document, [line, LINES[1]!]); });
  const READS = 28, seconds = 3 + READS * 15;
  try {
    const at = (name: string) => join(t.originals, name);
    ffmpeg(...noise(seconds + 1, 12), "-ar", "16000", at("shoot.wav"));
    ffmpeg(...picture(seconds), "-ss", "0.5", "-i", at("shoot.wav"), "-t", String(seconds), ...encoded, at("shoot.mov"));
    ffmpeg(...picture(20), ...noise(20, 13), ...encoded, at("pickup.mov"));
    await t.reads(READS);
    await t.pick("shoot.mov", "shoot.wav");
    const shoot = t.named(await t.until({ "shoot.mov": "done", "shoot.wav": "done" }), "shoot.mov");
    expect(shoot).toMatchObject({ sync: { state: "paired" }, published: { takes: READS } });
    const submitted = join(t.root, t.h.projectId, shoot.fileId, "presenter-analysis.json");
    expect((await stat(submitted)).size).toBeGreaterThan(MAX_PROJECT_API_BODY_BYTES);

    // All of it is listed, and all of it can be read back.
    const first = await t.analysis(shoot.published!.analysisId);
    const numbers = ({ takes }: PresenterAnalysisV1) => takes.map(({ number }) => number);
    const upTo = Array.from({ length: READS }, (_, index) => index + 1);
    expect(numbers(first)).toEqual(upTo);
    expect(first.takes.map(({ readings }) => readings.length)).toEqual(upTo.map(() => 5));
    expect(first.takes[1]!.readings[1]).toMatchObject({ cut: null });
    expect(first.takes[1]!.readings[1]!.words.every(({ timing }) => timing === "missing")).toBe(true);

    // Moving the sound publishes it all again. Every take and reading is still
    // itself, even the one with no times to compare.
    await t.act(`files/${shoot.fileId}/sync`, { sound: "separate", nudgeFrames: 3, syncVersion: shoot.sync!.version });
    const nudged = t.named(await t.until({ "shoot.mov": "done" }), "shoot.mov").published!;
    expect(nudged.analysisId).not.toBe(first.analysisId);
    const moved = await t.analysis(nudged.analysisId);
    expect(moved.takes.map(({ takeId }) => takeId)).toEqual(first.takes.map(({ takeId }) => takeId));
    expect(numbers(moved)).toEqual(upTo);
    expect(readingIds(moved)).toEqual(readingIds(first));

    // A pickup on another card carries on the row's numbering.
    await t.reads(1);
    await t.pick("pickup.mov");
    const pickup = t.named(await t.until({ "pickup.mov": "done" }), "pickup.mov");
    expect(numbers(await t.analysis(pickup.published!.analysisId))).toEqual([READS + 1]);
    expect((await t.catalogue()).recordings.map(({ file }) => file.name)).toEqual(["shoot.mov", "pickup.mov"]);

    // The running service accepts what the take finder wrote as one request, too.
    const posted = await fetch(t.base + "/presenter-recordings/analyses", { method: "POST", body: await readFile(submitted),
      headers: { authorization: t.h.bearers.editor!, "content-type": "application/json" } });
    expect(posted.ok, String(posted.status)).toBe(true);
    expect(numbers((await posted.json() as { analysis: PresenterAnalysisV1 }).analysis)).toEqual(upTo);
  } finally { await t.stop(); }
});

it("refuses viewers, outsiders and anything that names a path, and stops for someone who lost access", async () => {
  const t = await importHost();
  try {
    for (const who of ["viewer", "outsider"]) {
      expect((await t.call("/presenter-import", who)).status).toBe(403);
      for (const action of ["choose", "cancel", `files/${randomUUID()}/retry`]) {
        expect((await t.call("/presenter-import/" + action, who, "POST")).status).toBe(403);
      }
    }
    // A Researcher reads the script but cannot change the project, so starts nothing here either.
    await t.h.auth.changeMembership(t.h.projectId, t.h.actors.owner!, t.h.actors.viewer!.principalId, "researcher");
    expect((await t.call("/presenter-import", "viewer")).status).toBe(403);
    expect((await t.call("/presenter-import/choose", "viewer", "POST")).status).toBe(403);
    expect((await t.call("/presenter-import/choose", "editor", { paths: [join(media, "A001.mov")] })).status).toBe(400);
    expect((await t.call(`/presenter-import/files/${randomUUID()}/retry`, "editor", "POST")).status).toBe(404);
    expect((await t.view()).files).toEqual([]);

    await t.hang(true);
    await t.pick("pickups.wav");
    await t.engine();
    await t.h.auth.changeMembership(t.h.projectId, t.h.actors.owner!, t.h.actors.editor!.principalId, "viewer");
    await t.hang(false);
    await t.h.restart();
    const seen = () => t.call("/presenter-import", "owner").then((answer) => answer.json() as Promise<View>);
    await expect.poll(async () => (await seen()).files[0], { timeout: 60_000 }).toMatchObject({ status: "failed", reason: "not_allowed" });
    expect((await (await t.call("/presenter-recordings", "owner")).json() as PresenterRecordingsV1).recordings).toEqual([]);
  } finally { await t.stop(); }
});

it("is reached from the page through one gate, and is absent where it was not set up", async () => {
  const h = await accountFixture();
  try {
    const page = `/authoring/projects/${h.projectId}/presenter-import`;
    expect((await h.request(page, "editor")).status).toBe(503);
    expect((await h.request(page, "viewer")).status).toBe(403);
    expect((await h.request(page + "/anything", "editor")).status).toBe(404);
    const preview = `/authoring/projects/${h.projectId}/presenter-recordings/${randomUUID()}/preview?startFrame=1&endFrame=2`;
    const unavailable = await h.request(preview, "viewer");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "presenter_media_unavailable" });
  } finally { await h.stop(); }
});

it("serves the exact 29.97 frame range and synced sound through the private preview routes", async () => {
  const t = await importHost();
  try {
    const name = "NTSC.mov", sound = "ZOOM0001.wav";
    ffmpeg("-f", "lavfi", "-i", "color=c=black:s=64x36:r=30000/1001:d=19",
      "-ss", "0.5", "-i", join(media, sound), "-vf", "drawbox=c=white:t=fill:enable='gte(n,30)'",
      ...encoded, join(t.originals, name));
    await t.pick(name, sound);
    const done = { [name]: "done", [sound]: "done" };
    const clip = t.named(await t.until(done), name);
    expect(clip.sync!.frameRate).toBe("30000/1001");
    expect(clip.sync!.offsetMs).toBeCloseTo(500, 0);
    await t.act(`files/${clip.fileId}/sync`, { sound: "separate", nudgeFrames: 2, syncVersion: clip.sync!.version });
    const current = t.named(await t.until(done), name);
    expect(current.previewProblem).toBeNull();
    const path = `/presenter-recordings/${current.published!.recordingId}/preview`;
    const range = "?startFrame=30&endFrame=31";
    const session = await t.h.request("/authoring/session", "editor", {
      method: "POST", headers: { "x-vera-launch": t.h.host.authoringLaunchCode! },
    });
    const { sessionProof } = await session.json() as { sessionProof: string };
    const browser = (suffix: string, headers?: Record<string, string>) => t.h.request(
      "/authoring/projects/" + t.h.projectId + path + suffix, "editor",
      { headers: { "x-vera-session": sessionProof, ...headers } });
    const metadata = await browser(range);
    expect(metadata.status, await metadata.clone().text()).toBe(200);
    const clock = await metadata.json() as {
      range: { start: { audio: { numerator: string; denominator: string } } };
    };
    expect(clock).toMatchObject({
      frameRate: { numerator: 30000, denominator: 1001 }, analysisId: current.published!.analysisId, audioKind: "separate",
      range: { startFrame: 30, endFrame: 31,
        start: { video: { numerator: "1001", denominator: "1000" } },
        end: { video: { numerator: "31031", denominator: "30000" } } },
    });
    const { numerator, denominator } = clock.range.start.audio;
    expect(Number(numerator) / Number(denominator)).toBeCloseTo(28 * 1001 / 30000 + clip.sync!.offsetMs! / 1000, 14);
    expect((await browser("?startFrame=31&endFrame=30")).status).toBe(400);

    const full = await browser("/video");
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("video/mp4");
    const video = Buffer.from(await full.arrayBuffer());
    const frame = (at: string) => execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-ss", at,
      "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"], { input: video, timeout: 10_000 });
    expect(frame("0.967633")[0]).toBeLessThan(20);
    expect(frame("1.001")[0]).toBeGreaterThan(230);
    const partial = await browser("/video", { range: "bytes=4-19" });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 4-19/${video.length}`);
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(video.subarray(4, 20));
    const permit = metadata.headers.get("set-cookie");
    expect(permit).toContain(`Path=/authoring/projects/${t.h.projectId}${path}/video; HttpOnly; SameSite=Strict;`);
    const native = (cookie = "", site = "same-origin", suffix = path + "/video") =>
      fetch(`${t.h.origin}/authoring/projects/${t.h.projectId}${suffix}`, {
        headers: { cookie, "sec-fetch-site": site, "sec-fetch-dest": "video", range: "bytes=4-19" },
      });
    const mediaCookie = permit!.split(";")[0]!;
    expect((await native()).status).toBe(401);
    expect((await native(mediaCookie, "cross-site")).status).toBe(403);
    expect((await native(mediaCookie, "same-origin", path + "/audio")).status).toBe(403);
    expect((await native(mediaCookie, "same-origin", `/presenter-recordings/${randomUUID()}/preview/video`)).status).toBe(401);
    const nativeBytes = await native(mediaCookie);
    expect(nativeBytes.status).toBe(206);
    expect(Buffer.from(await nativeBytes.arrayBuffer())).toEqual(video.subarray(4, 20));
    const chromiumBrowser = await chromium.launch();
    try {
      const page = await chromiumBrowser.newPage();
      await page.goto(t.h.origin + "/next/");
      const mediaPath = `/authoring/projects/${t.h.projectId}${path}`;
      const width = await page.evaluate(async ({ mediaPath, sessionProof }) => {
        const metadata = await fetch(mediaPath, { headers: { "x-vera-session": sessionProof, "x-vera-authoring": "1" } });
        if (!metadata.ok) throw new Error("Could not read presenter metadata (" + metadata.status + ")");
        await metadata.json();
        const clip = window.document.createElement("video");
        clip.muted = true;
        window.document.body.append(clip);
        clip.src = mediaPath + "/video";
        await clip.play();
        return clip.videoWidth;
      }, { mediaPath, sessionProof });
      expect(width).toBe(64);
    } finally { await chromiumBrowser.close(); }
    const invalid = await browser("/video", { range: "bytes=10-1" });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toBe(`bytes */${video.length}`);
    expect(invalid.headers.get("cache-control")).toBe("no-store");

    const separate = await t.call(path + "/audio", "viewer");
    expect(separate.headers.get("content-type")).toBe("audio/mp4");
    expect(Buffer.from(await separate.arrayBuffer()).subarray(4, 8).toString()).toBe("ftyp");
    const waveform = await t.call(path + "/waveform", "viewer");
    expect(await waveform.json()).toMatchObject({ version: "peak/v1", sampleRate: 48000 });
    const cameraBytes = await browser("/camera-audio", { range: "bytes=0-3" });
    expect(cameraBytes.status).toBe(206);
    expect(await cameraBytes.text()).toBe("RIFF");
    const unknown = await t.call(`/presenter-recordings/${randomUUID()}/preview`, "viewer");
    const otherId = randomUUID();
    const document = { ...t.h.document, projectId: otherId, id: randomUUID() };
    await t.h.documents.createProject(t.h.actors.owner!, { projectId: otherId, title: document.title, clientRequestId: randomUUID(), document });
    const elsewhere = await fetch(`${t.h.origin}/v1/projects/${otherId}${path}`, {
      headers: { authorization: t.h.bearers.owner! },
    });
    expect(elsewhere.status).toBe(unknown.status);
    expect(await elsewhere.json()).toEqual(await unknown.json());
    const nextBytes = (range: string) => fetch(t.base + path + "/audio", {
      headers: { authorization: t.h.bearers.viewer!, range },
    });
    const firstBytes = await nextBytes("bytes=0-63");
    expect(firstBytes.status).toBe(206);
    expect((await firstBytes.arrayBuffer()).byteLength).toBe(64);
    await t.h.auth.changeMembership(t.h.projectId, t.h.actors.owner!, t.h.actors.viewer!.principalId, null);
    expect((await nextBytes("bytes=64-127")).status).toBe(403);

    await t.act(`files/${clip.fileId}/sync`, { sound: "camera", nudgeFrames: 2, syncVersion: current.sync!.version });
    await t.until(done);
    expect(await (await t.call(path + range)).json()).toMatchObject({
      audioKind: "camera", atFrameZero: { audio: { numerator: "0", denominator: "1" } },
      range: { start: { audio: { numerator: "1001", denominator: "1000" } } },
    });
    const camera = await t.call(path + "/audio");
    expect(camera.headers.get("content-type")).toBe("audio/wav");
    expect(Buffer.from(await camera.arrayBuffer()).subarray(0, 4).toString()).toBe("RIFF");
  } finally { await t.stop(); }
});

it("maps nudged separate sound when the picture starts after the camera audio", async () => {
  const t = await importHost();
  try {
    const name = "staggered.mov", sound = "ZOOM0001.wav";
    ffmpeg("-itsoffset", "0.4", ...picture(18), "-ss", "0.5", "-i", join(media, sound),
      ...encoded, "-fps_mode:v", "passthrough", join(t.originals, name));
    await t.pick(name, sound);
    const done = { [name]: "done", [sound]: "done" };
    const clip = t.named(await t.until(done), name);
    expect(clip.sync!.offsetMs).toBe(500);
    await t.act(`files/${clip.fileId}/sync`, { sound: "separate", nudgeFrames: 2, syncVersion: clip.sync!.version });
    const current = t.named(await t.until(done), name);
    const response = await t.call(`/presenter-recordings/${current.published!.recordingId}/preview?startFrame=0&endFrame=1`);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      range: {
        start: { audio: { numerator: "41", denominator: "50" }, cameraAudio: { numerator: "0", denominator: "1" } },
        end: { audio: { numerator: "43", denominator: "50" }, cameraAudio: { numerator: "1", denominator: "25" } },
      },
    });
  } finally { await t.stop(); }
});

it("keeps the verified preview when a second editor publishes compatible analysis", async () => {
  const t = await importHost(twoRows, false);
  try {
    const name = "A001.mov", sound = "ZOOM0001.wav";
    await t.pick(name, sound);
    const clip = t.named(await t.until({ [name]: "done", [sound]: "done" }), name);
    const { recordingId, analysisId } = clip.published!;
    const path = `/presenter-recordings/${recordingId}/preview`;
    const submitted = join(t.root, t.h.projectId, clip.fileId, "presenter-analysis.json");
    const submission = JSON.parse(await readFile(submitted, "utf8")) as PresenterAnalysisSubmissionV1;
    const facts = submission.recordings[0];
    const publish = async () => {
      const response = await t.call("/presenter-recordings/analyses", "owner", submission);
      expect(response.ok, await response.clone().text()).toBe(true);
      return (await response.json() as { analysis: PresenterAnalysisV1 }).analysis;
    };
    const before = await t.call(path + "/audio", "viewer");
    expect(before.status, await before.clone().text()).toBe(200);
    const audio = await before.arrayBuffer();
    const browserPath = "/authoring/projects/" + t.h.projectId + path;
    const browser = await t.h.request(browserPath, "viewer");
    expect(browser.status).toBe(200);
    const mediaCookie = browser.headers.get("set-cookie")!.split(";")[0]!;
    const native = (cookie: string) => fetch(t.h.origin + browserPath + "/video", {
      headers: { cookie, "sec-fetch-site": "same-origin", "sec-fetch-dest": "video", range: "bytes=4-7" },
    });
    expect((await native(mediaCookie)).status).toBe(401);
    expect((await native(t.h.cookies.viewer!)).status).toBe(401);
    const pair = t.h.cookies.viewer! + "; " + mediaCookie;
    const nativeBytes = await native(pair);
    expect(nativeBytes.status).toBe(206);
    expect(await nativeBytes.text()).toBe("ftyp");

    facts.durationMs += 0.001; // Distinct analysis with the same source and alignment.
    const latest = await publish();
    expect(latest.analysisId).not.toBe(analysisId);
    expect(latest.recordings[0].recordingId).toBe(recordingId);
    const after = await t.call(path + "/audio", "viewer");
    expect(after.status).toBe(200);
    expect(await after.arrayBuffer()).toEqual(audio);
    expect(await (await t.call(path, "viewer")).json()).toMatchObject({ analysisId: latest.analysisId });
    await t.h.auth.changeMembership(t.h.projectId, t.h.actors.owner!, t.h.actors.viewer!.principalId, null);
    expect((await native(pair)).status).toBe(403);
    await t.h.auth.changeMembership(t.h.projectId, t.h.actors.owner!, t.h.actors.viewer!.principalId, "viewer");

    facts.sync.offsetMs = 540;
    await publish();
    const incompatible = await t.call(path + "/audio", "viewer");
    expect(incompatible.status).toBe(409);
    expect(await incompatible.json()).toEqual({ error: "offline" });
  } finally { await t.stop(); }
});

it("serves camera sound for a reading recorded before the separate recorder started", async () => {
  const t = await importHost();
  try {
    const name = "camera.mov", sound = "started-late.wav";
    const source = join(media, "ZOOM0001.wav");
    ffmpeg(...picture(19), "-i", source, ...encoded, join(t.originals, name));
    ffmpeg("-ss", "5.5", "-i", source, join(t.originals, sound));
    await t.pick(name, sound);
    const clip = t.named(await t.until({ [name]: "done", [sound]: "done" }), name);
    expect(clip.sync).toMatchObject({ state: "paired", offsetMs: -5500 });
    const { recordingId, analysisId } = clip.published!;
    const cut = (await t.analysis(analysisId)).takes[0]!.readings[0]!.cut!;
    const path = `/presenter-recordings/${recordingId}/preview`;
    const metadata = await t.call(path + `?startFrame=${cut.startFrame}&endFrame=${cut.endFrame}`, "viewer");
    expect(metadata.status, await metadata.clone().text()).toBe(200);
    type Seconds = { numerator: string; denominator: string };
    type Point = { audio: Seconds; cameraAudio: Seconds; video: Seconds };
    const { range, cameraAudioDuration } = await metadata.json() as {
      range: { start: Point; end: Point }; cameraAudioDuration: Seconds;
    };
    expect(Number(range.end.audio.numerator)).toBeLessThan(0);
    expect(range.start.cameraAudio).toEqual(range.start.video);
    expect(range.end.cameraAudio).toEqual(range.end.video);
    expect(cameraAudioDuration).toEqual({ numerator: "19", denominator: "1" });

    const camera = await t.call(path + "/camera-audio", "viewer");
    expect(camera.status).toBe(200);
    expect(camera.headers.get("content-type")).toBe("audio/wav");
    const wav = join(t.originals, "camera-preview.wav");
    await writeFile(wav, Buffer.from(await camera.arrayBuffer()));
    const seconds = ({ numerator, denominator }: Seconds) => String(Number(numerator) / Number(denominator));
    const sample = execFileSync("ffmpeg", ["-v", "error", "-i", wav, "-ss", seconds(range.start.cameraAudio),
      "-to", seconds(range.end.cameraAudio), "-f", "s16le", "pipe:1"], { timeout: 10_000 });
    expect(sample.some((byte) => byte !== 0)).toBe(true);
    const waveform = await t.call(path + "/camera-waveform", "viewer");
    expect(waveform.status).toBe(200);
    expect(await waveform.json()).toMatchObject({ version: "peak/v1", sampleRate: 48000 });
  } finally { await t.stop(); }
});

it("serves an audio-only recording and refuses changed originals, damaged copies and unsafe saved locators", async () => {
  const t = await importHost();
  try {
    const name = "pickups.wav";
    await t.pick(name);
    const sound = t.named(await t.until({ [name]: "done" }), name);
    const path = `/presenter-recordings/${sound.published!.recordingId}/preview`;
    const audio = () => t.call(path + "/audio", "viewer");
    const unavailable = async (answer: Response, error = "offline") => {
      expect(answer.status).toBe(409);
      expect(await answer.json()).toEqual({ error });
    };
    expect(await (await t.call(path)).json()).toMatchObject({
      audioKind: "audio_only", atFrameZero: { video: null, audio: { numerator: "0", denominator: "1" } },
    });
    expect((await t.call(path + "/video")).status).toBe(404);
    expect((await audio()).status).toBe(200);
    const project = join(t.root, t.h.projectId), list = join(project, "import.json");
    const saved = JSON.parse(await readFile(list, "utf8")) as { files: { previews: { audio: string }; previewProblem: string | null }[] };
    const entry = saved.files[0]!, locator = entry.previews.audio;
    const cached = join(project, "previews", locator), original = join(t.originals, name);
    const previous = await readFile(original), { atime, mtime } = await stat(original);
    const wrong = Buffer.from(previous);
    wrong[wrong.length - 10] = wrong[wrong.length - 10]! ^ 1;
    await writeFile(original, wrong);
    await utimes(original, atime, mtime);
    await unavailable(await audio());
    await writeFile(original, previous);
    await rename(original, original + ".parked");
    await unavailable(await audio());
    await rename(original + ".parked", original);

    const good = await readFile(cached), damaged = Buffer.from(good);
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
    await writeFile(cached, damaged);
    await unavailable(await audio());
    await writeFile(cached, good);
    await rename(cached, cached + ".parked");
    await symlink(cached + ".parked", cached);
    await unavailable(await audio());
    await rm(cached);
    await rename(cached + ".parked", cached);

    const replaceList = async () => {
      await t.h.host.stop();
      await writeFile(list, JSON.stringify(saved));
      await t.h.restart();
    };
    entry.previews.audio = "elsewhere/../" + locator;
    await replaceList();
    await unavailable(await audio());
    entry.previews.audio = locator;
    entry.previewProblem = "unsupported_profile";
    await replaceList();
    await unavailable(await audio(), "unsupported_profile");

    // A bundle saved before receipts is rebuilt from the original without a new analysis.
    entry.previewProblem = null;
    entry.previews.audio = locator.replace("-v2/", "/");
    await replaceList();
    await unavailable(await audio());
    await t.act(`files/${sound.fileId}/retry`);
    expect(t.named(await t.until({ [name]: "done" }), name).published).toEqual(sound.published);
    expect(t.runs()).toBe(1);
    expect((await audio()).status).toBe(200);

    await rename(t.root, t.root + ".offline");
    const unavailableHost = await audio();
    expect(unavailableHost.status).toBe(503);
    expect(await unavailableHost.json()).toEqual({ error: "presenter_media_unavailable" });
  } finally { await t.stop(); }
});

describe("the parts that need no recording", () => {
  const example = JSON.parse(readFileSync(join(repository, "tests/data/presenter_recordings/example.v1.json"), "utf8")) as {
    submissions: PresenterAnalysisSubmissionV1[] };

  it("writes the take finder's script from VERA's own sentences", () => {
    const { document } = JSON.parse(readFileSync(join(repository,
      "tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json"), "utf8")) as { document: ScriptDocumentV2 };
    twoRows(document);
    const head = { projectId: document.projectId, revision: 4, digest: "sha256:" + "a".repeat(64), document };
    const script = presenterScriptInput(head);
    expect(script.script).toEqual({ documentId: document.id, revision: 4, digest: head.digest });
    expect(script.rows.map(({ words }) => words.map(({ text }) => text).join(" "))).toEqual(LINES);
    expect(script.rows.map(({ sentences }) => sentences)).toEqual([[{ from: 0, to: 5 }, { from: 5, to: 8 }], [{ from: 0, to: 5 }]]);
    expect(script.rows.map(({ words }) => [...new Set(words.map(({ camera }) => camera))])).toEqual([["off"], ["on"]]);
  });

  it("nudges every time together and refuses to push speech off the recording", () => {
    const analysis = example.submissions.find(({ takes }) => takes.length > 0)!;
    const one = { ...analysis, recordings: [analysis.recordings[0]] as PresenterAnalysisSubmissionV1["recordings"],
      takes: analysis.takes.filter(({ recordingSha256 }) => recordingSha256 === analysis.recordings[0].file.sha256) };
    expect(nudgedAnalysis(one, 0, null)!.takes).toEqual(one.takes);
    expect(nudgedAnalysis(one, 1_000_000, null)).toBeNull();
    const last = Math.max(...one.takes.map(({ span }) => span.endFrame));
    // Heard on the camera's sound, so the separate sound moving changes nothing.
    expect(nudgedAnalysis(one, 5, [1e9, 2e9])!.takes).toEqual(one.takes);
    expect(Math.max(...nudgedAnalysis(one, 1, null)!.takes.map(({ span }) => span.endFrame))).toBeLessThanOrEqual(last + 1);
  });
});
