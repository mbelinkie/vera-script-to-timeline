// The host joins the page's files once, in memory, and names each result by its content, so a
// browser can keep it for a year. The separate files are still served as before.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { build, type Plugin } from "esbuild";
import { INTER_FACES, createInterFaceCache } from "./next-font.js";
import { readPublicFile, regionIndex } from "./next-assets.js";

export interface NextBundle {
  /** index.html rewritten to load the named files. */
  readonly html: string;
  /** Content-named files, by path. */
  readonly named: ReadonlyMap<string, { readonly body: string; readonly type: string }>;
  /** What `?v=` must say for a separate stylesheet or font to be kept. */
  readonly stamp: string;
  /** The stylesheets as they were when `stamp` was taken. */
  readonly styles: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
  /** What another page may fetch in advance. */
  readonly files: readonly string[];
}

/** The public file behind a root address such as `/view.js`, or undefined. */
export type RootAsset = (path: string) => URL | undefined;

const ORIGIN = "http://next.invalid";
const JS = "text/javascript; charset=utf-8";
const CSS = "text/css; charset=utf-8";
const NEXT_FILE = /^\/next\/([a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.(?:js|css))$/u;
// The weights the header and script draw first; without them their words are invisible.
const FIRST_PAINT = ["Inter-Regular", "Inter-Medium", "Inter-SemiBold", "Inter-Bold"];
// The spelling checker's own script: a worker, so the browser asks for it apart from the page's.
const WORKER = "/spellcheck-worker.js", WORKER_OWNER = "/spellcheck-controller.js", WORKER_LINK = '"./spellcheck-worker.js"';
const SCRIPT = '<script type="module" src="/next/app.js"></script>';
const STYLESHEET = /[ \t]*<link rel="stylesheet" href="([^"]+)">\n/gu;
const digest = (...parts: (string | Uint8Array)[]): string => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(String(part.length) + ":").update(part);
  return hash.digest("hex").slice(0, 16);
};

