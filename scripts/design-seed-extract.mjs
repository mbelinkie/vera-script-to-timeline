/* global document, URLSearchParams, atob, Buffer, Image */

// DF-03 (#1111): read the Harbor Lights script out of the locked S03 r36
// design, so the seed enters exactly what the design shows.
//
//   node scripts/design-seed-extract.mjs            write design/fidelity/seed/harbor-lights.json
//   node scripts/design-seed-extract.mjs --check    fail if the committed file differs
//   node scripts/design-seed-extract.mjs --media <dir>
//                                                   also cut the fixture media into <dir> and
//                                                   check it against design/fidelity/seed/media.json
//
// Two sources, both from the hash-locked r36 file (design/fidelity/references.json):
// 1. The design's sample-data constants (lines 1545-2320 of the source), evaluated
//    on their own in a Node `vm` context. They are plain data plus a few helpers.
// 2. The settled default view: the design is opened in the pinned Chromium with the
//    gate's settings, its clock is run for the gate's 20 s, and the program's own
//    state is read back (rows, Stash, comments). Without the 20 s, the "Footage:
//    3 uses" rows and the footer figures in plan 8.1 have not appeared yet.

import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { URL, fileURLToPath } from "node:url";

import { PNG } from "pngjs";

import { REPOSITORY_ROOT, loadFidelityInputs, stageDesign } from "./visual-fidelity.mjs";

const DESIGN_ID = "s03-r36";
const ENTRY = "issue-59-r36-handoff/source/S03 Integrated Authoring r36.dc.html";
const SEED_DIRECTORY = path.join(REPOSITORY_ROOT, "design", "fidelity", "seed");
const SEED_FILE = path.join(SEED_DIRECTORY, "harbor-lights.json");
const MEDIA_FILE = path.join(SEED_DIRECTORY, "media.json");
const STAGING_ROOT = path.join(REPOSITORY_ROOT, "out", "fidelity-staged");
// The gate's capture settings (scripts/visual-fidelity-capture.mjs, plan 5.2).
const FIXED_TIME = new Date("2026-12-04T15:00:00.000Z");
const SETTLE_CLOCK_MS = 20_000;
const CONTEXT_OPTIONS = {
  deviceScaleFactor: 1, colorScheme: "light", locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce",
};
const LAUNCH_ARGS = ["--disable-lcd-text", "--force-color-profile=srgb", "--font-render-hinting=none"];
const WINDOW = { width: 1600, height: 1000 };

// The design's still tiles: one 1254 x 1254 JPEG, 4 columns x 6 rows. The design
// draws a tile with a 6% zoom (SRT_INSET 1.06, `SRT_ATLAS`, source line 1842), so
// the picture you see is the middle of each cell. That middle is the fixture.
const ATLAS = { columns: 4, rows: 6, inset: 1.06 };

// Constants read from the design's program. Names are the design's own.
const CONSTANTS = [
  "TYPES", "SHORT_NAME", "LIBRARY", "R12_FOOT", "R13_LAB0", "R13_CLIPLAB", "QUOTES", "MUSIC", "MUSIC_LIBRARY", "BEDS",
  "FX_SRC", "SRT_TILE", "SRT_BED", "SEED_UNDO", "CM_PEOPLE", "CM_ME", "CM_SEED", "CM_RESEARCH", "ST_LIB", "ST_SECS0",
  "CM_STASH0", "CX_KEY", "CX_NOW", "CX_REV0", "CX_VISIT", "CX_OLD", "CX_NEW", "CX_MIRA", "CX_EV0", "CX_LATE", "IMG",
  "SRT_ATLAS_URL",
];

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Evaluate the design's data section (everything before `class Component`) on its own. */
export function readDesignConstants(html) {
  const lines = html.split("\n");
  const start = lines.findIndex((line) => line.startsWith("<script type=\"text/x-dc\" data-dc-script"));
  const end = lines.findIndex((line) => line.startsWith("class Component extends DCLogic"));
  invariant(start > 0 && end > start, "the design's program was not found where expected");
  const code = `${lines.slice(start + 1, end).join("\n")}\n;({${CONSTANTS.join(",")}})`;
  const sandbox = {
    window: { location: { hash: "", search: "" } },
    navigator: { platform: "MacIntel" },
    URLSearchParams, atob, Uint8Array, Blob: class {},
    // Refusing blob URLs keeps the design's own data URLs (it falls back to them), so IMG holds real bytes.
    URL: { createObjectURL: () => { throw new Error("no blob URLs here"); } },
  };
  return vm.runInNewContext(code, sandbox, { timeout: 10_000 });
}

