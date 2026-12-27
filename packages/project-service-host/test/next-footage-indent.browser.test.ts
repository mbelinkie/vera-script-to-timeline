// #1926: on the script page only a cutaway Footage card is indented (S03 r36 cardStyle:
// 30 px, or 22 px at 1024 x 768). #1927: the same goes for every other card type. Draws the live row regions around one saved script.
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { spliceNarrationTextV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveNextAsset } from "../src/next-assets.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MAIN = id(51), CUTAWAY = id(52), FOLLOWING = id(53), STANDALONE = id(4);
const TEXT = "Down at the piling, the sensor housing sits directly on the waterline. Salt and algae build up " +
  "around the opening, which changes how quickly the probe responds. A ferry wake can push water past the housing " +
  "for only a few seconds. Once the wake passes, the reading settles back into the pattern we expect.";

// #1927: one main-level card and one cutaway from it, per type, each in its own row.
const TYPES = ["still", "capture", "graphic", "placeholder", "need", "undefined"] as const;
const typeId = (index: number, part: number) => id(1000 + index * 10 + part);
function typePayload(type: typeof TYPES[number], payloadId: string) {
  if (type === "undefined") return { kind: "undefined", payloadId, description: "Not chosen" };
  const picture = {
    still: ["image", { kind: "media_reference", mediaReferenceId: id(900) }],
    capture: ["capture", { kind: "capture_revision", captureId: id(901), revisionId: id(902) }],
    graphic: ["graphic", { kind: "graphic_revision", graphicId: id(903), revisionId: id(904) }],
    placeholder: ["intentional_placeholder", { kind: "intentional_placeholder", text: "Map to come" }],
    need: ["unresolved_visual", { kind: "unresolved_visual", description: "Harbor at dusk" }],
  }[type];
  return { kind: "visual", payloadId, ...(type === "still" ? { displayName: "Salt crystals" } : {}), pictureKind: picture[0], source: picture[1],
    sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" };
}

function script(types = false) {
  const clip = (n: number, displayName: string) => ({ kind: "visual", payloadId: id(n * 10), displayName, pictureKind: "clip",
    source: { kind: "media_reference", mediaReferenceId: id(n * 10 + 1) }, audioPolicy: "mute", framingPolicy: "contain" });
  const used = (n: number, name: string) => ({ ...clip(n, name), sourceUsage: { sourceInFrame: 0 } });
  const narration = (rowId: string, orderKey: string) => {
    const empty = { type: "narration", id: rowId, orderKey, text: "", tokens: [], overlayEvents: [],
      timingPolicy: "narration_spine", state: "active", notes: [], version: 1 } as unknown as NarrationBlockV2;
    const typed = spliceNarrationTextV2(empty, { editId: id(500), startOffset: 0, endOffset: 0, insertedText: TEXT },
      { documentId: id(1), revision: 0, reservedIds: new Set() });
    if (!typed.ok) throw new Error(typed.message);
    return typed.row;
  };
  const row = narration(id(5), "a5");
  const at = (words: string, row: NarrationBlockV2) => {
    const token = row.tokens.find((item) => item.startOffset === TEXT.indexOf(words))!;
    return { blockId: row.id, tokenId: token.id, affinity: "before", quotedWord: token.value, anchorVersion: 1 };
  };
  const slot = (slotId: string, relation: object, boundaryBefore: object, payload: object) =>
    ({ id: slotId, kind: "content", relation, boundaryBefore, payload, playoutPolicy: "match_structural_interval", version: 1 });
  Object.assign(row, { primaryVisualSequence: { id: id(50), version: 1, slots: [
    slot(MAIN, { kind: "base" }, { kind: "row_start" }, used(51, "Sensor housing at the waterline")),
    slot(CUTAWAY, { kind: "cutaway", parentSlotId: MAIN }, { kind: "spoken_word", anchor: at("Salt and", row) }, used(52, "Salt crystals close up")),
    { id: id(54), kind: "return", parentSlotId: MAIN, inpoint: at("which changes", row), version: 1 },
    slot(FOLLOWING, { kind: "sequential" }, { kind: "spoken_word", anchor: at("A ferry", row) }, used(53, "Ferry wake crossing the piling")),
  ] } });
  const standalone = { type: "visual_only", id: STANDALONE, orderKey: "a4", version: 1, payload: clip(41, "Marker buoy, settled afternoon"),
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 12, durationFrames: 276 } } };
  const typeRows = TYPES.map((type, index) => {
    const typeRow = narration(typeId(index, 0), "b" + index), main = typeId(index, 2);
    return Object.assign(typeRow, { primaryVisualSequence: { id: typeId(index, 1), version: 1, slots: [
      slot(main, { kind: "base" }, { kind: "row_start" }, typePayload(type, typeId(index, 5))),
      slot(typeId(index, 3), { kind: "cutaway", parentSlotId: main }, { kind: "spoken_word", anchor: at("Salt and", typeRow) },
        typePayload(type, typeId(index, 6))),
      { id: typeId(index, 4), kind: "return", parentSlotId: main, inpoint: at("which changes", typeRow), version: 1 },
    ] } });
  });
  const document = { schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Footage indent",
    activeDraft: { supportingItems: [], blocks: types ? typeRows : [standalone, row] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "a".repeat(64) };
  const checked = validateScriptDocumentV2(document);
  if (!checked.valid) throw new Error("Invalid test script: " + JSON.stringify(checked.diagnostics));
  return document;
}

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/next/foundation-frame.generated.css">
<link rel="stylesheet" href="/next/font.css"><style>body{margin:0}</style><script type="module" src="/test.js"></script></head>
<body><div id="next-frame"></div></body></html>`;
// The script page's own row regions and shells, with no header, side panel or saved-project service.
// This fixture has no edits capability for any role, so it does not mount authoring gap panels.
const mount = `import { regions } from "/next/regions-index.js";
import { createRegionRuntime, loadStyles } from "/next/region-runtime.js";
import { readOnlyReviewRegion } from "/next/review-rows.js";
import { instantiate as sheet } from "/next/dfz-page-shell.generated.js";
import { instantiate as body } from "/next/dfz-doc-body-shell.generated.js";
const frame = document.getElementById("next-frame");
const shell = { id: "test-shell", styleOrder: 1, styles: ["dfz-page-shell.generated.css", "dfz-doc-body-shell.generated.css"],
  mount(ctx) {
    const nodes = [sheet(document, ctx.viewport(), {}), body(document, ctx.viewport(), {})];
    nodes[0].append(nodes[1]); frame.append(nodes[0]);
    ctx.slots.set("rowMount", nodes[1]);
    ctx.onResize(() => { for (const node of nodes) node.setAttribute("data-df-variant", ctx.viewport()); });
  } };
