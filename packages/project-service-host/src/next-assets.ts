import { lstat, open, readdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { INTER_FACES, createInterFaceCache } from "./next-font.js";

const nextDirectory = new URL("../browser/next/", import.meta.url);
const inter = new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url);
const loadInterFace = createInterFaceCache(() => readFile(inter));
const require = createRequire(import.meta.url);
const pdfModules = new Set(["pdf.mjs", "pdf.worker.mjs", "pdf.renderer.mjs"]);
const types = new Map([
  ["js", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
]);
const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "media-src blob:; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const regionEntry = /^\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.region\.js$/u;

/** The browser's region list, built from the entries present so parallel tickets never edit a shared index. */
async function regionIndex(directory: URL): Promise<string> {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && regionEntry.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  return [
    ...names.map((name, i) => `import r${i} from "./${name}";`),
    `export const regions = Object.freeze([${names.map((_, i) => `r${i}`).join(", ")}]);`,
    "",
  ].join("\n");
}

/** Only public next assets. A single literal basename permits future drafts without host changes. */
export async function serveNextAsset(request: Request, directory = nextDirectory,
  getInterFace = loadInterFace): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if (pathname !== "/next" && !pathname.startsWith("/next/")) return undefined;
  const notFound = () => new Response(null, { status: 404, headers });
  if (request.method !== "GET") return notFound();
  if (pathname === "/next") {
    return new Response(null, { status: 308, headers: { ...headers, Location: "/next/" + new URL(request.url).search } });
  }
  try {
    const font = /^\/next\/fonts\/([A-Za-z-]+)\.ttf$/u.exec(pathname);
    if (font) {
      const face = INTER_FACES.find((candidate) => candidate.name === font[1]);
      if (!face) return notFound();
      return new Response(await getInterFace(face.index), { headers: { ...headers, "Content-Type": "font/ttf" } });
    }
    // The PDF runtime is a finite local bundle, not a node_modules route.
    const pdfName = pathname.slice("/next/".length);
    if (pdfModules.has(pdfName)) {
      const file = resolve(dirname(require.resolve("pdfjs-dist")), pdfName);
      return await regularAsset(file, "text/javascript; charset=utf-8") ?? notFound();
    }
    const match = /^\/next\/([a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.(js|css))$/u.exec(pathname);
    if (pathname !== "/next/" && !match) return notFound();
    const name = match?.[1] ?? "index.html";
    const mime = match ? types.get(match[2]!)! : "text/html; charset=utf-8";
    // A symlink is not a draft asset, even when it targets another public file.
    // O_NOFOLLOW also closes the final-component race between lstat and open.
    if (!(await lstat(resolve(fileURLToPath(directory)))).isDirectory()) return notFound();
    if (name === "regions-index.js") {
      return new Response(await regionIndex(directory), { headers: { ...headers, "Content-Type": mime } });
    }
    const file = new URL(name, directory);
    return await regularAsset(file, mime) ?? notFound();
  } catch {
    return notFound();
  }
}

async function regularAsset(file: URL | string, mime: string): Promise<Response | undefined> {
  if (!(await lstat(file)).isFile()) return undefined;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) return undefined;
    return new Response(new Uint8Array(await handle.readFile()), { headers: { ...headers, "Content-Type": mime } });
  } finally { await handle.close(); }
}
