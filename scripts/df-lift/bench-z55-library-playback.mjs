// Opt-in benchmark of the real Library player on generated clips: the seeded
// host, worker and Chromium, timed from the click to a presented frame.
// Nothing runs at import time. Compare two checkouts on the same machine with
// the same fixture directory, one after the other:
//   node scripts/df-lift/bench-z55-library-playback.mjs --repo /path/to/main \
//     --fixtures /tmp/z55-fixtures --durations 60,600 --samples 20 --output main.json
// "cold" changes the clip's package first, so no earlier proof can apply.
// "warm" reopens the same package. The OS file cache is not controlled.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const rate = { numerator: 24000, denominator: 1001 };
const wait = { timeout: 180_000 };
const digest = async file => createHash("sha256").update(await readFile(file)).digest("hex");

export function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b).map(Math.round);
  const rank = p => sorted[Math.ceil(p * sorted.length) - 1] ?? null;
  return { n: sorted.length, min: sorted[0] ?? null, median: rank(.5), p95: rank(.95), max: sorted.at(-1) ?? null };
}

async function generatedVideo(root, duration, size) {
  const video = path.join(root, size + "-" + duration + "s.mp4");
  if (await access(video).then(() => true, () => false)) return video;
  await mkdir(root, { recursive: true });
  const partial = video.replace(/\.mp4$/u, ".partial.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i",
    "testsrc2=size=" + size + ":rate=" + rate.numerator + "/" + rate.denominator, "-f", "lavfi", "-i",
    "aevalsrc=if(lt(mod(t\\,2)\\,1)\\,0.1*sin(2*PI*440*t)\\,0):s=48000", "-t", String(duration),
    "-vf", "scale=out_color_matrix=bt709,setsar=1", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    "-g", "48", "-color_range", "tv",
    // Newer FFmpeg does not carry the colour flags into the bitstream itself.
    "-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1",
    "-c:a", "aac", "-movflags", "+faststart", partial], { stdio: "inherit", timeout: 900_000 });
  await rename(partial, video);
  return video;
}

// Re-sign the seed's own project copy around new bytes, exactly as a new export would.
async function installPackage(work, clip, video, note) {
  const parent = path.join(work, "media", "Research Clips", clip.id, String(clip.version));
  const [current] = (await readdir(parent)).filter(name => !name.startsWith("."));
  const folder = path.join(parent, current), name = clip.id + ".mp4", manifest = path.join(folder, clip.id + ".json");
  if (video) await copyFile(video, path.join(folder, name));
  const record = JSON.parse(await readFile(manifest, "utf8"));
  const sha256 = await digest(path.join(folder, name));
  record.artifacts = await Promise.all(record.artifacts.map(async artifact => artifact.name === name
    ? { name, sha256, byteSize: (await stat(path.join(folder, name))).size } : artifact));
  record.benchmark = note;
  await writeFile(manifest, JSON.stringify(record));
  if (current !== sha256) await rename(folder, path.join(parent, sha256));
  return sha256;
}

async function openClip(page, id) {
  const started = performance.now();
  await page.locator('[data-z41-card="' + id + '"] [data-ftitle]').click(wait);
  const outcome = await page.waitForFunction(() => {
    const panel = globalThis.document.querySelector(".z55-player");
    if (panel?.querySelector("[role=status]")?.textContent.startsWith("Verified Library media unavailable")) return "refused";
    const image = panel?.querySelector("img");
    return image?.complete && image.naturalWidth > 0 && panel.hasAttribute("data-z55-frame") && "shown";
  }, null, { ...wait, polling: "raf" });
  assert.equal(await outcome.jsonValue(), "shown", "the first frame was refused");
  await page.locator(".z55-player img").evaluate(image => image.decode());
  return performance.now() - started;
}
const closeClip = async page => {
  await page.getByRole("button", { name: "Close the clip player" }).click();
  await page.locator(".z55-player").waitFor({ state: "detached" });
};
const shownFrame = async page => Number(await page.locator(".z55-player").getAttribute("data-z55-frame"));
async function playUntilMoving(page) {
  const first = await shownFrame(page);
  const started = performance.now();
  await page.locator(".z55-player").getByRole("button", { name: "▶ Play" }).click(wait);
  const outcome = await page.waitForFunction(initial => {
    const panel = globalThis.document.querySelector(".z55-player"), video = panel.querySelector("video");
    if (panel.querySelector("[role=status]").textContent.startsWith("Verified Library media unavailable")) return "refused";
    return video?.videoWidth > 0 && video.currentTime > 0 && Number(panel.getAttribute("data-z55-frame")) > initial && "moving";
  }, first, { ...wait, polling: "raf" });
  assert.equal(await outcome.jsonValue(), "moving", "playback was refused after " + Math.round(performance.now() - started) + " ms");
  return performance.now() - started;
}

