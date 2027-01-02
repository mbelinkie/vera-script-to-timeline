import { lstat, open, readdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { INTER_FACES, createInterFaceCache } from "./next-font.js";
import type { NextBundle } from "./next-bundle.js";

const nextDirectory = new URL("../browser/next/", import.meta.url);
const inter = new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url);
const loadInterFace = createInterFaceCache(() => readFile(inter));
const types = new Map([
  ["js", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["svg", "image/svg+xml"],
  ["ttf", "font/ttf"],
]);
const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self'; " +
    // Like classic, the Stash Clip player can embed only YouTube's privacy-enhanced player.
    "frame-src https://www.youtube-nocookie.com; " +
    // 'self': the script preview's clips play straight from this host, a range at a time (#1921).
    // Only the two provider avatar hosts and YouTube's thumbnail host (a clip with no
    // picture of its own), not arbitrary HTTPS URLs from comments.
    "media-src 'self' blob:; img-src 'self' data: blob: https://yt3.ggpht.com https://yt3.googleusercontent.com https://i.ytimg.com; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const regionEntry = /^\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.region\.js$/u;

/** The browser's region list, built from the entries present so parallel tickets never edit a shared index. */
export async function regionIndex(directory: URL): Promise<string> {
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

/** A regular file, never through a symlink. */
export async function readPublicFile(file: URL): Promise<Uint8Array<ArrayBuffer> | undefined> {
  // O_NOFOLLOW also closes the final-component race between lstat and open.
  if (!(await lstat(file)).isFile()) return undefined;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) return undefined;
    return new Uint8Array(await handle.readFile());
  } finally { await handle.close(); }
}

let hosted: Promise<NextBundle | undefined> | undefined;

/** Build the named files once for this host process. Without them the page loads its separate files. */
export function hostNextBundle(build: () => Promise<NextBundle>): Promise<NextBundle | undefined> {
  hosted ??= build().catch((error: unknown) => {
    const reason = error instanceof Error ? error.message.replace(/\s+/gu, " ") : "unknown error";
    process.stderr.write(`VERA Authoring is serving its page files separately: ${reason}\n`);
    return undefined;
  });
  return hosted;
}

// The loading state index.html's script would draw, so it paints before that script arrives.
const EMPTY_STATUS = /<div id="next-frame" data-state="idle">(\s*)<p id="next-status" role="status" tabindex="-1"><\/p>/u;
const LOADING_STATUS = '<p id="next-status" role="status" tabindex="-1">' +
  '<svg aria-hidden="true" class="vera-logo" width="36" height="36" viewBox="0 0 48 48">' +
  '<path fill="#c49b50" d="M4 8H15L27 40H16Z"></path><path fill="#76a5dc" d="M33 8H44L32 40H29.5L25.25 28.67Z"></path>' +
  "</svg>Loading project…</p>";
const loadingPage = (html: string): string => html.replace(EMPTY_STATUS,
  (_, space: string) => `<div id="next-frame" data-state="loading" data-opening>${space}${LOADING_STATUS}`);

/** `/?project=<id>`: the normal address of a script in the rebuilt editor. */
export function isProjectEntry({ pathname, searchParams }: URL): boolean {
  return pathname === "/" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(searchParams.get("project") ?? "");
}

/** Only public next assets. A single literal basename permits future drafts without host changes. */
export async function serveNextAsset(request: Request, directory = nextDirectory,
  getInterFace = loadInterFace, bundle = hosted): Promise<Response | undefined> {
  const url = new URL(request.url), { pathname } = url;
  const projectEntry = isProjectEntry(url);
  if (!projectEntry && pathname !== "/next" && !pathname.startsWith("/next/")) return undefined;
  const notFound = () => new Response(null, { status: 404, headers });
  if (request.method !== "GET") return notFound();
  if (pathname === "/next") {
    return new Response(null, { status: 308, headers: { ...headers, Location: "/next/" + new URL(request.url).search } });
  }
  try {
    const built = bundle && await bundle;
    const kept = { ...headers, "Cache-Control": "private, max-age=31536000, immutable" };
    // A stylesheet or font is kept only under the address that names its present contents.
    const versioned = built !== undefined && url.searchParams.get("v") === built.stamp;
    const named = built?.named.get(pathname);
    if (named) return new Response(named.body, { headers: { ...kept, "Content-Type": named.type } });
    if (pathname === "/next/bundle-files.js") {
      return new Response(JSON.stringify(built?.files ?? []),
        { headers: { ...headers, "Cache-Control": "no-store", "Content-Type": types.get("js")! } });
    }
    const snapshot = versioned ? built.styles.get(pathname.slice("/next/".length)) : undefined;
    if (snapshot) return new Response(snapshot, { headers: { ...kept, "Content-Type": types.get("css")! } });
    const font = /^\/next\/fonts\/([A-Za-z-]+)\.ttf$/u.exec(pathname);
    if (font) {
      const face = INTER_FACES.find((candidate) => candidate.name === font[1]);
      if (!face) return notFound();
      return new Response(await getInterFace(face.index),
        { headers: { ...(versioned ? kept : headers), "Content-Type": "font/ttf" } });
    }
    const match = pathname === "/next/saira-extra-condensed-semibold.ttf" ? [pathname, "saira-extra-condensed-semibold.ttf", "ttf"] :
      pathname === "/next/youtube-logo.svg" ? [pathname, "youtube-logo.svg", "svg"] : /^\/next\/([a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.(js|css))$/u.exec(pathname);
    if (!projectEntry && pathname !== "/next/" && !match) return notFound();
    const name = match?.[1] ?? "index.html";
    const mime = match ? types.get(match[2]!)! : "text/html; charset=utf-8";
    // A symlink is not a draft asset, even when it targets another public file.
    if (!(await lstat(resolve(fileURLToPath(directory)))).isDirectory()) return notFound();
    if (name === "regions-index.js") {
      return new Response(await regionIndex(directory), { headers: { ...headers, "Content-Type": mime } });
    }
    const html = !match;
    const body = html && built ? built.html : await readPublicFile(new URL(name, directory));
    if (body === undefined) return notFound();
    if (!html) {
      const keep = versioned && name === "saira-extra-condensed-semibold.ttf";
      return new Response(body, { headers: { ...(keep ? kept : headers), "Content-Type": mime } });
    }
    const source = typeof body === "string" ? body : new TextDecoder().decode(body);
    return new Response(url.searchParams.has("project") ? loadingPage(source) : source,
      { headers: { ...headers, "Cache-Control": "no-store", "Content-Type": mime } });
  } catch {
    return notFound();
  }
}
