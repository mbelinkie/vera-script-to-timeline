import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { createAuthoringHandler } from "../src/authoring.js";
import { serveNextAsset } from "../src/next-assets.js";

const origin = "http://127.0.0.1:38429";
const upstream = vi.fn(() => Promise.resolve(new Response(null, { status: 500 })));
const host = createAuthoringHandler(origin, "synthetic", upstream);
const get = (path: string, method = "GET") => host.handle(new Request(origin + path, { method }));

it("serves the independent shell, module, CSS and the bundled Inter faces without changing the old root", async () => {
  const root = await get("/");
  expect(await root?.text()).toBe(await readFile(new URL("../browser/index.html", import.meta.url), "utf8"));
  expect(root?.headers.get("x-content-type-options")).toBeNull();
  const shell = await get("/next/?project=synthetic");
  expect(shell?.status).toBe(200);
  expect(shell?.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(shell?.headers.get("content-security-policy")).toContain("default-src 'none'; script-src 'self'");
  expect(shell?.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(shell?.headers.get("content-security-policy")).toContain("media-src blob:;");
  expect(shell?.headers.get("x-content-type-options")).toBe("nosniff");
  expect(shell?.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(shell?.headers.get("referrer-policy")).toBe("no-referrer");
  const html = await shell?.text();
  expect(html).toContain('src="/next/app.js"');
  expect(html).toContain('id="next-frame"');
  expect(html).toContain('href="/next/foundation-frame.generated.css"');
  expect(html).toContain('href="/next/frame.css"');
  for (const [path, mime] of [["app.js", "text/javascript"], ["read-project.js", "text/javascript"], ["font.css", "text/css"],
    ["foundation-frame.generated.css", "text/css"], ["frame.css", "text/css"]]) {
    const response = await get("/next/" + path);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe(mime + "; charset=utf-8");
  }
  for (const [path, mime] of [["youtube-viewport.js", "text/javascript"],
    ["youtube-viewport-model.js", "text/javascript"], ["youtube-viewport.css", "text/css"]]) {
    const response = await get("/next/" + path);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe(mime + "; charset=utf-8");
  }
  expect((await get("/next/youtube-viewport.d.ts"))?.status).toBe(404);
  const redirect = await get("/next?project=synthetic");
  expect(redirect?.status).toBe(308);
  expect(redirect?.headers.get("location")).toBe("/next/?project=synthetic");
  // The faces come from the locked collection; next-font.test.ts checks each one.
  expect(createHash("sha256").update(await readFile(new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url))).digest("hex"))
    .toBe("ea4e3d9970b9b6b566110a1b0e13635fe235280b83dd2443dcb3faca1e2456ef");
  const font = await get("/next/fonts/Inter-Regular.ttf");
  expect(font?.status).toBe(200);
  expect(font?.headers.get("content-type")).toBe("font/ttf");
  expect(upstream).not.toHaveBeenCalled();
});

it("serves the DF-53 planner and its existing shared pure helpers through same-origin asset routes", async () => {
  const path = "/next/z53-card-drag-model.js";
  const response = await get(path);
  expect(response?.status).toBe(200);
  const source = await response?.text();
  for (const helper of ["../visual-only-actions.js", "../visual-selection.js"]) {
    expect(source).toContain('from "' + helper + '"');
    const url = new URL(helper, origin + path);
    const asset = await get(url.pathname);
    expect(asset?.status).toBe(200);
    expect(asset?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(asset?.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  }
});

it("serves the rebuilt divider controller, planner and shared row helper", async () => {
  for (const path of ["/next/z20-gap-controls.js", "/next/z20-gap-model.js", "/next/z20-section-controls.js", "/rows-editor.js"]) {
    const response = await get(path);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toContain("text/javascript");
  }
});

it("refuses missing, nonpublic, encoded, nested and non-GET assets", async () => {
  for (const path of ["/next/missing.js", "/next/index.html", "/next/read-project.d.ts", "/next/app.js.map",
    "/next/.hidden.js", "/next/nested/app.js", "/next/%2e%2e%2fapp.js", "/next/..%5capp.js",
    "/next/%61pp.js", "/next//app.js", "/next/../../design/fidelity/fonts/OFL.txt"]) {
    // WHATWG URLs normalize literal dot segments before routing; paths outside
    // /next are not served by this handler either.
    const response = await get(path);
    expect(response === undefined || response.status === 404, path).toBe(true);
  }
  for (const method of ["POST", "PUT", "HEAD"]) expect((await get("/next/app.js", method))?.status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
});

it("permits future safe basenames but refuses symlinked files and directories", async () => {
  const temp = await mkdtemp(join(tmpdir(), "vera-next-assets-"));
  try {
    const root = pathToFileURL(temp + "/");
    await writeFile(join(temp, "frame.generated.js"), "export const frame = 1;");
    await symlink(join(temp, "frame.generated.js"), join(temp, "link.js"));
    await symlink(temp, join(temp, "linked"));
    const request = (name: string) => new Request(origin + "/next/" + name);
    expect(await (await serveNextAsset(request("frame.generated.js"), root))?.text()).toBe("export const frame = 1;");
    expect((await serveNextAsset(request("link.js"), root))?.status).toBe(404);
    expect((await serveNextAsset(request("frame.generated.js"), new URL("linked/", root)))?.status).toBe(404);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

it("builds the region index from the entries present, skipping symlinks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "next-index-"));
  try {
    for (const name of ["20-b.region.js", "10-a.region.js", "other.js"]) await writeFile(join(directory, name), "");
    await symlink(join(directory, "10-a.region.js"), join(directory, "30-link.region.js"));
    const response = await serveNextAsset(new Request(origin + "/next/regions-index.js"), pathToFileURL(directory + "/"));
    expect(response?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await response?.text()).toBe(
      'import r0 from "./10-a.region.js";\nimport r1 from "./20-b.region.js";\nexport const regions = Object.freeze([r0, r1]);\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("serves only the three locked PDF.js modules with unchanged same-origin headers", async () => {
  const build = dirname(createRequire(import.meta.url).resolve("pdfjs-dist"));
  const shell = await get("/next/");
  for (const name of ["pdf.mjs", "pdf.worker.mjs", "pdf.renderer.mjs"]) {
    const asset = await get("/next/" + name);
    expect(asset?.status).toBe(200);
    expect(asset?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    for (const header of ["content-security-policy", "cross-origin-resource-policy", "referrer-policy", "x-content-type-options"])
      expect(asset?.headers.get(header)).toBe(shell?.headers.get(header));
    expect(createHash("sha256").update(new Uint8Array(await asset!.arrayBuffer())).digest("hex"))
      .toBe(createHash("sha256").update(await readFile(join(build, name))).digest("hex"));
    expect((await get("/next/" + name, "POST"))?.status).toBe(404);
  }
  for (const name of ["pdf.sandbox.mjs", "pdf.mjs.map", "%70df.mjs", "build/pdf.mjs", "pdf.worker.min.mjs", "node_modules/pdfjs-dist/build/pdf.mjs"])
    expect((await get("/next/" + name))?.status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
});