// Follow what is really shown for a while: every frame number and every stall.
async function continuity(page, seconds) {
  return await page.evaluate(seconds => new Promise(resolve => {
    const panel = globalThis.document.querySelector(".z55-player"), seen = [];
    const elements = new Set();
    let last = performance.now(), longestGapMs = 0;
    const observer = new globalThis.MutationObserver(() => {
      const frame = panel.getAttribute("data-z55-frame"), now = performance.now();
      const video = panel.querySelector("video");
      if (video) elements.add(video);
      if (frame === null || Number(frame) === seen.at(-1)) return;
      longestGapMs = Math.max(longestGapMs, now - last); last = now;
      seen.push(Number(frame));
    });
    observer.observe(panel, { attributes: true, attributeFilter: ["data-z55-frame"] });
    const started = performance.now();
    const timer = setInterval(() => {
      const finished = panel.querySelector("[role=status]").textContent === "Playback finished.";
      if (!finished && performance.now() - started < seconds * 1000) return;
      clearInterval(timer); observer.disconnect();
      const steps = seen.slice(1).map((frame, index) => frame - seen[index]);
      resolve({ first: seen[0], last: seen.at(-1), shown: seen.length, finished, videoElements: elements.size,
        skipped: steps.reduce((sum, step) => sum + Math.max(0, step - 1), 0),
        backwards: steps.filter(step => step < 0).length, longestGapMs: Math.round(longestGapMs) });
    }, 50);
  }), seconds);
}

export async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    repo: { type: "string", default: fileURLToPath(new URL("../..", import.meta.url)) },
    fixtures: { type: "string" }, durations: { type: "string", default: "60,600" }, size: { type: "string", default: "320x180" },
    samples: { type: "string", default: "20" }, watch: { type: "string", default: "20" }, output: { type: "string" },
  } });
  const durations = values.durations.split(",").map(Number), samples = Number(values.samples);
  assert.ok(durations.every(d => Number.isSafeInteger(d) && d > 0 && d <= 600));
  assert.ok(Number.isSafeInteger(samples) && samples > 0 && /^\d+x\d+$/u.test(values.size));
  const repo = path.resolve(values.repo);
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), "z55-bench-")));
  // The seed keeps its project media in the temporary directory; make it findable.
  process.env.TMPDIR = scratch;
  const report = { sha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    ffmpeg: execFileSync("ffmpeg", ["-version"], { encoding: "utf8" }).split("\n")[0], size: values.size, rate, results: [] };
  try {
    const { withSeed } = await import(pathToFileURL(path.join(repo, "scripts/df-lift/measure-seed.mjs")));
    const { chromium } = await import("playwright");
    await withSeed(async ({ page: enrolled, origin, projectId, report: seed }) => {
      const clip = seed.research.clips.harbor;
      const work = path.join(scratch, (await readdir(scratch)).find(name => name.startsWith("vera-df03-media-")));
      const browser = await chromium.launch();
      try {
        for (const duration of durations) {
          const video = await generatedVideo(values.fixtures ? path.resolve(values.fixtures) : scratch, duration, values.size);
          const sha256 = await installPackage(work, clip, video, "install");
          const result = { duration, fixtureSha256: sha256, failures: [], cold: { open: [], play: [] }, warm: { open: [], play: [] } };
          report.results.push(result);
          for (let index = 0; index < samples; index++) {
            const context = await browser.newContext({ storageState: await enrolled.context().storageState(), viewport: { width: 1280, height: 800 } });
            try {
              const page = await context.newPage();
              await page.goto(origin + "/next/?project=" + projectId);
              await page.locator('#next-frame[data-state="ready"]').waitFor(wait);
              await installPackage(work, clip, null, "trial " + index);
              for (const kind of ["cold", "warm"]) {
                result[kind].open.push(await openClip(page, clip.id));
                result[kind].play.push(await playUntilMoving(page));
                if (index === 0 && kind === "warm" && Number(values.watch)) {
                  result.continuity = { fromStart: await continuity(page, Number(values.watch)) };
                }
                await closeClip(page);
              }
              if (index === 0 && Number(values.watch)) {
                // Play the last seconds of the clip to its exact final frame.
                await openClip(page, clip.id);
                const track = await page.locator(".z55-player [data-trimtrack]").boundingBox();
                const total = Number(await page.locator(".z55-player").getAttribute("data-z55-end-frame"));
                const near = Math.max(0, 1 - 8 / duration);
                const seeking = performance.now();
                await page.mouse.click(track.x + track.width * near, track.y + 2);
                await page.waitForFunction(minimum => Number(globalThis.document.querySelector(".z55-player")
                  .getAttribute("data-z55-frame")) >= minimum, Math.floor(total * near) - total / 100, wait);
                const seekMs = Math.round(performance.now() - seeking);
                const playMs = Math.round(await playUntilMoving(page));
                result.continuity.toEnd = { total, seekMs, playMs, ...await continuity(page, 60) };
                await closeClip(page);
              }
            } catch (error) { result.failures.push(String(error.message).split("\n")[0]); }
            finally { await context.close(); }
          }
          for (const kind of ["cold", "warm"]) for (const step of ["open", "play"]) result[kind][step] = distribution(result[kind][step]);
          console.error(JSON.stringify(result));
        }
      } finally { await browser.close(); }
    });
    const text = JSON.stringify(report, null, 2) + "\n";
    if (values.output) await writeFile(path.resolve(values.output), text);
    else process.stdout.write(text);
    if (report.results.some(result => result.failures.length)) process.exitCode = 1;
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
