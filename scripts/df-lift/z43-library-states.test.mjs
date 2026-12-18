/* global URL, URLSearchParams, Response */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { resolveState, unreachableReason } from "./measure-region.mjs";
import { libraryStatus, quotePage, readLibraryStatus } from "../../packages/project-service-host/browser/next/z43-library-state-data.js";
import { mountLibraryStatus, renderLibraryStatus } from "../../packages/project-service-host/browser/next/z43-library-states.js";
import descriptor from "../../packages/project-service-host/browser/next/98-z43-library-states.region.js";
import { readProjectSession } from "../../packages/project-service-host/browser/next/read-project.js";
import footageDescriptor from "../../packages/project-service-host/browser/next/97-z41-library-footage.region.js";
import { stateHook } from "./z43-library.measure-state.mjs";
import { fixtureRoutes } from "./z43-library-fixtures.mjs";
import { createRegionRuntime } from "../../packages/project-service-host/browser/next/region-runtime.js";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const viewports = ["1280x800", "1024x768"];
const t = "00000000-0000-4000-8000-000000000005";
const r = "00000000-0000-4000-8000-000000000001";
const q = "00000000-0000-4000-8000-000000000003";
const s = "00000000-0000-4000-8000-000000000004";
const states = {
  empty: { state: "s03.library-empty", copy: ["Nothing in the Library yet",
    "Clips and quotes appear here once they are logged in VERA Research. Log one there, then place it from here.",
    "Open in VERA Research"] },
  media: { state: "s03.library-unavailable", copy: ["Pictures can’t be loaded right now",
    "Quote text and citations still work. A quote placed now gets a Need to Find background you can replace later."] },
};
const quote = { itemId: q, researchProjectId: r, sourceId: s, itemVersion: 2, text: "A quote" };
const clip = { id: "00000000-0000-4000-8000-000000000006", projectId: r, version: 1, video: { title: "Clip" },
  englishText: "Words", selection: { exportStartMs: 0, exportEndMs: 1000 }, createdAt: "2026-12-01T00:00:00Z" };
const footage = cards => ({ status: "available", projectId: r, cards });

