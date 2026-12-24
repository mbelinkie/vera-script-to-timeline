import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdtemp, open, readFile, realpath, rm, stat, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join } from "node:path";

/** Refusals the person can act on. Messages never contain a path or tool output. */
export class LocalFileRefusal extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}

export type LocalFileKind = "video" | "picture" | "sound";
export interface LocalFileTools { ffmpeg: string; ffprobe: string }
export interface LocalFileFacts {
  kind: LocalFileKind;
  format: string;
  sha256: string;
  byteSize: number;
  width?: number;
  height?: number;
  durationMs?: number;
  /** Decodable video frames, for a whole-file placement. */
  frameCount?: number;
}
/** Small copies only: what Research shares in place of the original. */
export interface LocalFileDerivatives { thumbnail?: Buffer; preview?: Buffer; peaks?: number[] }
export interface CheckedLocalFile { path: string; statKey: string; facts: LocalFileFacts; derivatives: LocalFileDerivatives }

// Research's own limits (packages/contracts local-file-identity.ts and library.ts).
const MAX_THUMBNAIL_BYTES = 420 * 1024;
const MAX_VIDEO_PREVIEW_BYTES = 1024 * 1024;
const PREVIEW_MS = 15_000;
const MAX_SOUND_MS = 30 * 60_000;
const PEAKS = 256;
const PCM_RATE = 8_000;
const MAX_SIDE = 32_768;

const PICTURES = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const VIDEOS = new Set([".mp4", ".mov", ".mkv", ".webm"]);
const SOUNDS = new Set([".mp3", ".wav", ".m4a", ".flac", ".ogg"]);
const PICTURE_DEMUXERS = "png_pipe,jpeg_pipe,webp_pipe";
const VIDEO_DEMUXERS = "mov,matroska,webm";
const SOUND_DEMUXERS = "mp3,wav,flac,ogg,mov,matroska,webm";
const TOOL_ENV = { PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", LC_ALL: "C" };

export const missingOriginal = () => new LocalFileRefusal("original_missing", 409,
  "The original has moved or changed on this Mac.");
const changed = () => new LocalFileRefusal("file_changed", 409, "The file changed while it was being checked. Choose it again.");
const unsupported = () => new LocalFileRefusal("unsupported_file", 422,
  "VERA can’t use this kind of file. Choose an MP4, MOV, MKV or WebM video, a JPEG, PNG or WebP picture, or an MP3, WAV, M4A, FLAC or OGG sound.");
const unreadable = () => new LocalFileRefusal("unreadable_file", 422, "VERA couldn’t read this file. It may be damaged or incomplete.");

const statKeyOf = (info: BigIntStats) => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");

/** Resolve the folder once and keep the exact name, so a link can never stand in for the file. */
export async function pickedPath(path: string): Promise<string> {
  if (!isAbsolute(path) || path.includes("\0")) throw missingOriginal();
  try { return join(await realpath(dirname(path)), basename(path)); } catch { throw missingOriginal(); }
}

/** Read-only. The handle must still be the named, unchanged file when `work` ends. */
async function withOriginal<T>(path: string, expected: string | null,
  work: (file: FileHandle, info: BigIntStats) => Promise<T>): Promise<T> {
  let file: FileHandle;
  try {
    if (await realpath(dirname(path)) !== dirname(path)) throw new Error();
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch { throw missingOriginal(); }
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size <= 0n || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw unsupported();
    const key = statKeyOf(before);
    if (expected !== null && key !== expected) throw changed();
    let result: T;
    let failure: unknown;
    let failed = false;
    try { result = await work(file, before); } catch (error) { failed = true; failure = error; }
    const [held, named] = await Promise.all([file.stat({ bigint: true }), lstat(path, { bigint: true }).catch(() => null)]);
    // A replaced file explains a decoder failure better than the decoder does.
    if (statKeyOf(held) !== key || !named || statKeyOf(named) !== key) throw changed();
    if (failed) throw failure;
    return result!;
  } finally { await file.close(); }
}

export interface LocalFileFingerprint { sha256: string; byteSize: number; statKey: string }

export async function fingerprintOriginal(path: string, signal: AbortSignal): Promise<LocalFileFingerprint> {
  return await withOriginal(path, null, async (file, info) => {
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(1 << 20);
    let byteSize = 0;
    for (;;) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(chunk, 0, chunk.length, byteSize);
      if (!bytesRead) break;
      hash.update(chunk.subarray(0, bytesRead));
      byteSize += bytesRead;
    }
    if (BigInt(byteSize) !== info.size) throw changed();
    return { sha256: hash.digest("hex"), byteSize, statKey: statKeyOf(info) };
  });
}

