import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join } from "node:path";

import type { CatalogueRecording, RationalRate } from "@vera/contracts/v2";
import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import type { PresenterRecordingsService } from "@vera/project-documents";
import type { PresenterImport } from "./presenter-import.js";
import { streamPreviewArtifact, type PreviewArtifact } from "./script-preview-media.js";

const ID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const ROUTE = new RegExp(`^/projects/(${ID})/presenter-recordings/(${ID})/preview(?:/(?:(video|audio|waveform)|camera-(audio|waveform)))?$`, "u");
type SoundAsset = "audio" | "waveform";
type Asset = "video" | SoundAsset;

function route(path: string, method: string) {
  const match = ROUTE.exec(path);
  if (!match || method !== "GET") return null;
  return { projectId: match[1]!, recordingId: match[2]!, asset: match[3] as Asset | undefined,
    cameraAsset: match[4] as SoundAsset | undefined };
}

export const isPresenterMediaRoute = (path: string, method: string): boolean => route(path, method) !== null;

const VIDEO_COOKIE = "vera-presenter-video";
const VIDEO_COOKIE_SECONDS = 600;

/** Native video requests cannot send the Authoring headers. Only an embedded video on this origin may use its permit. */
export function isNativePresenterVideo(request: Request, path: string, origin: string): boolean {
  const url = new URL(request.url), suppliedOrigin = request.headers.get("origin");
  return url.origin === origin && !url.search && route(path, request.method)?.asset === "video" &&
    request.headers.get("sec-fetch-site") === "same-origin" && request.headers.get("sec-fetch-dest") === "video" &&
    request.headers.get("sec-fetch-mode") !== "navigate" && (suppliedOrigin === null || suppliedOrigin === origin);
}

function videoProof(authorization: string, origin: string, path: string, expiry: string) {
  return createHmac("sha256", authorization).update(JSON.stringify([VIDEO_COOKIE, origin, path, expiry])).digest();
}

export function presenterVideoCookie(authorization: string, origin: string, path: string): string {
  const expiry = String(Math.floor(Date.now() / 1000) + VIDEO_COOKIE_SECONDS);
  const proof = videoProof(authorization, origin, path, expiry).toString("hex");
  return `${VIDEO_COOKIE}=${expiry}.${proof}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${VIDEO_COOKIE_SECONDS}` +
    (origin.startsWith("https:") ? "; Secure" : "");
}

export function permitsPresenterVideo(request: Request, authorization: string, origin: string): boolean {
  const path = new URL(request.url).pathname;
  const permits = (request.headers.get("cookie") ?? "").split(";").map(value => value.trim())
    .filter(value => value.startsWith(VIDEO_COOKIE + "="));
  if (permits.length !== 1) return false;
  const match = /^(\d{10,12})\.([a-f0-9]{64})$/u.exec(permits[0]!.slice(VIDEO_COOKIE.length + 1));
  return !!match && Number(match[1]) >= Date.now() / 1000 &&
    timingSafeEqual(Buffer.from(match[2]!, "hex"), videoProof(authorization, origin, path, match[1]!));
}

const MIME = { "proxy.mp4": "video/mp4", "audio.wav": "audio/wav", "audio.m4a": "audio/mp4", "waveform.json": "application/json" };
type Filename = keyof typeof MIME;
type Source = NonNullable<ReturnType<PresenterImport["previewSource"]>>;
type LocalFile = Source["file"];
type Media = PreviewArtifact & { mime: string };
type Samples = { count: number; rate: number };

const HASH = /^sha256:[0-9a-f]{64}$/u;
const ZERO = { numerator: 0, denominator: 1 };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid preview receipt");
  return value as Record<string, unknown>;
}

function integer(value: unknown, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) throw new Error("Invalid preview receipt");
  return value;
}

function fraction(value: unknown, minimum: number) {
  const { numerator, denominator } = record(value);
  return { numerator: integer(numerator, minimum), denominator: integer(denominator, 1) };
}