// A minimal DOM: enough for the generated instantiate() and the mount.
class Element {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.parentNode = null; this.ownerDocument = fakeDocument; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  querySelector(tag) { return walk(this).slice(1).find(n => tag.startsWith("[") ? Object.hasOwn(n.attrs ?? {}, tag.slice(1, -1)) : n.tag === tag) ?? null; }
  #adopt(child) { child.remove?.(); child.parentNode = this; return child; }
  append(...nodes) { for (const n of nodes) this.children.push(this.#adopt(n)); }
  prepend(...nodes) { this.children.unshift(...nodes.map(n => this.#adopt(n))); }
  remove() { if (this.parentNode) { const p = this.parentNode; p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; } }
  replaceWith(node) { const p = this.parentNode, i = p.children.indexOf(this); this.remove(); node.remove?.(); node.parentNode = p; p.children.splice(i, 0, node); }
}
const fakeDocument = { createElementNS: (_ns, tag) => new Element(tag), createTextNode: text => ({ text, remove() {} }) };
const walk = node => [node, ...(node.children ?? []).flatMap(walk)];
const text = node => node.tag ? node.children.map(text).join("") : node.text;

test("only positive catalog evidence makes a status; unknown is never empty", () => {
  const page = (quotes, nextOffset = null) => ({ quotes, nextOffset });
  assert.equal(libraryStatus({ footage: footage([]), quotes: page([]) }), "empty");
  assert.equal(libraryStatus({ footage: footage([{}]), quotes: page([quote]), pictureStatus: 503 }), "media");
  assert.equal(libraryStatus({ footage: footage([]), quotes: page([quote]), pictureStatus: 503 }), "media");
  for (const evidence of [
    undefined, {}, { footage: footage([]) },
    { footage: { status: "unavailable", projectId: null, cards: null }, quotes: page([]) },
    { footage: footage([]), quotes: null },
    { footage: footage([]), quotes: page([], 50) },
    { footage: footage([{}]), quotes: page([]) },
    { footage: footage([]), quotes: page([quote]) },
    { footage: footage([{}]), quotes: page([quote]), pictureStatus: 200 },
    { footage: footage([{}]), quotes: page([quote]), pictureStatus: 404 },
    { footage: footage([{}]), quotes: page([quote]), pictureStatus: 403 },
    { footage: footage([{}]), quotes: page([quote]), pictureStatus: 500 },
    { footage: footage([{}]), quotes: page([]), pictureStatus: 503 },
  ]) assert.equal(libraryStatus(evidence), null, JSON.stringify(evidence));
  assert.deepEqual(quotePage({ quotes: [quote], nextOffset: null }, r), { quotes: [quote], nextOffset: null });
  for (const body of [null, {}, { quotes: [] }, { quotes: [], nextOffset: 0 }, { quotes: [{ ...quote, researchProjectId: s }], nextOffset: null },
    { quotes: [{ ...quote, itemVersion: 0 }], nextOffset: null }, { quotes: [quote, quote], nextOffset: null }, { quotes: [{ ...quote, itemId: "x" }], nextOffset: null }]) {
    assert.equal(quotePage(body, r), null, JSON.stringify(body));
  }
});

test("readLibraryStatus reads quotes and one picture status through the given GET only", async () => {
  const base = "/authoring/research/" + t + "/projects/" + r + "/quotes";
  const run = async (routes, input = footage([])) => {
    const paths = [];
    const result = await readLibraryStatus(async path => {
      paths.push(path);
      const reply = routes[path];
      if (reply instanceof Error) throw reply;
      return reply ?? Response.json({ error: "not_found" }, { status: 404 });
    }, t, input);
    return { result, paths };
  };
  let out = await run({ [base]: Response.json({ quotes: [], nextOffset: null }) });
  assert.deepEqual(out, { result: "empty", paths: [base] });
  const picture = base + "/" + q + "/thumbnail?version=2";
  out = await run({ [base]: Response.json({ quotes: [quote], nextOffset: null }), [picture]: Response.json({}, { status: 503 }) }, footage([{}]));
  assert.deepEqual(out, { result: "media", paths: [base, picture] });
  out = await run({ [base]: Response.json({ quotes: [quote], nextOffset: null }), [picture]: new Response(new Uint8Array([1]), { status: 200 }) }, footage([{}]));
  assert.equal(out.result, null);
  assert.equal((await run({ [base]: Response.json({ error: "research_unavailable" }, { status: 503 }) })).result, null);
  assert.equal((await run({ [base]: new Error("offline") })).result, null);
  assert.equal((await run({ [base]: Response.json({ quotes: [quote], nextOffset: null }), [picture]: new Error("offline") })).result, null);
  out = await run({}, { status: "unavailable", projectId: null, cards: null });
  assert.deepEqual(out, { result: null, paths: [] }, "no quote read without an authorized clip catalog");
});

test("ordered Library region reads share one catalog and respect actual sidebar selection", async () => {
  const doc = { projectId: t, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } };
  const head = { projectId: t, revision: 1, digest: "sha256:" + "0".repeat(64), document: doc };
  const research = "/authoring/research/" + t + "/projects";
  const actorId = "00000000-0000-4000-8000-000000000009";
  const read = async (catalog, { role = "editor", selected = null, regions = [footageDescriptor, descriptor] } = {}) => {
    const calls = [];
    const { savedProject: result, get } = await readProjectSession(t, "", async (path, init) => {
      calls.push([path, init]);
      if (path === "/authoring/account") return Response.json({ mode: "account", actorId, csrfToken: "synthetic" });
      if (path.endsWith("/access")) return Response.json({ actorId, role, membershipVersion: 1 });
      if (path.endsWith("/document")) return Response.json(head);
      if (path === "/authoring/projects/" + t) return Response.json({ project: { projectId: t, title: "Test" } });
      if (path === research) return Response.json({ projects: [{ id: r, name: "Library" }] });
      return catalog(path) ?? Response.json({ error: "not_found" }, { status: 404 });
    }, { includeHeaderContext: true });
    assert.ok(!calls.some(([path]) => path.includes("/research/")), "core never reads Library");
    const params = new URLSearchParams(selected === null ? {} : { "panel": selected });
    await createRegionRuntime({ params }, regions).readRegions(result, get);
    return { result, calls };
  };
  const empty = path => path.endsWith("/clips") ? Response.json({ clips: [] }) :
    path.endsWith("/quotes") ? Response.json({ quotes: [], nextOffset: null }) : undefined;
  let { result, calls } = await read(empty);
  assert.equal(result.libraryStatus, "empty");
  assert.ok(calls.every(([, o]) => o.method === "GET" && o.headers["X-VERA-Authoring"] === "1" && o.cache === "no-store"));
  assert.ok(calls.slice(1).every(([, o]) => o.headers["X-VERA-CSRF"] === "synthetic"), "the authorized GET closure");
  const media = path => path.endsWith("/clips") ? Response.json({ clips: [clip] }) :
    path.endsWith("/quotes") ? Response.json({ quotes: [quote], nextOffset: null }) :
    path.includes("/thumbnail?") ? Response.json({ error: "research_unavailable" }, { status: 503 }) : undefined;
  assert.equal((await read(media)).result.libraryStatus, "media");
  const healthy = path => path.includes("/thumbnail?") ? new Response(new Uint8Array([1])) : media(path);
  assert.equal((await read(healthy)).result.libraryStatus, null);
  const unknown = path => path.endsWith("/clips") ? Response.json({ error: "research_unavailable" }, { status: 503 }) : empty(path);
  ({ result, calls } = await read(unknown));
  assert.equal(result.libraryStatus, null, "an unavailable catalog is not an empty Library");
  assert.ok(!calls.some(([path]) => path.includes("/quotes")), "Z43 does not guess a project when Z41 is unavailable");
  ({ result, calls } = await read(empty, { regions: [footageDescriptor] }));
  assert.equal(Object.hasOwn(result, "libraryStatus"), false);
  assert.ok(!calls.some(([path]) => path.includes("/quotes")), "no status read without its owner");
  // Hidden tabs (#1394): an editor on Stash or Comments does not request the full catalog;
  // Z11's count-only read supplies the badge. Viewer ignores Stash but can open Comments,
  // so only the actual visible Library reads the full catalog.
  for (const selected of ["stash", "comments"]) {
    ({ result, calls } = await read(empty, { selected, role: "editor" }));
    assert.deepEqual(calls.map(([path]) => path).filter(path => path.includes("/research/")), [],
      "a hidden Library reads no Research catalog");
    assert.equal(Object.hasOwn(result, "libraryFootage"), false);
    assert.equal(Object.hasOwn(result, "libraryStatus"), false);
    ({ result, calls } = await read(empty, { selected, role: "viewer" }));
    assert.deepEqual(calls.map(([path]) => path).filter(path => path.includes("/research/")),
      selected === "stash" ? [research, research + "/" + r + "/clips", research + "/" + r + "/quotes"] : []);
    if (selected === "stash") assert.equal(result.libraryStatus, "empty");
    else {
      assert.equal(Object.hasOwn(result, "libraryFootage"), false);
      assert.equal(Object.hasOwn(result, "libraryStatus"), false);
    }
  }
  // A visible Library (default tab) still reads the full catalog once, in order.
  ({ result, calls } = await read(empty, { selected: null }));
  assert.deepEqual(calls.map(([path]) => path).filter(path => path.includes("/research/")),
    [research, research + "/" + r + "/clips", research + "/" + r + "/quotes"]);
  assert.equal(result.libraryStatus, "empty");
  let release, started;
  const clipStarted = new Promise(resolve => { started = resolve; });
  const clipReply = new Promise(resolve => { release = resolve; });
  let settled = false, quotesStarted = false;
  const reading = read(path => {
    if (path.endsWith("/clips")) { started(); return clipReply; }
    if (path.endsWith("/quotes")) quotesStarted = true;
    return empty(path);
  }).then(value => { settled = true; return value; });
  await Promise.race([clipStarted, reading]);
  assert.equal(settled, false, "the pre-read barrier waits for the delayed clip catalog");
  assert.equal(quotesStarted, false, "Z43 waits for Z41");
  release(Response.json({ clips: [] }));
  ({ result, calls } = await reading);
  assert.equal(result.libraryStatus, "empty");
  assert.equal(quotesStarted, true);
  assert.deepEqual(calls.map(([path]) => path).filter(path => path.includes("/research/")),
    [research, research + "/" + r + "/clips", research + "/" + r + "/quotes"]);
});

test("Z43 manifest registers two real read-variant plans, never access-denied", async () => {
  const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z43.json", import.meta.url), "utf8"));
  const recipe = JSON.parse(await readFile(new URL("./regions/z43.lift.json", import.meta.url), "utf8"));
  const inputs = await loadFidelityInputs();
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(manifest.regions.map(region => region.id), ["s03.dfz-z43-library.empty", "s03.dfz-z43-library.media"]);
  assert.ok(!JSON.stringify(manifest).includes("denied"));
  for (const [index, region] of manifest.regions.entries()) {
    const name = region.id.split(".").at(-1);
    assert.equal(region.status, "pending", "lock only after approved Mac evidence");
    assert.equal(region.state, states[name].state);
    assert.deepEqual(region.viewports, viewports);
    assert.deepEqual(region.design, { selector: '[data-fpanel] [data-q30state="' + name + '"]' });
    assert.equal(region.app.selector, '#next-side-panel [data-fpanel] > [data-z43-status="' + name + '"]');
    assert.equal(unreachableReason(region), null);
    assert.equal(resolveState(region, []), null);
    assert.match(resolveState(region, [stateHook]).label, /authorized seed read variant/);
    assert.deepEqual(inputs.regions.regions.filter(entry => entry.id === region.id), [region]);
    const args = recipe.commands[index];
    assert.equal(args[args.indexOf("--name") + 1], "z43-" + name);
    assert.equal(args[args.indexOf("--state") + 1], region.state);
    assert.equal(args[args.indexOf("--selector") + 1], region.design.selector);
  }
});

test("renderer binds every lifted slot with the locked copy at both sizes; the button is inert", async () => {
  for (const name of ["empty", "media"]) {
    const module = await import(new URL("z43-" + name + ".generated.js", next).href);
    assert.deepEqual(Object.keys(module.variants), viewports);
    for (const viewport of viewports) {
      const root = renderLibraryStatus(fakeDocument, viewport, name);
      assert.equal(root.attrs["data-z43-status"], name);
      assert.equal(root.attrs["data-q30state"], name);
      assert.equal(root.attrs.role, "status");
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.deepEqual(root.children.filter(c => c.tag).map(text), states[name].copy);
      for (const node of walk(root).filter(n => n.tag)) {
        assert.ok(Object.keys(node.attrs).every(k => !/^on|^href$|^src$/u.test(k)));
        if (node.tag === "button") { assert.equal(node.attrs.type, "button"); assert.equal(node.attrs["data-z40-note"], ""); }
      }
    }
  }
  for (const status of [null, undefined, "denied", "unavailable", ""]) {
    assert.equal(renderLibraryStatus(fakeDocument, "1280x800", status), null);
  }
});

test("mount leads the Z40 Library interior, follows resize, cleans up, and needs real evidence", () => {
  const run = (libraryStatus, withLibrary = true) => {
    const interior = new Element("div"), list = new Element("div"), filters = new Element("div"), footageList = new Element("div");
    interior.setAttribute("data-fpanel", "1");
    list.setAttribute("data-z42-state", "available");
    interior.append(filters, list, footageList);
    let viewport = "1280x800";
    const cleanup = [], resize = [], observers = [];
    const document = { ...fakeDocument, defaultView: { MutationObserver: class {
      constructor(fn) { this.fn = fn; observers.push(this); }
      observe() {}
      disconnect() { this.disconnected = true; }
    } } };
    mountLibraryStatus({ document, viewport: () => viewport, savedProject: { libraryStatus },
      slots: new Map(withLibrary ? [["libraryQuotes", list], ["libraryFootage", footageList]] : []), defer: fn => cleanup.push(fn), onResize: fn => resize.push(fn) });
    return { interior, list, filters, footageList, cleanup, resize, observers, setViewport: v => { viewport = v; } };
  };
  for (const status of ["empty", "media"]) {
    const { interior, list, filters, footageList, cleanup, resize, observers, setViewport } = run(status);
    assert.equal(interior.children[0].attrs["data-z43-status"], status);
    assert.deepEqual(interior.children.slice(1), [filters, list, footageList]);
    setViewport("1024x768");
    resize.forEach(fn => fn());
    assert.equal(interior.children.length, 4);
    assert.equal(interior.children[0].attrs["data-df-variant"], "1024x768");
    if (status === "empty") {
      const card = new Element("article");
      card.setAttribute("data-z42-card", "new-quote");
      list.append(card);
      observers.forEach(observer => observer.fn());
      assert.deepEqual(interior.children, [filters, list, footageList]);
      card.remove();
      list.setAttribute("data-z42-state", "unavailable");
      observers.forEach(observer => observer.fn());
      assert.deepEqual(interior.children, [filters, list, footageList]);
      list.setAttribute("data-z42-state", "available");
      observers.forEach(observer => observer.fn());
      assert.equal(interior.children[0].attrs["data-z43-status"], "empty");
    }
    cleanup.forEach(fn => fn());
    assert.ok(observers.every(observer => observer.disconnected));
    assert.deepEqual(interior.children, [filters, list, footageList]);
  }
  for (const status of [null, undefined, "denied"]) {
    const { interior, resize } = run(status);
    assert.equal(interior.children.length, 3);
    assert.equal(resize.length, 0);
  }
  assert.equal(run("empty", false).interior.children.length, 3, "no Library frame, no card");
  assert.equal(descriptor.id, "z43-library-states");
  assert.equal(descriptor.styleOrder, 143);
  assert.deepEqual(descriptor.styles, ["z43-empty.generated.css", "z43-media.generated.css"]);
});

test("Z43 fixture variants intercept only exact authorized seed reads and both quote pagination forms", async () => {
  const origin = "http://localhost:1234";
  const base = origin + "/authoring/research/" + t + "/projects/" + r;
  const routes = fixtureRoutes(origin, t, r, "empty");
  assert.equal(routes.length, 2);
  for (const [path, expected] of [["/clips", true], ["/quotes", true], ["/quotes?offset=0", true],
    ["/quotes?offset=50", true], ["/quotes?offset=x", false], ["/quotes/" + q + "/thumbnail?version=2", false]]) {
    assert.equal(routes.some(([match]) => match(new URL(base + path))), expected, path);
  }
  for (const wrong of [base.replace(r, s) + "/quotes", base.replace(t, s) + "/clips",
    base.replace(origin, "https://example.invalid") + "/quotes", origin + "/authoring/account"]) {
    assert.equal(routes.some(([match]) => match(new URL(wrong))), false, wrong);
  }
  const media = fixtureRoutes(origin, t, r, "media");
  assert.equal(media.length, 1);
  assert.equal(media[0][0](new URL(base + "/quotes/" + q + "/thumbnail?version=2")), true);
  assert.equal(media[0][0](new URL(base + "/quotes")), false);
  for (const [name, status] of [["media", 503], ["missing", 404], ["denied", 403], ["pictureDenied", 403]]) {
    const match = fixtureRoutes(origin, t, r, name).find(([matches]) => matches(new URL(base + "/quotes/" + q + "/thumbnail?version=2")));
    const responses = [];
    await match[1]({ fulfill: async body => responses.push(body) });
    assert.equal(responses[0].status, status);
  }
  assert.throws(() => fixtureRoutes(origin, t, r, "fabricated"), /Unknown Z43 fixture/);
});

test("Z43 noClips answers only the exact enrolled clip route and leaves all quote reads intact", async () => {
  const origin = "https://vera.test", base = "/authoring/research/" + t + "/projects/" + r;
  const routes = fixtureRoutes(origin, t.toUpperCase(), r.toUpperCase(), "noClips");
  assert.equal(routes.length, 1);
  const [[match, handler]] = routes;
  assert.equal(match(new URL(base + "/clips", origin)), true);
  for (const url of [
    origin + base + "/clips?offset=0", origin + base + "/clips/extra", origin + base + "/quotes",
    origin + base + "/quotes?offset=0", origin + base + "/quotes?offset=50",
    origin + base + "/quotes/" + q + "/thumbnail?version=1",
    origin + base.replace(t, s) + "/clips", origin + base.replace(r, s) + "/clips",
    "https://other.test" + base + "/clips",
  ]) assert.equal(match(new URL(url)), false, url);
  let response;
  await handler({ fulfill: async reply => { response = reply; } });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { clips: [] });
});

test("measurement setup installs isolated routes and restores the default on capture or setup failure", async () => {
  const { withMeasurementState } = await import("./measure-region.mjs");
  const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z43.json", import.meta.url), "utf8"));
  for (const region of manifest.regions) {
    const status = region.id.split(".").at(-1);
    for (const failSetup of [false, true]) {
      const plan = stateHook.plan(region), routes = [], navigation = [];
      const url = "http://localhost:1234/next/?project=" + t;
      const head = { digest: "saved" };
      let current = null, first = true;
      const page = {
        url: () => url,
        evaluate: async () => ({ project: { projectId: t }, head, libraryStatus: current, libraryFootage: footage([]) }),
        route: async (...pair) => { routes.push(pair); },
        unroute: async (...pair) => {
          const index = routes.findIndex(([match, handler]) => match === pair[0] && handler === pair[1]);
          assert.notEqual(index, -1);
          routes.splice(index, 1);
        },
        goto: async href => {
          assert.equal(href, url); navigation.push(href);
          if (first && failSetup) { first = false; throw Error("setup navigation failed"); }
          current = routes.length ? status : null;
        },
        locator: selector => ({
          waitFor: async () => {},
          count: async () => selector === "[data-z42-card]" ? Number(status === "media") : selector === "[data-z41-card]" ? 0 : 1,
          getAttribute: async key => key === "data-df-lift" ? "z43-" + status : "1280x800",
          isVisible: async () => false,
          first: () => ({ getAttribute: async () => "authorized quote" }),
        }),
      };
      await assert.rejects(withMeasurementState(plan, { page, viewport: "1280x800" }, async () => {
        assert.ok(routes.length > 0);
        throw Error("capture failed");
      }), failSetup ? /setup navigation failed/ : /capture failed/);
      assert.equal(routes.length, 0);
      assert.equal(current, null);
      assert.equal(navigation.length, 2);
    }
  }
});
