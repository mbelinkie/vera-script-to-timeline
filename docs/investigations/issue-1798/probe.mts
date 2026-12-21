import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";
import { evaluateYouTubeCamera, PAGE_HEIGHT, PAGE_WIDTH } from "../../../packages/contracts/src/youtube-presentation-evaluator.js";
import { sha256 } from "../../../packages/public-page-capture/src/crypto.js";
import type { PinnedTransport } from "../../../packages/public-page-capture/src/policy.js";
import { ProjectWebpageStillStore } from "../../../packages/public-page-capture/src/prep-media.js";
import { YOUTUBE_WATCH_CAPTURE_PROFILE as profile } from "../../../packages/public-page-capture/src/profile.js";
import { verifyPng } from "../../../packages/public-page-capture/src/raster.js";
import { youTubeWatchAdapter } from "../../../packages/public-page-capture/src/youtube-watch.js";
import { captureViewport } from "../../../packages/public-page-capture/test/support/capture-viewport.js";

const output = { width: 1920, height: 1080 };
const pagePoints = { width: 480, height: 1080 };
const maxBytes = profile.limits.rasterBytes;
const videoId = "fixture0123";
const url = `https://www.youtube.com/watch?v=${videoId}`;
const fixtures = {
  original: { player: 40, comment: 1200, title: "Public page sample", text: "Hello.", image: [30, 70, 120] },
  inset: { player: 72, comment: 1104, title: "A longer title on a second line", text: "Harbor update", image: [65, 110, 160] },
  compact: { player: 12, comment: 1224, title: "Field report", text: "Hill route", image: [100, 55, 90] },
} as const;
type Fixture = keyof typeof fixtures;
type Pin = {
  id: string;
  fixture: Fixture;
  pageWidth: number;
  pageHeight: number;
  pdf: ReturnType<typeof descriptor>;
  png: ReturnType<typeof descriptor>;
};

function descriptor(bytes: Buffer) { return { digest: sha256(bytes), bytes: bytes.length }; }
function saveJson(path: string, value: unknown) {
  return writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
}

async function measured<T>(run: () => Promise<T>) {
  let peakKiB = 0;
  const sample = () => {
    const rows = execFileSync("ps", ["-e", "-o", "pid=,ppid=,rss="], { encoding: "utf8" })
      .trim().split("\n").map(row => row.trim().split(/\s+/u).map(Number));
    const tree = new Set([process.pid]);
    for (let before = 0; before !== tree.size;) {
      before = tree.size;
      for (const [pid, parent] of rows) if (tree.has(parent)) tree.add(pid);
    }
    peakKiB = Math.max(peakKiB, rows.reduce((sum, [pid, , rss]) => sum + (tree.has(pid) ? rss : 0), 0));
  };
  sample();
  const timer = setInterval(sample, 50);
  const start = performance.now();
  try {
    const result = await run();
    const milliseconds = Math.round(performance.now() - start);
    sample();
    return { result, milliseconds, peakMiB: Math.round(peakKiB / 1024) };
  } finally { clearInterval(timer); }
}