async function privatePath(path: string): Promise<string> {
  if (await realpath(path) !== path) throw new Error("Linked preview");
  return path;
}

// Receipts include the tool's capability listing. Media and waveform data
// use the streaming reader without this bounded metadata buffer.
async function receipt(path: string, expectedHash?: unknown) {
  const file = await open(await privatePath(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > 1024 * 1024) throw new Error("Invalid preview receipt");
    const bytes = Buffer.alloc(stat.size);
    if ((await file.read(bytes)).bytesRead !== bytes.length || (await file.stat()).size !== stat.size ||
        expectedHash !== undefined && "sha256:" + createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
      throw new Error("Invalid preview receipt");
    }
    return record(JSON.parse(bytes.toString("utf8")));
  } finally {
    await file.close();
  }
}

async function media(path: string, expected: Filename, value: unknown): Promise<Media> {
  const { name, contentHash, sizeBytes } = record(value);
  if (name !== expected || typeof contentHash !== "string" || !HASH.test(contentHash)) throw new Error("Invalid preview artifact");
  return { path: await privatePath(path), contentHash, sizeBytes: integer(sizeBytes, 1), mime: MIME[expected] };
}

async function clipPreview(cache: string, file: LocalFile, stage: "proxy" | "audio" | "waveform", name: Filename) {
  const saved = file.previews?.[stage];
  const parts = typeof saved === "string" && /^([a-f0-9]{64})\/(proxy|audio|waveform)\/bundles\/([a-f0-9]{32})\/([^/]+)$/u.exec(saved);
  if (!parts || parts[2] !== stage || parts[4] !== name) throw new Error("Invalid preview locator");
  const [, generation, , bundle] = parts;
  const stageFolder = join(cache, generation!, stage);
  const folder = join(stageFolder, "bundles", bundle!);
  const pointer = await receipt(join(stageFolder, "published.json"));
  if (pointer.bundleId !== bundle || typeof pointer.receiptHash !== "string" || !HASH.test(pointer.receiptHash)) {
    throw new Error("Invalid preview pointer");
  }
  const proof = await receipt(join(folder, "receipt.json"), pointer.receiptHash);
  const source = record(proof.source);
  if (proof.schemaVersion !== 1 || proof.stage !== stage || proof.generationIdentity !== "sha256:" + generation ||
      source.contentHash !== file.hash || source.videoStreamIndex !== file.videoStream || source.audioStreamIndex !== file.audioStream) {
    throw new Error("Invalid preview receipt");
  }
  return { artifact: await media(join(folder, name), name, proof.artifact), evidence: record(proof.evidence), generation };
}

async function soundPreview(cache: string, file: LocalFile) {
  if (!HASH.test(file.hash)) throw new Error("Invalid recording hash");
  const location = `sound/${file.hash.slice(7)}-v2`;
  if (file.previews?.audio !== location + "/audio.m4a" || file.previews.waveform !== location + "/waveform.json") {
    throw new Error("Invalid sound locator");
  }
  const folder = join(cache, location);
  const proof = await receipt(join(folder, "receipt.json"));
  if (proof.schemaVersion !== 1 || proof.sourceHash !== file.hash) throw new Error("Invalid sound receipt");
  const artifacts = record(proof.artifacts);
  return {
    audio: await media(join(folder, "audio.m4a"), "audio.m4a", artifacts["audio.m4a"]),
    waveform: await media(join(folder, "waveform.json"), "waveform.json", artifacts["waveform.json"]),
    samples: { count: integer(proof.sampleCount, 1), rate: integer(proof.sampleRate, 1) },
  };
}

function sameRate(one: RationalRate, other: RationalRate) {
  return BigInt(one.numerator) * BigInt(other.denominator) === BigInt(other.numerator) * BigInt(one.denominator);
}

