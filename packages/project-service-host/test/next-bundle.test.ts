import { appendFile, cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { createAuthoringHandler, nextRootAsset, startNextBundle } from "../src/authoring.js";
import { buildNextBundle, type NextBundle } from "../src/next-bundle.js";
import { hostNextBundle, serveNextAsset } from "../src/next-assets.js";

// #2605: the files the host joins and names by content.
const origin = "http://127.0.0.1:38429";
const source = new URL("../browser/next/", import.meta.url);
const host = createAuthoringHandler(origin, "synthetic", () => Promise.resolve(new Response(null, { status: 500 })));
const get = async (path: string) => (await host.handle(new Request(origin + path)))!;
// The addresses Research's front door passes on as page files.
const pageFile = /^\/next\/(?:[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.(?:js|css)|fonts\/[A-Za-z-]+\.ttf|saira-extra-condensed-semibold\.ttf|youtube-logo\.svg)$/u;
const forever = "private, max-age=31536000, immutable";
const entry = "f0703a65-5e23-578d-b195-7ba6d5643394";
const written = Object.fromEntries(["collaboration-client", "ev24-lower-third-schema", "ev24-table-schema"]
  .map(name => [`/${name}.js`, "export default 1;\n"]));
let built: NextBundle;

beforeAll(async () => {
  startNextBundle();
  built = (await hostNextBundle(() => Promise.reject(new Error("already started"))))!;
}, 60_000);

it("lists content-named files the front door passes on, each served to be kept", async () => {
  const listed = await get("/next/bundle-files.js");
  expect(listed.headers.get("cache-control")).toBe("no-store");
  expect(listed.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  const files = JSON.parse(await listed.text()) as string[];
  expect(files).toEqual(built.files);
  expect(files.some(path => /^\/next\/bundle\.[A-Z0-9]+\.js$/u.test(path))).toBe(true);
  expect(files.some(path => /^\/next\/styles\.[0-9a-f]{16}\.js$/u.test(path))).toBe(true);
  expect(files.some(path => /^\/next\/page\.[0-9a-f]{16}\.css$/u.test(path))).toBe(true);
  expect(files.filter(path => path.startsWith("/next/fonts/"))).toHaveLength(4);
  expect(files.filter(path => /^\/next\/worker\.[A-Z0-9]+\.js$/u.test(path))).toHaveLength(1);
  // Research fetches these ahead, and ignores a list longer than this.
  expect(files.length).toBeLessThanOrEqual(40);
  for (const path of files) {
    expect(path.split("?")[0], path).toMatch(pageFile);
    const response = await get(path);
    expect(response.status, path).toBe(200);
    expect(response.headers.get("cache-control"), path).toBe(forever);
    // A browser may decline to keep a very large file, and would then fetch it at every start.
    expect((await response.clone().arrayBuffer()).byteLength, path).toBeLessThan(5_000_000);
    expect(response.headers.get("content-security-policy"), path).toContain("script-src 'self'");
    expect(response.headers.get("x-content-type-options"), path).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy"), path).toBe("same-origin");
  }
});

it("refuses stale names, and keeps separate files only under the present version", async () => {
  for (const path of ["/next/bundle.AAAAAAAA.js", "/next/chunk.AAAAAAAA.js", "/next/styles.0000000000000000.js",
    "/next/page.0000000000000000.css"]) {
    expect((await get(path)).status, path).toBe(404);
  }
  const text = await readFile(new URL("frame.css", source), "utf8");
  const kept = await get("/next/frame.css?v=" + built.stamp);
  expect(kept.headers.get("cache-control")).toBe(forever);
  expect(await kept.text()).toBe(text);
  for (const path of ["/next/frame.css", "/next/frame.css?v=0000000000000000", "/next/app.js",
    "/next/app.js?v=" + built.stamp, "/next/fonts/Inter-Regular.ttf"]) {
    const response = await get(path);
    expect(response.status, path).toBe(200);
    // The listener's default, no-store, then applies.
    expect(response.headers.get("cache-control"), path).toBeNull();
  }
});

it("rewrites the project page to load the named files, with its loading message", async () => {
  for (const path of ["/?project=" + entry, "/next/?project=" + entry]) {
    const response = await get(path);
    expect(response.headers.get("cache-control"), path).toBe("no-store");
    const html = await response.text();
    expect(html).not.toContain("/next/app.js");
    expect(html).not.toContain('href="/next/frame.css"');
    expect(html).toMatch(/<script type="module" src="\/next\/bundle\.[A-Z0-9]+\.js"><\/script>/u);
    expect(html).toMatch(/data-next-styles="\/next\/styles\.[0-9a-f]{16}\.js"/u);
    expect(html).toContain('data-state="loading" data-opening');
    expect(html.split("Loading project…")).toHaveLength(2);
  }
  const bare = await (await get("/next/")).text();
  expect(bare).not.toContain("Loading project…");
  expect(bare).toContain('data-state="idle"');
});

it("joins the exact stylesheet texts, and names the worker and the modules the host writes", async () => {
  const path = built.files.find(file => file.startsWith("/next/styles."))!;
  const payload = built.named.get(path)!.body;
  const module = await import("data:text/javascript;base64," + Buffer.from(payload).toString("base64")) as { default: Record<string, string> };
  const sheets = module.default;
  expect(Object.keys(sheets)).toEqual(expect.arrayContaining(["dfz-body-row.generated.css", "z20-row.generated.css"]));
  for (const [name, css] of Object.entries(sheets)) expect(css, name).toBe(await readFile(new URL(name, source), "utf8"));
  const scripts = [...built.named].filter(([name]) => name.endsWith(".js") && name !== path).map(([, file]) => file.body).join("\n");
  expect(scripts).toContain(JSON.stringify(built.files.find(file => file.startsWith("/next/worker."))));
  expect(scripts).not.toContain("./spellcheck-worker.js");
  for (const name of ["collaboration-client", "ev24-lower-third-schema", "ev24-table-schema"]) {
    const own = built.files.find(file => file.startsWith(`/next/${name}.`))!;
    expect(scripts).toContain(`import("${own}")`);
    expect(scripts).not.toContain(`"/${name}.js"`);
  }
  // The same modules, still at their plain addresses for a page that loads separate files.
  const table = built.files.find(file => file.startsWith("/next/ev24-table-schema."))!;
  expect(await (await get(table)).text()).toBe(await (await get("/ev24-table-schema.js")).text());
});

it("gives changed page files new names", async () => {
  const temp = await mkdtemp(join(tmpdir(), "vera-next-bundle-"));
  try {
    await cp(fileURLToPath(source), temp, { recursive: true });
    await appendFile(join(temp, "app.js"), "\nglobalThis.veraSynthetic = 1;\n");
    await appendFile(join(temp, "z20-row.generated.css"), "\n.vera-synthetic { color: red; }\n");
    const changed = await buildNextBundle(nextRootAsset, { ...written, "/ev24-table-schema.js": "export default 2;\n" }, pathToFileURL(temp + "/"));
    for (const stem of ["/next/bundle.", "/next/styles.", "/next/ev24-table-schema."]) {
      expect(changed.files.find(path => path.startsWith(stem))).not.toBe(built.files.find(path => path.startsWith(stem)));
    }
    expect(changed.stamp).not.toBe(built.stamp);
  } finally { await rm(temp, { recursive: true, force: true }); }
}, 60_000);

it("serves the separate files when they cannot be joined", async () => {
  await expect(buildNextBundle(() => undefined, written)).rejects.toThrow();
  const none = Promise.resolve(undefined);
  const serve = async (path: string) => (await serveNextAsset(new Request(origin + path), source, undefined, none))!;
  expect(await (await serve("/next/bundle-files.js")).text()).toBe("[]");
  const html = await (await serve("/next/?project=" + entry)).text();
  expect(html).toContain('src="/next/app.js"');
  expect(html).toContain('href="/next/frame.css"');
  expect(html).not.toContain("data-next-styles");
  expect((await serve("/next/app.js")).status).toBe(200);
});
