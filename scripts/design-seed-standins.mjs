// DF-03 (#1111): labelled stand-in media for the S03 r36 design seed. Test fixtures only.
//
// The media list (DESIGN-MEDIA-LIST.md sections A, C and D) asks for footage and music that
// have not been supplied yet. Until the Producer's files replace them (DF-82), each footage
// file is a still video of its locked design thumbnail with silent sound, and each music bed
// is a quiet tone of the listed length. File names are exactly the media list's. Nothing is
// committed: a deterministic step generates them from the design media that
// design-seed-extract.mjs cuts (see design/fidelity/seed/STANDINS.md).
//
// Each logged clip then becomes a Research cut package (the format the research-media worker
// verifies: python/vera_timeline_agent/research_cut_binding.py), so frame binding is real.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const FRAME_RATE = "24000/1001";
const SAMPLE_RATE = 48_000;

/** One source video per media-list file name, with the design picture it stands in for. */
export function footageStandins(seed) {
  const files = new Map();
  const add = (file, seconds, picture) => {
    if (!files.has(file)) files.set(file, { file, seconds, picture });
  };
  for (const clip of seed.library.footage) {
    const file = clip.library?.source ?? clip.source;
    const seconds = clip.library?.total ?? clip.total;
    add(file, seconds, clip.tile ? `stills/tile-${String(clip.tile).padStart(2, "0")}.png` : `footage/${clip.img}.png`);
  }
  // The Night ferry clip has no file: the design shows its source as unavailable.
  for (const clip of seed.stash.clips.filter((item) => item.tile)) {
    add(clip.src, clip.total, `stills/tile-${String(clip.tile).padStart(2, "0")}.png`);
  }
  return [...files.values()];
}

const seconds = (length) => {
  const [minutes, rest] = String(length).split(":").map(Number);
  return minutes * 60 + rest;
};

/** The two music beds the script uses, at the length the design's music menu lists. */
export function musicStandins(seed, { audioVisualOnly = false } = {}) {
  const used = new Set(Object.keys(seed.script.music.beds).map((bed) => seed.script.music.cues[bed].title));
  if (audioVisualOnly) used.add("Pier Morning Strings");
  return seed.script.music.library.filter((track) => used.has(track.title))
    .map((track, index) => ({ file: `${track.title}.wav`, title: track.title, seconds: seconds(track.len),
      // A different quiet tone per bed, so the two are never mistaken for each other.
      frequency: [220, 330][index] ?? 440 }));
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let error = "";
    child.stderr.on("data", (chunk) => { error += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${command} failed (${code}): ${error.slice(-800)}`))));
  });
}

const VIDEO_OUT = ["-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p",
  "-r", FRAME_RATE, "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-pix_fmt", "yuv420p",
  "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
  "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709:threads=1",
  "-c:a", "aac", "-ar", String(SAMPLE_RATE), "-ac", "1", "-map_metadata", "-1", "-fflags", "+bitexact",
  "-flags:v", "+bitexact", "-flags:a", "+bitexact"];

/** Write the stand-in source videos and music beds under `outDirectory`. */
export async function makeStandins(seed, mediaDirectory, outDirectory, options) {
  await mkdir(path.join(outDirectory, "footage"), { recursive: true });
  await mkdir(path.join(outDirectory, "music"), { recursive: true });
  const written = [];
  for (const item of footageStandins(seed)) {
    const out = path.join(outDirectory, "footage", item.file);
    await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-loop", "1", "-framerate", FRAME_RATE,
      "-i", path.join(mediaDirectory, item.picture), "-f", "lavfi", "-i", `anullsrc=r=${SAMPLE_RATE}:cl=mono`,
      "-t", String(item.seconds), ...VIDEO_OUT, "-f", "mov", out]);
    written.push(out);
  }
  for (const item of musicStandins(seed, options)) {
    const out = path.join(outDirectory, "music", item.file);
    await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-f", "lavfi",
      "-i", `sine=frequency=${item.frequency}:sample_rate=${SAMPLE_RATE}:duration=${item.seconds}`,
      "-af", "volume=-30dB", "-c:a", "pcm_s16le", "-ac", "1", "-map_metadata", "-1", "-fflags", "+bitexact", out]);
    written.push(out);
  }
  return written;
}

const srtTime = (ms) => {
  const pad = (value, size = 2) => String(value).padStart(size, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

/**
 * Cut one logged clip out of its stand-in source, as Research's exporter would, into
 * `exportRoot/<clipId>/`: `<clipId>.mp4`, `<clipId>.en.srt` and the `<clipId>.json` manifest
 * whose fields are research_cut_binding.cut_identity's.
 */
export async function makeCutPackage(standinDirectory, sourceFile, pin, exportRoot) {
  const selection = pin.loggedSelection;
  const folder = path.join(exportRoot, pin.clipId);
  await mkdir(folder, { recursive: true });
  const video = path.join(folder, `${pin.clipId}.mp4`);
  const subtitle = path.join(folder, `${pin.clipId}.en.srt`);
  const lengthMs = selection.exportEndMs - selection.exportStartMs;
  await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", path.join(standinDirectory, "footage", sourceFile),
    "-ss", String(selection.exportStartMs / 1000), "-t", String(lengthMs / 1000), ...VIDEO_OUT, "-movflags", "+faststart", video]);
  await writeFile(subtitle, `1\n${srtTime(0)} --> ${srtTime(lengthMs)}\n${String(selection.text ?? "").trim() || "(stand-in)"}\n`);
  const artifacts = [];
  for (const file of [video, subtitle]) {
    const bytes = await readFile(file);
    artifacts.push({ name: path.basename(file), byteSize: (await stat(file)).size, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  await writeFile(path.join(folder, `${pin.clipId}.json`), JSON.stringify({
    schemaVersion: 1, clipId: pin.clipId, projectId: pin.researchProjectId, catalogVideoId: pin.catalogVideoId,
    sourceVideoId: pin.video.youtubeVideoId, selectionTrackId: selection.trackId,
    selectionTrackVersion: selection.transcriptVersion, exportStartMs: selection.exportStartMs,
    exportEndMs: selection.exportEndMs, clipVersion: pin.clipVersion, artifacts,
  }));
  return folder;
}
