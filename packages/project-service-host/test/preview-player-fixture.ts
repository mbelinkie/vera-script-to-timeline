import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { buildPreviewPlanV2, type PreviewPlanInputV2, type PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import type { ContentSlot, NarratedVisualPayloadV2, NarrationBlockV2, NarrationTokenTimingMapV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { documentOf, freshIds, narration, wordAnchor } from "../../contracts/test/support/generate-v2.js";

const run = promisify(execFile);
const RATE = { numerator: 24000, denominator: 1001 };
const FPS = RATE.numerator / RATE.denominator;
const SAMPLE_RATE = 48000;
/** Change this when the files below change, so an old folder is not reused. */
const RECIPE = "v2";
const CLIP_FRAMES = 384;
const WORDS = "the harbor lights came on one by one as the last ferry left and nobody on the pier said a word about the money".split(" ");

interface ClipFile { id: string; number: number; sound: boolean }
export interface GeneratedScript {
  document: ScriptDocumentV2; input: PreviewPlanInputV2; plan: PreviewPlanV2;
  clips: ClipFile[]; photos: { id: string; number: number }[]; narrations: { id: string; samples: number; words: { start: number; end: number }[]; tone: number }[];
}

/** A script of ordinary rows, about ten seconds each, built and timed by the real plan function. */
export function generateScript(seconds: number): GeneratedScript {
  const id = freshIds(1920_000);
  const clips: ClipFile[] = [], photos: GeneratedScript["photos"] = [], narrations: GeneratedScript["narrations"] = [];
  const timing: NarrationTokenTimingMapV2[] = [];
  const descriptors: NonNullable<PreviewPlanInputV2["sourceDescriptors"]>[number][] = [];
  const describe = (payloadId: string, mediaReferenceId: string, inFrame: number): void => {
    const none = `sha256:${"0".repeat(64)}`, zero = { numerator: 0, denominator: 1 };
    descriptors.push({ payloadId, owner: { kind: "primary_slot", sequenceId: payloadId, slotId: payloadId }, mediaReferenceId,
      sourceSnapshot: { system: "research", snapshotId: mediaReferenceId, version: 1, packageId: mediaReferenceId, contentHash: none, probeHash: none },
      logicalSourceBounds: { startFrame: 0, endFrame: CLIP_FRAMES, frameRate: RATE },
      sourceFrameMap: { packageFrameZeroLogicalFrame: 0, packageVideoPtsOrigin: zero, loggedTimeAtPackageFrameZero: zero, decodedPackageFrameRate: RATE, decodedPackageFrameCount: CLIP_FRAMES,
        packageVideoTimeBase: { numerator: RATE.denominator, denominator: RATE.numerator }, sourceAudioStreamMappings: [], descriptorHash: none, probeHash: none },
      occurrenceSourceInFrame: inFrame, selectedSourceRange: { startFrame: inFrame, endFrame: CLIP_FRAMES }, preparedMediaRequirementKey: null } as unknown as typeof descriptors[number]);
  };
  const clip = (inFrame: number, audioPolicy: "mute" | "quiet" = "mute"): NarratedVisualPayloadV2 => {
    const file = { id: id(), number: clips.length, sound: audioPolicy !== "mute" };
    clips.push(file);
    const payloadId = id();
    describe(payloadId, file.id, inFrame);
    return { kind: "visual", payloadId, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: file.id }, sourceUsage: { sourceInFrame: inFrame }, displayName: `Clip ${file.number}`, audioPolicy, framingPolicy: "contain" };
  };
  const photo = (): NarratedVisualPayloadV2 => {
    const file = { id: id(), number: photos.length };
    photos.push(file);
    return { kind: "visual", payloadId: id(), pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: file.id }, sourceUsage: null, displayName: `Photo ${file.number}`, audioPolicy: "mute", framingPolicy: "contain" };
  };
  const wanted = (text: string): NarratedVisualPayloadV2 => ({ kind: "visual", payloadId: id(), pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description: text, wantedPictureKind: "clip" }, sourceUsage: null, audioPolicy: "mute" });
  const at = (row: NarrationBlockV2, word: number, payload: ContentSlot["payload"], parentSlotId?: string): ContentSlot => ({ id: id(), kind: "content",
    relation: parentSlotId ? { kind: "cutaway", parentSlotId } : { kind: "sequential" }, boundaryBefore: { kind: "spoken_word", anchor: wordAnchor(row, word) }, payload, playoutPolicy: "match_structural_interval", version: 1 });
  const blocks: ScriptDocumentV2["activeDraft"]["blocks"] = [];

  for (let index = 0, planned = 0; planned < seconds; index += 1) {
    const key = `row-${String(index).padStart(4, "0")}`, shape = index % 8;
    if (shape === 4) {
      const { payloadId, source } = clip(48, "quiet");
      blocks.push({ type: "visual_only", id: id(), orderKey: key, version: 1, payload: { kind: "visual", payloadId, pictureKind: "clip", source, audioPolicy: "full", framingPolicy: "contain" },
        visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 48, durationFrames: 144 } } } satisfies VisualOnlyBlockV2);
      planned += 6;
      continue;
    }
    const row = narration(id, Array.from({ length: 23 }, (_, word) => WORDS[(index * 5 + word) % WORDS.length]).join(" "), key);
    const slots = row.primaryVisualSequence!.slots, first = slots[0] as ContentSlot;
    const back = (word: number) => ({ id: id(), kind: "return" as const, parentSlotId: first.id, inpoint: wordAnchor(row, word), version: 1 });
    if (shape === 0) first.payload = clip(0);
    if (shape === 1) { first.payload = photo(); slots.push(at(row, 11, clip(60))); }
    if (shape === 2) { first.payload = clip(36, "quiet"); slots.push(at(row, 8, photo(), first.id), back(15)); }
    if (shape === 3) slots.push(at(row, 9, clip(24), first.id), back(17));
    if (shape === 5) { first.payload = clip(30); slots.push(at(row, 6, clip(0)), at(row, 12, clip(90)), at(row, 18, clip(12))); }
    if (shape === 6) { first.payload = wanted(`Harbor at dawn ${index}`); slots.push(at(row, 10, photo())); }
    if (shape === 7) first.payload = clip(72);
    blocks.push(row);
    if (shape === 7) { planned += 9.2; continue; }
    const words = row.tokens.map((_, word) => ({ start: 4800 + word * 19200, end: 4800 + word * 19200 + 12000 }));
    const samples = words.at(-1)!.end + 9600, audioId = id();
    narrations.push({ id: audioId, samples, words, tone: 300 + index * 37 % 500 });
    timing.push(timingFor(row, audioId, samples, words));
    planned += samples / SAMPLE_RATE;
  }
  const document = documentOf(id, blocks);
  const input: PreviewPlanInputV2 = { document, frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: 4000, timing, sourceDescriptors: descriptors,
    media: [...clips, ...photos].map(file => ({ mediaReferenceId: file.id, status: "available" })) };
  return { document, input, plan: buildPreviewPlanV2(input), clips, photos, narrations };
}