async function previews(source: Source, recording: CatalogueRecording, cameraOnly: boolean) {
  const { cache, file, sound, sync } = source;
  const [numerator, denominator] = recording.frameRate.split("/").map(Number);
  const frameRate = fraction({ numerator, denominator }, 1);
  if (!recording.hasPicture) {
    const { audio, waveform, samples } = await soundPreview(cache, file);
    // The last frame cell can cover a partial audio frame interval.
    const perFrame = BigInt(samples.rate) * BigInt(frameRate.denominator);
    const frameCount = integer(Number((BigInt(samples.count) * BigInt(frameRate.numerator) + perFrame - 1n) / perFrame), 1);
    return { frameRate, frameCount, video: null, videoOrigin: ZERO, camera: null, audio, waveform, samples };
  }
  const proxy = await clipPreview(cache, file, "proxy", "proxy.mp4");
  const mapping = record(proxy.evidence.frameMap);
  const frameCount = integer(mapping.sourceFrameCount, 1);
  const videoOrigin = fraction(mapping.proxyPtsOrigin, Number.MIN_SAFE_INTEGER);
  if (mapping.method !== "frame-index-identity/v1" || mapping.proxyFrameCount !== frameCount ||
      !sameRate(frameRate, fraction(mapping.sourceRate, 1)) || !sameRate(frameRate, fraction(mapping.proxyRate, 1))) {
    throw new Error("Invalid proxy frame map");
  }
  const audio = await clipPreview(cache, file, "audio", "audio.wav");
  const waveform = await clipPreview(cache, file, "waveform", "waveform.json");
  if (audio.generation !== proxy.generation || waveform.generation !== proxy.generation ||
      waveform.evidence.audioHash !== audio.artifact.contentHash || audio.evidence.status !== "aligned" ||
      audio.evidence.sourceVideoFrameCount !== frameCount) throw new Error("Mismatched preview sound");
  const samples: Samples = { count: integer(audio.evidence.outputAudioFrames, 1), rate: integer(audio.evidence.sampleRate, 1) };
  // The WAV starts on picture frame zero. For pairing, the camera clock also
  // includes any camera samples that preceded that frame.
  const camera = { audio: audio.artifact, waveform: waveform.artifact, samples,
    samplesBeforePicture: integer(audio.evidence.sourceSamplesSkipped, 0) };
  const selected = sync && !cameraOnly ? await soundPreview(cache, sound) : camera;
  return { frameRate, frameCount, video: proxy.artifact, videoOrigin, camera,
    audio: selected.audio, waveform: selected.waveform, samples: selected.samples };
}