/** The cheap first look: null when the name no longer leads to a plain file. */
export async function originalStatKey(path: string): Promise<string | null> {
  try {
    if (await realpath(dirname(path)) !== dirname(path)) return null;
    const info = await lstat(path, { bigint: true });
    return info.isFile() ? statKeyOf(info) : null;
  } catch { return null; }
}

interface ToolResult { code: number | null; stdout: Buffer; stderr: string }

/** Tools see the open file as standard input, never its name, and may open nothing else. */
async function tool(command: string, args: readonly string[], file: FileHandle, signal: AbortSignal,
  maxBytes: number, timeoutMs: number): Promise<ToolResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [file.fd, "pipe", "pipe"], env: TOOL_ENV,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), killSignal: "SIGKILL" });
    const parts: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let problem: Error | null = null;
    child.stdout!.on("data", (part: Buffer) => {
      size += part.length;
      if (size > maxBytes) { problem ??= unreadable(); child.kill("SIGKILL"); } else parts.push(part);
    });
    child.stderr!.on("data", (part: Buffer) => { if (stderr.length < 16_384) stderr += part.toString("utf8"); });
    child.on("error", (error: NodeJS.ErrnoException) => {
      problem ??= error.code === "ENOENT"
        ? new LocalFileRefusal("tools_missing", 503, "VERA needs FFmpeg on this Mac to check files.") : unreadable();
      if (child.pid === undefined) reject(problem);
    });
    // Settle only once the child has let go of the original.
    child.on("close", (code) => {
      if (signal.aborted) reject(new Error("cancelled"));
      else if (problem) reject(problem);
      else resolve({ code, stdout: Buffer.concat(parts), stderr });
    });
  });
}

const INPUT = ["-max_alloc", "67108864", "-protocol_whitelist", "fd", "-format_whitelist"];

async function ffmpegToFiles(tools: LocalFileTools, file: FileHandle, signal: AbortSignal, demuxers: string,
  build: (folder: string) => { args: string[]; outputs: [name: string, max: number][] }): Promise<Buffer[]> {
  const folder = await mkdtemp(join(tmpdir(), "vera-local-file-"));
  try {
    const { args, outputs } = build(folder);
    const result = await tool(tools.ffmpeg, ["-nostdin", "-v", "error", ...INPUT, demuxers, ...args], file, signal, 1024, 120_000);
    if (result.code !== 0) throw unreadable();
    return await Promise.all(outputs.map(async ([name, max]) => {
      const { size } = await stat(join(folder, name));
      if (size <= 0 || size > max) throw unreadable();
      return await readFile(join(folder, name));
    }));
  } catch (error) {
    if (error instanceof LocalFileRefusal || signal.aborted) throw error;
    throw unreadable();
  } finally { await rm(folder, { recursive: true, force: true }); }
}

interface ProbeStream {
  codec_type?: string; codec_name?: string; width?: number; height?: number; sample_aspect_ratio?: string;
  nb_frames?: string; nb_read_packets?: string;
  tags?: { rotate?: string }; side_data_list?: { rotation?: number }[];
}
interface Probe {
  format?: { format_name?: string; duration?: string };
  streams?: ProbeStream[];
  frames?: { tags?: { Orientation?: string }; side_data_list?: { displaymatrix?: string }[] }[];
}