function timingFor(row: NarrationBlockV2, narrationAssetId: string, durationSamples: number, words: { start: number; end: number }[]): NarrationTokenTimingMapV2 {
  const digest = (text: string) => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
  const time = (samples: number) => { let [a, b] = [samples, SAMPLE_RATE]; while (b) [a, b] = [b, a % b]; return { numerator: samples / a, denominator: SAMPLE_RATE / a }; };
  const audioHash = digest(`${row.id}:pcm`), timingHash = digest(`${row.id}:timing`);
  return { blockId: row.id, blockRevision: row.version, textHash: digest(row.text), tokenizationVersion: "script-document/v2-frozen-tokens", narrationAssetId, audioHash, timingHash,
    alignmentVersion: "synthetic/v1", precision: "audible_word_marks",
    tokens: row.tokens.map((token, index) => ({ tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
      startTime: time(words[index]!.start), audibleEnd: time(words[index]!.end), endBasis: "evidenced_audible_end" })) as unknown as NarrationTokenTimingMapV2["tokens"],
    audio: { narrationAssetId, audioHash, timingHash, cacheAssetId: "a".repeat(64), locator: `Builds/narration/${row.id}.wav`, durationSamples, sampleRate: SAMPLE_RATE, channels: 1 } };
}

/** What should be seen and heard, worked out from the plan without the player's help. */
export function expectations({ plan, narrations }: GeneratedScript) {
  const pictures = new Map(plan.pictures.map(picture => [picture.id, picture]));
  const shots = plan.shots.map(shot => {
    const picture = pictures.get(shot.pictureId!)!;
    const kind = picture.card ? "card" : picture.kind === "on_camera" ? "on_camera" : picture.kind;
    return { rowId: shot.rowId, start: shot.startFrame / FPS, end: shot.endFrame / FPS, kind: picture.kind === "on_camera" ? "on_camera" : kind,
      file: picture.kind === "on_camera" ? "on_camera" : picture.card ? "card" : `${picture.mediaReferenceId}.${picture.kind === "clip" ? "mp4" : "jpg"}`,
      source: picture.clip ? picture.clip.sourceInFrame / FPS + shot.pictureOffsetFrames / FPS : 0 };
  });
  const audio = new Map(narrations.map(item => [item.id, item]));
  const words = plan.sounds.flatMap(sound => sound.kind === "narration" ? audio.get(sound.audioId)!.words.map(word => sound.startFrame / FPS + word.start / SAMPLE_RATE) : []);
  return { shots, words };
}

