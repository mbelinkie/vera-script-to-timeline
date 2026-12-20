// Opt-in generated-media benchmark. No work occurs at import time.
// Worker timings isolate the current full-proof/encode bottleneck; they are
// NOT browser first-paint timings. Use measureLibraryPaint in the seeded host
// separately for end-to-end evidence.
// Example (same generated fixture directory for both pinned checkouts):
// node scripts/df-lift/bench-z55-library-playback.mjs --repo /tmp/main --mode full --fixtures /tmp/z55-fixtures --durations 60,600 --samples 20 --output /tmp/main.json
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile, stat, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const clipId = "d3e55d4a-72a9-4900-92a0-033d184a7cc8";
const rate = { numerator: 24000, denominator: 1001 };
const repoDefault = fileURLToPath(new URL("../..", import.meta.url));
const digest = async file => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
const pinFor = duration => ({
  clipId, clipVersion: 1, researchProjectId: "generated-project",
  catalogVideoId: "generated-catalog", video: { youtubeVideoId: "abcdefghijk" },
  loggedSelection: { trackId: "generated-track", transcriptVersion: 1,
    exportStartMs: 0, exportEndMs: duration * 1000 },
});

export async function generatedFixture(root, duration) {
  assert.ok(Number.isSafeInteger(duration) && duration > 0 && duration <= 600);
  const exports = path.join(root, String(duration));
  const folder = path.join(exports, clipId + "-v1");
  const video = path.join(folder, clipId + ".mp4");
  const subtitle = path.join(folder, clipId + ".en.srt");
  const manifest = path.join(folder, clipId + ".json");
  const pin = pinFor(duration);
  const identity = { schemaVersion: 1, clipId, clipVersion: 1, projectId: pin.researchProjectId,
    catalogVideoId: pin.catalogVideoId, sourceVideoId: pin.video.youtubeVideoId,
    selectionTrackId: pin.loggedSelection.trackId, selectionTrackVersion: 1,
    exportStartMs: 0, exportEndMs: duration * 1000 };
  const artifacts = async () => Promise.all([video, subtitle].map(async file => ({
    name: path.basename(file), byteSize: (await stat(file)).size, sha256: await digest(file),
  })));
  // Existing fixtures are never overwritten. A partial or changed package
  // must fail rather than silently produce different comparison inputs.
  try {
    await mkdir(exports, { recursive: true });
    await mkdir(folder);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = JSON.parse(await readFile(manifest, "utf8"));
    assert.deepEqual(existing, { ...identity, artifacts: await artifacts() });
    return { exports, pin, video, sha256: existing.artifacts[0].sha256 };
  }
  const frameCount = Math.ceil(duration * rate.numerator / rate.denominator);
  const exactDuration = frameCount * rate.denominator / rate.numerator;
  execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-f", "lavfi", "-i",
    "testsrc2=size=320x180:rate=24000/1001", "-f", "lavfi", "-i",
    "aevalsrc=if(lt(mod(t\\,2)\\,1)\\,0.1*sin(2*PI*440*t)\\,0):s=48000",
    "-t", exactDuration.toFixed(9), "-vf", "scale=out_color_matrix=bt709,setsar=1",
    "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-color_range", "tv", "-g", "48", "-c:a", "aac", "-movflags", "+faststart", video],
  { stdio: "inherit", timeout: 600_000 });
  await writeFile(subtitle, "1\n00:00:00,000 --> 00:00:01,000\nGenerated marker\n");
  const record = { ...identity, artifacts: await artifacts() };
  await writeFile(manifest, JSON.stringify(record));
  return { exports, pin, video, sha256: record.artifacts[0].sha256 };
}

function runWorker(repo, root, exports, request, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn("uv", ["run", "--frozen", "python", "-m",
      "vera_timeline_agent.research_authoring_media", root, exports],
    { cwd: repo, stdio: ["pipe", "pipe", "pipe"], signal, timeout: 180_000 });
    let bytes = 0, stderr = "";
    const chunks = [];
    child.stdout.on("data", chunk => {
      bytes += chunk.length;
      if (request.action === "resolve" && bytes <= 1024 * 1024) chunks.push(chunk);
    });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.stdin.on("error", reject);
    child.on("error", reject);
    child.on("close", (code, termination) => {
      const ms = performance.now() - started;
      if (code !== 0) return reject(new Error("worker " + request.action + " exited " + code + "/" + termination + ": " + stderr));
      if (request.action === "resolve" && bytes > 1024 * 1024) return reject(new Error("oversize describe"));
      try {
        resolve({ ms, bytes, ...(request.action === "resolve" ? { value: JSON.parse(Buffer.concat(chunks)) } : {}) });
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(request) + "\n");
  });
}

