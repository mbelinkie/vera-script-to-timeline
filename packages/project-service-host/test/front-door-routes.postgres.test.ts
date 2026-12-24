import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FRONT_DOOR_HEADER, FRONT_DOOR_SESSION_ENDED_PATH, signHandover } from "../src/front-door.js";
import { hasPostgres } from "./disposable-postgres.js";
import { sharedNextHost, type SharedNextHost } from "./shared-next-host.js";
import { seedPerson } from "./shared-postgres-fixture.js";

/**
 * Research #287: `front-door-routes.json` lists every address the shared service answers, and whether
 * Research's front door lets a browser reach it. Research keeps a copy and checks its own list against
 * it. Here the list is checked against the service: every address the source compares a path with is
 * asked for with every method. So a new route, or a new method on an old one, fails until it is listed.
 */
interface Route { path: string; methods: string[]; frontDoor: "allow" | "refuse"; why?: string }
const routes = JSON.parse(readFileSync(new URL("../front-door-routes.json", import.meta.url), "utf8")) as Route[];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PACKAGES = ["project-service-host", "project-documents", "project-builds", "project-collaboration"];
/** The upgrade is no request a method could describe; shared-front-door.postgres.test.ts covers it. */
const LIVE = "/authoring/projects/:id/collaboration";

/** One more file of the page's own, named and read like the two on the list, is no new decision. */
const PAGE_FILE = /^\/[a-z0-9][a-z0-9-]*\.(?:js|css)$/u;

/** Every plain path a route pattern can match: `:id` for an id or a name, `:n` for a number. */
function pathsOf(pattern: string): string[] {
  let text = pattern.replace(/[\^$](?![^[\]]*\])/gu, "").replaceAll("\\/", "/").replaceAll("\\.", ".");
  for (const [from, to] of [["[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", ":id"], ["[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", ":id"],
    ["[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", ":id"], ["[0-9a-f-]{36}", ":id"], ["[a-f0-9-]{36}", ":id"], ["[a-fA-F0-9-]{36}", ":id"],
    ["[a-f0-9]{64}", ":digest"],
    ["[^/]+", ":id"], ["[1-9][0-9]*", ":n"], ["[1-9]\\d*", ":n"], ["[0-9]+", ":n"], ["\\d+", ":n"]] as const) text = text.replaceAll(from, to);
  let at = 0;
  const alternatives = (): string[] => {
    const all: string[] = [];
    for (;;) {
      let whole = [""];
      while (at < text.length && text[at] !== "|" && text[at] !== ")") {
        let part = [text[at]!];
        if (text[at] === "(") {
          at += text.startsWith("(?:", at) ? 3 : 1;
          part = alternatives();
        }
        at += 1;
        if (text[at] === "?") { part = ["", ...part]; at += 1; }
        whole = whole.flatMap(before => part.map(after => before + after));
      }
      all.push(...whole);
      if (text[at] !== "|") return all;
      at += 1;
    }
  };
  return alternatives();
}

const PLAIN = /^(?:\/|(?:\/(?::[a-z]+|[A-Za-z0-9][\w.-]*))+\/?)$/u;
/** Patterns that name no address: a database's name, a place inside a document, and the page's own
 * files, which have no end of names (the list holds one of each kind). */
const NOT_ADDRESSES = [String.raw`^\/[a-z0-9_]+$`, String.raw`^\/activeDraft\/(blocks|supportingItems)\/(\d+)(?=\/|$)`,
  String.raw`^\/next\/fonts\/([A-Za-z-]+)\.ttf$`, String.raw`^\/next\/([a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.(js|css))$`];

/** Every address a source file could compare a request with: whole strings, and patterns anchored at the start. */
function addressesIn(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const constants = new Map<string, ts.Expression>(), found: string[] = [];
  const visit = (node: ts.Node, act: (node: ts.Node) => void) => { act(node); node.forEachChild(child => { visit(child, act); }); };
  visit(source, node => { if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, node.initializer); });
  const text = (node: ts.Expression | undefined): string | undefined => {
    if (!node) return undefined;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node)) return text(constants.get(node.text));
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = text(node.left), right = text(node.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    if (ts.isTemplateExpression(node)) {
      const spans = node.templateSpans.map(span => ({ value: text(span.expression), after: span.literal.text }));
      return spans.some(({ value }) => value === undefined) ? undefined : node.head.text + spans.map(({ value, after }) => value! + after).join("");
    }
    return undefined;
  };
  visit(source, node => {
    const patternOf = (pattern: string) => {
      if (NOT_ADDRESSES.includes(pattern)) return;
      const paths = pathsOf(pattern);
      // A pattern this test cannot read would hide a route, so it is a failure and not a gap.
      expect(paths.filter(path => !PLAIN.test(path)), `teach pathsOf to read ${pattern}`).toEqual([]);
      found.push(...paths);
    };
    if (ts.isStringLiteralLike(node) && PLAIN.test(node.text)) found.push(node.text);
    if (ts.isRegularExpressionLiteral(node)) {
      const pattern = node.text.slice(1, node.text.lastIndexOf("/"));
      if (pattern.startsWith("^\\/")) patternOf(pattern);
    }
    if (ts.isNewExpression(node) && node.expression.getText(source) === "RegExp") {
      const pattern = text(node.arguments?.[0]);
      if (pattern?.startsWith("^/")) patternOf(pattern);
    }
  });
  return found;
}