async function probe(tools: LocalFileTools, file: FileHandle, signal: AbortSignal, demuxers: string, args: readonly string[]): Promise<Probe | null> {
  const result = await tool(tools.ffprobe, ["-v", "error", ...INPUT, demuxers, ...args, "-of", "json", "fd:"],
    file, signal, 1 << 20, 120_000);
  if (result.code !== 0) return null;
  try { return JSON.parse(result.stdout.toString("utf8")) as Probe; } catch { return null; }
}

const side = (value: number | undefined): value is number =>
  Number.isSafeInteger(value) && value! > 0 && value! <= MAX_SIDE;
/** FFmpeg 8 carries a photo's Exif (its direction, and where it was taken) on the frame, past -map_metadata. */
const bare = "sidedata=mode=delete";
const fit = "scale=w='min(320,iw)':h='min(320,ih)':force_original_aspect_ratio=decrease";

/** Exif orientations 1 to 8 as the signs of a display matrix's a, b, c and d. */
const ORIENTATION_MATRICES = ["", "1,0,0,1", "-1,0,0,1", "-1,0,0,-1", "1,0,0,-1", "0,1,1,0", "0,1,-1,0", "0,-1,-1,0", "0,-1,1,0"];

/** FFmpeg up to 7 reports the Exif note as a tag; FFmpeg 8 turns it into a display matrix. */
function pictureOrientation(frame: NonNullable<Probe["frames"]>[number] | undefined): number {
  const tag = frame?.tags?.Orientation?.trim();
  if (tag) return Number(tag);
  const matrix = frame?.side_data_list?.find((data) => data.displaymatrix)?.displaymatrix;
  // Each line is an offset and three numbers: "00000000:  0  65536  0".
  const rows = matrix?.trim().split("\n").map((line) => line.replace(/^\s*\d+:/, "").trim().split(/\s+/).map(Number));
  if (!rows || rows.length < 2) return 1;
  const signs = [rows[0]![0], rows[0]![1], rows[1]![0], rows[1]![1]].map((value) => Math.sign(value ?? 0) || 0).join(",");
  return Math.max(1, ORIENTATION_MATRICES.indexOf(signs));
}

async function checkPicture(open: Opener, tools: LocalFileTools, signal: AbortSignal) {
  const found = await open((file) => probe(tools, file, signal, PICTURE_DEMUXERS,
    ["-show_entries", "stream=codec_name,width,height:frame_tags=Orientation", "-show_frames", "-read_intervals", "%+#1"]));
  const image = found?.streams?.[0];
  const format = { mjpeg: "jpeg", png: "png", webp: "webp" }[image?.codec_name ?? ""];
  if (!image || !format || !side(image.width) || !side(image.height)) throw unreadable();
  if (image.width * image.height > 25_000_000) {
    throw new LocalFileRefusal("picture_too_large", 422, "This picture is too large. Use one of 25 megapixels or fewer.");
  }
  // A camera's sideways photo is stored flat with a note saying which way is up.
  const orientation = pictureOrientation(found?.frames?.[0]);
  const turn = ["", "", "hflip", "hflip,vflip", "vflip", "transpose=0", "transpose=1", "transpose=3", "transpose=2"][orientation] ?? "";
  const render = async (jpeg: boolean) => {
    const name = jpeg ? "thumbnail.jpg" : "thumbnail.png";
    const [bytes] = await open((file) => ffmpegToFiles(tools, file, signal, PICTURE_DEMUXERS, (folder) => ({
      args: ["-noautorotate", "-i", "fd:", "-map", "0:v:0", "-map_metadata", "-1", "-vf", [turn, fit, bare].filter(Boolean).join(","),
        "-frames:v", "1", ...(jpeg ? ["-c:v", "mjpeg", "-q:v", "5"] : ["-c:v", "png", "-pix_fmt", "rgba"]), join(folder, name)],
      outputs: [[name, MAX_THUMBNAIL_BYTES]],
    })));
    return bytes!;
  };
  const turned = orientation >= 5 && orientation <= 8;
  return { kind: "picture" as const, format, width: turned ? image.height : image.width,
    height: turned ? image.width : image.height, render };
}