export function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1] ?? null;
  return { n: sorted.length, min: sorted[0] ?? null, median: percentile(.5), p95: percentile(.95) };
}

// The seeded browser caller supplies the exact enrolled page and clip ID.
// Timing ends on the presented frame receipt, not request completion.
export async function measureLibraryPaint(page, id, timeout = 120_000) {
  const card = page.locator('[data-z41-card="' + id + '"] [data-ftitle]');
  const dialog = page.locator(".z55-player");
  const started = performance.now();
  await card.click({ timeout });
  await page.waitForFunction(() => {
    const panel = document.querySelector(".z55-player");
    const image = panel?.querySelector("img");
    return image?.complete && image.naturalWidth > 0 && panel.hasAttribute("data-z55-frame");
  }, null, { timeout });
  await dialog.locator("img").evaluate(image => image.decode());
  const openMs = performance.now() - started;
  const first = Number(await dialog.getAttribute("data-z55-frame"));
  const play = performance.now();
  await dialog.getByRole("button", { name: "▶ Play" }).click({ timeout });
  await page.waitForFunction(initial => {
    const panel = document.querySelector(".z55-player");
    const video = panel?.querySelector("video");
    return video?.videoWidth > 0 && video.currentTime > 0 &&
      Number(panel.getAttribute("data-z55-frame")) > initial;
  }, first, { timeout });
  return { openMs, playMs: performance.now() - play, first,
    movingFrame: Number(await dialog.getAttribute("data-z55-frame")) };
}

export async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    repo: { type: "string", default: repoDefault }, mode: { type: "string", default: "full" },
    fixtures: { type: "string" }, durations: { type: "string", default: "60,600" },
    samples: { type: "string", default: "20" }, output: { type: "string" },
  } });
  const durations = values.durations.split(",").map(Number), samples = Number(values.samples);
  assert.ok(["full", "segment"].includes(values.mode));
  assert.ok(durations.every(d => Number.isSafeInteger(d) && d > 0 && d <= 600));
  assert.ok(Number.isSafeInteger(samples) && samples > 0);
  const repo = path.resolve(values.repo);
  const scratch = await mkdtemp(path.join(os.tmpdir(), "z55-generated-"));
  try {
    const fixtures = values.fixtures ? path.resolve(values.fixtures) : scratch;
    const media = path.join(scratch, "media");
    await mkdir(media);
    const report = { sha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
      mode: values.mode, scope: "worker only; fresh process each read; OS cache uncontrolled; not browser p95",
      ffmpeg: execFileSync("ffmpeg", ["-version"], { encoding: "utf8" }).split("\n")[0],
      rate, samples, results: [] };
    for (const duration of durations) {
      const fixture = await generatedFixture(fixtures, duration);
      const common = { pin: fixture.pin, rowId: clipId, payloadId: clipId };
      const trials = [];
      for (let index = 0; index < samples; index++) {
        try {
          const describe = await runWorker(repo, media, fixture.exports, { ...common,
            action: "resolve", materialize: false, includeTranscriptClock: true });
          const binding = describe.value.binding;
          const count = describe.value.sourceFrameMap.decodedPackageFrameCount;
          const frame = await runWorker(repo, media, fixture.exports, { ...common,
            action: "library_frame", binding, startFrame: 0, endFrame: 1 });
          const end = values.mode === "full" ? count : Math.min(count, Math.ceil(3 * rate.numerator / rate.denominator));
          // Mirror baseline host's separate resolution on Play; candidate host
          // receipt/transport timing is measured in the final browser pass.
          const playDescribe = await runWorker(repo, media, fixture.exports, { ...common,
            action: "resolve", materialize: false });
          const play = await runWorker(repo, media, fixture.exports, { ...common,
            action: values.mode === "full" ? "library_preview" : "library_segment",
            binding: playDescribe.value.binding, startFrame: 0, endFrame: end });
          trials.push({ index, count, requestedFrames: end, workerCount: 4,
            describeMs: describe.ms, frameMs: frame.ms, openWorkerMs: describe.ms + frame.ms,
            playWorkerMs: playDescribe.ms + play.ms, playBytes: play.bytes, frameBytes: frame.bytes });
        } catch (error) {
          trials.push({ index, error: String(error.message) });
        }
      }
      const success = trials.filter(trial => !trial.error);
      report.results.push({ duration, fixtureSha256: fixture.sha256, failures: trials.length - success.length,
        openWorkerMs: distribution(success.map(t => t.openWorkerMs)),
        playWorkerMs: distribution(success.map(t => t.playWorkerMs)), trials });
    }
    const result = JSON.stringify(report, null, 2) + "\n";
    if (values.output) await writeFile(path.resolve(values.output), result);
    else process.stdout.write(result);
    if (report.results.some(result => result.failures)) process.exitCode = 1;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
