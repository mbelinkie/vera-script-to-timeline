#!/usr/bin/env node
// #2558: put the show's intro and outro where VERA reads them. Run by hand, once per version.
//   node scripts/set-up-intro-outro.mjs <version.json> <asset folder>
// The asset folder is the private one VERA keeps beside its identity file (countdowns-<database>).
// Nothing is moved or changed: pictures are copied, and animations and music are only measured.
// See docs/operations/intro-outro.md for version.json.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

/** `seconds` measures one media file; tests pass their own. */
export async function setUpIntroOutro(versionFile, assetRoot, seconds = secondsOf) {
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
  const { intro, outro } = wanted;
  const [introMusic, outroMusic] = [await media(intro.music), await media(outro.music)];
  const version = { id: wanted.id, name: wanted.name,
    intro: { seconds: intro.shotSeconds.reduce((sum, value) => sum + value, 0), musicLeadSeconds: intro.musicLeadSeconds, musicSeconds: introMusic.seconds,
      bubble: { ...await picture(intro.pictures.bubble, "bubble"), ...intro.bubble }, second: await picture(intro.pictures.second, "second") },
    outro: { musicSeconds: outroMusic.seconds, hitSeconds: outro.hitSeconds, startSeconds: outro.startSeconds, closing: await picture(outro.pictures.closing, "closing") },
    // What the Resolve build (#2559) needs. The page is never sent this.
    resolve: { title: intro.title, shotSeconds: intro.shotSeconds, shots: await Promise.all(intro.shots.map(media)), introMusic,
      closing: await media(outro.animation), outroMusic, outroFadeInSeconds: outro.fadeInSeconds } };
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
