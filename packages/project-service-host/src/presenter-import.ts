import { type ChildProcessByStdio, execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, createReadStream, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, isAbsolute, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

import type { PrincipalRef } from "@vera/contracts";
import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
import { presenterScript } from "@vera/contracts/presenter-sentences";
import type { CatalogueRecording, MediaFile, PresenterAnalysisSubmissionV1, ReadingEvidence } from "@vera/contracts/v2";
import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import { ProjectDocumentError, SAME_READING_FRAMES, videoFormatTimeline, type DocumentView, type PresenterRecordingsService,
  type ProjectDocumentService } from "@vera/project-documents";

/**
 * Importing presenter recordings on this Mac (#1966).
 *
 * This keeps the list of chosen files and what each needs next, and runs one
 * step of one file at a time in `presenter_import.py`. The list is saved after
 * every step, so a restart carries on from the last finished one. Where the
 * files are stays in that private list: no reply and nothing published holds a
 * path. Originals are only read.
 */

export type ChooseFiles = (signal: AbortSignal, singleSound?: boolean) => Promise<string[]>;

export interface PresenterImportConfig {
  /** Private folder for the list, previews and analyses, outside every checkout. */
  root: string;
  python: string;
  cwd: string;
  /** Opens this computer's own file chooser. Absent where there is none. */
  chooseFiles?: ChooseFiles;
  /** Stand-in worker for tests; arguments for `python`. */
  worker?: readonly string[];
}

/**
 * The Mac's own file chooser, opened by the local service because a web page is
 * never told where a dropped file is. Unproven until it is run on a Mac; see
 * "Mac checks" in docs/presenter-takes.md.
 */
export const chooseFilesOnMac: ChooseFiles = (signal, singleSound) => new Promise((resolve, reject) => {
  const prompt = singleSound ? "Choose a separate sound file for this clip" : "Choose presenter recordings and any separate sound";
  const script = `const app = Application.currentApplication();
app.includeStandardAdditions = true;
app.activate();
const chosen = app.chooseFile({ withPrompt: ${JSON.stringify(prompt)}, multipleSelectionsAllowed: ${!singleSound} });
JSON.stringify(${singleSound ? "[String(chosen)]" : "chosen.map(String)"});`;
  execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { signal, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) {
      if (stderr.includes("-128")) resolve([]); // Cancel was pressed.
      else reject(new Error("The file chooser could not be opened", { cause: error }));
      return;
    }
    try { resolve(JSON.parse(stdout) as string[]); }
    catch (cause) { reject(new Error("The file chooser's answer could not be read", { cause })); }
  });
});

type Stage = "check" | "prepare" | "prepare_preview" | "pair" | "find" | "publish" | "done";
/** Why a file is not moving. Every one of them has a way on. */
type HoldState = "cancelled" | "cant_read" | "failed" | "check_sync" | "unused_sound" | "not_matched";

interface Facts {
  sha256: string;
  byteSize: number;
  kind: "clip" | "sound";
  durationMs: number;
  videoStream: number | null;
  audioStream: number;
  shotOn: string | null;
  shotAt: string | null;
}

interface Sync {
  version?: string;
  /** What was measured. A person's choice is kept beside it. */
  state: "not_needed" | "paired" | "unsure";
  soundId: string | null;
  offsetMs: number | null;
  reason: string | null;
  frameRate: string;
  confirmed: boolean;
  useCameraSound: boolean;
  /** Whole frames of the clip; positive plays the separate sound later. */
  nudgeFrames: number;
}

interface ImportFile {
  fileId: string;
  /** Every time it was chosen. Files chosen together are compared with each other. */
  pickIds: string[];
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  /** Whose access every step and the publishing are checked against. */
  by: PrincipalRef;
  stage: Stage;
  hold: { state: HoldState; reason: string | null } | null;
  facts: Facts | null;
  previews: Record<string, string | null> | null;
  /** Why there is no preview. The takes are found all the same. */
  previewProblem: string | null;
  /** A sound file is either separate sound for a clip or a recording of its own. */
  role: "separate_sound" | "recording" | null;
  sync: Sync | null;
  allSounds: boolean;
  pairSoundId?: string;
  resolution?: "removed" | "kept";
  /** The sound the saved analysis was made from, where it was measured, the nudge
   * already included, and the part of the clip it reached there. */
  analysed: { soundId: string | null; measuredMs: number | null; nudgeFrames: number; coversMs: [number, number] | null } | null;
  published: { analysisId: string; recordingId: string; takes: number } | null;
  workMs: number;
}

interface ImportList { schemaVersion: "presenter-import/v1"; files: ImportFile[] }

export class PresenterImportError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
const conflict = (code: string) => new PresenterImportError(code, 409);

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
/** The catalogue's rule for a bare file name. */
const FILE_NAME = /^(?!\.{1,2}$)(?![A-Za-z]:)[^/\\\p{Cc}]{1,255}$/u;
const RETRYABLE: readonly HoldState[] = ["cancelled", "cant_read", "failed"];
/** For a file too damaged to say what it is. */
const SOUND_NAME = /\.(?:aac|aiff?|bwf|caf|flac|m4a|mp3|ogg|opus|wav|wma)$/iu;
const CANT_READ = new Set(["missing", "unreadable", "not_media", "no_sound", "file_name", "not_separate_sound"]);
const MAX_FILES = 1_000;
const MAX_NUDGE_FRAMES = 100_000;
/** Finder time per second of recording when nothing has been timed here yet: #45
 * took 5 to 6 minutes for a 4-minute recording. */
const EARLIER_RATE = 1.5;
const STOP_LIMIT_MS = 15_000;

const frameMs = (rate: string): number => {
  const [numerator, denominator] = rate.split("/").map(Number) as [number, number];
  return denominator * 1000 / numerator;
};

/** The take finder's `presenter-script/v1`: every spoken word of the active rows,
 * VERA's own sentences, and what the script asks to see at each word. */