/** `written` holds the modules the host writes rather than reads from a file, by address. */
export async function buildNextBundle(rootAsset: RootAsset, written: Readonly<Record<string, string>>,
  directory = new URL("../browser/next/", import.meta.url)): Promise<NextBundle> {
  if (!(await lstat(fileURLToPath(directory))).isDirectory()) throw new Error("Not a page directory");
  const named = new Map<string, { body: string; type: string }>();
  const writtenPaths = new Map(Object.entries(written).map(([path, body]) => {
    const name = `/next/${basename(path, ".js")}.${digest(body)}.js`;
    named.set(name, { body, type: JS });
    return [path, name];
  }));
  let workerPath = "";
  const text = async (path: string): Promise<string> => {
    if (path === "/next/regions-index.js") return regionIndex(directory);
    const next = NEXT_FILE.exec(path)?.[1];
    const file = next ? new URL(next, directory) : rootAsset(path);
    const body = file && await readPublicFile(file);
    if (!body) throw new Error("Not a public page file: " + path);
    const source = new TextDecoder().decode(body);
    if (path !== WORKER_OWNER || !workerPath) return source;
    if (!source.includes(WORKER_LINK)) throw new Error("The spelling checker's script is not where it was");
    return source.replace(WORKER_LINK, JSON.stringify(workerPath));
  };
  // Addresses resolve as the browser resolves them, and only through the public routes.
  const publicFiles = (moduleUrl: (path: string) => string): Plugin => ({
    name: "vera-page-files",
    setup(builder) {
      // esbuild reads these filters as Go patterns, which have no "u" flag.
      builder.onResolve({ filter: /./ }, ({ path, importer }) => {
        if (!/^(?:\/|\.\.?\/)/u.test(path)) throw new Error("Not a page address: " + path);
        const url = new URL(path, ORIGIN + (importer.startsWith("/") ? importer : "/"));
        if (url.origin !== ORIGIN || url.search || url.hash) throw new Error("Not a page address: " + path);
        const own = writtenPaths.get(url.pathname);
        return own ? { path: own, external: true } :
          { path: url.pathname, namespace: "vera-page" };
      });
      builder.onLoad({ filter: /./, namespace: "vera-page" }, async ({ path }) => ({
        // A module keeps resolving beside its own address, not beside the joined file's.
        contents: (await text(path)).replaceAll("import.meta.url", moduleUrl(path)), loader: "js",
      }));
    },
  });

  const join = async (file: string, name: string) => (await build({
    entryPoints: [{ in: file, out: name }], bundle: true, splitting: true, format: "esm",
    platform: "browser", outdir: "/vera-next", entryNames: "[name].[hash]", chunkNames: "chunk.[hash]",
    minifyWhitespace: true, legalComments: "none", charset: "utf8", write: false, logLevel: "silent",
    plugins: [publicFiles(path => `new URL(${JSON.stringify(path)}, import.meta.url).href`)],
  })).outputFiles;
  const worker = await join(WORKER, "worker");
  if (worker.length !== 1) throw new Error("The spelling checker's script was not built");
  workerPath = "/next/" + basename(worker[0]!.path);
  const scripts: string[] = [];
  for (const output of await join("/next/app.js", "bundle")) {
    const path = "/next/" + basename(output.path);
    named.set(path, { body: output.text, type: JS });
    scripts.push(path);
  }
  const entry = scripts.find(path => path.startsWith("/next/bundle."));
  if (!entry) throw new Error("The page script was not built");
  named.set(workerPath, { body: worker[0]!.text, type: JS });

  const styles = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const name of (await readdir(directory)).sort()) {
    const body = name.endsWith(".css") && NEXT_FILE.test("/next/" + name) ? await readPublicFile(new URL(name, directory)) : undefined;
    if (body) styles.set(name, body);
  }
  const ttc = await readFile(new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url));
  const face = createInterFaceCache(() => Promise.resolve(ttc));
  const fonts = await Promise.all(INTER_FACES.map(({ index }) => face(index)));
  const saira = await readPublicFile(new URL("saira-extra-condensed-semibold.ttf", directory));
  const stamp = digest(...[...styles].flat(), ...fonts, saira ?? "");

  // The stylesheets the regions name for their first mount, read from the regions themselves.
  const listing = await build({
    stdin: { loader: "js", contents: 'import { regions } from "/next/regions-index.js";\n' +
      "globalThis.baseStyles = regions.flatMap(region => [...region.styles, ...(region.sharedStyles ?? [])]);\n" },
    bundle: true, format: "esm", platform: "browser", write: false, logLevel: "silent",
    plugins: [publicFiles(path => JSON.stringify(ORIGIN + path))],
  });
  const context: { baseStyles?: unknown } & Record<string, unknown> = { URL, URLSearchParams, TextEncoder, TextDecoder, AbortController };
  await runInNewContext(`(async () => {\n${listing.outputFiles[0]!.text}\n})()`, context, { timeout: 5_000 });
  if (!Array.isArray(context.baseStyles) || !context.baseStyles.length) throw new Error("No region stylesheets");
  const base: Record<string, string> = {};
  for (const name of new Set(context.baseStyles as string[])) {
    const body = styles.get(name);
    if (!body) throw new Error("Missing region stylesheet: " + name);
    // As the browser's response.text() reads it.
    base[name] = new TextDecoder().decode(body);
  }
  // These repeat themselves: about 15 MB as text, more than a browser may keep, and 0.5 MB packed.
  // Packed here, not by Content-Encoding, which Research's front door does not pass on.
  const packed = gzipSync(JSON.stringify(base), { level: 9 }).toString("base64");
  const payload = `const packed = Uint8Array.from(atob("${packed}"), part => part.charCodeAt(0));\n` +
    'export default await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).json();\n';
  const payloadPath = `/next/styles.${digest(payload)}.js`;
  named.set(payloadPath, { body: payload, type: JS });

  // The page's own stylesheet links, in their order, as one file.
  const index = await publicText(new URL("index.html", directory));
  const links = [...index.matchAll(STYLESHEET)].map(match => match[1]!);
  if (!links.length || !index.includes(SCRIPT)) throw new Error("Unexpected index.html");
  const sheets = await Promise.all(links.map(async href => {
    const css = await text(href);
    const urls = css.match(/url\(/gu)?.length ?? 0;
    const fontUrls = css.match(/url\("\.\/[^"?]+\.ttf"\)/gu)?.length ?? 0;
    // A link elsewhere than /next/ may not carry an address relative to itself.
    if (/@(?:import|namespace|charset)\b/iu.test(css) || urls !== fontUrls || (fontUrls && !href.startsWith("/next/"))) {
      throw new Error("This stylesheet cannot be joined: " + href);
    }
    return css.replace(/url\("(\.\/[^"?]+\.ttf)"\)/gu, `url("$1?v=${stamp}")`);
  }));
  const page = sheets.join("\n");
  const pagePath = `/next/page.${digest(page)}.css`;
  named.set(pagePath, { body: page, type: CSS });

  const preloads = FIRST_PAINT.map(name => `/next/fonts/${name}.ttf?v=${stamp}`);
  const head = [
    `<link rel="stylesheet" href="${pagePath}">`,
    ...[...scripts.filter(path => path !== entry), payloadPath].map(path => `<link rel="modulepreload" href="${path}">`),
    ...preloads.map(path => `<link rel="preload" href="${path}" as="font" type="font/ttf" crossorigin>`),
    `<script type="module" src="${entry}"></script>`,
  ];
  const html = index.replace(STYLESHEET, "").replace(SCRIPT, head.join("\n  "))
    .replace('data-next-files="/next/"',
      `data-next-files="/next/" data-next-styles="${payloadPath}" data-next-style-version="${stamp}"`);
  return { html, named, stamp, styles, files: [entry, ...scripts.filter(path => path !== entry), payloadPath, pagePath, ...preloads, workerPath,
    ...writtenPaths.values()] };
}

async function publicText(file: URL): Promise<string> {
  const body = await readPublicFile(file);
  if (!body) throw new Error("Not a public page file");
  return new TextDecoder().decode(body);
}