async function checkVideo(open: Opener, tools: LocalFileTools, signal: AbortSignal, extension: string) {
  const entries = "format=format_name,duration:stream=codec_type,codec_name,width,height,sample_aspect_ratio,nb_frames,nb_read_packets" +
    ":stream_tags=rotate:stream_side_data=rotation";
  // "V" leaves out cover art, which is a picture stream inside a sound file.
  const read = (extra: readonly string[]) => open((file) => probe(tools, file, signal, VIDEO_DEMUXERS,
    ["-select_streams", "V:0", ...extra, "-show_entries", entries]));
  const found = await read([]);
  const video = found?.streams?.[0];
  if (!found || !video) return null;
  const durationMs = Math.round(Number(found.format?.duration) * 1000);
  const container = found.format?.format_name ?? "";
  if (!side(video.width) || !side(video.height) || !Number.isSafeInteger(durationMs) || durationMs <= 0) throw unreadable();
  if (container.startsWith("mov") !== [".mp4", ".mov"].includes(extension)) {
    throw new LocalFileRefusal("wrong_extension", 422, "This file’s name doesn’t match what is inside it.");
  }
  let frameCount = Number(video.nb_frames);
  // Matroska and WebM do not record a frame count; count without decoding.
  if (!Number.isSafeInteger(frameCount) || frameCount <= 0) {
    frameCount = Number((await read(["-count_packets"]))?.streams?.[0]?.nb_read_packets);
  }
  if (!Number.isSafeInteger(frameCount) || frameCount <= 0) throw unreadable();
  const [across, down] = (video.sample_aspect_ratio ?? "1:1").split(":").map(Number);
  const width = Math.max(1, Math.round(video.width * (across && down ? across / down : 1)));
  if (!side(width)) throw unreadable();
  const rotation = video.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ?? Number(video.tags?.rotate ?? 0);
  const turned = Math.abs(Math.round(rotation)) % 180 === 90;
  // FFmpeg turns the picture before this filter, so square the pixels first.
  const scale = "scale=w='trunc(iw*if(gt(sar,0),sar,1)/2)*2':h='trunc(ih/2)*2',setsar=1," +
    "scale=w=320:h=320:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1";
  const [preview, thumbnail] = await open((file) => ffmpegToFiles(tools, file, signal, VIDEO_DEMUXERS, (folder) => ({
    args: ["-i", "fd:", "-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1", "-vf", scale,
      "-t", String(Math.min(PREVIEW_MS - 100, durationMs) / 1000), "-r", "15", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast",
      "-b:v", "260k", "-maxrate", "300k", "-bufsize", "300k", "-c:a", "aac", "-b:a", "24k", "-ac", "1", "-ar", "16000",
      "-movflags", "+faststart", "-fs", String(MAX_VIDEO_PREVIEW_BYTES), join(folder, "preview.mp4"),
      "-map", "0:V:0", "-map_metadata", "-1", "-vf", scale, "-frames:v", "1",
      // A phone's 10-bit video would otherwise make a 16-bit PNG, too big for the Library.
      "-c:v", "png", "-pix_fmt", "rgb24", join(folder, "thumbnail.png")],
    outputs: [["preview.mp4", MAX_VIDEO_PREVIEW_BYTES], ["thumbnail.png", MAX_THUMBNAIL_BYTES]],
  })));
  return { kind: "video" as const, format: extension.slice(1), width: turned ? video.height : width,
    height: turned ? width : video.height, durationMs, frameCount, preview: preview!, thumbnail: thumbnail! };
}

const SOUND_FORMATS: [prefix: string, format: string][] = [
  ["mp3", "mp3"], ["wav", "wav"], ["flac", "flac"], ["ogg", "ogg"], ["mov", "m4a"], ["matroska", "webm"],
];

