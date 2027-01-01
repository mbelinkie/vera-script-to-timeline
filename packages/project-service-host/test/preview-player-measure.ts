// Timing run for the script preview player, in a real browser on generated media. Nothing is uploaded and no script is read.
//   npm run measure:preview                 the full 20-minute run (about 25 minutes; uses Google Chrome on a Mac)
//   npm run measure:preview -- --seconds 90 --label "try-out"
import { execFileSync, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright";
import { expectations, generateMedia, generateScript, servePreview } from "./preview-player-fixture.js";

interface Playback { frames: number; words: number; wordErrorMs: number; differences: number[]; worst: { at: number; ms: number; intoShot: number }[]; freezeMs: number; freezeAt: number | null;
  freezes: { at: number; ms: number }[]; cuts: number[]; wrongMs: number; wrongAt: number | null; cards: number; cardAt?: number; animationGapMs: number; peak: number; scriptSeconds: number }
interface Start { result: string; pictureMs: number; soundMs: number; bothMs: number }

const mac = process.platform === "darwin";
const { values: options } = parseArgs({ options: { seconds: { type: "string", default: "1200" }, jumps: { type: "string", default: "12" }, label: { type: "string", default: mac ? "Mac" : "CLOUD MACHINE" },
  browser: { type: "string", default: mac ? "chrome" : "chromium" }, headless: { type: "boolean", default: !mac }, sound: { type: "boolean", default: false },
  media: { type: "string", default: path.join(os.tmpdir(), "vera-preview-player-media") }, out: { type: "string", default: fileURLToPath(new URL("../../../out/preview-player/", import.meta.url)) } } });

if (mac) spawn("caffeinate", ["-dims", "-w", String(process.pid)], { stdio: "ignore" }).unref();
const say = (text: string) => { process.stdout.write(`${text}\n`); };
const rank = (sorted: number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? null;
const spreadOf = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return { count: sorted.length, median: rank(sorted, 0.5), p95: rank(sorted, 0.95), max: sorted.at(-1) ?? null }; };

/** Memory and processor time of the browser and all its helpers, from the system's own list. */
function usage(rootPid: number): { mb: number; cpuSeconds: number } {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,time="], { encoding: "utf8" }).trim().split("\n").map(line => line.trim().split(/\s+/u));
  const members = new Set([rootPid]);
  for (let before = 0; before !== members.size;) { before = members.size; for (const [pid, parent] of rows) if (members.has(Number(parent))) members.add(Number(pid)); }
  let kb = 0, cpuSeconds = 0;
  for (const [pid, , rss, time] of rows) if (members.has(Number(pid))) {
    const [days, clock] = time!.includes("-") ? time!.split("-") as [string, string] : ["0", time!];
    kb += Number(rss); cpuSeconds += Number(days) * 86400 + clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  }
  return { mb: Math.round(kb / 1024), cpuSeconds };
}

const script = generateScript(Number(options.seconds));
const expected = expectations(script), duration = expected.shots.at(-1)!.end;
say(`Making ${script.clips.length} clips, ${script.photos.length} photos and ${script.narrations.length} narrations in ${options.media} (kept for next time)`);
const directory = await generateMedia(script, options.media, (done, total) => { if (done % 50 === 0 || done === total) say(`  ${done} of ${total}`); });
const server = await servePreview(script, directory);
const browserServer = await chromium.launchServer({ headless: options.headless, args: ["--enable-precise-memory-info"], ...(options.browser === "chromium" ? {} : { channel: options.browser }) });
const browser = await chromium.connect(browserServer.wsEndpoint());
try {
  const pid = browserServer.process().pid!;
  const open = async (): Promise<Page> => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
    page.on("pageerror", error => { say(`Page error: ${error.message}`); });
    await page.goto(server.url + (options.sound ? "?sound" : ""));
    await page.waitForSelector("body[data-ready]");
    return page;
  };
  /** A real mouse press, as the browser wants before it makes sound. */
  const press = async (page: Page, rowId: string, file: string): Promise<Start> => {
    await page.evaluate(([row, name]) => { const { preview } = window as unknown as Harness; preview.onPress = () => preview.timedStart(row!, name!); }, [rowId, file]);
    await page.click("#play");
    return page.evaluate(() => (window as unknown as Harness).preview.pressed);
  };
  // Rows that open on a moving clip with narration, so both halves of "started" can be seen.
  const narrated = new Set(script.plan.rows.filter(row => row.voice === "generated").map(row => row.rowId));
  const targets = expected.shots.filter((shot, index) => shot.kind === "clip" && narrated.has(shot.rowId) && expected.shots[index - 1]?.rowId !== shot.rowId);

  say("Start times");
  const loaded: Start[] = [], jumps: Start[] = [];
  for (let index = 0; index < 5; index += 1) {
    const page = await open();
    await page.waitForTimeout(1500);
    loaded.push(await press(page, targets[0]!.rowId, targets[0]!.file));
    await page.close();
  }
  const page = await open();
  await press(page, targets[0]!.rowId, targets[0]!.file);
  for (let index = 0; index < Number(options.jumps); index += 1) {
    const target = targets[(index * 7 + 3) % targets.length]!;
    await page.waitForTimeout(700);
    jumps.push(await press(page, target.rowId, target.file));
  }
  await page.close();

  say(`Playing ${Math.round(duration)} seconds from the first row. Leave the window in front.`);
  const run = await open();
  const cdp = await run.context().newCDPSession(run);
  const heap = async () => { await cdp.send("HeapProfiler.collectGarbage"); return Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize / 1024 / 102.4) / 10; };
  const memory: { at: number; mb: number }[] = [];
  const heapBefore = await heap(), before = usage(pid), clockBefore = Date.now();
  await run.evaluate(() => { const { preview } = window as unknown as Harness; preview.onPress = () => { preview.begin(); return preview.player.play({ from: 0 }); }; });
  await run.click("#play");
  let heapEarly: number | null = null;
  for (let ended = false; !ended;) {
    await run.waitForTimeout(5000);
    const { state, frames, words } = await run.evaluate(() => (window as unknown as Harness).preview.peek());
    ended = state.status !== "playing";
    memory.push({ at: Math.round(state.seconds), mb: usage(pid).mb });
    if (heapEarly === null && state.seconds > 60) heapEarly = await heap();
    if (memory.length % 12 === 0) say(`  ${Math.round(state.seconds)} s, ${frames} frames, ${words} words, ${memory.at(-1)!.mb} MB`);
  }
  const after = usage(pid), wall = (Date.now() - clockBefore) / 1000;
  const play = await run.evaluate(() => (window as unknown as Harness).preview.finish());
  const heapAfter = await heap();

  const size = play.differences.map(Math.abs);
  // A browser fills its own caches for the first few minutes. Flat means no growth after that; the first minute is reported too.
  const steady = memory.filter(item => item.at > Math.min(300, duration / 4)), part = Math.max(1, Math.floor(steady.length / 4));
  const middle = (items: { mb: number }[]) => rank(items.map(item => item.mb).sort((a, b) => a - b), 0.5);
  const cpus = os.cpus();
  const report = {
    label: options.label, when: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    machine: { platform: `${os.type()} ${os.release()}`, processor: cpus[0]?.model, cores: cpus.length, memoryGb: Math.round(os.totalmem() / 2 ** 30) },
    browser: { name: options.browser, version: browser.version(), headless: options.headless },
    script: { seconds: Math.round(duration), rows: script.plan.rows.length, clips: script.clips.length, photos: script.photos.length, cuts: expected.shots.length - 1 },
    startLoadedRowMs: { ...spreadOf(loaded.map(item => item.bothMs)), each: loaded }, jumpMs: { ...spreadOf(jumps.map(item => item.bothMs)), each: jumps },
    pictureToSoundMs: { ...spreadOf(size), aheadMax: Math.max(...play.differences), behindMax: Math.min(...play.differences), over45: play.worst.slice(0, 50) },
    longestFreezeMs: Math.round(play.freezeMs), longestFreezeAt: play.freezeAt, freezesOver100Ms: play.freezes.slice(0, 50), longestAnimationGapMs: Math.round(play.animationGapMs),
    cutsMs: { ...spreadOf(play.cuts.map(Math.abs)), measured: play.cuts.length }, longestWrongPictureMs: Math.round(play.wrongMs), wrongPictureAt: play.wrongAt, unexpectedCardFrames: play.cards, cardAt: play.cardAt ?? null,
    sound: { wordsHeard: play.words, wordsPlanned: expected.words.length, largestWordErrorMs: Math.round(play.wordErrorMs * 100) / 100, peak: Math.round(play.peak * 100) / 100 },
    memoryMb: { atOneMinute: memory.find(item => item.at >= 60)?.mb ?? null, firstQuarter: middle(steady.slice(0, part)), lastQuarter: middle(steady.slice(-part)), max: Math.max(...memory.map(item => item.mb)), pageHeap: { beforePlay: heapBefore, afterOneMinute: heapEarly, atEnd: heapAfter }, samples: memory },
    processorCores: Math.round((after.cpuSeconds - before.cpuSeconds) / wall * 100) / 100, playedTo: Math.round(play.scriptSeconds),
  };
  await mkdir(options.out, { recursive: true });
  const file = path.join(options.out, `${report.when.replaceAll(":", "-")}.json`);
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  const verdict = (ok: boolean) => ok ? "met" : "MISSED";
  const flat = (report.memoryMb.lastQuarter ?? 0) - (report.memoryMb.firstQuarter ?? 0);
  say(["", `### Script preview timing: ${options.label}`, `${report.machine.processor}, ${report.machine.cores} cores, ${report.machine.platform}; ${options.browser} ${browser.version()}${options.headless ? ", no visible window" : ""}; commit ${report.commit.slice(0, 8)}`, "",
    `Generated script: ${report.script.seconds} s, ${report.script.rows} rows, ${report.script.cuts} cuts, ${report.script.clips} clips.`, "",
    "| Measure | Result | Target | |", "|---|---|---|---|",
    `| Start a loaded row (slowest of ${loaded.length}) | ${report.startLoadedRowMs.max} ms | under 1000 ms | ${verdict(report.startLoadedRowMs.max! < 1000)} |`,
    `| Jump (slowest of ${jumps.length}) | ${report.jumpMs.max} ms | under 2000 ms | ${verdict(report.jumpMs.max! < 2000)} |`,
    `| Picture to sound, worst frame | ${report.pictureToSoundMs.max} ms (95% within ${report.pictureToSoundMs.p95} ms, ${size.length} frames) | within 100 ms | ${verdict(report.pictureToSoundMs.max! <= 100)} |`,
    `| Longest freeze | ${report.longestFreezeMs} ms | 250 ms or less | ${verdict(report.longestFreezeMs <= 250)} |`,
    `| Browser memory after 5 minutes, first to last quarter | ${report.memoryMb.firstQuarter} to ${report.memoryMb.lastQuarter} MB (at 1 minute ${report.memoryMb.atOneMinute}, max ${report.memoryMb.max}) | flat (within 10%) | ${verdict(flat <= (report.memoryMb.firstQuarter ?? 0) * 0.1)} |`,
    `| Longest wrong or missing picture | ${report.longestWrongPictureMs} ms | | |`, `| Words heard | ${play.words} of ${expected.words.length}, timing within ${report.sound.largestWordErrorMs} ms | | |`,
    `| Processor | ${report.processorCores} of one core | | |`, "", `Full results: ${file}`].join("\n"));
} finally {
  await browser.close();
  await browserServer.close();
  await server.close();
}

interface Harness { preview: { onPress: () => unknown; pressed: Promise<Start>; timedStart: (rowId: string, file: string) => Promise<Start>; begin: () => void; finish: () => Playback;
  peek: () => { state: { status: string; seconds: number }; frames: number; words: number }; player: { play: (options: { from: number }) => Promise<string> } } }