export function presenterScriptInput({ projectId, revision, digest, document }: DocumentView) {
  const rows = document.activeDraft.blocks.flatMap((block) =>
    block.type === "narration" && block.state === "active" ? [block] : []);
  const camera = new Map(projectPrimarySequenceV2(document).rows.flatMap((row) => row.tokens.map((token) =>
    [token.tokenId, token.hostState === "on_camera" ? "on" : token.hostState === "voiceover" ? "off" : "unknown"] as const)));
  const written = new Map(rows.flatMap((row) => row.tokens.map((token) => [token.id, token.value] as const)));
  const { sentences } = presenterScript(rows);
  return {
    schemaVersion: "presenter-script/v1" as const, projectId,
    script: { documentId: document.id, revision, digest },
    rows: rows.flatMap((row) => {
      const own = sentences.filter((sentence) => sentence.rowId === row.id);
      if (!own.length) return [];
      return [{
        rowId: row.id,
        // The catalogue holds words exactly as saved, without punctuation set beside them.
        words: own.flatMap((sentence) => sentence.words.map(({ wordId }) =>
          ({ id: wordId, text: written.get(wordId)!, camera: camera.get(wordId) ?? "unknown" }))),
        sentences: own.map(({ startWord, endWordExclusive }) => ({ from: startWord, to: endWordExclusive })),
      }];
    }),
  };
}

/**
 * The same analysis with the separate sound moved by whole frames.
 *
 * Every word was heard in that sound, so its takes, cuts, times and gaps move
 * with it and nothing is recognised again. The catalogue compares positions on
 * the sound's own clock, so readings keep their IDs and saved choices still
 * hold. Takes heard on the camera's sound, where the other did not reach, stay.
 * Null when something said would fall outside the recording.
 */
export function nudgedAnalysis(
  analysis: PresenterAnalysisSubmissionV1, frames: number, coversMs: readonly [number, number] | null,
): PresenterAnalysisSubmissionV1 | null {
  const recording = analysis.recordings[0];
  const frame = frameMs(recording.frameRate), by = frames * frame;
  const lastFrame = Math.ceil((recording.durationMs - 1e-3) / frame);
  let outside = false;
  const at = (ms: number) => {
    const moved = ms + by;
    if (moved < -1e-6 || moved > recording.durationMs) outside = true;
    return Math.max(0, moved);
  };
  const moveReading = (reading: ReadingEvidence): ReadingEvidence => {
    let cut = reading.cut && { startFrame: reading.cut.startFrame + frames, endFrame: reading.cut.endFrame + frames };
    let noCutReason = reading.noCutReason;
    if (cut) {
      const lost = Math.max(-cut.startFrame, cut.endFrame - lastFrame, 0);
      // The spare frames around a cut may run off the end. Trimming more than the
      // catalogue's allowance would make this a different reading; no cut does not.
      if (lost > SAME_READING_FRAMES) { cut = null; noCutReason = "recording_edge"; }
      else cut = { startFrame: Math.max(0, cut.startFrame), endFrame: Math.min(lastFrame, cut.endFrame) };
    }
    return { ...reading, cut, noCutReason,
      words: reading.words.map((word) => word.timing === "missing" ? word
        : { ...word, startMs: at(word.startMs), endMs: at(word.endMs) }) as ReadingEvidence["words"],
      quietGaps: reading.quietGaps.map(({ startMs, endMs }) => ({ startMs: at(startMs), endMs: at(endMs) })) };
  };
  const takes = analysis.takes.map((take) => {
    const { startFrame, endFrame } = take.span;
    if (coversMs && (endFrame * frame <= coversMs[0] || startFrame * frame >= coversMs[1])) return take;
    const span = { startFrame: Math.max(0, startFrame + frames), endFrame: Math.min(lastFrame, endFrame + frames) };
    if (span.endFrame <= span.startFrame) outside = true;
    return { ...take, span, readings: take.readings.map(moveReading) };
  }).sort((a, b) => a.span.startFrame - b.span.startFrame || a.order - b.order)
    .map((take, index) => ({ ...take, order: index + 1 }));
  return outside ? null : { ...analysis, takes };
}

type WorkerReply = { event: string; [key: string]: unknown };

/** The cache contains sound attempts and per-stage clip bundles. */
function previewDirectories(path: string) {
  try {
    if (!lstatSync(path).isDirectory()) return [];
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function cleanPendingPreviews(project: string, remove: (name: string) => boolean): void {
  const previews = join(project, "previews");
  if (!previewDirectories(project).includes("previews")) return;
  const clean = (parent: string) => {
    for (const name of previewDirectories(parent)) {
      if (name.startsWith(".pending-") && remove(name)) rmSync(join(parent, name), { recursive: true, force: true });
    }
  };
  const directories = previewDirectories(previews);
  clean(previews);
  if (directories.includes("sound")) clean(join(previews, "sound"));
  for (const generation of directories.filter((name) => /^[a-f0-9]{64}$/u.test(name))) {
    const folder = join(previews, generation);
    for (const stage of previewDirectories(folder)) {
      if (["proxy", "audio", "waveform"].includes(stage)) clean(join(folder, stage, "bundles"));
    }
  }
}

function stoppedPreviewWorker(name: string): boolean {
  // Older, unowned attempts are left by the importer from before it tagged workers.
  const pid = /^\.pending-[a-f0-9-]{36}-([1-9][0-9]*)-/u.exec(name)?.[1];
  if (!pid) return true;
  try { process.kill(Number(pid), 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

/** One step in its own process. Closing its input stops it and the speech engines. */
function runWorker(
  config: PresenterImportConfig, request: object, log: string, signal: AbortSignal, onProgress: (event: WorkerReply) => void,
): Promise<WorkerReply> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    // Speech engines need their own settings from here, never this service's credentials.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/TOKEN|BEARER|SECRET|PASSWORD|API_KEY|DATABASE_URL|^PG/u.test(key)));
    const errors = openSync(log, "w", 0o600);
    const child = spawn(config.python, [...(config.worker ?? ["-m", "vera_timeline_agent.presenter_import"])],
      // A group of its own: Ctrl-C in the Terminal must reach this service only, which
      // then stops the step properly and knows to run it again.
      { cwd: config.cwd, detached: true, env: { ...env, PYTHONPATH: join(config.cwd, "python") + delimiter + config.cwd }, stdio: ["pipe", "pipe", errors] }) as ChildProcessByStdio<Writable, Readable, null>;
    closeSync(errors);
    let last: WorkerReply | undefined, limit: NodeJS.Timeout | undefined;
    const stop = () => {
      child.stdin.end();
      limit = setTimeout(() => child.kill("SIGKILL"), STOP_LIMIT_MS);
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.on("error", () => undefined); // It already stopped; its exit says so.
    child.stdin.write(JSON.stringify(request) + "\n");
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const event = JSON.parse(line) as WorkerReply;
        if (event.event === "progress") onProgress(event);
        else last = event;
      } catch { /* Not one of ours. */ }
    });
    child.once("error", () => { last = { event: "refused", code: "tools_missing" }; });
    // "close" also waits for its output, so nothing of this step is still running.
    child.once("close", () => {
      clearTimeout(limit);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(new Error("stopped"));
      else resolve(last ?? { event: "refused", code: "stopped" });
    });
  });
}

