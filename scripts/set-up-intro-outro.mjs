#!/usr/bin/env node
// #2558: put the show's intro and outro where VERA reads them. Run by hand, once per version.
//   node scripts/set-up-intro-outro.mjs <version.json> <asset folder>
// The asset folder is the private one VERA keeps beside its identity file (countdowns-<database>).
// Nothing is moved or changed: pictures are copied, and movies and music are only measured. An
// animation given as a folder of numbered pictures is made into a movie in the asset folder.
// See docs/operations/intro-outro.md for version.json.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
async function hashOf(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return "sha256:" + hash.digest("hex");
}
async function secondsOf(path) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
  const seconds = Number(stdout);
  if (!(seconds > 0)) throw new Error("Could not measure " + path);
  return seconds;
}

/** An animation rendered as numbered pictures becomes one movie, with every picture kept as one frame. */
async function movieOf(folder, movie, rate) {
  const pictures = (await readdir(folder)).filter(name => /\d+\.png$/iu.test(name)).sort();
  const [, stem, digits, ext] = /^(.*?)(\d+)(\.png)$/iu.exec(pictures[0] ?? "") ?? [];
  if (!digits) throw new Error("No numbered PNG pictures in " + folder);
  const first = Number(digits);
  const missing = pictures.findIndex((name, index) => name !== stem + String(first + index).padStart(digits.length, "0") + ext);
  if (missing >= 0) throw new Error(`The pictures in ${folder} are not numbered in one run: ${pictures[missing]}`);
  if (!(rate > 0)) throw new Error("Say how fast the pictures play with framesPerSecond.");
  await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-framerate", String(rate), "-start_number", String(first),
    "-i", join(folder, `${stem.replaceAll("%", "%%")}%0${digits.length}d${ext}`),
    "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "12", "-pix_fmt", "yuv420p",
    "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709", movie]);
}

/** `seconds` measures one media file; tests pass their own. */
export async function setUpIntroOutro(versionFile, assetRoot, seconds = secondsOf, makeMovie = movieOf) {
  const wanted = JSON.parse(await readFile(versionFile, "utf8"));
  const from = path => isAbsolute(path) ? path : resolve(dirname(versionFile), path);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(wanted.id ?? "") || !wanted.name) throw new Error("Give the version an id like my-show-2025 and a name.");
  if ((await lstat(assetRoot)).mode & 0o077) throw new Error("The asset folder must be private to you.");
  const folder = join(assetRoot, "intro-outro"), file = join(folder, "versions.json");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const show = await readFile(file, "utf8").then(JSON.parse, error => {
    if (error.code === "ENOENT") return { current: null, versions: [] };
    throw error;
  });
  // Scripts record the version they use, so a version already set up is never rewritten.
  if (show.versions.some(version => version.id === wanted.id)) throw new Error(wanted.id + " is already set up. Give a redesign its own id.");
  const picture = async (path, name) => {
    const ext = extname(path).toLowerCase().replace(".jpeg", ".jpg");
    if (ext !== ".png" && ext !== ".jpg") throw new Error("Pictures must be PNG or JPEG: " + path);
    const saved = `${wanted.id}-${name}${ext}`;
    await copyFile(from(path), join(folder, saved));
    return { file: saved, sha256: await hashOf(join(folder, saved)) };
  };
  const media = async path => ({ path: from(path), sha256: await hashOf(from(path)), seconds: await seconds(from(path)) });
  const animation = async (path, name) => {
    if (!(await stat(from(path))).isDirectory()) return await media(path);
    const movie = join(folder, `${wanted.id}-${name}.mov`);
    await makeMovie(from(path), movie, wanted.framesPerSecond);
    return await media(movie);
  };
  const { intro, outro } = wanted;
  const [introMusic, outroMusic] = [await media(intro.music), await media(outro.music)];
  const version = { id: wanted.id, name: wanted.name,
    intro: { seconds: intro.shotSeconds.reduce((sum, value) => sum + value, 0), musicLeadSeconds: intro.musicLeadSeconds, musicSeconds: introMusic.seconds,
      bubble: { ...await picture(intro.pictures.bubble, "bubble"), ...intro.bubble }, second: await picture(intro.pictures.second, "second") },
    outro: { musicSeconds: outroMusic.seconds, hitSeconds: outro.hitSeconds, startSeconds: outro.startSeconds, closing: await picture(outro.pictures.closing, "closing") },
    // What the Resolve build (#2559) needs. The page is never sent this.
    resolve: { title: intro.title, shotSeconds: intro.shotSeconds, shots: [await animation(intro.shots[0], "shot-1"), await animation(intro.shots[1], "shot-2")], introMusic,
      closing: await animation(outro.animation, "closing"), outroMusic, outroFadeInSeconds: outro.fadeInSeconds } };
  const next = { current: wanted.id, versions: [...show.versions, version] };
  await writeFile(file + ".new", JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  await rename(file + ".new", file);
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [versionFile, assetRoot] = process.argv.slice(2);
  if (!versionFile || !assetRoot) {
    console.error("Use: node scripts/set-up-intro-outro.mjs <version.json> <asset folder>");
    process.exit(2);
  }
  const show = await setUpIntroOutro(resolve(versionFile), resolve(assetRoot));
  console.log("Set up. New intros and outros use " + show.current + ".");
}
