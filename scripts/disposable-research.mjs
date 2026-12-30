/**
 * The real Research API and clip cutter on loopback, for project-service-host/test/research-range-live-check.ts.
 *
 * Run from a Research checkout: `node --import tsx <this file> <checkout> <private root> [<sync sources.json>]`.
 * Database, people, words and picture are synthetic and vanish with the process.
 * Only the YouTube download is replaced, by a generated video. Everything after
 * startup goes through Research's own HTTP routes and its own access checks.
 * The setup mirrors "preserves a frozen earlier pin" in Research's app.test.ts.
 */
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const [checkout, root, syncSources] = process.argv.slice(2);
const load = path => import(pathToFileURL(join(checkout, path)).href);
const [{ SharedProjectCatalog }, { MemoryTranscriptObjectStore }, transcripts, media, contracts,
  { authenticateDevBearer, createCloudApi }, { createLocalAgent }, { cutLoggedClips },
  { HttpProjectClipCatalog }, { createMigratedCloudTestDatabase }] = await Promise.all([
  "packages/catalog/src/index.ts", "packages/storage/src/index.ts", "packages/transcript/src/index.ts",
  "packages/media/src/index.ts", "packages/contracts/src/index.ts", "apps/cloud-api/src/app.ts",
  "apps/local-agent/src/app.ts", "apps/local-agent/src/clip-cutter.ts",
  "apps/local-agent/src/clip-cut-runtime.ts", "tests/fixtures/migrated-cloud-database.ts",
].map(load));

const people = Object.fromEntries(["owner", "editor", "viewer"].map(name =>
  [name, { userId: randomUUID(), externalSubject: `synthetic:range-${name}` }]));
const bearer = actor => `${actor.userId}|${actor.externalSubject}`;

const database = await createMigratedCloudTestDatabase();
const store = new MemoryTranscriptObjectStore();
const catalog = new SharedProjectCatalog(database, store);
const cloud = createCloudApi({ catalog, authenticate: authenticateDevBearer });
const catalogOrigin = await cloud.listen({ host: "127.0.0.1", port: 0 });
for (const [name, actor] of Object.entries(people)) {
  await catalog.registerUser(actor, `Synthetic ${name}`, `synthetic_range_${name}`);
}
const owner = people.owner;
const project = await catalog.createProject(owner, { name: "Synthetic range updates" });

const fixture = await readFile(join(checkout, "tests/fixtures/transcripts/english-word.json"), "utf8");
/** One video in the project, with the fixture's words published as its transcript. */
const publishVideo = async (transcript, durationMs, title) => {
  const video = { youtubeVideoId: transcript.track.videoId, title, sourceLanguage: "en",
    canonicalUrl: `https://www.youtube.com/watch?v=${transcript.track.videoId}`, durationMs };
  const projectVideo = await catalog.addVideo(owner, project.id, video, { automaticLocalProcessing: false });
  const grant = await catalog.createTranscriptUpload(owner, { projectId: project.id, catalogVideoId: projectVideo.id,
    lineageId: randomUUID(), version: transcript.track.version, artifactTypes: ["english-normalized"] });
  const publish = async (type, value) => {
    const { objectKey } = grant.targets.find(target => target.type === type);
    const bytes = Buffer.from(JSON.stringify(value));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { versionId } = await store.put({ key: objectKey, bytes, sha256, contentType: "application/json" });
    return { type, objectKey, objectVersionId: versionId, byteSize: bytes.length, sha256 };
  };
  const manifest = { schemaVersion: 1, id: randomUUID(), projectId: project.id, catalogVideoId: projectVideo.id,
    videoId: transcript.track.videoId, lineageId: grant.lineageId, version: transcript.track.version,
    sourceLanguage: "en", targetLanguage: "en", timingPrecision: transcript.track.timingPrecision,
    normalizationSchemaVersion: transcript.track.schemaVersion, provider: "fixture", jobId: grant.jobId,
    createdBy: owner.userId, createdAt: new Date().toISOString(),
    artifacts: [await publish("english-normalized", transcript)] };
  await catalog.finalizeTranscript(owner, { uploadId: grant.uploadId, idempotencyKey: manifest.id,
    manifest: await publish("manifest", manifest) });
  return video;
};
const evidence = (transcript, selection) => ({ selection, languageEvidence: transcripts.buildClipLanguageEvidence({
  original: transcript, english: transcript, startMs: selection.transcriptStartMs, endMs: selection.transcriptEndMs }) });
const select = (transcript, durationMs, tokens) => transcripts.deriveTranscriptSelection({ transcript,
  sourceDurationMs: durationMs, anchor: { segmentId: tokens[0].segmentId, tokenId: tokens[0].id },
  focus: { segmentId: tokens.at(-1).segmentId, tokenId: tokens.at(-1).id } });

const transcript = transcripts.normalizeTranscriptFixture(JSON.parse(fixture));
const durationMs = 6000;
const video = await publishVideo(transcript, durationMs, "Synthetic range clip");