export interface PresenterImportServices {
  auth: Pick<ProjectAuthorizationService, "authorizeRequest">;
  /** The current script, with any live edits saved first. */
  readScript: (projectId: string, principal: PrincipalRef) => Promise<DocumentView>;
  documents: Pick<ProjectDocumentService, "getSettings">;
  recordings: Pick<PresenterRecordingsService, "list" | "publish">;
}

export class PresenterImport {
  private readonly root: string;
  private readonly lists = new Map<string, ImportList>();
  private readonly damaged = new Set<string>();
  private readonly checkedOriginals = new WeakMap<ImportFile, { key: string; available: Promise<boolean> }>();
  private running: { projectId: string; file: ImportFile; stop: AbortController; cancelled: boolean; startedAt: number; pendingPrefix: string | undefined;
    step: { stage: string; step: number; steps: number } | null } | undefined;
  private working: Promise<void> | undefined;
  private choosing = false;
  private closed = false;

  constructor(private readonly config: PresenterImportConfig, private readonly services: PresenterImportServices,
    protectedRoots: readonly string[] = []) {
    const stat = lstatSync(config.root);
    this.root = realpathSync(config.root);
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || protectedRoots.some((checkout) => {
      const inside = relative(realpathSync(checkout), this.root);
      return inside === "" || (inside !== ".." && !inside.startsWith(".." + sep) && !isAbsolute(inside));
    })) throw new Error("The presenter import folder must be private and outside the checkout");
    for (const projectId of readdirSync(this.root).filter((name) => UUID.test(name))) {
      try {
        const path = join(this.root, projectId, "import.json");
        if (realpathSync(path) !== path) throw new Error("linked list");
        const list = JSON.parse(readFileSync(path, "utf8")) as ImportList;
        if (list.schemaVersion !== "presenter-import/v1" || !Array.isArray(list.files)) throw new Error("unknown list");
        this.lists.set(projectId, list);
      } catch (error) {
        // Never start a new list over one that could not be read.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.damaged.add(projectId);
      }
    }
  }

  /** Carry on with whatever a restart interrupted. */
  resume(): void {
    for (const [projectId, { files }] of this.lists) {
      try { cleanPendingPreviews(join(this.root, projectId), stoppedPreviewWorker); }
      catch { /* Try again on the next startup if the preview disk is unavailable. */ }
      for (const file of files) {
        if (file.hold?.state === "cancelled") this.cleanFinding(projectId, file);
      }
    }
    this.start();
  }

  /** Stops the current step. It runs again next time; nothing finished is lost. */
  async close(): Promise<void> {
    this.closed = true;
    this.running?.stop.abort();
    await this.working;
  }

  /** For tests: when nothing is left that can go on by itself. */
  async idle(): Promise<void> { while (this.working) await this.working; }

  // --- What a person can do -------------------------------------------------

  async choose(projectId: string, principal: PrincipalRef, signal: AbortSignal,
    stillAllowed: () => Promise<unknown>, clipFileId?: string): Promise<{ added: number; alreadyListed: string[] }> {
    const list = this.list(projectId);
    if (!this.config.chooseFiles) throw new PresenterImportError("file_chooser_unavailable", 503);
    if (this.choosing) throw conflict("file_chooser_open");
    this.choosing = true;
    let chosen: string[];
    try { chosen = await this.config.chooseFiles(signal, clipFileId !== undefined); }
    catch { throw new PresenterImportError("file_chooser_unavailable", 503); }
    finally { this.choosing = false; }
    await stillAllowed(); // The chooser may have been open for a long time.
    const paths = [...new Set(chosen.map(resolved))];
    if (clipFileId && paths.length > 1) throw conflict("choose_one_sound");
    const clip = clipFileId && paths.length ? this.clipForPairing(projectId, clipFileId) : null;
    if (list.files.length + paths.length > MAX_FILES) throw conflict("too_many_files");
    const pickId = randomUUID(), alreadyListed: string[] = [];
    let pairSoundId: string | undefined;
    let added = 0;
    for (const path of paths) {
      const { size, mtimeMs } = sizeAndTime(path) ?? { size: 0, mtimeMs: 0 };
      const listed = list.files.find((file) => file.path === path &&
        (file.size === size && file.mtimeMs === mtimeMs || (file.hold && RETRYABLE.includes(file.hold.state))));
      if (clip && (clip.path === path || listed?.facts?.kind === "clip")) throw conflict("not_separate_sound");
      if (listed) {
        pairSoundId = listed.fileId;
        if (listed.resolution === "removed") {
          delete listed.resolution;
          this.restart(listed, principal);
          added++;
        } else alreadyListed.push(listed.name);
        listed.pickIds.push(pickId); // It may be the sound for a clip chosen with it now.
        if (listed.hold && RETRYABLE.includes(listed.hold.state)) this.restart(listed, principal);
        continue;
      }
      added++;
      const fileId = randomUUID();
      pairSoundId = fileId;
      list.files.push({ fileId, pickIds: [pickId], path, name: basename(path), size, mtimeMs, by: principal,
        stage: "check", hold: null, facts: null, previews: null, previewProblem: null, role: null, sync: null, allSounds: false,
        analysed: null, published: null, workMs: 0 });
    }
    if (clip) this.queuePair(clip, principal, pairSoundId);
    this.save(projectId);
    this.start();
    return { added, alreadyListed };
  }

  /** One file, or everything unfinished. A result already being published stays. */
  cancel(projectId: string, fileId?: string): void {
    const files = fileId === undefined ? this.list(projectId).files : [this.file(projectId, fileId)];
    for (const file of files) {
      if (file.hold || file.stage === "done" || file.stage === "publish") {
        if (fileId !== undefined) throw conflict("nothing_to_cancel");
        continue;
      }
      file.hold = { state: "cancelled", reason: null };
      if (this.running?.file === file) {
        this.running.cancelled = true;
        this.running.stop.abort();
      } else this.cleanFinding(projectId, file);
    }
    this.save(projectId);
    this.start();
  }

  retry(projectId: string, fileId: string, principal: PrincipalRef): void {
    const file = this.file(projectId, fileId);
    const legacyPreview = file.facts?.kind === "clip" ? !file.previews?.proxy
      : !file.previews?.audio?.endsWith("-v2/audio.m4a");
    if (file.facts && (file.stage === "done" && legacyPreview || file.stage === "prepare_preview" && file.hold)) {
      // Upgrade a legacy preview without running speech recognition or replacing takes.
      Object.assign(file, { stage: "prepare_preview", hold: null, by: principal });
      this.save(projectId);
      this.start();
      return;
    }
    if (!file.hold || file.hold.state === "unused_sound") throw conflict("nothing_to_retry");
    if (file.hold.state === "check_sync") { this.pairAgain(projectId, fileId, principal); return; }
    this.restart(file, principal);
    this.save(projectId);
    this.start();
  }

  resolveStopped(projectId: string, fileId: string, resolution: "removed" | "kept"): void {
    const file = this.file(projectId, fileId, resolution === "removed");
    if (file.resolution === "removed") throw new PresenterImportError("not_found", 404);
    const state = file.hold?.state;
    if (state !== "not_matched" && !(state === "cant_read" && resolution === "removed")) throw conflict("not_ready");
    // Keep the private entry because other imports can still refer to this file.
    // Only the import list changes. The original and any published analysis stay in place.
    file.resolution = resolution;
    this.save(projectId);
    this.start();
  }

  private clipForPairing(projectId: string, fileId: string): ImportFile {
    const file = this.file(projectId, fileId);
    if (file.facts?.kind !== "clip" || !file.sync || this.running?.file === file) throw conflict("not_ready");
    return file;
  }

  private queuePair(file: ImportFile, principal: PrincipalRef, soundFileId?: string): void {
    Object.assign(file, { stage: "pair", hold: null, allSounds: soundFileId === undefined, by: principal });
    if (soundFileId === undefined) delete file.pairSoundId;
    else file.pairSoundId = soundFileId;
  }

  /** Search every listed sound again. */
  pairAgain(projectId: string, fileId: string, principal: PrincipalRef): void {
    this.queuePair(this.clipForPairing(projectId, fileId), principal);
    this.save(projectId);
    this.start();
  }

  /** Settle which sound a clip uses. `nudgeFrames` is the whole nudge, not a step. */
  setSync(projectId: string, fileId: string, principal: PrincipalRef,
    { sound, nudgeFrames, syncVersion }: { sound: "separate" | "camera"; nudgeFrames: number; syncVersion: string }): void {
    const file = this.file(projectId, fileId), sync = file.sync;
    if (!sync || syncVersion !== (sync.version ?? file.fileId) || file.stage === "pair" && !file.hold) throw conflict("sync_changed");
    if (sound === "separate" && !sync.soundId) throw conflict("no_separate_sound");
    if (["check", "prepare", "prepare_preview"].includes(file.stage) || file.stage === "pair" && file.hold?.state !== "check_sync") throw conflict("not_ready");
    if (!Number.isSafeInteger(nudgeFrames) || Math.abs(nudgeFrames) > MAX_NUDGE_FRAMES) throw new PresenterImportError("invalid_request", 400);
    if (sound === "separate" && sync.offsetMs === null) throw conflict("no_measured_offset");
    const next: Sync = { ...sync, version: randomUUID(), confirmed: true, useCameraSound: sound === "camera", nudgeFrames };
    const analysed = file.analysed?.soundId === soundInUse(next) ? file.analysed : null;
    if (analysed?.soundId && !nudgedAnalysis(this.analysis(projectId, file), nudgeFrames - analysed.nudgeFrames, analysed.coversMs)) {
      throw conflict("nudge_out_of_range");
    }
    file.sync = next;
    file.by = principal;
    // A step already running notices the change when it finishes, so no work is lost.
    if (this.running?.file !== file) {
      file.stage = analysed ? "publish" : "find";
      file.hold = null;
    }
    this.save(projectId);
    this.start();
  }

  /** A sound file no clip uses may be a recording in its own right. */
  useAsRecording(projectId: string, fileId: string, principal: PrincipalRef): void {
    const file = this.file(projectId, fileId);
    if (file.hold?.state !== "unused_sound") throw conflict("not_an_unused_sound");
    Object.assign(file, { role: "recording", stage: "find", hold: null, by: principal });
    this.save(projectId);
    this.start();
  }

  /** Pending files provide no evidence of which sentences were recorded. */
  coverage(projectId: string): { attention: number; pending: boolean } {
    if (this.damaged.has(projectId)) return { attention: 1, pending: true };
    const files = (this.lists.get(projectId)?.files ?? []).filter(file => !file.published && !file.resolution &&
      file.stage !== "done" && file.hold?.state !== "unused_sound");
    return { pending: files.length > 0, attention: files.filter(file =>
      file.hold?.state === "cant_read" || file.hold?.state === "failed" ||
        file.hold?.state === "not_matched" || file.hold?.state === "check_sync").length };
  }

  /** What the page may know: names and progress, never where a file is. */
  async view(projectId: string) {
    const allFiles = this.list(projectId).files;
    const files = allFiles.filter(file => file.resolution !== "removed");
    const available = new Map<ImportFile, boolean>();
    for (const file of files) available.set(file, await this.originalAvailable(file));
    const running = this.running?.projectId === projectId ? this.running : undefined;
    const finds = (file: ImportFile) => file.facts?.kind === "clip" || file.role === "recording";
    const timed = files.filter((file) => file.stage === "done" && finds(file) && file.facts && file.workMs > 0);
    const rate = timed.length
      ? timed.reduce((sum, file) => sum + file.workMs, 0) / timed.reduce((sum, file) => sum + file.facts!.durationMs, 0)
      : EARLIER_RATE;
    const remaining = (file: ImportFile) => {
      if (file.hold || file.stage === "done" || file.stage === "publish" || !file.facts || !finds(file)) return null;
      const spent = file.workMs + (running?.file === file ? Date.now() - running.startedAt : 0);
      return Math.max(0, Math.round(file.facts.durationMs * rate - spent));
    };
    const estimates = files.map(remaining);
    return {
      schemaVersion: "presenter-import-view/v1" as const,
      canChooseFiles: this.config.chooseFiles !== undefined,
      busy: running !== undefined,
      /** Recordings still being checked are not counted yet, so this can grow. */
      remainingMs: estimates.reduce<number>((sum, value) => sum + (value ?? 0), 0),
      remainingBasis: timed.length ? "this_project" as const : "earlier_measurement" as const,
      files: files.map((file, index) => {
        const active = running?.file === file && !file.hold;
        return {
          fileId: file.fileId, name: file.name, kind: file.facts?.kind ?? null, role: file.role,
          status: file.resolution === "kept" ? "kept" as const : file.hold?.state ?? (active ? ({ check: "checking", prepare: "preparing", prepare_preview: "preparing", pair: "lining_up_sound",
            find: "finding_takes", publish: "publishing", done: "done" } as const)[file.stage]
            : file.stage === "done" ? "done" : "waiting"),
          reason: file.hold?.reason ?? null,
          working: active || canAdvance(file),
          progress: active ? running.step : null,
          remainingMs: estimates[index]!,
          durationMs: file.facts?.durationMs ?? null, shotOn: file.facts?.shotOn ?? null, shotAt: file.facts?.shotAt ?? null,
          available: available.get(file)!,
          sync: file.sync && { version: file.sync.version ?? file.fileId, state: file.sync.state,
            confirmed: file.sync.confirmed, useCameraSound: file.sync.useCameraSound,
            soundFileId: file.sync.soundId, soundName: allFiles.find((other) => other.fileId === file.sync!.soundId)?.name ?? null,
            offsetMs: file.sync.offsetMs, nudgeFrames: file.sync.nudgeFrames, frameRate: file.sync.frameRate },
          previewProblem: file.previewProblem, published: file.published,
        };
      }),
    };
  }

  previewFolderAvailable(): boolean {
    try {
      const stat = lstatSync(this.root);
      return stat.isDirectory() && (stat.mode & 0o077) === 0 && realpathSync(this.root) === this.root;
    } catch { return false; }
  }

  /** Project-scoped local proof used only by the private delivery routes. */
  previewSource(projectId: string, recording: CatalogueRecording) {
    const files = this.list(projectId).files;
    const file = files.find(({ published, facts }) => published?.recordingId === recording.recordingId &&
      facts?.sha256 === recording.file.sha256);
    if (!file?.facts || file.stage !== "done" || file.hold || !UUID.test(file.fileId) ||
        (file.facts.kind === "clip") !== recording.hasPicture) return null;
    const fileSync = file.sync;
    const sync = recording.sync.state === "paired" ? fileSync : null;
    const sound = sync ? files.find(({ fileId }) => fileId === soundInUse(sync)) : file;
    if ((recording.sync.state === "paired" && (!sync || sync.offsetMs === null ||
          offsetInUse(sync) !== recording.sync.offsetMs || frameMs(sync.frameRate) !== frameMs(recording.frameRate) ||
          sound?.facts?.kind !== "sound" || sound.facts.sha256 !== recording.separateSound?.sha256)) ||
        !sound?.facts || !UUID.test(sound.fileId)) return null;
    const preview = ({ facts, previews, previewProblem }: ImportFile) => ({
      hash: facts!.sha256, videoStream: facts!.videoStream, audioStream: facts!.audioStream, previews, problem: previewProblem,
    });
    const videoPreviews = file.previews, audioPreviews = sound.previews;
    return {
      cache: join(this.root, projectId, "previews"),
      file: preview(file),
      sound: preview(sound),
      sync: sync && { offsetMs: sync.offsetMs!, nudgeFrames: sync.nudgeFrames },
      current: async () =>
        await this.originalAvailable(file, true) && (sound === file || await this.originalAvailable(sound, true)) &&
        file.stage === "done" && !file.hold && file.sync === fileSync &&
        file.previews === videoPreviews && sound.previews === audioPreviews &&
        file.published?.recordingId === recording.recordingId && file.facts?.sha256 === recording.file.sha256 &&
        sound.facts?.sha256 === (sync ? recording.separateSound?.sha256 : recording.file.sha256),
    };
  }

  private async originalAvailable(file: ImportFile, verify = false): Promise<boolean> {
    const { path, facts } = file;
    if (verify && (!isAbsolute(path) || resolved(path) !== path)) return false;
    const now = sizeAndTime(path);
    if (!now || now.size !== file.size) return false;
    if (!verify && now.mtimeMs === file.mtimeMs) return true;
    if (!facts) return false;
    // A timestamp change alone is not a new recording. Share the read across
    // polls, and recheck if the filesystem reports another change.
    const key = originalKey(path, facts.sha256, now);
    const cached = this.checkedOriginals.get(file);
    if (cached?.key === key) return cached.available;
    const available = verifyOriginal(path, facts.sha256, key).then((result) => {
      // A failed read can be retried. Leave any newer check in the cache.
      if (result === undefined && this.checkedOriginals.get(file)?.available === available) this.checkedOriginals.delete(file);
      return result ?? false;
    });
    this.checkedOriginals.set(file, { key, available });
    return available;
  }

  // --- The list -------------------------------------------------------------

  private list(projectId: string): ImportList {
    if (this.damaged.has(projectId)) throw new PresenterImportError("import_list_unreadable", 503);
    const list = this.lists.get(projectId) ?? { schemaVersion: "presenter-import/v1", files: [] };
    this.lists.set(projectId, list);
    return list;
  }

  private file(projectId: string, fileId: string, includeResolved = false): ImportFile {
    const found = this.list(projectId).files.find((file) => file.fileId === fileId);
    if (!found || (!includeResolved && found.resolution)) throw new PresenterImportError("not_found", 404);
    return found;
  }

  private folder(projectId: string, file: ImportFile): string {
    const folder = join(this.root, projectId, file.fileId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
  }

  private cleanFinding(projectId: string, file: ImportFile): void {
    try { rmSync(join(this.root, projectId, file.fileId, "finding"), { recursive: true, force: true }); }
    catch { file.hold = { state: "cancelled", reason: "disk_unavailable" }; }
  }

  private analysis(projectId: string, file: ImportFile): PresenterAnalysisSubmissionV1 {
    return JSON.parse(readFileSync(join(this.folder(projectId, file), "presenter-analysis.json"), "utf8")) as PresenterAnalysisSubmissionV1;
  }

  /** Written aside and moved into place, so a crash leaves the old list or the new one. */
  private save(projectId: string): void {
    const folder = join(this.root, projectId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const pending = join(folder, "import.json.pending");
    writeFileSync(pending, JSON.stringify(this.list(projectId), null, 1), { mode: 0o600 });
    const written = openSync(pending, "r");
    try { fsyncSync(written); } finally { closeSync(written); }
    renameSync(pending, join(folder, "import.json"));
  }

  /** From where it stopped, or from the start when the file is not the one that was read. */
  private restart(file: ImportFile, principal: PrincipalRef): void {
    const now = sizeAndTime(file.path);
    file.hold = null;
    file.by = principal;
    if (!file.facts || (now && (now.size !== file.size || now.mtimeMs !== file.mtimeMs))) file.stage = "check";
  }

  // --- The work -------------------------------------------------------------

  private start(): void {
    if (this.working || this.closed) return;
    this.working = (async () => {
      for (let next = this.next(); next && !this.closed; next = this.next()) await this.work(next.projectId, next.file);
    })().finally(() => {
      this.working = undefined;
      // Something may have been asked for between the last look and now.
      if (this.next()) this.start();
    });
  }

  /** Every file is looked at first, so sounds and clips are known; then file by file. */
  private next(): { projectId: string; file: ImportFile } | undefined {
    for (const projectId of this.lists.keys()) this.settleSounds(projectId);
    const ready = [...this.lists].flatMap(([projectId, { files }]) => files
      .filter(canAdvance)
      .map((file) => ({ projectId, file })));
    return ready.find(({ file }) => file.stage === "check") ?? ready[0];
  }

  /** Decide what each sound file is, once the clips chosen with it have settled. */
  private settleSounds(projectId: string): void {
    const files = this.list(projectId).files.filter(file => !file.resolution);
    let changed = false;
    for (const sound of files) {
      if (sound.facts?.kind !== "sound" || sound.stage !== "pair" || (sound.hold && sound.hold.state !== "unused_sound")) continue;
      const others = files.filter((file) => file.facts?.kind !== "sound" && (file.pairSoundId === sound.fileId || chosenTogether(file, sound)));
      if (files.some((file) => file.sync && soundInUse(file.sync) === sound.fileId)) {
        Object.assign(sound, { role: "separate_sound", stage: "done", hold: null });
      } else if (sound.hold || files.some((file) => !file.hold && !file.facts) || // It may turn out to be sound too.
          others.some((file) => file.hold?.state === "check_sync" ||
            (!file.hold && ["check", "prepare", "pair"].includes(file.stage)))) {
        continue;
      } else if (files.every((file) => file.facts?.kind === "sound")) {
        Object.assign(sound, { role: "recording", stage: "find" });
      } else {
        // It may be the sound of a clip already here, chosen late. Reading it as a
        // recording could then list that clip's takes a second time.
        sound.hold = { state: "unused_sound", reason: null };
      }
      changed = true;
    }
    if (!changed) return;
    try { this.save(projectId); } catch { /* Worked out again next time; the next step saves too. */ }
  }

  /** One step of one file. Whatever goes wrong stays with that file. */
  private async work(projectId: string, file: ImportFile): Promise<void> {
    const preparing = file.stage === "prepare" || file.stage === "prepare_preview";
    const pendingPrefix = preparing ? `.pending-${randomUUID()}-` : undefined;
    const running = { projectId, file, stop: new AbortController(), cancelled: false, startedAt: Date.now(), pendingPrefix, step: null };
    this.running = running;
    const { stage } = file;
    try {
      await this.services.auth.authorizeRequest(projectId, file.by, "edit_document");
      if (running.stop.signal.aborted) return;
      await ({ check: () => this.check(projectId, file), prepare: () => this.prepare(projectId, file),
        prepare_preview: () => this.prepare(projectId, file, "done"),
        pair: () => this.pair(projectId, file), find: () => this.find(projectId, file),
        publish: () => this.publish(projectId, file), done: () => Promise.resolve() })[stage]();
    } catch (error) {
      if (running.stop.signal.aborted) return; // Cancelled, or carried on after a restart.
      const code = error instanceof StepRefused ? error.code
        : error instanceof ProjectAuthError ? (error.status >= 500 ? "unavailable" : "not_allowed")
        : error instanceof ProjectDocumentError ? (error.status >= 500 ? "unavailable" : "refused_by_catalogue") : "failed";
      file.hold = { state: CANT_READ.has(code) ? "cant_read" : "failed", reason: code };
    } finally {
      if (preparing || stage === "find") file.workMs += Date.now() - running.startedAt;
      if (running.cancelled) this.cleanFinding(projectId, file);
      if (pendingPrefix) {
        // The worker has exited. Clear this attempt even if a failed preview let the import continue.
        try { cleanPendingPreviews(join(this.root, projectId), (name) => name.startsWith(pendingPrefix)); }
        catch { if (running.cancelled) file.hold = { state: "cancelled", reason: "disk_unavailable" }; }
      }
      this.running = undefined;
      try { this.save(projectId); }
      catch { file.hold ??= { state: "failed", reason: "disk_unavailable" }; } // Never spin on a full disk.
    }
  }

  private async step<T>(projectId: string, file: ImportFile, request: object): Promise<T> {
    const running = this.running!, folder = this.folder(projectId, file);
    const reply = await runWorker(this.config, { path: file.path, ...request }, join(folder, "worker.log"), running.stop.signal,
      ({ stage, step, steps }) => { running.step = { stage: String(stage), step: Number(step), steps: Number(steps) }; });
    if (reply.event !== "result") throw new StepRefused(typeof reply.code === "string" ? reply.code : "stopped");
    return reply as T;
  }

  private async check(projectId: string, file: ImportFile): Promise<void> {
    if (!FILE_NAME.test(file.name)) throw new StepRefused("file_name");
    const before = sizeAndTime(file.path);
    const { sha256, byteSize, kind, durationMs, videoStream, audioStream, shotOn, shotAt } =
      await this.step<Facts>(projectId, file, { action: "check" });
    const facts: Facts = { sha256, byteSize, kind, durationMs, videoStream, audioStream, shotOn, shotAt };
    const list = this.list(projectId);
    if (kind !== "sound" && list.files.some((clip) => clip.pairSoundId === file.fileId && !clip.hold && clip.stage === "pair")) {
      throw new StepRefused("not_separate_sound");
    }
    const same = list.files.find((other) => other !== file && other.facts?.sha256 === sha256);
    if (same) {
      // The same bytes are one recording, whatever the copy is called. Use the copy
      // that is there now, and list it once.
      if (same.path === file.path || sizeAndTime(same.path) === null) {
        Object.assign(same, { path: file.path, size: before!.size, mtimeMs: before!.mtimeMs });
      }
      same.pickIds.push(...file.pickIds);
      for (const clip of list.files) if (clip.pairSoundId === file.fileId) clip.pairSoundId = same.fileId;
      if (same.resolution === "removed") delete same.resolution;
      if (same.hold && RETRYABLE.includes(same.hold.state)) this.restart(same, file.by);
      list.files.splice(list.files.indexOf(file), 1);
      rmSync(join(this.root, projectId, file.fileId), { recursive: true, force: true }); // Only our own notes.
      return;
    }
    Object.assign(file, { size: before!.size, mtimeMs: before!.mtimeMs, facts, stage: "prepare",
      previews: null, previewProblem: null, role: null, sync: null, analysed: null, published: null, workMs: 0 });
  }

  private async prepare(projectId: string, file: ImportFile, stage: Stage = "pair"): Promise<void> {
    const { sha256, kind, videoStream, audioStream } = file.facts!;
    const { previews, previewProblem } = await this.step<Pick<ImportFile, "previews" | "previewProblem">>(projectId, file, { action: "prepare",
      sha256, kind, videoStream, audioStream, pendingPrefix: this.running!.pendingPrefix, cache: join(this.root, projectId, "previews"), folder: this.folder(projectId, file) });
    Object.assign(file, { previews, previewProblem, stage });
  }

  private async pair(projectId: string, file: ImportFile): Promise<void> {
    const { files } = this.list(projectId);
    const gone = (other: ImportFile) => Boolean(other.resolution) || ["cancelled", "cant_read"].includes(other.hold?.state ?? "");
    const sounds = files.filter((other) => other.facts?.kind === "sound" && !gone(other) &&
      (file.pairSoundId ? other.fileId === file.pairSoundId : file.allSounds || chosenTogether(other, file)));
    const found = await this.step<Omit<Sync, "confirmed" | "useCameraSound" | "nudgeFrames"> & { unreadableSoundIds: string[] }>(
      projectId, file, { action: "pair", sounds: sounds.map(({ fileId, path }) => ({ fileId, path })) });
    for (const sound of sounds) {
      if (found.unreadableSoundIds.includes(sound.fileId)) sound.hold = { state: "cant_read", reason: "unreadable" };
    }
    file.sync = { version: randomUUID(), state: found.state, soundId: found.soundId, offsetMs: found.offsetMs, reason: found.reason,
      frameRate: found.frameRate, confirmed: false, useCameraSound: false, nudgeFrames: 0 };
    if (found.state === "not_needed" && (file.pairSoundId || files.some((other) => !other.resolution && gone(other) &&
        chosenTogether(other, file) && (other.facts ? other.facts.kind === "sound" : SOUND_NAME.test(other.name))))) {
      // Sound was chosen with this clip but could not be compared. Never settle for
      // the camera's sound without saying so.
      file.sync.state = "unsure";
      found.reason = "sound_unavailable";
    }
    if (file.sync.state === "unsure") file.hold = { state: "check_sync", reason: found.reason };
    else {
      file.stage = file.analysed && file.analysed.soundId === soundInUse(file.sync) &&
        file.analysed.measuredMs === file.sync.offsetMs ? "publish" : "find";
    }
  }

  private async find(projectId: string, file: ImportFile): Promise<void> {
    const { sha256, kind, shotOn, shotAt } = file.facts!, folder = this.folder(projectId, file);
    const soundId = file.sync && soundInUse(file.sync), nudgeFrames = file.sync?.nudgeFrames ?? 0;
    const separate = soundId === null ? undefined : this.file(projectId, soundId, true);
    const offsetMs = separate ? offsetInUse(file.sync!) : 0, measuredMs = file.sync?.offsetMs ?? null;
    const coversMs = separate ? [Math.max(0, -offsetMs),
      Math.min(file.facts!.durationMs, separate.facts!.durationMs - offsetMs)] as [number, number] : null;
    let script: ReturnType<typeof presenterScriptInput>;
    const head = await this.services.readScript(projectId, file.by);
    try { script = presenterScriptInput(head); } catch { throw new StepRefused("script_unreadable"); }
    if (!script.rows.length) throw new StepRefused("script_empty");
    writeFileSync(join(folder, "script.json"), JSON.stringify(script), { mode: 0o600 });
    const { takes } = await this.step<{ takes: number }>(projectId, file, { action: "find", sha256, folder,
      script: join(folder, "script.json"), shotOn, shotAt,
      frameRate: kind === "sound" ? await this.frameRateForSound(projectId, file) : null,
      sound: separate ? { path: separate.path, sha256: separate.facts!.sha256, offsetMs } : null });
    if (takes === 0) {
      // Nothing to list. The script may simply not be the one that was read. If the
      // sound was changed meanwhile, that one has not been listened to yet.
      file.analysed = null;
      if ((file.sync && soundInUse(file.sync)) === soundId) file.hold = { state: "not_matched", reason: null };
    } else Object.assign(file, { analysed: { soundId, measuredMs, nudgeFrames, coversMs }, stage: "publish" });
  }

  /** Cuts in a sound-only recording are counted on the project's frames, for good. */
  private async frameRateForSound(projectId: string, file: ImportFile): Promise<string> {
    const known = (await this.services.recordings.list(projectId, file.by)).recordings
      .find((recording) => recording.file.sha256 === file.facts!.sha256);
    if (known) return known.frameRate;
    const { effective } = await this.services.documents.getSettings(projectId, file.by);
    const { numerator, denominator } = videoFormatTimeline(effective.videoFormat).frameRate;
    return `${numerator}/${denominator}`;
  }

  private async publish(projectId: string, file: ImportFile): Promise<void> {
    const { sync, analysed } = file;
    const soundId = sync && soundInUse(sync);
    if (!analysed || analysed.soundId !== soundId) { file.stage = "find"; return; } // The sound was changed meanwhile.
    let analysis = this.analysis(projectId, file);
    if (sync && soundId !== null) {
      const nudged = nudgedAnalysis(analysis, sync.nudgeFrames - analysed.nudgeFrames, analysed.coversMs);
      if (!nudged) throw new StepRefused("nudge_out_of_range");
      analysis = withFacts(nudged, { sync: { state: "paired", offsetMs: offsetInUse(sync) } });
    } else if (sync?.useCameraSound && sync.state === "paired") {
      const { name, facts } = this.file(projectId, sync.soundId!, true);
      const separateSound: MediaFile = { name, sha256: facts!.sha256, byteSize: facts!.byteSize };
      analysis = withFacts(analysis, { separateSound, sync: { state: "own_sound", offsetMs: null } });
    }
    const { durationMs } = analysis.recordings[0];
    for (let copy = 0; ; copy++) {
      // The catalogue treats content it has seen as already published, so going back
      // to an earlier sync would leave the later one in force. A microsecond on the
      // stated length makes it a new analysis and moves nothing.
      const { duplicateDelivery, analysis: saved } = await this.services.recordings.publish(projectId, file.by,
        copy ? withFacts(analysis, { durationMs: durationMs + copy / 1000 }) : analysis);
      const [recording] = saved.recordings;
      if (duplicateDelivery) {
        const listed = (await this.services.recordings.list(projectId, file.by)).recordings
          .find(({ recordingId }) => recordingId === recording.recordingId);
        if (listed?.latestAnalysisId !== saved.analysisId) continue;
      }
      file.published = { analysisId: saved.analysisId, recordingId: recording.recordingId, takes: saved.takes.length };
      if (file.sync === sync) file.stage = "done"; // Otherwise it was nudged again meanwhile.
      return;
    }
  }
}

class StepRefused extends Error {
  constructor(readonly code: string) { super(code); }
}

const chosenTogether = (a: ImportFile, b: ImportFile) => a.pickIds.some((pickId) => b.pickIds.includes(pickId));

/** Separate sound at the pairing stage waits for the clips rather than running its own step. */
function canAdvance(file: ImportFile): boolean {
  return !file.hold && file.stage !== "done" && !(file.stage === "pair" && file.facts?.kind === "sound");
}

/** The separate sound this clip plays, or null for its own. */
const soundInUse = (sync: Sync): string | null =>
  !sync.useCameraSound && (sync.state === "paired" || sync.confirmed) ? sync.soundId : null;
const offsetInUse = (sync: Sync): number => sync.offsetMs! - sync.nudgeFrames * frameMs(sync.frameRate);

function withFacts(analysis: PresenterAnalysisSubmissionV1,
  facts: Partial<PresenterAnalysisSubmissionV1["recordings"][0]>): PresenterAnalysisSubmissionV1 {
  return { ...analysis, recordings: [{ ...analysis.recordings[0], ...facts }] };
}

function resolved(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

function sizeAndTime(path: string) {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat : null;
  } catch { return null; }
}

function originalKey(path: string, sha256: string, stat: NonNullable<ReturnType<typeof sizeAndTime>>): string {
  return JSON.stringify([path, sha256, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
}

async function verifyOriginal(path: string, sha256: string, key: string): Promise<boolean | undefined> {
  try {
    const hash = createHash("sha256");
    for await (const block of createReadStream(path)) hash.update(block as Buffer);
    const after = sizeAndTime(path);
    if (!after || originalKey(path, sha256, after) !== key) return undefined;
    return `sha256:${hash.digest("hex")}` === sha256;
  } catch { return undefined; }
}

// --- Routes ------------------------------------------------------------------

const ID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const ROUTE = new RegExp(`^/projects/(${ID})/presenter-import(?:/(choose|cancel)|/files/(${ID})/(choose|retry|cancel|pair|sync|use-as-recording|remove|keep))?$`, "u");

function route(path: string, method: string) {
  const match = ROUTE.exec(path);
  if (!match) return null;
  const [, projectId, all, fileId, one] = match;
  const action = all ?? one;
  return method === (action === undefined ? "GET" : "POST") ? { projectId: projectId!, fileId, action } : null;
}

/** Shared exact route and method rule for the browser gate. */
export function isPresenterImportRoute(path: string, method: string): boolean {
  return route(path, method) !== null;
}

const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

async function syncBody(request: Request): Promise<{ sound: "separate" | "camera"; nudgeFrames: number; syncVersion: string }> {
  const body: unknown = await request.json().catch(() => null);
  if (body && typeof body === "object" && Object.keys(body).sort().join() === "nudgeFrames,sound,syncVersion") {
    const { sound, nudgeFrames, syncVersion } = body as Record<string, unknown>;
    if ((sound === "separate" || sound === "camera") && typeof nudgeFrames === "number" &&
      typeof syncVersion === "string" && UUID.test(syncVersion)) return { sound, nudgeFrames, syncVersion };
  }
  throw new PresenterImportError("invalid_request", 400);
}

/** Editors and producers only, for reading too. A request can never name a path. */
export function createPresenterImportHandler(auth: ProjectAuthorizationService, identity: SuiteIdentityPort, imports?: PresenterImport) {
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const match = url.pathname.startsWith("/v1/") ? route(url.pathname.slice(3), request.method) : null;
    if (!match) return undefined;
    const { projectId, fileId, action } = match;
    try {
      const principal = await auth.authenticateRequest(request, identity);
      const allowed = () => auth.authorizeRequest(projectId, principal, "edit_document");
      await allowed();
      if (!imports) return reply(503, { error: "presenter_import_unavailable" });
      if (url.search || (action !== "sync" && request.body !== null && await request.text() !== "")) {
        throw new PresenterImportError("invalid_request", 400);
      }
      let chosen: Awaited<ReturnType<PresenterImport["choose"]>> | undefined;
      if (action === "choose") chosen = await imports.choose(projectId, principal, request.signal, allowed, fileId);
      else if (action === "cancel") imports.cancel(projectId, fileId);
      else if (action === "retry") imports.retry(projectId, fileId!, principal);
      else if (action === "pair") imports.pairAgain(projectId, fileId!, principal);
      else if (action === "sync") imports.setSync(projectId, fileId!, principal, await syncBody(request));
      else if (action === "use-as-recording") imports.useAsRecording(projectId, fileId!, principal);
      else if (action === "remove" || action === "keep") imports.resolveStopped(projectId, fileId!, action === "remove" ? "removed" : "kept");
      return reply(200, { ...await imports.view(projectId), ...(chosen && { chosen }) });
    } catch (error) {
      if (error instanceof PresenterImportError || error instanceof ProjectAuthError) return reply(error.status, { error: error.code });
      return reply(503, { error: "presenter_import_failed" });
    }
  };
}

