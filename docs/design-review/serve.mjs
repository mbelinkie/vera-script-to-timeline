// Opens the locked designs, and the Research app on its synthetic fixture, at plain
// loopback addresses for a side-by-side review in Chrome. See RUNBOOK.md.
//
//   node docs/design-review/serve.mjs --designs --authoring             Authoring designs and app
//   node docs/design-review/serve.mjs --designs --research <checkout>   Research designs and app
//
// Use the Node version in .nvmrc: the Authoring seed hangs on Node 26.
//
// Test-only and loopback-only: it never edits a design and holds no real data. Ctrl-C stops it.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const authoring = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const research = option("--research") && path.resolve(option("--research"));
const mode = option("--mode"); // a Research fixture mode, such as home-many or library-export
const root = research ?? authoring;

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(Number(port ?? 0), "127.0.0.1", () => resolve(server.address().port));
});

/** The locked designs, checked against their hashes, with React from the locked copy instead of the CDN. */
async function serveDesigns() {
  const { stageDesign } = await import(pathToFileURL(path.join(authoring, "scripts/visual-fidelity.mjs")).href);
  const references = JSON.parse(await readFile(path.join(root, "design/fidelity/references.json"), "utf8"));
  const pages = new Map(), roots = new Map();
  for (const design of references.designs) {
    if (!["repo-files", "repo-zip"].includes(design.source.kind)) continue;
    roots.set(design.id, await stageDesign(design, { root, stagingRoot: path.join(authoring, "out/design-review-staged") }));
    for (const [entry, file] of Object.entries(design.entries ?? {})) pages.set(`${design.id} ${entry}`, `/${design.id}/${encodeURI(file)}`);
  }
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };
  const server = createServer(async (request, response) => {
    try {
      const url = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      if (url === "/") {
        response.writeHead(200, { "Content-Type": types[".html"] });
        response.end([...pages].map(([name, href]) => `<p><a href="${href}">${name}</a></p>`).join(""));
        return;
      }
      if (url.startsWith("/_runtime/")) {
        const entry = Object.entries(references.runtime).find(([cdn]) => cdn.endsWith(url.slice("/_runtime".length)));
        response.writeHead(200, { "Content-Type": types[".js"] });
        response.end(await readFile(path.join(root, entry[1].path)));
        return;
      }
      const [, id, ...rest] = url.split("/");
      const base = roots.get(id), file = path.resolve(base, rest.join("/"));
      if (!file.startsWith(base + path.sep)) throw new Error("outside the design");
      let body = await readFile(file);
      if (/\.(?:html|js)$/u.test(file)) body = body.toString("utf8").replace(/https:\/\/(?:unpkg\.com|cdn\.jsdelivr\.net\/npm)\/(?:react|react-dom)@18\.3\.1\/umd\//gu, "/_runtime/");
      response.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      response.end(body);
    } catch {
      response.writeHead(404).end("Not found");
    }
  });
  const port = await listen(server, option("--design-port"));
  console.log(`Designs: http://localhost:${port}/`);
}

/** The Research fidelity host behind a plain loopback address: its own front door uses a throwaway certificate. */
async function serveResearch() {
  const child = spawn(process.execPath, ["--import", "tsx", "tests/fidelity/fidelity-app-host.ts", ...(mode ? [mode] : [])],
    { cwd: research, stdio: ["pipe", "pipe", "inherit"] });
  process.on("exit", () => child.kill());
  const host = await new Promise((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`the Research fixture stopped (${code})`)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.startsWith("FIDELITY_APP_READY ")) resolve(JSON.parse(line.slice("FIDELITY_APP_READY ".length)));
    });
  });
  await front(host.origin, "Research", (person) => ({ upstream: "/cloud-api/auth/login", reply: (headers) => {
    // The fixture's fake identity provider: continue straight to the callback as the sample person.
    const state = new URL(headers.location).searchParams.get("state");
    return { ...headers, location: `/cloud-api/auth/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(person ?? host.code)}` };
  } }));
}

/** The seeded Harbor Lights project, held open exactly as the fidelity gate opens it. */
async function serveAuthoring() {
  const { startSeededApp } = await import(pathToFileURL(path.join(authoring, "scripts/visual-fidelity-capture.mjs")).href);
  const app = await startSeededApp(undefined, { viewer: true });
  stops.push(() => app.stop());
  const signInAs = (origin, stored) => () => {
    const items = stored.origins.find((item) => item.origin === origin)?.localStorage ?? [];
    const cookies = stored.cookies.map((item) => `${item.name}=${item.value}; Path=/; HttpOnly; SameSite=Strict`);
    const next = `/next/?project=${app.projectId}`;
    return { cookies, page: `<!doctype html><script>localStorage.clear();for(const i of ${JSON.stringify(items).replace(/</gu, "\\u003c")})localStorage.setItem(i.name,i.value);location.replace(${JSON.stringify(next)})</script>` };
  };
  // The seeded Viewer has its own host. Cookies ignore ports, so its address is 127.0.0.1, not localhost.
  const viewer = await front(app.viewer.origin, "Authoring Viewer", signInAs(app.viewer.origin, app.viewer.storageState),
    { hostname: "127.0.0.1", port: option("--viewer-port"), signInPath: "/sign-in/viewer" });
  const producer = signInAs(app.origin, app.storageState);
  await front(app.origin, "Authoring", (person) => (person === "viewer" ? { redirect: viewer } : producer()));
}

/** A plain loopback address in front of a test host, with /sign-in or /sign-in/<person>. */
async function front(target, name, signInAs, { hostname = "localhost", port = option("--port"), signInPath = "/sign-in" } = {}) {
  const send = target.startsWith("https:") ? httpsRequest : httpRequest;
  let origin;
  const server = createServer((request, response) => {
    // The test hosts check Host and Origin against their own address, so present that address to them.
    const headers = { ...request.headers, host: new URL(target).host };
    if (headers.origin) headers.origin = target;
    if (headers.referer) headers.referer = headers.referer.replace(origin, target);
    const match = /^\/sign-in(?:\/([a-z0-9-]+))?$/u.exec(request.url);
    const signIn = match && signInAs(match[1]);
    if (signIn?.redirect) {
      response.writeHead(302, { Location: signIn.redirect, "Cache-Control": "no-store" }).end();
      return;
    }
    if (signIn?.page) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": signIn.cookies });
      response.end(signIn.page);
      return;
    }
    const upstream = send(target + (signIn?.upstream ?? request.url), { method: request.method, headers, rejectUnauthorized: false }, (result) => {
      const reply = signIn ? signIn.reply(result.headers) : { ...result.headers };
      if (reply.location) reply.location = reply.location.replace(target, origin);
      delete reply["strict-transport-security"];
      response.writeHead(result.statusCode, reply);
      result.pipe(response);
    });
    upstream.on("error", () => { response.writeHead(502).end("Unavailable"); });
    request.pipe(upstream);
  });
  origin = `http://${hostname}:${await listen(server, port)}`;
  console.log(`${name} app: ${origin}${signInPath}`);
  return origin + signInPath;
}

const stops = [];
if (args.includes("--designs")) await serveDesigns();
if (research) await serveResearch();
if (args.includes("--authoring")) await serveAuthoring();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => {
  await Promise.all(stops.map((stop) => stop()));
  process.exit(0);
});