// The first saved range, its revision, a range that starts between two frames, and one word.
// At 25 fps the first two start on a frame (0 ms and 1800 ms); 2900 ms is frame 72.5.
const [opening, closing] = transcript.segments;
const ranges = [[opening, 0], [closing, 0], [closing, 2], [closing, 0, 1]].map(([segment, ...tokens]) => evidence(transcript,
  select(transcript, durationMs, transcript.tokens.filter(token => token.segmentId === segment.id).slice(...tokens))));

// Brightness rises with source time, so a decoded frame shows which moment it came from.
// FFmpeg 7.1+ copies primaries/transfer from the first filtered frame over encoder
// options (upstream #20736). Tag the generated SDR frames themselves, not the cut.
const source = join(root, "source.mp4");
await promisify(execFile)("ffmpeg", ["-v", "error", "-nostdin", "-f", "lavfi", "-i",
  `color=c=black:s=64x64:r=25:d=6.1,format=yuv420p,geq=lum='20+30*T':cb=128:cr=128,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
  "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=6.1",
  "-c:v", "libx264", "-crf", "8", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709",
  "-color_trc", "bt709", "-color_range", "tv", "-c:a", "aac", source]);

// One more video per frame rate, and each requested range with the words spoken inside it.
const sources = new Map([[video.youtubeVideoId, source]]);
const syncCases = [];
if (syncSources) {
  const requested = JSON.parse(await readFile(syncSources, "utf8"));
  for (const [index, [rate, path]] of Object.entries(requested.sources).entries()) {
    const own = transcripts.normalizeTranscriptFixture(JSON.parse(fixture.replaceAll("019fbb95-", `019fbb9${index + 6}-`)
      .replaceAll(transcript.track.videoId, `synthetic-${index}`)));
    const syncDurationMs = 4600;
    const syncVideo = await publishVideo(own, syncDurationMs, `Synthetic ${rate} clip`);
    sources.set(syncVideo.youtubeVideoId, path);
    const range = (startMs, endMs) => evidence(own, { ...select(own, syncDurationMs,
      own.tokens.filter(token => token.startMs >= startMs && token.endMs <= endMs)),
    exportStartMs: startMs, exportEndMs: endMs });
    for (const item of requested.cases.filter(item => item.rate === rate)) {
      syncCases.push({ ...item, video: syncVideo, saved: range(2200, 4000), revised: range(item.startMs, item.endMs) });
    }
  }
}

const reader = new HttpProjectClipCatalog(catalogOrigin);
const exportRoot = join(root, "exports");
let downloads = 0;
let downloadFails = false;
const local = createLocalAgent({ cutLoggedClips: input => cutLoggedClips(input, {
  catalog: reader, exportDirectory: exportRoot,
  inspector: new media.FfprobeVideoInspector(), renderer: new media.FfmpegVideoRangeRenderer(),
  transcripts: { getVerifiedTracks: async ({ clip, authorization }) => {
    const response = await globalThis.fetch(`${catalogOrigin}/api/projects/${clip.projectId}/transcripts/clip-evidence/${clip.video.youtubeVideoId}`,
      { headers: { authorization } });
    if (!response.ok) throw new Error("Synthetic transcript evidence was refused.");
    const tracks = contracts.PublishedClipEvidenceTracksSchema.parse(await response.json());
    return { english: tracks.english, transcriptVersionId: tracks.transcriptVersionId,
      ...(tracks.original ? { original: tracks.original } : {}) };
  } },
  acquirer: { acquireAuthorizedVideo: async ({ videoId, scratchDirectory }) => {
    downloads += 1;
    // The exact provider wording Research reports when yt-dlp cannot fetch a video.
    if (downloadFails) throw new Error(`Media provider exited with code 1: ERROR: [youtube] ${videoId}: Video unavailable`);
    const scratchPath = join(scratchDirectory, `video-${videoId}.mp4`);
    await copyFile(sources.get(videoId), scratchPath);
    return { videoId, scratchPath, format: "mp4", byteSize: (await stat(scratchPath)).size,
      contentSha256: await media.hashMediaFile(scratchPath) };
  } },
}) });
const researchOrigin = await local.listen({ host: "127.0.0.1", port: 0 });

const stop = async () => { await local.close(); await cloud.close(); await database.close(); process.exit(0); };
process.on("SIGTERM", () => void stop());
process.on("message", message => {
  if (message === "stop") void stop();
  else if (message === "downloads-fail" || message === "downloads-work") {
    downloadFails = message === "downloads-fail";
    process.send({ downloads });
  }
});
process.send({ ready: { catalogOrigin, researchOrigin, exportRoot, projectId: project.id, video, ranges, syncCases,
  people: Object.fromEntries(Object.entries(people).map(([name, actor]) =>
    [name, { userId: actor.userId, bearer: bearer(actor) }])) } });
