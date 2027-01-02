import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createAuthoringHandler } from "../src/authoring.js";
import { serveNextAsset } from "../src/next-assets.js";
import { INTER_FACES, createInterFaceCache, ttcFace } from "../src/next-font.js";

// DF-13 (#1137): /next/ uses the bundled Inter, one served face per weight and style,
// cut from the locked collection design/fidelity/fonts/Inter.ttc without changing a byte of any table.
const collection = new Uint8Array(await readFile(new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url)));
const origin = "http://127.0.0.1:38431";
const host = createAuthoringHandler(origin, "synthetic", () => Promise.resolve(new Response(null, { status: 500 })));
const get = (path: string) => host.handle(new Request(origin + path));

type Table = { tag: string; checksum: number; offset: number; length: number };
function tables(font: Uint8Array, start = 0): Table[] {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  return Array.from({ length: view.getUint16(start + 4) }, (_, index) => {
    const at = start + 12 + 16 * index;
    return { tag: String.fromCharCode(...font.subarray(at, at + 4)), checksum: view.getUint32(at + 4),
      offset: view.getUint32(at + 8), length: view.getUint32(at + 12) };
  });
}
function checksum(font: Uint8Array, offset: number, length: number): number {
  const padded = new Uint8Array((length + 3) & ~3);
  padded.set(font.subarray(offset, offset + length));
  const view = new DataView(padded.buffer);
  let sum = 0;
  for (let at = 0; at < padded.length; at += 4) sum = (sum + view.getUint32(at)) >>> 0;
  return sum;
}
function postscriptName(font: Uint8Array): string {
  const name = tables(font).find((table) => table.tag === "name")!;
  const view = new DataView(font.buffer, font.byteOffset + name.offset, name.length);
  const strings = view.getUint16(4);
  for (let index = 0; index < view.getUint16(2); index += 1) {
    const at = 6 + 12 * index;
    if (view.getUint16(at + 6) !== 6 || view.getUint16(at) !== 3) continue;
    const bytes = font.subarray(name.offset + strings + view.getUint16(at + 10),
      name.offset + strings + view.getUint16(at + 10) + view.getUint16(at + 8));
    return String.fromCharCode(...Array.from({ length: bytes.length / 2 }, (_, i) => (bytes[2 * i]! << 8) | bytes[2 * i + 1]!));
  }
  throw new Error("no PostScript name");
}

it("names the 18 Inter faces of the collection, every weight upright and italic, and no Inter Display face", () => {
  expect(INTER_FACES).toHaveLength(18);
  expect(new Set(INTER_FACES.map((face) => `${face.weight} ${face.style}`)).size).toBe(18);
  for (const weight of [100, 200, 300, 400, 500, 600, 700, 800, 900]) {
    for (const style of ["normal", "italic"]) expect(INTER_FACES.some((face) => face.weight === weight && face.style === style)).toBe(true);
  }
});

it("cuts each TrueType face out of the collection: same tables byte for byte, valid checksums, its own PostScript name", () => {
  const view = new DataView(collection.buffer, collection.byteOffset, collection.byteLength);
  for (const face of INTER_FACES) {
    const font = ttcFace(collection, face.index);
    expect(String.fromCharCode(...font.subarray(0, 4))).toBe("\0\x01\0\0");
    expect(postscriptName(font)).toBe(face.name);
    const source = tables(collection, view.getUint32(12 + 4 * face.index));
    const cut = tables(font);
    expect(cut.map((table) => table.tag)).toEqual(source.map((table) => table.tag));
    for (const [index, table] of cut.entries()) {
      const original = source[index]!;
      expect(table.checksum).toBe(original.checksum);
      expect(Buffer.from(font.subarray(table.offset, table.offset + table.length)).equals(
        Buffer.from(collection.subarray(original.offset, original.offset + original.length)))
        || table.tag === "head").toBe(true);
      if (table.tag !== "head") expect(checksum(font, table.offset, table.length)).toBe(table.checksum);
    }
    // The whole-font checksum the head table's checkSumAdjustment promises.
    expect(checksum(font, 0, font.length)).toBe(0xb1b0afba);
  }
});

it("refuses anything that is not a face of a font collection", () => {
  expect(() => ttcFace(collection, 36)).toThrow();
  expect(() => ttcFace(collection, -1)).toThrow();
  expect(() => ttcFace(collection, 1.5)).toThrow();
  expect(() => ttcFace(ttcFace(collection, 0), 0)).toThrow();
});

it("serves each face at /next/fonts/<PostScript name>.ttf and nothing else from the collection", async () => {
  for (const face of INTER_FACES) {
    const response = await get(`/next/fonts/${face.name}.ttf`);
    expect(response?.status, face.name).toBe(200);
    expect(response?.headers.get("content-type")).toBe("font/ttf");
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await response!.arrayBuffer()).equals(Buffer.from(ttcFace(collection, face.index)))).toBe(true);
  }
  for (const path of ["/next/Inter.ttc", "/next/fonts/InterDisplay-Regular.otf", "/next/fonts/inter-regular.otf",
    "/next/fonts/Inter-Regular.otf", "/next/fonts/Inter-Regular", "/next/fonts/", "/next/fonts/0.ttf", "/next/Inter-Regular.ttf"]) {
    expect((await get(path))?.status, path).toBe(404);
  }
});