async function checkSound(open: Opener, tools: LocalFileTools, signal: AbortSignal, sha256: string) {
  const found = await open((file) => probe(tools, file, signal, SOUND_DEMUXERS,
    ["-select_streams", "a:0", "-show_entries", "format=format_name:stream=codec_type"]));
  const format = SOUND_FORMATS.find(([prefix]) => found?.format?.format_name?.startsWith(prefix))?.[1];
  if (!format || !found?.streams?.length) throw unreadable();
  if (await open((file) => probe(tools, file, signal, SOUND_DEMUXERS, ["-select_streams", "V:0", "-show_entries", "stream=codec_type"]))
    .then((other) => other?.streams?.length)) throw unsupported();
  // Decode slightly past the limit so a longer file cannot pass as exactly the limit.
  const seconds = MAX_SOUND_MS / 1000 + 0.5;
  const decoded = await open((file) => tool(tools.ffmpeg, ["-nostdin", "-v", "error", ...INPUT, SOUND_DEMUXERS, "-i", "fd:",
    "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", String(PCM_RATE), "-t", String(seconds), "-f", "s16le", "pipe:1"],
    file, signal, Math.ceil(seconds * PCM_RATE * 2) + 4096, 180_000));
  const pcm = decoded.stdout;
  if (decoded.code !== 0 || !pcm.length || pcm.length % 2) throw unreadable();
  const samples = pcm.length / 2;
  const durationMs = Math.max(1, Math.round(samples * 1000 / PCM_RATE));
  if (samples > MAX_SOUND_MS * PCM_RATE / 1000) {
    throw new LocalFileRefusal("sound_too_long", 422, "This sound is longer than 30 minutes, the most the Library takes.");
  }
  const peaks = Array.from({ length: PEAKS }, (_, bin) => {
    const start = Math.floor(bin * samples / PEAKS);
    const end = Math.min(samples, Math.max(start + 1, Math.floor((bin + 1) * samples / PEAKS)));
    let peak = 0;
    for (let at = start; at < end; at++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(at * 2)) / 32_768);
    return Math.min(1, peak);
  });
  let clip = pcm.subarray(0, PREVIEW_MS * PCM_RATE * 2 / 1000);
  // Research refuses a preview that is the original itself.
  if (createHash("sha256").update(monoWave(clip)).digest("hex") === sha256 && clip.length > 2) clip = clip.subarray(0, -2);
  return { kind: "sound" as const, format, durationMs, peaks, preview: monoWave(clip) };
}

/** The fixed 8 kHz layout Research admits as a sound preview. */
function monoWave(pcm: Buffer): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + pcm.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(PCM_RATE, 24); head.writeUInt32LE(PCM_RATE * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/** Each pass opens the original afresh: tools share, and move, an open file's position. */
type Opener = <T>(work: (file: FileHandle) => Promise<T>) => Promise<T>;

/** Prove the file is readable media and measure it. The original is only ever opened for reading. */
export async function checkLocalFile(path: string, tools: LocalFileTools, signal: AbortSignal): Promise<CheckedLocalFile> {
  const extension = extname(path).toLowerCase();
  if (!PICTURES.has(extension) && !VIDEOS.has(extension) && !SOUNDS.has(extension)) throw unsupported();
  const { sha256, byteSize, statKey } = await fingerprintOriginal(path, signal);
  const opener: Opener = (work) => withOriginal(path, statKey, work);
  const base = { sha256, byteSize };
  if (PICTURES.has(extension)) {
    const { render, ...found } = await checkPicture(opener, tools, signal);
    let thumbnail = await render(false);
    if (createHash("sha256").update(thumbnail).digest("hex") === sha256) thumbnail = await render(true);
    return { path, statKey, facts: { ...base, ...found }, derivatives: { thumbnail } };
  }
  if (VIDEOS.has(extension)) {
    const video = await checkVideo(opener, tools, signal, extension);
    if (video) {
      const { preview, thumbnail, ...found } = video;
      return { path, statKey, facts: { ...base, ...found }, derivatives: { preview, thumbnail } };
    }
    if (![".mp4", ".webm"].includes(extension)) throw unreadable();
    // An MP4 or WebM can hold sound alone.
  }
  const { peaks, preview, ...found } = await checkSound(opener, tools, signal, sha256);
  return { path, statKey, facts: { ...base, ...found }, derivatives: { peaks, preview } };
}