const rows = ["z20-rows", "z21-narration", "z22-annotations", "z30-on-camera", "z32-cards", "z31-footage", "z33-graphics",
  "z35-visual-chrome", "z34-connectors"].map(name => readOnlyReviewRegion(regions.find(region => region.id === name)));
const runtime = createRegionRuntime({ document, frame, status: null, compact: matchMedia("(max-width: 1024px)"),
  params: new URLSearchParams(), edits: undefined }, [shell, ...rows]);
const saved = await (await fetch(new URLSearchParams(location.search).get("script") ?? "/script.json")).json();
const receipt = { project: { projectId: saved.projectId }, head: { projectId: saved.projectId, revision: 1, digest: "", document: saved },
  headerContext: { mode: "local", role: new URLSearchParams(location.search).get("role"), memberCount: null } };
await loadStyles(document, runtime.prepare());
await runtime.loadStateStyles(receipt);
await runtime.mount(receipt);
await document.fonts.ready;
requestAnimationFrame(() => requestAnimationFrame(() => { frame.dataset.state = "ready"; }));`;

let browser: Browser, server: Server, origin: string;
beforeAll(async () => {
  const files = new Map([["/next/test", ["text/html", page]], ["/test.js", ["text/javascript", mount]],
    ["/script.json", ["application/json", JSON.stringify(script())]],
    ["/types.json", ["application/json", JSON.stringify(script(true))]],
    // Imported by the lower-third region, which this page never mounts.
    ["/ev24-lower-third-schema.js", ["text/javascript", "export default {};"]]]);
  server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      // Regions also import a few files from the folder above, as the app serves them.
      const shared = /^\/((?:contracts\/browser\/)?[a-z][a-z0-9-]*\.js)$/u.exec(url.pathname)?.[1];
      const file = files.get(url.pathname) ?? (shared ? ["text/javascript",
        readFileSync(new URL(shared.replace(/^contracts/u, "../../contracts"), new URL("../browser/", import.meta.url)), "utf8")] : null);
      if (file) { response.writeHead(200, { "content-type": file[0] + "; charset=utf-8" }).end(file[1]); return; }
      const asset = await serveNextAsset(new Request(url));
      response.writeHead(asset?.status ?? 404, Object.fromEntries(asset?.headers ?? [])).end(asset ? Buffer.from(await asset.arrayBuffer()) : "");
    })().catch(() => response.writeHead(404).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test page did not start");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch(process.platform === "darwin" ? { channel: "chrome" } : {});
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

describe("#1926 Footage card indent", () => {
  it.concurrent.each([["producer", 1280, 800, 30], ["researcher", 1280, 800, 30], ["viewer", 1280, 800, 30],
    ["producer", 1024, 768, 22], ["researcher", 1024, 768, 22], ["viewer", 1024, 768, 22]] as const)(
    "indents only the cutaway for a %s at %i x %i", async (role, width, height, indent) => {
      const shots = process.env.VERA_FOOTAGE_INDENT_SHOTS;
      const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: shots ? 2 : 1 });
      const errors: string[] = [];
      tab.on("pageerror", (error) => errors.push(error.message));
      await tab.goto(`${origin}/next/test?role=${role}`);
      await tab.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 15_000 }).catch((error: unknown) => {
        throw new Error(errors.join("\n") || String(error));
      });
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await tab.screenshot({ path: join(shots, `${role}-${width}.png`), fullPage: true });
      }
      const seen = await tab.evaluate(() => {
        const box = (node: Element) => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom }; };
        const cards = Object.fromEntries([...document.querySelectorAll("[data-z31-footage]")].map((card) => {
          const cell = card.parentElement!, style = getComputedStyle(cell);
          return [card.getAttribute("data-z31-placement")!, { ...box(card),
            start: cell.getBoundingClientRect().left + parseFloat(style.paddingLeft),
            end: cell.getBoundingClientRect().right - parseFloat(style.paddingRight) }];
        }));
        const lanes = Object.fromEntries([...document.querySelectorAll("[data-z34-lane]")].map((lane) =>
          [lane.getAttribute("data-z34-lane")!, { drop: box(lane.children[3]!), port: box(lane.children[4]!), dot: box(lane.children[5]!) }]));
        return { cards, lanes, strip: box(document.querySelector("[data-z35-return]")!.children[1]!) };
      });
      await tab.close();
      expect(errors).toEqual([]);

      expect(Object.keys(seen.cards).sort()).toEqual([STANDALONE, MAIN, CUTAWAY, FOLLOWING].sort());
      for (const [placement, card] of Object.entries(seen.cards)) {
        expect(card.left - card.start, placement).toBeCloseTo(placement === CUTAWAY ? indent : 0, 1);
        // The indent narrows a cutaway; every card still ends at the column's right edge.
        expect(card.right, placement).toBeCloseTo(card.end, 1);
      }
      expect(Object.keys(seen.lanes).sort()).toEqual([MAIN, CUTAWAY, FOLLOWING].sort());
      for (const [placement, lane] of Object.entries(seen.lanes)) {
        const card = seen.cards[placement]!;
        // r36 starts each connector's 7 px end dot 5 px left of its own card, near its top.
        expect(lane.dot.left, placement).toBeCloseTo(card.left - 5, 0);
        expect(lane.dot.right, placement).toBeGreaterThanOrEqual(card.left);
        expect(lane.dot.top, placement).toBeGreaterThan(card.top - 10);
        expect(lane.dot.bottom, placement).toBeLessThan(card.bottom);
        expect(lane.port.right, placement).toBeGreaterThan(lane.port.left);
        // Lanes run in the gutter, left of the cards and of the "resumes" strip.
        expect(lane.drop.right, placement).toBeLessThan(seen.cards[MAIN]!.left);
        expect(lane.drop.right, placement).toBeLessThan(seen.strip.left);
      }
    }, 60_000);

  it.concurrent.each([["producer", 1280, 800, 30], ["researcher", 1280, 800, 30], ["viewer", 1280, 800, 30],
    ["producer", 1024, 768, 22], ["researcher", 1024, 768, 22], ["viewer", 1024, 768, 22]] as const)(
    "#1927 indents a cutaway of every other type for a %s at %i x %i", async (role, width, height, indent) => {
      const shots = process.env.VERA_FOOTAGE_INDENT_SHOTS;
      const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: shots ? 2 : 1 });
      const errors: string[] = [];
      tab.on("pageerror", (error) => errors.push(error.message));
      await tab.goto(`${origin}/next/test?role=${role}&script=/types.json`);
      await tab.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 15_000 }).catch((error: unknown) => {
        throw new Error(errors.join("\n") || String(error));
      });
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await tab.locator("#z20-script").screenshot({ path: join(shots, `types-${role}-${width}.png`) });
      }
      const seen = await tab.evaluate(() => {
        const cards = Object.fromEntries([...document.querySelectorAll("[data-z32-occurrence], [data-z33-card]")].map((card) => {
          const cell = card.parentElement!.getBoundingClientRect(), style = getComputedStyle(card.parentElement!);
          const { left, right } = card.getBoundingClientRect();
          return [card.getAttribute("data-slot")!, { left, right,
            start: cell.left + parseFloat(style.paddingLeft), end: cell.right - parseFloat(style.paddingRight) }];
        }));
        const dots = Object.fromEntries([...document.querySelectorAll("[data-z34-lane]")].map((lane) =>
          [lane.getAttribute("data-z34-lane")!, lane.children[5]!.getBoundingClientRect().left]));
        return { cards, dots };
      });
      await tab.close();
      expect(errors).toEqual([]);
      expect(Object.keys(seen.cards)).toHaveLength(TYPES.length * 2);
      TYPES.forEach((type, index) => {
        for (const [slotId, inset] of [[typeId(index, 2), 0], [typeId(index, 3), indent]] as const) {
          const card = seen.cards[slotId]!, name = `${type} ${inset ? "cutaway" : "main"}`;
          expect(card.left - card.start, name).toBeCloseTo(inset, 1);
          expect(card.right, name).toBeCloseTo(card.end, 1);
          // Undefined visuals have no number, so r36 draws them no connector.
          if (type !== "undefined") expect(seen.dots[slotId], name).toBeCloseTo(card.left - 5, 0);
        }
      });
    }, 60_000);
});
