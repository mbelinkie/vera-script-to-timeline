import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import ts from "typescript";
import { createAuthoringHandler } from "../src/authoring.js";
import { serveNextAsset } from "../src/next-assets.js";

const origin = "http://127.0.0.1:38429";
const upstream = vi.fn(() => Promise.resolve(new Response(null, { status: 500 })));
const host = createAuthoringHandler(origin, "synthetic", upstream);
const get = (path: string, method = "GET") => host.handle(new Request(origin + path, { method }));

const entryId = "f0703a65-5e23-578d-b195-7ba6d5643394";
it("serves the chooser, rebuilt project entry, explicit classic shell and bundled Inter faces", async () => {
  const root = await get("/");
  expect(await root?.text()).toBe(await readFile(new URL("../browser/index.html", import.meta.url), "utf8"));
  expect(root?.headers.get("x-content-type-options")).toBeNull();
  const shell = await get("/next/?project=synthetic");
  expect(shell?.status).toBe(200);
  expect(shell?.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(shell?.headers.get("content-security-policy")).toContain("default-src 'none'; script-src 'self'");
  expect(shell?.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(shell?.headers.get("content-security-policy")).toContain("media-src 'self' blob:;");
  expect(shell?.headers.get("x-content-type-options")).toBe("nosniff");
  expect(shell?.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(shell?.headers.get("referrer-policy")).toBe("no-referrer");
  const html = await shell?.text();
  for (const path of ["/?project=" + entryId, "/?project=" + entryId + "&panel=comments", "/?project=" + entryId + "&float=history"]) {
    const entry = await get(path);
    expect(entry?.status, path).toBe(200);
    expect(await entry?.text(), path).toBe(html);
    expect(Object.fromEntries(entry!.headers), path).toEqual(Object.fromEntries(shell!.headers));
  }
  expect((await get("/?project=" + entryId.toUpperCase()))?.headers.get("x-content-type-options")).toBe("nosniff");
  // An empty or malformed link stays with the chooser, which says what to enter.
  for (const path of ["/?project=", "/?project", "/?project=abc", "/?project=" + entryId + "/", "/?open=" + entryId]) {
    expect(await (await get(path))?.text(), path).toBe(await readFile(new URL("../browser/index.html", import.meta.url), "utf8"));
  }
  const classic = await get("/classic?project=synthetic");
  expect(classic?.status).toBe(200);
  expect(await classic?.text()).toBe(await readFile(new URL("../browser/index.html", import.meta.url), "utf8"));
  expect((await get("/classic"))?.status).toBe(200);
  expect((await get("/classic", "POST"))?.status ?? 404).toBe(404);
  expect((await get("/?project=" + entryId, "POST"))?.status ?? 404).toBe(404);
  expect(html).toContain('src="/next/app.js"');
  expect(html).toContain('id="next-frame"');
  expect(html).toContain('href="/next/foundation-frame.generated.css"');
  expect(html).toContain('href="/next/frame.css"');
  expect(html).toContain('href="/next/script-preview-font.css"');
  for (const [path, mime] of [["app.js", "text/javascript"], ["read-project.js", "text/javascript"], ["font.css", "text/css"], ["script-preview-font.css", "text/css"],
    ["foundation-frame.generated.css", "text/css"], ["frame.css", "text/css"]]) {
    const response = await get("/next/" + path);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe(mime + "; charset=utf-8");
  }
  for (const [path, mime] of [["youtube-viewport.js", "text/javascript"],
    ["youtube-viewport-model.js", "text/javascript"], ["youtube-viewport.css", "text/css"],
    ["music-warnings.js", "text/javascript"], ["music-warnings-model.js", "text/javascript"]]) {
    const response = await get("/next/" + path);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe(mime + "; charset=utf-8");
  }
  expect((await get("/next/youtube-viewport.d.ts"))?.status).toBe(404);
  for (const [name, mime] of [["vera-icon.svg", "image/svg+xml"], ["vera-icon-32.png", "image/png"]] as const) {
    expect(html).toContain(`href="/${name}"`);
    const icon = await get("/" + name);
    expect(icon?.headers.get("content-type")).toBe(mime);
    expect(Buffer.from(await icon!.arrayBuffer())).toEqual(await readFile(new URL("../browser/" + name, import.meta.url)));
  }
  const redirect = await get("/next?project=synthetic");
  expect(redirect?.status).toBe(308);
  expect(redirect?.headers.get("location")).toBe("/next/?project=synthetic");
  // The faces come from the locked collection; next-font.test.ts checks each one.
  expect(createHash("sha256").update(await readFile(new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url))).digest("hex"))
    .toBe("ea4e3d9970b9b6b566110a1b0e13635fe235280b83dd2443dcb3faca1e2456ef");
  const font = await get("/next/fonts/Inter-Regular.ttf");
  expect(font?.status).toBe(200);
  expect(font?.headers.get("content-type")).toBe("font/ttf");
  const quoteFont = await get("/next/saira-extra-condensed-semibold.ttf");
  expect(quoteFont?.status).toBe(200);
  expect(quoteFont?.headers.get("content-type")).toBe("font/ttf");
  expect(await get("/next/saira-extra-condensed.LICENSE.txt")).toMatchObject({ status: 404 });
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
  for (const path of ["/next/z20-gap-controls.js", "/next/z20-gap-model.js", "/next/z20-section-controls.js", "/row-model.js", "/rows-editor.js"]) {
    const response = await get(path);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toContain("text/javascript");
  }
});

it("serves only the shared spelling modules and allows same-origin module workers in both shells", async () => {
  for (const shell of ["/", "/classic", "/next/"]) {
    const response = await get(shell);
    expect(response?.headers.get("content-security-policy")).toContain("worker-src 'self';");
  }
  for (const name of ["spellcheck-core", "spellcheck-preference", "spellcheck-worker",
    "spellcheck-vendor", "spellcheck-dictionary-key", "spellcheck-controller", "spellcheck-input", "spellcheck-menu"]) {
    const response = await get("/" + name + ".js");
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(response?.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(await response?.text()).toBe(await readFile(new URL("../browser/" + name + ".js", import.meta.url), "utf8"));
  }
  expect((await get("/spellcheck.css"))?.headers.get("content-type")).toContain("text/css");
  expect(await get("/spellcheck-vendor.LICENSE.txt")).toBeUndefined();
});

it("keeps the rebuilt module graph independent of classic view assets", async () => {
  // Public root modules needed by the rebuilt shell, including literal lazy
  // imports. A new dependency must be intentionally classified as shared.
  const shared = new Set([
    "/row-model.js", "/comment-model.js", "/history-comparison-model.js", "/member-controls.js",
    "/live-authoring.js", "/comments-client.js", "/stash-actions.js",
    "/visual-selection.js", "/visual-only-actions.js", "/research-panel.js",
    "/research-still-panel.js", "/footage-player.js", "/footage-trim-timing.js", "/plain-research-card.js",
    "/research-search.js", "/lower-third.js", "/contracts/browser/authoring-v2-json.js", "/contracts/browser/graphic-background-effect.js",
    "/ev24-lower-third-schema.js", "/ev24-table-schema.js", "/table-paste.js", "/collaboration-client.js", "/sorting-rebase.js", "/range-proposal.js",
    "/spellcheck-controller.js", "/spellcheck-core.js", "/spellcheck-dictionary-key.js",
    "/spellcheck-input.js", "/spellcheck-menu.js", "/spellcheck-preference.js",
    "/clip-breaker.js", "/clip-breaker-model.js", "/clip-breaker-segments.js",
    "/clip-breaker-physics.js", "/clip-breaker-observer.js",
    // Edit row on a Stash item opens the saved-row editor both shells use (#2229).
    "/stash-row-editor.js", "/narration-editor.js", "/view.js",
  ]);
  const pending = new Set(["/next/app.js"]);
  const visited = new Set<string>();
  const rootDependencies = new Set<string>();
  while (pending.size) {
    const paths = [...pending];
    pending.clear();
    await Promise.all(paths.map(async path => {
      if (visited.has(path)) return;
      visited.add(path);
      if (!path.startsWith("/next/")) {
        expect(shared.has(path), "Rebuilt module depends on classic-only asset " + path).toBe(true);
        rootDependencies.add(path);
      }
      // The collaboration bundle is served by the separately configured
      // account handler, not by the local Authoring asset handler.
      if (path === "/collaboration-client.js") return;
      const response = await get(path);
      expect(response?.status, path).toBe(200);
      expect(response?.headers.get("content-type"), path).toBe("text/javascript; charset=utf-8");
      if (!["/ev24-lower-third-schema.js", "/ev24-table-schema.js"].includes(path)) {
        expect(response?.headers.get("cross-origin-resource-policy"), path).toBe("same-origin");
        expect(response?.headers.get("referrer-policy"), path).toBe("no-referrer");
        expect(response?.headers.get("content-security-policy"), path).toContain("script-src 'self'");
      }
      if (path.startsWith("/next/")) expect(response?.headers.get("x-content-type-options"), path).toBe("nosniff");
      const source = await response!.text();
      for (const specifier of ts.preProcessFile(source, true, true).importedFiles) {
        const url = new URL(specifier.fileName, origin + path);
        expect(url.origin, path + " -> " + specifier.fileName).toBe(origin);
        if (!visited.has(url.pathname)) pending.add(url.pathname);
      }
    }));
  }
  expect(rootDependencies).toEqual(shared);
  // The legacy route and view exports remain served during the transition.
  for (const path of ["/app.js", "/rows-editor.js", "/comments-panel.js",
    "/comments-composer.js", "/history-compare.js", "/authoring.css"]) {
    expect((await get(path))?.status, path).toBe(200);
    expect(visited.has(path), path).toBe(false);
  }
  for (const path of ["/row-model.js", "/comment-model.js", "/history-comparison-model.js"]) {
    expect(await get(path, "POST"), path).toBeUndefined();
  }
}, 30_000);

it("serves only the named YouTube logo SVG with restricted avatar image sources", async () => {
  const logo = await get("/next/youtube-logo.svg");
  expect(logo?.status).toBe(200);
  expect(logo?.headers.get("content-type")).toBe("image/svg+xml");
  expect(Buffer.from(await logo!.arrayBuffer())).toEqual(await readFile(new URL("../browser/next/youtube-logo.svg", import.meta.url)));
  expect((await get("/next/other.svg"))?.status).toBe(404);
  expect((await get("/next/youtube-logo.svg", "POST"))?.status).toBe(404);
  const csp = (await get("/next/"))?.headers.get("content-security-policy");
  expect(csp?.split(";").map(part => part.trim()).find(part => part.startsWith("img-src"))).toBe("img-src 'self' data: blob: https://yt3.ggpht.com https://yt3.googleusercontent.com https://i.ytimg.com");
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
    await writeFile(join(temp, "private.ttf"), "not a public font");
    await symlink(join(temp, "private.ttf"), join(temp, "saira-extra-condensed-semibold.ttf"));
    await symlink(temp, join(temp, "linked"));
    const request = (name: string) => new Request(origin + "/next/" + name);
    expect(await (await serveNextAsset(request("frame.generated.js"), root))?.text()).toBe("export const frame = 1;");
    expect((await serveNextAsset(request("link.js"), root))?.status).toBe(404);
    expect((await serveNextAsset(request("private.ttf"), root))?.status).toBe(404);
    expect((await serveNextAsset(request("saira-extra-condensed-semibold.ttf"), root))?.status).toBe(404);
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