it("reads every form a route pattern takes", () => {
  expect(pathsOf(String.raw`^\/projects\/([^/]+)\/agents\/([^/]+)(\/rotate)?$`)).toEqual(["/projects/:id/agents/:id", "/projects/:id/agents/:id/rotate"]);
  expect(pathsOf(String.raw`^\/v1\/x(?:\/(a|b)(?:\/([1-9]\d*))?)?$`)).toEqual(["/v1/x", "/v1/x/a", "/v1/x/a/:n", "/v1/x/b", "/v1/x/b/:n"]);
});

describe.skipIf(!hasPostgres)("the front door's list of Authoring addresses", () => {
  vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
  const secret = randomBytes(32).toString("base64url"), sessionId = randomBytes(32).toString("base64url"), csrfToken = randomBytes(32).toString("base64url");
  let host: SharedNextHost, origin: string, writeSession: string, stranger: string;
  const ask = async (method: string, path: string, body?: unknown, person = host.ids.owner) => {
    const control = path === FRONT_DOOR_SESSION_ENDED_PATH;
    return await fetch(origin + path, { method, redirect: "manual", headers: { origin, "sec-fetch-site": "same-origin", "x-vera-authoring": "1",
      "x-vera-csrf": csrfToken, "content-type": "application/json", ...(writeSession && person !== stranger && { "x-vera-write-session": writeSession }),
      [FRONT_DOOR_HEADER]: signHandover(secret, { method, path, issuedAt: Date.now(), expiresAt: Date.now() + 3_600_000,
        ...(control ? { kind: "control", sessionId: "e".repeat(43) } : { kind: "http", sessionId, csrfToken, personId: person }) }) },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
  };
  beforeAll(async () => {
    host = await sharedNextHost(secret);
    origin = `http://127.0.0.1:${host.port}`;
    writeSession = "";
    stranger = await seedPerson(host.admin, "stranger");
    writeSession = (await (await ask("POST", `/authoring/projects/${host.projectId}/write-session`, {})).json() as { writeSessionId: string }).writeSessionId;
  });
  afterAll(async () => { await host?.stop(); });

  /** Answers that say nothing about a route: the browser gateway's own refusals before it looks for
   * one, and the script preview, which no shared service has. */
  const NO_ROUTE = new Set(["not_found", "write_session_required", "live_head_required", "preview_unconfigured"]);
  const answers = async (method: string, path: string): Promise<boolean> => {
    // The project's own id everywhere: as any other id it names nothing, so nothing real is changed.
    const url = (n: string) => path.replaceAll(":id", host.projectId).replaceAll(":digest", "a".repeat(64)).replaceAll(":n", n);
    // A person outside the project is refused by a route before it looks for the record it names, so
    // "no such record" is never taken for "no such route". Some routes insist on a body or a query, or on none.
    const attempts: [string, unknown, string?][] = method === "GET" ?
      [["", undefined], ["", undefined, stranger], ...(path.startsWith("/authoring/research/") ? [["?version=1", undefined], ["?offset=0", undefined]] as [string, unknown][] : [])] :
      [["", { timelineProjectId: host.projectId, liveHead: {} }], ["", undefined], ["", undefined, stranger], ["", {}, stranger]];
    for (const [query, body, person] of attempts) {
      // Only an address with an id in it can name a record that is not there.
      if (person === stranger && !path.includes(":id")) continue;
      const response = await ask(method, url("1") + query, body, person);
      const text = await response.text();
      let error = response.status === 404 && text === "" ? "not_found" : undefined;
      try { error ??= (JSON.parse(text) as { error?: string }).error; } catch { /* A page or a file. */ }
      if (!NO_ROUTE.has(String(error))) return true;
    }
    return false;
  };

  it("names every address and method the shared service answers, and no other", async () => {
    const candidates = new Set(routes.map(({ path }) => path));
    for (const name of PACKAGES) {
      const folder = new URL(`../../${name}/src/`, import.meta.url);
      for (const file of readdirSync(folder)) if (file.endsWith(".ts")) for (const path of addressesIn(new URL(file, folder).pathname)) {
        // Handlers see the browser's path with its first folder removed, or the private API's.
        for (const address of path.startsWith("/v1/") ? [path, "/authoring" + path.slice(3)] : path.startsWith("/authoring/") ? [path] : [path, "/authoring" + path]) if (PLAIN.test(address)) candidates.add(address);
      }
    }
    // The scan must be finding things; an empty one would agree with anything.
    for (const known of ["/v1/agent/projects/:id/jobs/:id/leases/:n/frozen", "/authoring/projects/:id/countdown/uploads/:id/frames/:n",
      "/authoring/projects/:id/research-choices/:id/prepare", "/authoring/research-insert"]) expect(candidates).toContain(known);
    const served: Record<string, string[]> = {};
    const queue = [...candidates].filter(path => path !== LIVE).sort();
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
        const methods: string[] = [];
        for (const method of METHODS) if (await answers(method, path)) methods.push(method);
        const another = PAGE_FILE.test(path) && methods.join() === "GET" && !routes.some(route => route.path === path);
        if (methods.length && !another) served[path] = methods;
      }
    }));
    const listed = Object.fromEntries(routes.filter(({ path }) => path !== LIVE).map(({ path, methods }) => [path, methods]));
    expect(served, "Decide in front-door-routes.json whether Research's front door allows or refuses this address").toEqual(listed);
  });

  it("gives a reason for everything the front door refuses", () => {
    for (const { path, frontDoor, why } of routes) expect(frontDoor === "allow" || (frontDoor === "refuse" && !!why), path).toBe(true);
    expect(new Set(routes.map(({ path }) => path)).size).toBe(routes.length);
  });
});