function tile(color: readonly number[]) {
  const png = new PNG({ width: 48, height: 48 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([...color, 255], i);
  return PNG.sync.write(png).toString("base64");
}

async function capture(root: string, fixture: Fixture) {
  const f = fixtures[fixture];
  const base = await readFile(new URL("../../../packages/public-page-capture/test/fixtures/youtube-watch.html", import.meta.url), "utf8");
  const avatar = tile(f.image);
  const html = base
    .replace('top: 360px;', 'top: 510px;')
    .replace('top: 1200px;', `top: ${f.comment}px;`)
    .replace("</style>", `
      #player { position:absolute; left:${f.player}px; top:100px; width:${fixture === "inset" ? 480 : 560}px; aspect-ratio:16/9; background:#224db0; }
      #thumbnail { position:absolute; height:40px; width:48px; left:8px; top:8px; }
      #title { position:absolute; top:424px; left:16px; width:${fixture === "inset" ? 180 : 600}px; font:20px/24px Arial; }
      ytd-comment-thread-renderer { position:relative; padding-left:28px; }
      #content-text { font:12px/16px Arial; }
      #avatar { position:absolute; left:0; top:0; width:24px; height:24px; }
    </style>`)
    .replace("<ytd-watch-metadata>", `<div id="player"><img id="thumbnail" src="data:image/png;base64,${avatar}"></div><div id="title">${f.title}</div><ytd-watch-metadata>`)
    .replace('id="content-text" style="margin:0"></p>', `id="content-text" style="margin:0"></p><img id="avatar" src="data:image/png;base64,${avatar}">`);
  const transport: PinnedTransport = { request(request) {
    const isPage = request.url.href === url;
    const isComment = request.url.pathname === "/youtubei/v1/next" && request.method === "POST";
    return Promise.resolve({
      status: isPage || isComment ? 200 : 404,
      headers: { "content-type": isPage ? "text/html; charset=utf-8" : "application/json" },
      body: Buffer.from(isPage ? html : JSON.stringify({ comment: f.text })),
      remoteAddress: request.pinnedAddress,
      tls: { availability: "not_applicable", protocol: null, cipher: null, peerCertificateSha256: null,
        unavailableReason: "Controlled fixture transport" },
    });
  } };
  let pdf: Buffer | undefined;
  let printMilliseconds = 0;
  let layout: unknown;
  const adapter = youTubeWatchAdapter(videoId, () => {});
  const { result, ...timing } = await measured(() => captureViewport(url, profile,
    { resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]) }, transport, {
      ...adapter,
      async prepareViewport(page) {
        await adapter.prepareViewport(page);
        await page.evaluate(() => document.fonts.ready);
        layout = await page.evaluate(() => Object.fromEntries(["player", "thumbnail", "title", "content-text", "avatar"].map(id => {
          const node = document.getElementById(id);
          if (!node) throw new Error(`Fixture anchor missing: ${id}`);
          const { x, y, width, height } = node.getBoundingClientRect();
          return [id, { x, y, width, height }];
        })));
        const style = await page.addStyleTag({ content: `
          @page { size: 640px 1440px; margin:0 }
          html, body { width:640px!important; height:1440px!important; min-height:0!important; overflow:hidden!important; }
        ` });
        try {
          await page.emulateMedia({ media: "screen" });
          const start = performance.now();
          pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
          printMilliseconds = Math.round(performance.now() - start);
        } finally {
          await style.evaluate(node => { node.parentNode?.removeChild(node); });
        }
      },
    }));
  assert(pdf && pdf.length <= maxBytes, "PDF exceeds the prototype input limit");
  const identity = { fixture, pageWidth: PAGE_WIDTH, pageHeight: PAGE_HEIGHT, pdf: descriptor(pdf), png: descriptor(result.raster) };
  const pin = { id: sha256(identity), ...identity };
  await mkdir(join(root, fixture), { recursive: false });
  await writeFile(join(root, fixture, "capture.pdf"), pdf, { flag: "wx" });
  await writeFile(join(root, fixture, "capture.png"), result.raster, { flag: "wx" });
  await saveJson(join(root, fixture, "pin.json"), pin);
  await saveJson(join(root, fixture, "capture.json"), { ...timing, printMilliseconds, layout, browser: result.receipt.browserVersion });
  return pin.id;
}

async function readPinned(path: string, expected: ReturnType<typeof descriptor>) {
  const stat = await lstat(path).catch(error => { throw new Error(`Missing pinned artifact: ${path}`, { cause: error }); });
  if (!stat.isFile() || stat.size > maxBytes || stat.size !== expected.bytes) throw new Error("Pinned artifact size mismatch");
  const bytes = await readFile(path);
  if (sha256(bytes) !== expected.digest) throw new Error("Pinned artifact digest mismatch");
  return bytes;
}

async function poppler(program: string, args: string[], pdf: Buffer) {
  const { stdout } = await new Promise<{ stdout: Buffer }>((resolve, reject) => {
    const process = execFile("prlimit", ["--as=536870912", "--cpu=8", "--", program, ...args], {
      encoding: "buffer", timeout: 10_000, killSignal: "SIGKILL", maxBuffer: maxBytes,
    }, (error, stdout) => error ? reject(new Error("Unsupported PDF or renderer resource limit", { cause: error })) : resolve({ stdout }));
    process.stdin?.on("error", reject);
    process.stdin?.end(pdf);
  });
  return stdout;
}

async function checkPdf(pdf: Buffer) {
  if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Unsupported PDF signature");
  const info = (await poppler("pdfinfo", ["-box", "-"], pdf)).toString();
  if (!/^Pages:\s+1$/m.test(info) || !/^Page rot:\s+0$/m.test(info) || !/^Encrypted:\s+no$/m.test(info) ||
      !/^MediaBox:\s+0\.00\s+0\.00\s+480\.00\s+1080\.00$/m.test(info) ||
      !/^CropBox:\s+0\.00\s+0\.00\s+480\.00\s+1080\.00$/m.test(info)) {
    throw new Error("Unsupported PDF page geometry");
  }
}

function controlCrop(source: PNG, x: number, y: number, width: number) {
  const result = new PNG(output);
  const scale = width * source.width / PAGE_WIDTH / output.width;
  for (let row = 0; row < output.height; row++) {
    const sy = (row + 0.5) * scale - 0.5;
    const y0 = Math.max(0, Math.floor(sy)), fy = Math.max(0, sy - y0);
    for (let col = 0; col < output.width; col++) {
      const sx = (col + 0.5) * scale - 0.5;
      const x0 = Math.max(0, Math.floor(sx)), fx = Math.max(0, sx - x0);
      const i = ((y + y0) * source.width + x + x0) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const j = i + channel;
        const lower = j + source.width * 4;
        result.data[(row * output.width + col) * 4 + channel] = Math.round(
          (1 - fy) * ((1 - fx) * source.data[j]! + fx * source.data[j + 4]!) +
          fy * ((1 - fx) * source.data[lower]! + fx * source.data[lower + 4]!),
        );
      }
      result.data[(row * output.width + col) * 4 + 3] = 255;
    }
  }
  return PNG.sync.write(result);
}

