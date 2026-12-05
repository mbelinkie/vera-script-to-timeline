import { lstat, open, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const nextDirectory = new URL("../browser/next/", import.meta.url);
const inter = new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url);
const types = new Map([
  ["js", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
]);
const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

/** Only public next assets. A single literal basename permits future drafts without host changes. */
export async function serveNextAsset(request: Request, directory = nextDirectory): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if (pathname !== "/next" && !pathname.startsWith("/next/")) return undefined;
  const notFound = () => new Response(null, { status: 404, headers });
  if (request.method !== "GET") return notFound();
  if (pathname === "/next") {
    return new Response(null, { status: 308, headers: { ...headers, Location: "/next/" + new URL(request.url).search } });
  }
  try {
    if (pathname === "/next/Inter.ttc") {
      return new Response(new Uint8Array(await readFile(inter)), { headers: { ...headers, "Content-Type": "font/collection" } });
    }
    const match = /^\/next\/([a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.(js|css))$/u.exec(pathname);
    if (pathname !== "/next/" && !match) return notFound();
    const name = match?.[1] ?? "index.html";
    const mime = match ? types.get(match[2]!)! : "text/html; charset=utf-8";
    // A symlink is not a draft asset, even when it targets another public file.
    // O_NOFOLLOW also closes the final-component race between lstat and open.
    if (!(await lstat(resolve(fileURLToPath(directory)))).isDirectory()) return notFound();
    const file = new URL(name, directory);
    if (!(await lstat(file)).isFile()) return notFound();
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) return notFound();
      return new Response(new Uint8Array(await handle.readFile()), { headers: { ...headers, "Content-Type": mime } });
    } finally { await handle.close(); }
  } catch {
    return notFound();
  }
}