// Keep the receipt's cadence and the saved decimal measurement exact until
// the player converts seconds to its media clock. A positive nudge delays sound.
function decimalMilliseconds(ms: number) {
  const match = /^(-?\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/u.exec(String(ms));
  if (!match) throw new Error("Invalid sound offset");
  const [, whole, digits = "", exponent = "0"] = match;
  const places = digits.length + 3 - Number(exponent);
  const value = BigInt(whole! + digits);
  return places >= 0 ? { n: value, d: 10n ** BigInt(places) } : { n: value * 10n ** BigInt(-places), d: 1n };
}

function time(n: bigint, d: bigint) {
  let a = n < 0n ? -n : n, b = d;
  while (b) [a, b] = [b, a % b];
  return { numerator: String(n / a), denominator: String(d / a) };
}

function clock(info: Awaited<ReturnType<typeof previews>>, sync: Source["sync"]) {
  const { frameRate, videoOrigin, video, camera, samples } = info;
  const n = BigInt(frameRate.numerator), d = BigInt(frameRate.denominator);
  const originN = BigInt(videoOrigin.numerator), originD = BigInt(videoOrigin.denominator);
  const pairingRate = BigInt(camera?.samples.rate ?? 1);
  const pictureStart = BigInt(camera?.samplesBeforePicture ?? 0);
  const measured = decimalMilliseconds(sync?.offsetMs ?? 0);
  const soundOriginN = pictureStart * measured.d + measured.n * pairingRate;
  const soundOriginD = pairingRate * measured.d;
  const nudge = BigInt(sync?.nudgeFrames ?? 0);
  const at = (frame: number) => {
    const f = BigInt(frame);
    const frameTime = time(f * d, n);
    return {
      video: video ? time(originN * n + f * d * originD, originD * n) : null,
      audio: sync ? time(soundOriginN * n + (f - nudge) * d * soundOriginD, soundOriginD * n) : frameTime,
      ...(camera && { cameraAudio: frameTime }),
    };
  };
  const duration = ({ count, rate }: Samples) => time(BigInt(count), BigInt(rate));
  return { at, audioDuration: duration(samples), ...(camera && { cameraAudioDuration: duration(camera.samples) }) };
}

function frameRange(query: URLSearchParams, count: number) {
  if (query.size === 0) return null;
  const start = query.get("startFrame"), end = query.get("endFrame");
  if (query.size !== 2 || start === null || end === null || !/^\d+$/u.test(start) || !/^\d+$/u.test(end)) return false;
  const startFrame = Number(start), endFrame = Number(end);
  return endFrame > startFrame && endFrame <= count ? { startFrame, endFrame } : false;
}

const reply = (status: number, body: unknown) => Response.json(body, { status, headers: {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
} });

function offline(problem?: string | null) {
  return reply(409, { error: problem && /^[a-z][a-z0-9_]{0,79}$/u.test(problem) ? problem : "offline" });
}

export function createPresenterMediaHandler(auth: ProjectAuthorizationService, identity: SuiteIdentityPort,
  recordings: PresenterRecordingsService, imports?: PresenterImport) {
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const match = url.pathname.startsWith("/v1/") ? route(url.pathname.slice(3), request.method) : null;
    if (!match) return undefined;
    const { projectId, recordingId, asset, cameraAsset } = match;
    try {
      const principal = await auth.authenticateRequest(request, identity);
      const authorize = () => auth.authorizeRequest(projectId, principal, "view_document");
      await authorize();
      if (!imports?.previewFolderAvailable()) return reply(503, { error: "presenter_media_unavailable" });
      if ((asset || cameraAsset) && url.search) return reply(400, { error: "invalid_request" });
      const catalogue = await recordings.list(projectId, principal);
      const recording = catalogue.recordings.find((item) => item.recordingId === recordingId);
      if (!recording) return reply(404, { error: "not_found" });
      try {
        const source = imports.previewSource(projectId, recording);
        if (!source || !await source.current()) return offline();
        const problem = source.file.problem ?? (cameraAsset ? null : source.sound.problem);
        if (problem) return offline(problem);
        if ((asset === "video" || cameraAsset) && !recording.hasPicture) return reply(404, { error: "not_found" });
        const info = await previews(source, recording, cameraAsset !== undefined);
        const stillAllowed = async () => {
          if (!await source.current()) throw new Error("Recording changed");
          await authorize();
        };
        if (asset || cameraAsset) {
          const artifact = cameraAsset ? info.camera![cameraAsset] : info[asset!]!;
          return await streamPreviewArtifact(request, { artifact, release: async () => {} }, artifact.mime, stillAllowed);
        }
        const range = frameRange(url.searchParams, info.frameCount);
        if (range === false) return reply(400, { error: "invalid_frame_range" });
        const { at, ...durations } = clock(info, source.sync);
        await stillAllowed();
        return reply(200, {
          recordingId, analysisId: recording.latestAnalysisId, frameRate: info.frameRate, frameCount: info.frameCount,
          atFrameZero: at(0), ...durations, audioKind: source.sync ? "separate" : recording.hasPicture ? "camera" : "audio_only",
          ...(range && { range: { ...range, start: at(range.startFrame), end: at(range.endFrame) } }),
        });
      } catch (error) {
        if (error instanceof ProjectAuthError) throw error;
        return offline();
      }
    } catch (error) {
      if (error instanceof ProjectAuthError) return reply(error.status, { error: error.code });
      return reply(503, { error: "presenter_media_unavailable" });
    }
  };
}