/** The design's own row and card fields, without its private (underscore) bookkeeping. */
function cleanVisual(visual) {
  const keep = [
    "kind", "level", "cue", "endMode", "frame", "returnFrame", "title", "customText", "overlay", "outAt", "returnAt",
    "parent", "derived", "img", "source", "excerpt", "prov", "quiet", "media", "hold", "holdSecs", "tile",
  ];
  const out = { id: visual._lid ?? visual.id };
  for (const key of keep) if (visual[key] !== undefined) out[key] = visual[key];
  if (out.parent) out.parent = String(out.parent).split("-").pop();
  return out;
}

function cleanRow(row) {
  return {
    id: row.logical ?? row.id,
    ...(row.section ? { section: row.section.id } : {}),
    ...(row.visualOnly ? { visualOnly: true } : {}),
    words: row.words,
    visuals: (row.visuals ?? []).map(cleanVisual),
  };
}

async function startStaticServer(root) {
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      const file = path.resolve(root, `.${pathname}`);
      invariant(file.startsWith(`${path.resolve(root)}${path.sep}`), "path escapes the staged design");
      response.writeHead(200, { "Cache-Control": "no-store" });
      response.end(await readFile(file));
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Open the design as the gate does, settle it, and read its default view. */
async function readSettledView(references, staged) {
  const { chromium } = await import("playwright");
  const server = await startStaticServer(staged);
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  try {
    const context = await browser.newContext({ ...CONTEXT_OPTIONS, viewport: WINDOW });
    const runtime = new Map();
    for (const [url, entry] of Object.entries(references.runtime)) {
      runtime.set(url, await readFile(path.join(REPOSITORY_ROOT, entry.path)));
    }
    await context.route(/^https?:\/\//, (route) => {
      const url = route.request().url();
      if (url.startsWith(server.baseUrl)) return route.continue();
      if (runtime.has(url)) return route.fulfill({ status: 200, contentType: "text/javascript", body: runtime.get(url) });
      return route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.install({ time: FIXED_TIME });
    await page.goto(`${server.baseUrl}/${ENTRY.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "load" });
    await page.locator("[data-frame]").first().waitFor({ state: "visible", timeout: 60_000 });
    await page.evaluate(() => document.fonts.ready);
    await page.clock.runFor(SETTLE_CLOCK_MS);
    await page.waitForTimeout(1_000);
    const view = await page.evaluate(() => {
      const frame = document.querySelector("[data-frame]");
      const fiberKey = Object.keys(frame).find((key) => key.startsWith("__reactFiber"));
      let fiber = frame[fiberKey];
      let logic = null;
      while (fiber && !logic) {
        if (fiber.stateNode?.logic?.state) logic = fiber.stateNode.logic;
        fiber = fiber.return;
      }
      if (!logic) throw new Error("the design's program state was not found");
      const state = logic.state;
      const text = (selector) => document.querySelector(selector)?.innerText ?? null;
      return {
        state: JSON.parse(JSON.stringify({
          scriptTitle: state.scriptTitle, presenterName: state.presenterName, rows: state.rows, stSecs: state.stSecs,
          cmStash: state.cmStash, cmDisc: state.cmDisc, undo: state.undo.map((entry) => entry.label),
          musicTrim: state.musicTrim, musicFade: state.musicFade, bed: state.bed,
        })),
        dom: {
          rowIds: [...document.querySelectorAll("[data-rowid]")].map((node) => node.getAttribute("data-rowid")),
          sectionTitles: [...document.querySelectorAll("[data-sechead]")].map((node) => node.innerText.split("\n")[0]),
          cardCount: document.querySelectorAll("[data-slot]").length,
          footer: text("[data-product-footer]"),
        },
      };
    });
    invariant(errors.length === 0, `the design reported errors: ${errors.join("; ")}`);
    return view;
  } finally {
    await browser.close();
    await server.close();
  }
}

function spokenWordCount(words) {
  // The design's own rule (`dirMask`): [bracketed] stage directions are not spoken.
  let open = false;
  let count = 0;
  for (const word of String(words).split(/\s+/u).filter(Boolean)) {
    if (/^\[/u.test(word)) open = true;
    if (!open && /[\p{L}\p{N}]/u.test(word)) count += 1;
    if (open && /\]/u.test(word)) open = false;
  }
  return count;
}

export function buildSeed({ constants, view, design, sourceSha256 }) {
  const { FX_SRC, SRT_TILE } = constants;
  const rows = view.state.rows.map(cleanRow);
  const s07 = FX_SRC.FX.s07;
  const sections = FX_SRC.SECS.map(([id, title]) => ({ id, title }));
  const stills = Object.entries(SRT_TILE)
    .filter(([name]) => !/ clip$/u.test(name))
    .map(([name, tile]) => ({ name, tile }));
  const strip = ({ img, ...rest }) => ({ ...rest, ...(img ? { img } : {}) });
  return {
    schemaVersion: 1,
    about: "The S03 r36 design's Harbor Lights script, read from the locked design by scripts/design-seed-extract.mjs (DF-03, #1111). Generated: do not edit by hand.",
    design: { id: DESIGN_ID, file: ENTRY, sha256: sourceSha256, zip: design.source.path, settledClockMs: SETTLE_CLOCK_MS },
    script: {
      title: view.state.scriptTitle,
      presenter: view.state.presenterName,
      sections,
      rows,
      footer: view.dom.footer.split("\n").filter(Boolean),
      rendered: { rowIds: view.dom.rowIds, sectionTitles: view.dom.sectionTitles, cards: view.dom.cardCount },
      spokenWords: rows.reduce((total, row) => total + spokenWordCount(row.words), 0),
      music: { beds: constants.BEDS, cues: constants.MUSIC, trim: view.state.musicTrim, fade: view.state.musicFade, library: constants.MUSIC_LIBRARY, bedRows: constants.SRT_BED },
      notShown: {
        s07: {
          section: s07.s,
          visuals: s07.v,
          words: s07.x,
          why: "The design's Contributions fixture removes s07 when the page loads: cxApply() (source line 7344) deletes it and records it as contribution x3, \"Deleted a row\" by Dana Pell at 2026-10-29T17:05, after row k2 (cxEvents() takes x3's text from s07). It is shown only as a removed row under Show contributions with removed text on. The seed therefore writes s07 and then deletes it as Dana.",
        },
      },
    },
    library: {
      footage: constants.R12_FOOT.map((clip) => ({ ...clip, library: constants.LIBRARY.find((item) => item.img && item.img === clip.img) ?? null })),
      labels: constants.R13_LAB0,
      clipLabels: constants.R13_CLIPLAB,
      quotes: constants.QUOTES,
      research: constants.CM_RESEARCH,
    },
    stills,
    stash: { sections: view.state.stSecs, items: view.state.cmStash, clips: constants.ST_LIB.map(strip) },
    comments: { signedInAs: constants.CM_ME, threads: view.state.cmDisc },
    people: { members: constants.CM_PEOPLE, signedIn: { name: "Alex Rivera", role: "Editor" } },
    contributions: {
      key: constants.CX_KEY, now: new Date(constants.CX_NOW).toISOString(), lastRevision: new Date(constants.CX_REV0).toISOString(),
      lastVisit: new Date(constants.CX_VISIT).toISOString(), phrases: { old: constants.CX_OLD, new: constants.CX_NEW, mira: constants.CX_MIRA },
      events: constants.CX_EV0, late: constants.CX_LATE,
    },
    undo: view.state.undo,
  };
}

/** Footage thumbnails are the design's own PNG bytes; stills are cut from the tile sheet in Chromium. */
async function cutMedia(constants, outputDirectory, stagedEntryDirectory) {
  const files = new Map();
  for (const [key, uri] of Object.entries(constants.IMG)) {
    if (!String(uri).startsWith("data:image/png;base64,")) continue;
    files.set(`footage/${key}.png`, Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64"));
  }
  // The quote picture the design loads from a file (`IMG.q30art`).
  files.set("quotes/q30art.png", await readFile(path.join(stagedEntryDirectory, "assets", "scratch_article_capture.png")));
  const atlas = Buffer.from(constants.SRT_ATLAS_URL.slice(constants.SRT_ATLAS_URL.indexOf(",") + 1), "base64");
  files.set("stills/atlas.jpg", atlas);
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage();
    const tiles = await page.evaluate(async ({ dataUrl, grid }) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const cellWidth = image.naturalWidth / grid.columns;
      const cellHeight = image.naturalHeight / grid.rows;
      const width = Math.round(cellWidth / grid.inset);
      const height = Math.round(cellHeight / grid.inset);
      const out = [];
      for (let tile = 1; tile <= grid.columns * grid.rows; tile += 1) {
        const column = (tile - 1) % grid.columns;
        const row = Math.floor((tile - 1) / grid.columns);
        const x = Math.round(cellWidth * (column + 0.5) - width / 2);
        const y = Math.round(cellHeight * (row + 0.5) - height / 2);
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { colorSpace: "srgb" });
        context.drawImage(image, x, y, width, height, 0, 0, width, height);
        out.push({ tile, x, y, width, height, rgba: Array.from(context.getImageData(0, 0, width, height).data) });
      }
      return out;
    }, { dataUrl: constants.SRT_ATLAS_URL, grid: ATLAS });
    for (const tile of tiles) {
      const png = new PNG({ width: tile.width, height: tile.height });
      png.data = Buffer.from(tile.rgba);
      files.set(`stills/tile-${String(tile.tile).padStart(2, "0")}.png`, PNG.sync.write(png, { colorType: 6 }));
    }
  } finally {
    await browser.close();
  }
  const manifest = {};
  for (const [name, bytes] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    await mkdir(path.dirname(path.join(outputDirectory, name)), { recursive: true });
    await writeFile(path.join(outputDirectory, name), bytes);
    manifest[name] = { size: bytes.length, sha256: sha256(bytes) };
  }
  return manifest;
}

async function main(argv) {
  // The design builds its review times (CX_NOW, CX_VISIT) from local clock times, so read its
  // constants in the same zone the browser view uses; otherwise the seed depends on the machine.
  process.env.TZ = CONTEXT_OPTIONS.timezoneId;
  const check = argv.includes("--check");
  const mediaIndex = argv.indexOf("--media");
  const mediaDirectory = mediaIndex >= 0 ? path.resolve(argv[mediaIndex + 1] ?? "") : null;
  invariant(mediaIndex < 0 || argv[mediaIndex + 1], "--media needs a directory");
  const { references } = await loadFidelityInputs();
  const design = references.designs.find((candidate) => candidate.id === DESIGN_ID);
  const staged = await stageDesign(design, { stagingRoot: STAGING_ROOT });
  const html = await readFile(path.join(staged, ENTRY), "utf8");
  const sourceSha256 = sha256(Buffer.from(html));
  invariant(sourceSha256 === design.source.members[ENTRY].sha256, "the staged design does not match its lock");
  const constants = readDesignConstants(html);
  const view = await readSettledView(references, staged);
  const seed = buildSeed({ constants, view, design, sourceSha256 });
  const text = `${JSON.stringify(seed, null, 2)}\n`;
  if (check) {
    const committed = await readFile(SEED_FILE, "utf8");
    invariant(committed === text, `${path.relative(REPOSITORY_ROOT, SEED_FILE)} is not what the design gives; run node scripts/design-seed-extract.mjs`);
    process.stdout.write(`${path.relative(REPOSITORY_ROOT, SEED_FILE)} matches the design.\n`);
  } else {
    await mkdir(SEED_DIRECTORY, { recursive: true });
    await writeFile(SEED_FILE, text);
    process.stdout.write(`Wrote ${path.relative(REPOSITORY_ROOT, SEED_FILE)}: ${seed.script.rows.length} rows, ${seed.script.rendered.cards} cards.\n`);
  }
  if (mediaDirectory) {
    const manifest = await cutMedia(constants, mediaDirectory, path.dirname(path.join(staged, ENTRY)));
    const document = {
      about: "Fixture media cut from the locked S03 r36 design by scripts/design-seed-extract.mjs --media (DF-03, #1111). Test fixtures only (plan F20); never shipped.",
      design: { id: DESIGN_ID, sha256: sourceSha256 },
      atlas: { ...ATLAS, rule: "Each still is the visible middle of its tile-sheet cell: the cell shrunk by the design's 6% zoom (SRT_INSET 1.06), rounded to whole pixels." },
      files: manifest,
    };
    const manifestText = `${JSON.stringify(document, null, 2)}\n`;
    if (check) {
      const committed = await readFile(MEDIA_FILE, "utf8");
      invariant(committed === manifestText, "the cut media differ from design/fidelity/seed/media.json");
      process.stdout.write(`The cut media match design/fidelity/seed/media.json (${Object.keys(manifest).length} files).\n`);
    } else {
      await writeFile(MEDIA_FILE, manifestText);
      process.stdout.write(`Cut ${Object.keys(manifest).length} media files into ${mediaDirectory}.\n`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exit(1);
  });
}