function wav(samples: Int16Array): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + samples.byteLength, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(SAMPLE_RATE, 24); head.writeUInt32LE(SAMPLE_RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(samples.byteLength, 40);
  return Buffer.concat([head, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]);
}
/** A hum for as long as the sound lasts, and one loud burst per word, so a listener can tell when each began. */
function tones(samples: number, tone: number, hum: number, words: readonly { start: number; end: number }[] = []): Buffer {
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i += 1) out[i] = Math.sin(2 * Math.PI * 97 * i / SAMPLE_RATE + 1) * hum * 32767;
  for (const { start, end } of words) for (let i = start; i < end; i += 1) out[i] = Math.cos(2 * Math.PI * tone * (i - start) / SAMPLE_RATE) * 0.5 * 32767;
  return wav(out);
}

/** Make the files once. Clips follow the #1919 recipe: H.264, 960 px wide, a keyframe every half second, no B-frames. */
export async function generateMedia(script: GeneratedScript, root: string, onProgress: (done: number, total: number) => void = () => {}): Promise<string> {
  const directory = path.join(root, RECIPE);
  await mkdir(directory, { recursive: true });
  const make = async (name: string, write: (target: string) => Promise<unknown>): Promise<void> => {
    const target = path.join(directory, name);
    if (await access(target).then(() => true, () => false)) return;
    const partial = path.join(directory, `partial-${process.pid}-${name}`);
    await write(partial);
    await rename(partial, target);
  };
  const ffmpeg = (args: string[]) => run("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], { timeout: 300_000 });
  const jobs = [
    ...script.clips.map(({ id, number }) => () => make(`${id}.mp4`, target => ffmpeg(["-f", "lavfi", "-i", `testsrc2=size=960x540:rate=${RATE.numerator}/${RATE.denominator}`, "-frames:v", String(CLIP_FRAMES),
      "-vf", `hue=h=${number * 47 % 360},noise=alls=4:allf=t,${barcode(number)}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-maxrate", "3M", "-bufsize", "3M", "-threads", "2", "-pix_fmt", "yuv420p", "-g", "12", "-bf", "0", "-movflags", "+faststart", target]))),
    ...script.photos.map(({ id, number }) => () => make(`${id}.jpg`, target => ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=1", "-frames:v", "1", "-vf", `hue=h=${number * 71 % 360},noise=alls=20`, "-q:v", "3", "-update", "1", target]))),
    ...script.clips.filter(file => file.sound).map(({ id, number }) => () => make(`${id}.wav`, target => writeFile(target, tones(Math.round(CLIP_FRAMES / FPS * SAMPLE_RATE), 0, 0.1 + number % 3 * 0.02)))),
    ...script.narrations.map(({ id, samples, tone, words }) => () => make(`${id}.wav`, target => writeFile(target, tones(samples, tone, 0.02, words)))),
  ];
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < jobs.length) { await jobs[next++]!(); onProgress(done += 1, jobs.length); }
  }));
  return directory;
}
/** The frame number as nine black or white squares along the top, and the clip number as eight along the bottom. */
function barcode(number: number): string {
  const square = (x: number, y: number, color: string, enable = "") => `drawbox=x=${x * 40}:y=${y}:w=40:h=40:color=${color}:t=fill${enable}`;
  return [...Array.from({ length: 9 }, (_, bit) => [square(bit, 0, "black"), square(bit, 0, "white", `:enable='mod(floor(n/${2 ** bit})\\,2)'`)]).flat(),
    ...Array.from({ length: 8 }, (_, bit) => square(bit, 500, number >> bit & 1 ? "white" : "black"))].join(",");
}

const pages = new URL("../../../scripts/preview-player/", import.meta.url);
const assets: Record<string, [URL, string]> = {
  "/": [new URL("index.html", pages), "text/html; charset=utf-8"],
  "/page.js": [new URL("page.js", pages), "text/javascript; charset=utf-8"],
  "/tap.worklet.js": [new URL("tap.worklet.js", pages), "text/javascript; charset=utf-8"],
  "/contracts/browser/graphic-background-effect.js": [new URL("../../contracts/browser/graphic-background-effect.js", import.meta.url), "text/javascript; charset=utf-8"],
  "/article-presentation-player.js": [new URL("../browser/next/article-presentation-player.js", import.meta.url), "text/javascript; charset=utf-8"],
  "/player.js": [new URL("../browser/next/script-preview-player.js", import.meta.url), "text/javascript; charset=utf-8"],
};
const mime: Record<string, string> = { ".mp4": "video/mp4", ".jpg": "image/jpeg", ".wav": "audio/wav" };

export async function servePreview(script: GeneratedScript, directory: string): Promise<{ url: string; close: () => Promise<void> }> {
  const plan = JSON.stringify({ plan: script.plan, expected: expectations(script) });
  const server: Server = createServer((request, response) => {
    void (async () => {
      const { pathname } = new URL(request.url!, "http://localhost");
      const asset = assets[pathname];
      if (asset) { response.writeHead(200, { "Content-Type": asset[1], "Cache-Control": "no-store" }).end(await readFile(asset[0])); return; }
      if (pathname === "/plan.json") { response.writeHead(200, { "Content-Type": "application/json" }).end(plan); return; }
      const name = /^\/media\/([0-9a-f-]+\.(?:mp4|jpg|wav))$/u.exec(pathname)?.[1];
      const file = name && path.join(directory, name);
      const size = file ? await stat(file).then(found => found.size, () => null) : null;
      if (!file || size === null) { response.writeHead(404).end(); return; }
      const range = /^bytes=(\d+)-(\d*)$/u.exec(request.headers.range ?? "");
      const from = range ? Number(range[1]) : 0, to = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      const headers = { "Content-Type": mime[path.extname(file)]!, "Accept-Ranges": "bytes", "Content-Length": Math.max(0, to - from + 1), "Cache-Control": "no-store",
        ...(range ? { "Content-Range": `bytes ${from}-${to}/${size}` } : {}) };
      response.writeHead(range ? 206 : 200, headers);
      const stream = createReadStream(file, { start: from, end: to });
      stream.on("error", () => response.destroy());
      response.on("close", () => stream.destroy());
      stream.pipe(response);
    })().catch(() => { if (!response.headersSent) response.writeHead(500); response.end(); });
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>(resolve => { server.close(() => { resolve(); }); server.closeAllConnections(); }) };
}