it("declares exactly those faces as the Inter family in the /next/ font sheet", async () => {
  const sheet = await readFile(new URL("../browser/next/font.css", import.meta.url), "utf8");
  // Words are never invisible: a slow connection shows them in the system font first (#2605).
  expect(sheet.match(/font-display: swap;/gu)).toHaveLength(18);
  expect(sheet).not.toContain("font-display: block");
  const faces = [...sheet.matchAll(/@font-face\s*\{([^}]*)\}/gu)].map(([, body]) => body!);
  expect(faces).toHaveLength(INTER_FACES.length);
  for (const face of INTER_FACES) {
    const body = faces.find((candidate) => candidate.includes(`url("./fonts/${face.name}.ttf")`));
    expect(body, face.name).toBeDefined();
    expect(body).toMatch(/font-family:\s*Inter;/u);
    expect(body).toContain(`font-weight: ${face.weight};`);
    expect(body).toContain(`font-style: ${face.style};`);
    // Only the bundled file: an installed Inter of another version must not take over.
    expect(body).not.toContain("local(");
  }
  expect(sheet).not.toMatch(/https?:|Next bundled/u);
});

function fontRequest(getFace: ReturnType<typeof createInterFaceCache>, name: string, method = "GET") {
  return serveNextAsset(new Request(origin + "/next/fonts/" + name + ".ttf", { method }), undefined, getFace);
}

it("shares one lazy collection read and one cut per face across concurrent and repeated requests", async () => {
  let reads = 0;
  const cuts: number[] = [];
  let suspendRead = false;
  let finishRead!: (bytes: Uint8Array) => void;
  const getFace = createInterFaceCache(() => {
    reads += 1;
    // A broken refusal must fail its assertion, not hang on the deferred read.
    if (!suspendRead) return Promise.resolve(collection);
    return new Promise<Uint8Array>((resolve) => { finishRead = resolve; });
  }, (bytes, index) => {
    cuts.push(index);
    return ttcFace(bytes, index);
  });
  expect(reads).toBe(0);
  for (const name of ["InterDisplay-Regular", "inter-regular", "0", "Inter-Unknown"]) {
    expect((await fontRequest(getFace, name))?.status).toBe(404);
  }
  for (const method of ["POST", "PUT", "HEAD"]) {
    expect((await fontRequest(getFace, "Inter-Regular", method))?.status).toBe(404);
  }
  // The cache itself also refuses Display faces and arbitrary indices before doing I/O.
  for (const index of [18, -1, 1.5, 36]) await expect(getFace(index)).rejects.toThrow("unknown Inter face");
  expect(reads).toBe(0);
  expect(cuts).toEqual([]);

  suspendRead = true;
  const names = ["Inter-Regular", "Inter-Bold", "Inter-Regular", "Inter-Bold"];
  const requests = names.map((name) => fontRequest(getFace, name));
  await Promise.resolve();
  expect(reads).toBe(1);
  expect(cuts).toEqual([]);
  finishRead(collection);
  const responses = await Promise.all(requests);
  for (const [i, response] of responses.entries()) {
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("font/ttf");
    const face = INTER_FACES.find((candidate) => candidate.name === names[i])!;
    const body = new Uint8Array(await response!.arrayBuffer());
    expect(Buffer.from(body).equals(Buffer.from(ttcFace(collection, face.index)))).toBe(true);
    // Consuming or mutating a response body must not affect another request.
    body.fill(0);
  }
  const repeat = await fontRequest(getFace, "Inter-Regular");
  expect(repeat?.status).toBe(200);
  expect(Buffer.from(await repeat!.arrayBuffer()).equals(Buffer.from(ttcFace(collection, 0)))).toBe(true);
  expect(reads).toBe(1);
  expect(cuts.slice().sort((a, b) => a - b)).toEqual([0, 14]);
});

it("retries a failed shared read and a failed cut without caching either failure", async () => {
  let reads = 0;
  let cuts = 0;
  const getFace = createInterFaceCache(() => {
    if (++reads === 1) return Promise.reject(new Error("temporary read failure"));
    return Promise.resolve(collection);
  }, (bytes, index) => {
    if (++cuts === 1) throw new Error("temporary cut failure");
    return ttcFace(bytes, index);
  });
  const request = () => fontRequest(getFace, "Inter-Regular");
  const failedRead = await Promise.all([request(), request()]);
  expect(failedRead.map((response) => response?.status)).toEqual([404, 404]);
  expect(reads).toBe(1);
  expect(cuts).toBe(0);
  const failedCut = await request();
  expect(failedCut?.status).toBe(404);
  expect(failedCut?.headers.get("x-content-type-options")).toBe("nosniff");
  expect(reads).toBe(2);
  expect(cuts).toBe(1);
  for (const response of await Promise.all([request(), request()])) {
    expect(response?.status).toBe(200);
    expect(Buffer.from(await response!.arrayBuffer()).equals(Buffer.from(ttcFace(collection, 0)))).toBe(true);
  }
  expect(reads).toBe(2);
  expect(cuts).toBe(2);
});