async function build(root: string, destination: string) {
  const plan = JSON.parse(await readFile(join(root, "build-plan.json"), "utf8")) as Record<Fixture, string>;
  await mkdir(destination, { recursive: false });
  const store = new ProjectWebpageStillStore(destination);
  const results = [];
  for (const fixture of Object.keys(fixtures) as Fixture[]) {
    const dir = join(root, fixture);
    const raw = JSON.parse(await readFile(join(dir, "pin.json"), "utf8")) as Pin;
    const { id, ...identity } = raw;
    assert(id === plan[fixture] && id === sha256(identity) && raw.fixture === fixture && raw.pageWidth === PAGE_WIDTH &&
      raw.pageHeight === PAGE_HEIGHT, "Pinned revision geometry or identity mismatch");
    const pdf = await readPinned(join(dir, "capture.pdf"), raw.pdf);
    const png = await readPinned(join(dir, "capture.png"), raw.png);
    await checkPdf(pdf);
    const source = PNG.sync.read(png);
    assert(source.width === 1920 && source.height === 4320);
    const crops = [
      { id: "tight", x: 32, y: fixtures[fixture].comment * 2, width: 160 },
      { id: "wide", x: 0, y: 160, width: 1280 },
    ];
    for (const { id: cropId, ...crop } of crops) {
      const use = { startSeconds: 0, endSeconds: 1 };
      const frame = evaluateYouTubeCamera({ use, frames: [{ id: cropId, hold: use, crop, outgoing: "cut" }] }, 0.5).crop;
      const px = output.width / frame.width;
      const dpi = PAGE_WIDTH / pagePoints.width * 72 * px;
      for (const format of ["pdf", "png"] as const) {
        const { result: bytes, ...timing } = await measured(async () => format === "png"
          ? controlCrop(source, frame.x * 1.5, frame.y * 1.5, frame.width)
          : await poppler("pdftoppm", ["-r", String(dpi), "-x", String(frame.x * px), "-y", String(frame.y * px),
            "-W", String(output.width), "-H", String(output.height), "-singlefile", "-png", "-"], pdf));
        const verified = verifyPng(bytes, { expectedWidth: output.width, expectedHeight: output.height, maxBytes,
          maxPixels: profile.limits.outputPixels });
        const key = sha256({ id, cropId, frame, format });
        const path = await store.publish({
          schemaVersion: "webpage-capture-still/v1", projectId: "pdf-build-prototype", canonicalUrlDigest: key,
          captureId: fixture, revisionId: id, artifactId: key, digest: verified.digest, byteLength: verified.byteLength,
        }, bytes);
        results.push({ fixture, cropId, format, frame, digest: verified.digest, path, ...timing });
      }
    }
  }
  await saveJson(join(destination, "results.json"), results);
}

const [mode, input, out] = process.env.PDF_PROBE_CAPTURE
  ? ["capture", process.env.PDF_PROBE_CAPTURE] : process.argv.slice(2);
assert(input && (mode === "capture" || mode === "build" || mode === "refusals"), "Usage: probe.mts capture DIR | build DIR NEW_BUILD_DIR | refusals DIR");
const root = resolve(input);
if (mode === "capture") {
  await mkdir(root, { recursive: false });
  const plan: Partial<Record<Fixture, string>> = {};
  for (const fixture of Object.keys(fixtures) as Fixture[]) plan[fixture] = await capture(root, fixture);
  await saveJson(join(root, "build-plan.json"), plan);
} else if (mode === "build") {
  assert(out, "Specify a fresh Build directory");
  await build(root, resolve(out));
} else {
  const dir = join(root, "original");
  const pin = JSON.parse(await readFile(join(dir, "pin.json"), "utf8")) as Pin;
  await assert.rejects(readPinned(join(dir, "missing.pdf"), pin.pdf), /Missing pinned artifact/);
  await assert.rejects(readPinned(join(dir, "capture.pdf"), { ...pin.pdf, digest: sha256("other") }), /digest mismatch/);
  await assert.rejects(checkPdf(Buffer.from("not a PDF")), /Unsupported PDF/);
  await assert.rejects(checkPdf(Buffer.from("%PDF-1.7\ninvalid")), /Unsupported PDF/);
  console.log("Missing, mismatched, unsupported, and malformed PDF inputs refused.");
}
