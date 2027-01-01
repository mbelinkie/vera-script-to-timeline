/* global setImmediate, Response, AbortController, Headers, URLSearchParams, Blob, setTimeout, clearTimeout, URL */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { selectQuoteProject, projectQuoteCards, quoteUses, quoteUseTarget, citationParts } from "../../packages/project-service-host/browser/next/z42-quote-model.js";
import { quoteUseChoices, jumpToQuoteUse } from "../../packages/project-service-host/browser/next/z42-quote-uses.js";
import { readQuoteCatalog, authorizedQuoteCatalog } from "../../packages/project-service-host/browser/next/z42-catalog.js";
import { renderQuoteCard, mountLibraryQuotes, quoteTemplates, quoteTemplate } from "../../packages/project-service-host/browser/next/z42-quotes.js";
import region from "../../packages/project-service-host/browser/next/99-z42-quotes.region.js";
import seed from "./99-z42-quotes.seed-check.mjs";
import { stateHook } from "./z42-quotes.measure-state.mjs";
import { assertSeedOwners, resolveSeedSelection } from "./seed-dispatch.mjs";

const id = n => n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
const p = id(1), other = id(2), timeline = id(3), item = id(4), source = id(5), second = id(6);
const quote = { researchProjectId: p, itemId: item, sourceId: source, itemVersion: 1, text: "saved words",
  displayText: "<b>literal</b>", speakerName: "Speaker", speakerTitle: "Keeper", sourceTitle: "Source", citationText: "Citation" };
const provenance = { researchProjectId: p, researchQuoteId: item, useId: "one" };
const row = { type: "narration", id: "row", tokens: [{ researchQuoteProvenance: provenance }, { researchQuoteProvenance: provenance }],
  overlayEvents: [{ quoteBox: { researchProjectId: p, researchQuoteId: item, researchQuoteUseId: "one" } }] };
const doc = { projectId: timeline, activeDraft: { blocks: [row] }, stash: [{ rows: [row] }] };
const projects = [{ id: p }, { id: other }];
const response = body => ({ ok: true, json: async () => body });

test("authorized quotes distinguish items sharing a source and deduplicate saved words and box", () => {
  const cards = projectQuoteCards([quote, { ...quote, itemId: second, citationText: null }], doc, p);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].text, quote.displayText);
  assert.equal(cards[0].speaker, "Speaker · Keeper");
  assert.equal(cards[0].citation, "Citation");
  assert.equal(cards[0].useCount, 1);
  assert.equal(cards[1].useCount, 0);
  assert.equal(cards[1].citation, "");
  for (const bad of [{ ...quote, researchProjectId: other }, { ...quote, itemVersion: 0 }, { ...quote, sourceId: "bad" }]) {
    assert.equal(projectQuoteCards([quote, { ...bad, itemId: second }], doc, p), null);
  }
  assert.equal(projectQuoteCards([quote, quote], doc, p), null);
});

test("imported quote marks retain target identity, not the origin's identity or use counts", () => {
  const metadata = { originProjectId: other, originItemId: second, originVersion: 9,
    originProjectName: "Stored <name>", importedBy: id(7), importedAt: "2025-12-09T12:00:00Z", operationId: id(8) };
  const [native] = projectQuoteCards([quote], doc, p);
  const [imported] = projectQuoteCards([{ ...quote, importProvenance: metadata, importedByName: "Dana" }], doc, p);
  const { importMark, ...unchanged } = imported;
  assert.deepEqual(unchanged, native);
  assert.deepEqual(importMark, { originProjectId: other, originProjectName: "Stored <name>", originItemId: second,
    originVersion: 9, importedAt: metadata.importedAt, importerName: "Dana", text: "From Stored <name> · Dana · 9 Dec 2025" });
  const [former] = projectQuoteCards([{ ...quote, importProvenance: metadata, importedByName: id(7) }], doc, p);
  assert.equal(former.importMark.text, "From Stored <name> · 9 Dec 2025");
  for (const bad of [null, { ...metadata, originProjectId: p }, { ...metadata, originItemId: item },
    { ...metadata, originProjectName: "" }, { ...metadata, importedAt: "2025-12-09" }, { ...metadata, operationId: 4 }]) {
    assert.deepEqual(projectQuoteCards([{ ...quote, importProvenance: bad }], doc, p), [native]);
  }
  assert.equal(projectQuoteCards([{ ...quote, researchProjectId: other, importProvenance: metadata }], doc, p), null);
});

test("presentation uses actual subtype, safe logger and Unicode citation spans", () => {
  const citationText = "A😀 Book. End";
  const fields = { ...quote, citationText, italicSpan: { start: 1, end: 7 }, sourceKind: "offline",
    sourceSubtype: "book", loggerName: " Dana Pell " };
  const [card] = projectQuoteCards([fields], doc, p);
  assert.equal(card.presentationKind, "book");
  assert.deepEqual(card.citationParts, { before: "A", italic: "😀 Book", after: ". End" });
  assert.equal(card.loggerName, "Dana Pell");
  for (const [sourceKind, sourceSubtype, expected] of [["offline", "interview", "interview"],
    ["web_page", "book", "article"], ["offline", "unknown", "unknown"], ["pdf", "book", "unknown"]]) {
    const [next] = projectQuoteCards([{ ...fields, sourceKind, sourceSubtype, loggerName: p }], doc, p);
    assert.equal(next.presentationKind, expected);
    assert.equal(next.loggerName, null);
  }
  for (const invalid of [null, { start: -1, end: 2 }, { start: 1, end: 99 }, { start: 2, end: 2 }, { start: 0.5, end: 2 }]) {
    assert.deepEqual(citationParts(citationText, invalid), { before: citationText, italic: "", after: "" });
  }
});

test("quote filter metadata is bounded, stable and does not invalidate authorized cards", () => {
  const [card] = projectQuoteCards([{ ...quote, logger: other.toUpperCase(), loggerName: " Dana Pell ", topics: [" Harbor ", "Harbor", "Fog"] }], doc, p);
  assert.equal(card.loggerId, other);
  assert.equal(card.loggerName, "Dana Pell");
  assert.deepEqual(card.labels, ["Harbor", "Fog"]);
  const [bad] = projectQuoteCards([{ ...quote, logger: "unknown", loggerName: "\u0000bad", topics: ["valid", 1] }], doc, p);
  assert.equal(bad.loggerId, null);
  assert.equal(bad.loggerName, null);
  assert.deepEqual(bad.labels, []);
});

test("word-only and box-only uses; Stash and explicitly foreign uses never counted", () => {
  const words = { ...row, overlayEvents: [] };
  const overlay = { ...row, id: "row2", tokens: [], overlayEvents: [{ quoteBox: {
    researchProjectId: p, researchQuoteId: item, researchQuoteUseId: "two" } }] };
  const foreign = { ...row, id: "foreign", tokens: [{ researchQuoteProvenance: { ...provenance, researchProjectId: other, useId: "three" } }], overlayEvents: [] };
  assert.equal(quoteUses({ activeDraft: { blocks: [words, overlay, foreign] }, stash: [{ rows: [row] }] }, p, item).length, 2);
  assert.equal(quoteUses({ activeDraft: { blocks: [] }, stash: [{ rows: [row] }] }, p, item).length, 0);
  const legacy = { ...overlay, overlayEvents: [{ quoteBox: { researchQuoteId: item } }] };
  assert.equal(quoteUses({ activeDraft: { blocks: [legacy] } }, p, item).length, 0);
  assert.equal(quoteUses({ activeDraft: { blocks: [legacy] } }, p, item, true).length, 1);
});

test("only a known authorized active project or a single unambiguous project selects catalog", () => {
  const empty = { activeDraft: { blocks: [] }, stash: [{ rows: [row] }] };
  assert.equal(selectQuoteProject(projects, doc), p);
  assert.equal(selectQuoteProject(projects, empty), null);
  assert.equal(selectQuoteProject([{ id: other }], doc), null);
  assert.equal(selectQuoteProject([{ id: p }], empty), p);
  assert.equal(selectQuoteProject([{ id: p }, { id: p }], doc), null);
  const footage = { activeDraft: { blocks: [{ type: "visual_only", researchClip: { researchProjectId: p } }] } };
  assert.equal(selectQuoteProject(projects, footage), p);
  const mixed = { activeDraft: { blocks: [...footage.activeDraft.blocks, { type: "visual_only", researchClip: { researchProjectId: other } }] } };
  assert.equal(selectQuoteProject(projects, mixed), null);
});

test("paginates same selected project; denial/malformed/stale page discards all prior records", async () => {
  const base = "/authoring/research/" + timeline + "/projects";
  const calls = [];
  const get = async path => {
    calls.push(path);
    if (path === base) return response({ projects });
    if (path.endsWith("offset=0")) return response({ quotes: [quote], nextOffset: 1 });
    return response({ quotes: [{ ...quote, itemId: second }], nextOffset: null });
  };
  const catalog = await readQuoteCatalog(get, timeline, doc);
  assert.equal(catalog.status, "available");
  assert.equal(catalog.cards.length, 2);
  assert.deepEqual(calls, [base, base + "/" + p + "/quotes?offset=0", base + "/" + p + "/quotes?offset=1"]);
  for (const bad of [{ ok: false },
    { ...response({ quotes: [{ ...quote, itemId: second }], nextOffset: null }), ok: false, status: 403 },
    response({ quotes: [quote], nextOffset: 1 }),
    response({ quotes: [{ ...quote, itemId: second, researchProjectId: other }], nextOffset: null }),
    response({ quotes: [], nextOffset: 2 })]) {
    const denied = await readQuoteCatalog(path => path.endsWith("offset=1") ? bad : get(path), timeline, doc);
    assert.deepEqual(denied, { status: "unavailable", cards: [] });
  }
  let current = true;
  const stale = await readQuoteCatalog(async path => {
    if (path.endsWith("offset=1")) current = false;
    return get(path);
  }, timeline, doc, () => current);
  assert.equal(stale.status, "unavailable");
  assert.deepEqual(stale.cards, []);
  assert.equal((await readQuoteCatalog(get, other, doc)).status, "unavailable");
});

const saved = { project: { projectId: timeline }, head: { projectId: timeline, document: doc }, headerContext: { mode: "local" } };

test("local and account authentication use only same-origin GET; denied account never reads catalog", async () => {
  for (const mode of ["local", "account"]) {
    const calls = [];
    const account = mode === "local" ? { ok: false, status: 404, json: async () => ({ mode }) } :
      response({ mode, csrfToken: "synthetic" });
    const request = async (path, opts) => {
      calls.push({ path, opts });
      if (path === "/authoring/account") return account;
      if (path.endsWith("/projects")) return response({ projects });
      if (path.includes("thumbnail")) return new Response(Uint8Array.of(1), { headers: { "content-type": "image/png" } });
      return response({ quotes: [quote], nextOffset: null });
    };
    const signal = new AbortController().signal;
    const result = await authorizedQuoteCatalog({ ...saved, headerContext: { mode } }, request, "a".repeat(64), signal, () => true);
    assert.equal(result.status, "available");
    assert.equal(calls.length, 3);
    for (const { path, opts } of calls) {
      assert.ok(path.startsWith("/authoring/"));
      assert.equal(opts.method, "GET");
      assert.equal(opts.credentials, "same-origin");
      assert.equal(opts.redirect, "error");
      assert.equal(opts.cache, "no-store");
      assert.equal(opts.headers["X-VERA-Authoring"], "1");
    }
    assert.equal(calls[1].opts.headers[mode === "local" ? "X-VERA-Session" : "X-VERA-CSRF"], mode === "local" ? "a".repeat(64) : "synthetic");
    assert.equal((await result.readPicture(result.cards[0])).status, "available");
    assert.equal(calls[3].opts.headers[mode === "local" ? "X-VERA-Session" : "X-VERA-CSRF"], mode === "local" ? "a".repeat(64) : "synthetic");
  }
  let calls = 0;
  const denied = await authorizedQuoteCatalog(saved, async () => { calls++; return { ok: false, status: 403, json: async () => ({ mode: "local" }) }; },
    "a".repeat(64), new AbortController().signal, () => true);
  assert.equal(denied.status, "unavailable");
  assert.equal(calls, 1);
});

const catalogBase = `/authoring/research/${timeline}/projects`;
const pageZero = `${catalogBase}/${p}/quotes?offset=0`;
const pageOne = `${catalogBase}/${p}/quotes?offset=1`;
const accountPath = "/authoring/account";
const failed = status => ({ ok: false, status, json: async () => { throw new Error("error body must not be parsed"); } });
const localAccount = () => ({ ok: false, status: 404, json: async () => ({ mode: "local" }) });

test("authorized retry restarts late-page failure with fresh account and no partial cards", async () => {
  const calls = [];
  let attempt = 0;
  const accountSaved = { ...saved, headerContext: { mode: "account" } };
  const result = await authorizedQuoteCatalog(accountSaved, async (path, opts) => {
    calls.push([path, opts.headers]);
    if (path === accountPath) return response({ mode: "account", csrfToken: "token-" + ++attempt });
    if (path === catalogBase) return response({ projects });
    if (path === pageZero) return response({ quotes: [attempt === 1 ? quote : { ...quote, itemVersion: 2 }], nextOffset: 1 });
    if (path === pageOne) return attempt === 1 ? failed(503) :
      response({ quotes: [{ ...quote, itemId: second }], nextOffset: null });
    return failed(403);
  }, "", new AbortController().signal, () => true);
  assert.deepEqual(calls.map(([path]) => path), [accountPath, catalogBase, pageZero, pageOne, accountPath, catalogBase, pageZero, pageOne]);
  assert.equal(result.status, "available");
  assert.deepEqual(result.cards.map(card => [card.itemId, card.itemVersion]), [[item, 2], [second, 1]]);
  assert.deepEqual(calls.map(([, headers]) => headers["X-VERA-CSRF"]), [undefined, "token-1", "token-1", "token-1", undefined, "token-2", "token-2", "token-2"]);
});

test("quote catalog retries only transient GET failures, caps attempts and never reads error bodies", async () => {
  for (const fault of [() => failed(408), () => failed(429), () => failed(500), () => failed(502),
    () => failed(503), () => failed(504), () => { throw new TypeError("network"); },
    () => { throw new DOMException("timeout", "TimeoutError"); }]) {
    const paths = [];
    const result = await readQuoteCatalog(async path => {
      paths.push(path);
      if (paths.length === 1) return fault();
      return path === catalogBase ? response({ projects }) : response({ quotes: [quote], nextOffset: null });
    }, timeline, doc);
    assert.deepEqual(paths, [catalogBase, catalogBase, pageZero]);
    assert.equal(result.status, "available");
  }
  let reads = 0;
  const paths = [];
  const result = await authorizedQuoteCatalog(saved, async path => {
    paths.push(path);
    if (paths.length > 6) return failed(403);
    if (path === accountPath) return localAccount();
    if (path === catalogBase) return response({ projects });
    return { ok: false, status: 503, json: async () => { reads++; return {}; } };
  }, "a".repeat(64), new AbortController().signal, () => true);
  assert.deepEqual(paths, [accountPath, catalogBase, pageZero, accountPath, catalogBase, pageZero]);
  assert.deepEqual(result, { status: "unavailable", cards: [] });
  assert.equal(reads, 0);
});

test("authorized quote catalog retries interrupted bodies with fresh auth, not invalid JSON", async () => {
  for (const [pathWithFault, error] of [
    [accountPath, new TypeError("body interrupted")],
    [catalogBase, new DOMException("body timed out", "TimeoutError")],
    [pageOne, new TypeError("body interrupted")],
    [pageOne, new SyntaxError("malformed JSON")],
  ]) {
    const calls = [];
    let attempt = 0;
    const result = await authorizedQuoteCatalog(saved, async path => {
      calls.push(path);
      if (path === accountPath) attempt++;
      if (path === pathWithFault && attempt === 1) {
        return { ok: path !== accountPath, status: path === accountPath ? 404 : 200, json: async () => { throw error; } };
      }
      if (path === accountPath) return localAccount();
      if (path === catalogBase) return response({ projects });
      if (path === pageZero) return response({ quotes: [attempt === 1 ? quote : { ...quote, itemVersion: 2 }], nextOffset: 1 });
      return response({ quotes: [{ ...quote, itemId: second }], nextOffset: null });
    }, "a".repeat(64), new AbortController().signal, () => true);
    const sequence = [accountPath, catalogBase, pageZero, pageOne];
    if (error instanceof SyntaxError) {
      assert.deepEqual(result, { status: "unavailable", cards: [] });
      assert.deepEqual(calls, sequence);
    } else {
      assert.equal(result.status, "available");
      assert.deepEqual(result.cards.map(card => [card.itemId, card.itemVersion]), [[item, 2], [second, 1]]);
      assert.deepEqual(calls, [...sequence.slice(0, sequence.indexOf(pathWithFault) + 1), ...sequence]);
    }
  }
});

test("quote account retry is bounded; explicit refusal, malformed and foreign responses are terminal", async () => {
  for (const [fault, expected] of [
    [failed(401), [accountPath]], [failed(403), [accountPath]],
    [failed(503), [accountPath, accountPath]],
    [response({ mode: "account", csrfToken: "wrong mode" }), [accountPath]],
  ]) {
    const paths = [];
    const result = await authorizedQuoteCatalog(saved, async path => { paths.push(path); return paths.length > 2 ? failed(403) : fault; },
      "a".repeat(64), new AbortController().signal, () => true);
    assert.deepEqual(result, { status: "unavailable", cards: [] });
    assert.deepEqual(paths, expected);
  }
  for (const fault of [failed(401), failed(403), failed(404),
    { ok: true, json: async () => { throw new SyntaxError("bad JSON"); } },
    response({ quotes: [{ ...quote, itemId: second, researchProjectId: other }], nextOffset: null }),
    response({ quotes: [quote], nextOffset: 1 }),
    response({ quotes: [quote], nextOffset: null })]) {
    const paths = [];
    const result = await authorizedQuoteCatalog(saved, async path => {
      paths.push(path);
      if (path === accountPath) return localAccount();
      if (path === catalogBase) return response({ projects });
      if (path === pageZero) return response({ quotes: [quote], nextOffset: 1 });
      return fault;
    }, "a".repeat(64), new AbortController().signal, () => true);
    assert.deepEqual(result, { status: "unavailable", cards: [] });
    assert.deepEqual(paths, [accountPath, catalogBase, pageZero, pageOne]);
  }
  const paths = [];
  const result = await authorizedQuoteCatalog(saved, async path => {
    paths.push(path);
    return paths.length === 1 ? failed(503) : failed(403);
  }, "a".repeat(64), new AbortController().signal, () => true);
  assert.deepEqual(paths, [accountPath, accountPath]);
  assert.deepEqual(result, { status: "unavailable", cards: [] });
});

test("foreign or malformed early quote page is terminal even if a later page would be transient", async () => {
  for (const invalid of [{ ...quote, researchProjectId: other }, { ...quote, itemVersion: 0 }, { ...quote, text: "" }]) {
    const paths = [];
    const result = await readQuoteCatalog(async path => {
      paths.push(path);
      if (path === catalogBase) return response({ projects });
      if (path === pageZero) return response({ quotes: [invalid], nextOffset: 1 });
      return failed(503);
    }, timeline, doc);
    assert.deepEqual(result, { status: "unavailable", cards: [] });
    assert.deepEqual(paths, [catalogBase, pageZero]);
  }
});

test("quote account recovers with valid enrollment; refusal after a transient page stops immediately", async () => {
  const paths = [];
  let attempt = 0, reads = 0;
  const result = await authorizedQuoteCatalog(saved, async path => {
    paths.push(path);
    if (path === accountPath) return ++attempt === 1 ? failed(503) : localAccount();
    if (path === catalogBase) return response({ projects });
    return response({ quotes: [quote], nextOffset: null });
  }, "a".repeat(64), new AbortController().signal, () => true);
  assert.deepEqual(paths, [accountPath, accountPath, catalogBase, pageZero]);
  assert.equal(result.status, "available");
  paths.length = 0;
  attempt = 0;
  const denied = await authorizedQuoteCatalog(saved, async path => {
    paths.push(path);
    if (path === accountPath) { attempt++; return localAccount(); }
    if (path === catalogBase) return response({ projects });
    if (path === pageZero) return response({ quotes: [quote], nextOffset: 1 });
    return attempt === 1 ? failed(503) : { ok: false, status: 403, json: async () => { reads++; return {}; } };
  }, "a".repeat(64), new AbortController().signal, () => true);
  assert.deepEqual(paths, [accountPath, catalogBase, pageZero, pageOne, accountPath, catalogBase, pageZero, pageOne]);
  assert.deepEqual(denied, { status: "unavailable", cards: [] });
  assert.equal(reads, 0);
});

test("quote cancellation or stale ownership during retry backoff prevents any further GET", async () => {
  for (const cancel of ["abort", "stale"]) {
    const controller = new AbortController();
    let live = true;
    const paths = [];
    const result = await authorizedQuoteCatalog(saved, async path => {
      paths.push(path);
      if (path === accountPath) return localAccount();
      if (path === catalogBase) return response({ projects });
      setImmediate(() => { if (cancel === "abort") controller.abort(); else live = false; });
      return failed(503);
    }, "a".repeat(64), controller.signal, () => live);
    // The old implementation settles before the scheduled cancellation; flush it
    // so this test also verifies that no later request can occur.
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(result, { status: "unavailable", cards: [] });
    assert.deepEqual(paths, [accountPath, catalogBase, pageZero]);
  }
});

test("versioned pictures use the authorized transport, reject invalid media and never publish stale bytes", async () => {
  const controller = new AbortController(), calls = [];
  let active = true, image = () => new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "image/webp" } });
  const request = async (path, opts) => {
    calls.push({ path, opts });
    if (path === "/authoring/account") return { status: 404, ok: false, json: async () => ({ mode: "local" }) };
    if (path.endsWith("/projects")) return response({ projects });
    if (path.includes("thumbnail")) return image();
    return response({ quotes: [quote, { ...quote, itemId: second, itemVersion: 9 }], nextOffset: null });
  };
  const result = await authorizedQuoteCatalog(saved, request, "a".repeat(64), controller.signal, () => active);
  const [card, otherCard] = result.cards;
  const picture = await result.readPicture(otherCard);
  assert.equal(picture.status, "available");
  assert.equal(picture.blob.type, "image/webp");
  assert.deepEqual([...new Uint8Array(await picture.blob.arrayBuffer())], [1, 2, 3]);
  const { path, opts } = calls.at(-1);
  assert.equal(path, `/authoring/research/${timeline}/projects/${p}/quotes/${second}/thumbnail?version=9`);
  assert.equal(opts.headers["X-VERA-Session"], "a".repeat(64));
  assert.equal(opts.redirect, "error");
  assert.equal(opts.credentials, "same-origin");
  assert.equal(opts.cache, "no-store");
  const count = calls.length;
  assert.deepEqual(await result.readPicture({ ...card }), { status: "unavailable" });
  assert.equal(calls.length, count);
  for (const bad of [() => new Response(null, { status: 403 }), () => new Response(null, { status: 409 }),
    () => Response.json({ error: "research_quote_unavailable" }, { status: 404 }),
    () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
    () => new Response("x", { headers: { "content-type": "image/png", "content-length": "99999999" } }),
    () => new Response("x", { headers: { "content-type": "image/png", "content-length": "2" } }),
    () => new Response(null, { headers: { "content-type": "image/png" } }),
    () => { throw new Error("private error"); }]) {
    image = bad;
    assert.deepEqual(await result.readPicture(card), { status: "unavailable" });
  }
  image = () => Response.json({ error: "research_quote_picture_unavailable" }, { status: 404 });
  assert.deepEqual(await result.readPicture(card), { status: "missing" });
  let reads = 0;
  const tracked = redirected => ({ status: 200, redirected,
    headers: new Headers({ "content-type": "image/png" }),
    body: { getReader() { reads++; return { read: async () => ({ done: true }), cancel: async () => {} }; },
      cancel: async () => {} } });
  image = () => tracked(true);
  assert.deepEqual(await result.readPicture(card), { status: "unavailable" });
  assert.equal(reads, 0, "redirected response must not be read");
  image = () => { active = false; return tracked(false); };
  assert.deepEqual(await result.readPicture(card), { status: "unavailable" });
  assert.equal(reads, 0, "stale response must not be read");
  active = true;
  controller.abort();
  const before = calls.length;
  assert.deepEqual(await result.readPicture(card), { status: "unavailable" });
  assert.equal(calls.length, before);
});

class Node {
  constructor(tag, value = "") { this.tag = tag; this.value = value; this.attrs = {}; this.style = {}; this.children = []; this.listeners = new Map(); }
  addEventListener(k, fn) { this.listeners.set(k, fn); }
  fire(k, key) {
    const event = { key, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
    this.listeners.get(k)?.(event);
    return event;
  }
  setAttribute(k,v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  append(...children) { for (const child of children) { child.remove(); child.parent = this; this.children.push(child); } }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(s) { return this.children.flatMap(c => [
    ...(s.startsWith("[") ? Object.hasOwn(c.attrs, s.slice(1,-1)) : c.tag === s) ? [c] : [], ...c.querySelectorAll(s),
  ]); }
  querySelector(s) { return this.querySelectorAll(s)[0] ?? null; }
  get textContent() { return this.value + this.children.map(c => c.textContent).join(""); }
  set textContent(value) { this.value = value; for (const child of [...this.children]) child.remove(); }
}
const dom = { createElement: tag => new Node(tag), createElementNS: (_, tag) => new Node(tag), createTextNode: value => new Node("#text", value) };
const cards = projectQuoteCards([quote, { ...quote, itemId: second }], doc, p);
const catalog = { status: "available", projectId: p, cards };

test("all real lifted shapes preserve text and inert focusable controls at both sizes", () => {
  for (const template of quoteTemplates) assert.deepEqual(template.variants["1280x800"].tree, template.variants["1024x768"].tree);
  for (const viewport of ["1280x800", "1024x768"]) for (const card of cards) {
    const node = renderQuoteCard(dom, viewport, card);
    assert.equal(node.getAttribute("data-z42-card"), card.itemId);
    assert.equal(node.querySelector("[data-q30excerpt]").textContent, quote.displayText);
    assert.equal(node.querySelector("[data-q30cite]").textContent, quote.citationText);
    assert.equal(node.getAttribute("data-z42-picture"), "unavailable");
    assert.equal(node.querySelectorAll("button").length, card.useCount + 1);
    for (const button of node.querySelectorAll("button")) {
      assert.equal(button.getAttribute("disabled"), null);
      assert.equal(button.getAttribute("data-z42-unwired"), "");
      for (const [event, key] of [["click"], ["keydown", "Enter"], ["keydown", " "]]) {
        const result = button.fire(event, key);
        assert.ok(result.prevented && result.stopped);
      }
      assert.equal(button.fire("keydown", "Tab").prevented, false);
      assert.equal(button.getAttribute("aria-disabled"), "true");
      assert.equal(button.getAttribute("draggable"), "false");
    }
    assert.ok(node.fire("dragstart").prevented);
    assert.equal(node.querySelector("[src]"), null);
    assert.equal(node.querySelector("[href]"), null);
    assert.equal(node.querySelector("b"), null);
  }
});

test("quote metadata renders only real source, logger and UTC short date at both sizes", () => {
  const cases = [
    [{ sourceKind: "web_page", loggerName: " Dana Pell ", createdAt: "2026-11-19T23:30:00-02:00" }, "Web page · Logged by Dana Pell · 20 Nov", "available"],
    [{ sourceKind: "offline", sourceSubtype: "book", loggerName: "Dana Pell", createdAt: "2026-11-19T12:00:00Z" }, "Book · Logged by Dana Pell · 19 Nov", "available"],
    [{ sourceKind: "offline", sourceSubtype: "interview", loggerName: "Dana Pell", createdAt: "2026-11-19T12:00:00Z" }, "Interview · Logged by Dana Pell · 19 Nov", "missing"],
    [{ sourceKind: "offline", sourceSubtype: "book", createdAt: "2026-11-19T12:00:00Z", loggerName: other }, "Book · Logged · 19 Nov", "available"],
    [{ sourceKind: "offline", sourceSubtype: "interview", loggerName: "Dana Pell", createdAt: "invalid" }, "Interview · Logged by Dana Pell", "missing"],
    [{ sourceKind: "web_page" }, "Web page", "unavailable"],
    [{ sourceKind: "offline", sourceSubtype: "book" }, "Book", "unavailable"],
    [{ sourceKind: "offline", sourceSubtype: "interview" }, "Interview", "missing"],
    [{}, "Research quote", "unavailable"],
  ];
  for (const viewport of ["1280x800", "1024x768"]) for (const [fields, expected, picture] of cases) {
    const [card] = projectQuoteCards([{ ...quote, itemId: second, logger: other, ...fields }], doc, p);
    const node = renderQuoteCard(dom, viewport, card, { picture });
    const metadata = node.querySelectorAll("[data-df-node]").find(child => child.getAttribute("data-df-node") === "0.2.0.0");
    assert.equal(metadata.textContent, expected);
    assert.equal(node.getAttribute("data-z42-card"), second);
    for (const identity of [second, other, source, p]) assert.ok(!node.textContent.includes(identity));
    assert.doesNotMatch(node.textContent, /Q-\d+/u);
  }
});

test("structured title alone is italic; plain and invalid-span citations stay literal at both sizes", () => {
  const citationText = "A😀 <Book>. End & more";
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const [sourceKind, sourceSubtype, picture] of [
      ["web_page", undefined, "available"], ["offline", "book", "available"], ["offline", "interview", "missing"],
    ]) {
      for (const [italicSpan, before, italic, after] of [
        [{ start: 3, end: 9 }, "A😀 ", "<Book>", ". End & more"],
        [undefined, citationText, "", ""],
        [{ start: 3, end: 999 }, citationText, "", ""],
      ]) {
        const [card] = projectQuoteCards([{ ...quote, itemId: second, sourceKind, sourceSubtype, citationText, italicSpan }], doc, p);
        const node = renderQuoteCard(dom, viewport, card, { picture });
        const citation = node.querySelector("[data-q30cite]");
        assert.equal(citation.textContent, citationText);
        const parts = citation.children.filter(child => child.tag !== "#text");
        assert.deepEqual(parts.map(child => child.textContent), [before, italic, after]);
        assert.deepEqual(citation.querySelectorAll("i").map(child => child.textContent), [italic]);
        assert.equal(node.querySelector("[data-q30excerpt]").textContent, quote.displayText);
        assert.equal(node.querySelector("[data-q30who]").textContent, sourceSubtype === "interview" ? "Speaker, Keeper" : "Speaker · Keeper");
      }
    }
  }
});

test("book and interview picture cues describe actual content without changing other card families", () => {
  for (const viewport of ["1280x800", "1024x768"]) for (const [kind, picture, useCount, expected] of [
    ["book", "available", 0, "Picture · book source"],
    ["interview", "missing", 0, "No picture · placing it adds a Need to Find background"],
    ["book", "missing", 0, "No picture available"],
    ["book", "unavailable", 0, "Picture unavailable"],
    ["interview", "unavailable", 0, "Picture unavailable"],
    ["interview", "available", 0, "Picture"],
    ["book", "available", 1, "Picture"],
    ["interview", "missing", 1, "No picture available"],
  ]) {
    const node = renderQuoteCard(dom, viewport, { ...cards[0], presentationKind: kind, useCount }, { picture });
    assert.equal(node.querySelector("[data-q30pictext]").textContent, expected, viewport + " " + kind + " " + picture + " used=" + useCount);
  }
});

test("real family selection, metadata, Unicode italic citation and distinct media cues", () => {
  const variants = [
    ["article", "available", false, 0, "article"],
    ["article", "available", true, 0, "article-shared"],
    ["article", "available", false, 1, "article-used"],
    ["article", "available", true, 2, "article-shared-used"],
    ["article", "unavailable", false, 0, "article-unavailable"],
    ["book", "available", false, 0, "book"],
    ["book", "unavailable", false, 0, "book-unavailable"],
    ["interview", "missing", false, 0, "interview"],
    ["book", "missing", false, 2, "article-used"],
    ["interview", "available", false, 0, "article"],
    ["unknown", "unavailable", false, 0, "article-unavailable"],
  ];
  for (const viewport of ["1280x800", "1024x768"]) for (const [kind, picture, shared, useCount, expected] of variants) {
    const card = { ...cards[0], presentationKind: kind, useCount,
      citation: "A😀 Book. End", citationParts: { before: "A", italic: "😀 Book", after: ". End" },
      loggedAt: "2026-11-19T12:00:00Z", loggerName: "Real logger" };
    const pictureUrl = picture === "available" ? "blob:fake-picture" : undefined;
    const node = renderQuoteCard(dom, viewport, card, { picture, shared, pictureUrl });
    assert.equal(quoteTemplate(card, picture, shared).name, "z42-quote-" + expected);
    assert.equal(node.getAttribute("data-df-lift"), "z42-quote-" + expected);
    assert.equal(node.querySelector("[data-q30cite]").textContent, card.citation);
    assert.equal(node.querySelector("i").textContent, "😀 Book");
    assert.match(node.textContent, /Logged by Real logger · 19 Nov/u);
    assert.equal(node.getAttribute("data-z42-picture"), picture);
    assert.equal(node.querySelector("img"), null);
    assert.equal(node.querySelector("[data-q30cardpic]").style.backgroundImage,
      pictureUrl ? 'url("blob:fake-picture")' : undefined);
    assert.equal(node.querySelector("[data-q30pictext]").textContent,
      expected === "book" ? "Picture · book source" :
        expected === "interview" ? "No picture · placing it adds a Need to Find background" :
          picture === "available" ? shared ? "Picture · same article source" : "Picture" :
            picture === "missing" ? "No picture available" : "Picture unavailable");
    assert.equal(node.querySelectorAll("button").length, useCount > 0 ? 2 : 1);
    if (useCount) assert.equal(node.querySelector("[data-q30used]").textContent, useCount === 1 ? "Used once" : "Used 2 times");
  }
});

function fixture(document = dom) {
  const list = new Node("div"), sibling = new Node("span"), footage = new Node("div");
  list.append(sibling);
  const disposals = [], resizes = [];
  let viewport = "1280x800";
  const mountedDocument = { ...document,
    querySelectorAll(selector) {
      assert.equal(selector, '#next-side-panel [data-fplace], #next-side-panel [data-q30place]:not([aria-disabled="true"])');
      return [...footage.querySelectorAll("[data-fplace]"), ...list.querySelectorAll("[data-q30place]")]
        .filter(button => button.getAttribute("aria-disabled") !== "true");
    },
    defaultView: { ...document.defaultView, CustomEvent: class {} }, dispatchEvent() {} };
  const ctx = { document: mountedDocument, slots: new Map([["libraryQuotes", list], ["libraryFootage", footage]]),
    savedProject: saved, params: new URLSearchParams({ project: timeline }), viewport: () => viewport,
    defer(fn) { disposals.push(fn); }, onResize(fn) { resizes.push(fn); } };
  return { ctx, list, sibling, footage, resize() { viewport = "1024x768"; resizes.forEach(fn => fn()); },
    dispose() { disposals.reverse().forEach(fn => fn()); } };
}

test("mount only real Z40 slot, preserve card/list and sibling identities across resize; no second read", async () => {
  const f = fixture();
  let reads = 0;
  await mountLibraryQuotes(f.ctx, async () => { reads++; return catalog; });
  const nodes = f.list.querySelectorAll("[data-z42-card]");
  assert.equal(nodes.length, 2);
  assert.equal(f.list.getAttribute("data-z42-state"), "available");
  assert.throws(() => mountLibraryQuotes(f.ctx), /Duplicate/);
  f.resize();
  assert.deepEqual(f.list.querySelectorAll("[data-z42-card]"), nodes);
  assert.ok(nodes.every(n => n.getAttribute("data-df-variant") === "1024x768"));
  assert.equal(reads, 1);
  f.dispose();
  assert.deepEqual(f.list.children, [f.sibling]);
  assert.equal(f.list.getAttribute("data-z42-state"), null);
  assert.deepEqual(f.footage.children, []);
  f.ctx.slots.delete("libraryQuotes");
  assert.equal(mountLibraryQuotes(f.ctx, () => { throw Error("unexpected read"); }), undefined);
});

test("a script redraw does not wait for the quote reads; the cards still arrive", async () => {
  const f = fixture();
  await mountLibraryQuotes(f.ctx, async () => catalog);
  f.dispose();
  let release;
  const read = () => new Promise(resolve => { release = resolve; });
  assert.equal(mountLibraryQuotes(f.ctx, read), undefined);
  await new Promise(resolve => setImmediate(resolve));
  release(catalog);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.list.querySelectorAll("[data-z42-card]").length, 2);
});

test("denied and stale results never mount; dispose aborts pending request", async () => {
  const denied = fixture();
  await mountLibraryQuotes(denied.ctx, async () => ({ status: "unavailable", cards: [] }));
  assert.equal(denied.list.getAttribute("data-z42-state"), "unavailable");
  assert.deepEqual(denied.list.children, [denied.sibling]);
  denied.dispose();
  for (const stale of ["disposed", "project", "slot"]) {
    const f = fixture();
    let resolve, signal;
    const pending = mountLibraryQuotes(f.ctx, (_saved, _request, _proof, s) => {
      signal = s;
      return new Promise(r => { resolve = r; });
    });
    await Promise.resolve();
    if (stale === "disposed") { f.dispose(); assert.equal(signal.aborted, true); }
    else if (stale === "project") f.ctx.savedProject = { ...saved };
    else f.ctx.slots.set("libraryQuotes", new Node("div"));
    resolve(catalog);
    await pending;
    assert.deepEqual(f.list.children, [f.sibling]);
    if (stale !== "disposed") f.dispose();
  }
});


function mediaFixture(decode = async () => {}) {
  const allocated = [], revoked = [];
  const document = {
    ...dom, defaultView: { URL: {
      createObjectURL(blob) { assert.ok(blob instanceof Blob); const url = "blob:fake-" + allocated.length; allocated.push(url); return url; },
      revokeObjectURL(url) { revoked.push(url); },
    }, setTimeout, clearTimeout },
    createElementNS(ns, tag) {
      const node = dom.createElementNS(ns, tag);
      if (tag === "img") { node.decode = decode; node.naturalWidth = 20; node.naturalHeight = 10; }
      return node;
    },
  };
  return { ...fixture(document), allocated, revoked };
}

test("mount reads per authorized card, decodes and owns only its verified blob URLs", async () => {
  const f = mediaFixture(), seen = [];
  const mediaCards = cards.map(card => ({ ...card, presentationKind: "article" }));
  await mountLibraryQuotes(f.ctx, async () => ({ ...catalog, cards: mediaCards, readPicture: async card => {
    assert.ok(mediaCards.includes(card));
    seen.push(card);
    return card === mediaCards[0] ? { status: "available", blob: new Blob(["fake"], { type: "image/png" }) } : { status: "missing" };
  } }));
  const nodes = f.list.querySelectorAll("[data-z42-card]");
  assert.deepEqual(seen, mediaCards);
  assert.equal(nodes[0].getAttribute("data-z42-picture"), "available");
  assert.equal(nodes[1].getAttribute("data-z42-picture"), "missing");
  assert.equal(nodes[0].querySelector("img"), null);
  assert.equal(nodes[0].querySelector("[data-q30cardpic]").style.backgroundImage, 'url("' + f.allocated[0] + '")');
  assert.equal(nodes[1].querySelector("img"), null);
  f.resize();
  assert.deepEqual(f.list.querySelectorAll("[data-z42-card]"), nodes);
  assert.equal(f.allocated.length, 1);
  f.dispose();
  assert.deepEqual(f.revoked, f.allocated);
  assert.equal(nodes[0].parent, undefined);
});

test("decode failure, unsafe blob and stale/disposed media never publish", async () => {
  const png = new Blob(["fake"], { type: "image/png" });
  for (const [blob, decode] of [[png, async () => { throw Error("bad image"); }],
    [new Blob(["<svg/>"], { type: "image/svg+xml" }), async () => {}]]) {
    const f = mediaFixture(decode);
    await mountLibraryQuotes(f.ctx, async () => ({ ...catalog, readPicture: async () => ({ status: "available", blob }) }));
    assert.equal(f.list.querySelectorAll("[data-z42-card]").length, 2);
    assert.equal(f.list.querySelector("img"), null);
    assert.ok(f.list.querySelectorAll("[data-q30cardpic]").every(n => !n.style.backgroundImage));
    assert.deepEqual(f.revoked, f.allocated);
    if (blob.type === "image/svg+xml") assert.equal(f.allocated.length, 0);
    f.dispose();
  }
  for (const stale of ["dispose", "project", "slot"]) {
    let decoding, resolve;
    const entered = new Promise(r => { decoding = r; });
    const f = mediaFixture(() => { decoding(); return new Promise(r => { resolve = r; }); });
    const pending = mountLibraryQuotes(f.ctx, async () => ({ ...catalog, cards: [cards[0]],
      readPicture: async () => ({ status: "available", blob: png }) }));
    await entered;
    if (stale === "dispose") f.dispose();
    else if (stale === "project") f.ctx.savedProject = { ...saved };
    else f.ctx.slots.set("libraryQuotes", new Node("div"));
    resolve();
    await pending;
    assert.deepEqual(f.list.children, [f.sibling]);
    assert.deepEqual(f.revoked, f.allocated);
    if (stale !== "dispose") f.dispose();
  }
});

test("descriptor and seed owner are discoverable; measure only reachable fixture and filter states", async () => {
  const browser = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  assertSeedOwners(await readdir(new URL(".", import.meta.url)), await readdir(browser));
  assert.equal(region.id, seed.id);
  assert.equal(region.styleOrder, 142);
  assert.deepEqual(resolveSeedSelection([seed.id], ["z42"]), [seed.id]);
  const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z42.json", import.meta.url), "utf8"));
  assert.equal(manifest.regions.length, 11);
  assert.equal(manifest.regions.filter(r => stateHook.matches(r) && stateHook.plan(r)).length, 9);
});

test("interview attribution uses a comma and retains the complete stored citation", () => {
  const [card] = projectQuoteCards([{ ...quote, sourceKind: "offline", sourceSubtype: "interview",
    citationText: 'Reyes, Tom. "Interview with Tom Reyes." 12 Oct. 2026.' }], doc, p);
  assert.equal(card.speaker, "Speaker, Keeper");
  assert.equal(card.citationParts.before, card.citation);
  const node = renderQuoteCard(dom, "1280x800", card, { picture: "missing" });
  assert.equal(node.querySelector("[data-q30cite]").textContent, card.citation);
  const unsafe = renderQuoteCard(dom, "1280x800", card, { picture: "available", pictureUrl: "https://example.com/image" });
  assert.equal(unsafe.querySelector("[data-q30cardpic]").style.backgroundImage, undefined);
});

test("only authorized writable placement and capture affordances are bound, including used cards", async () => {
  for (const [writable, role, expected] of [[true, "producer", true], [true, "editor", true], [true, "viewer", false], [true, "researcher", false], [true, "owner", false], [false, "producer", false], [false, "editor", false]]) {
    const f = fixture(), bound = [], captured = [];
    f.ctx.savedProject = { ...saved, headerContext: { role } };
    f.ctx.edits = { writable, captureResearch: (...args) => { captured.push(args); return Promise.resolve(); } };
    f.ctx.slots.set("quotePlacement", { bind: (...args) => bound.push(args) });
    await mountLibraryQuotes(f.ctx, async () => catalog);
    assert.equal(bound.length, expected ? cards.length : 0);
    const nodes = f.list.querySelectorAll("[data-z42-card]");
    assert.equal(nodes.length, cards.length);
    for (const [index, node] of nodes.entries()) {
      const controls = node.querySelectorAll("[data-z44-capture-quote]");
      assert.equal(controls.length, expected ? 1 : 0);
      for (const button of node.querySelectorAll("button")) {
        const enabled = expected && (button.getAttribute("data-q30place") !== null || controls.includes(button));
        assert.equal(button.getAttribute("aria-disabled"), enabled ? null : "true");
        assert.equal(button.getAttribute("data-z42-unwired"), enabled ? null : "");
      }
      if (expected) {
        const [button] = controls;
        assert.equal(button.textContent, "Add quote to Stash");
        button.isConnected = true;
        button.fire("click");
        await Promise.resolve();
        assert.equal(captured.length, index + 1);
        assert.deepEqual(captured[index][0], { kind: "quote", researchProjectId: cards[index].projectId,
          itemId: cards[index].itemId, itemVersion: cards[index].itemVersion, sourceId: cards[index].sourceId });
        assert.equal(captured[index][1], false);
        assert.equal(captured[index][2].current(), true);
      }
    }
    if (expected) {
      assert.equal(bound[0][2], cards[0]);
      assert.equal(bound[0][4](), true);
      f.ctx.edits.writable = false;
      assert.equal(bound[0][4](), false);
      assert.equal(captured[0][2].current(), false);
      nodes[0].querySelector("[data-z44-capture-quote]").fire("click");
      assert.equal(captured.length, cards.length);
    }
    f.dispose();
  }
});

test("imported quote marks are plain text and do not enable placement on read-only cards", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const native = renderQuoteCard(dom, viewport, cards[0]);
    assert.equal(native.querySelector("[data-amark]"), null);
    const imported = renderQuoteCard(dom, viewport, { ...cards[0], importMark: { text: "From <Project> · 9 Aug 2025" } });
    const mark = imported.querySelector("[data-amark]");
    assert.equal(mark.textContent, "From <Project> · 9 Aug 2025");
    assert.equal(mark.getAttribute("href"), null);
    assert.equal(imported.getAttribute("data-z42-card"), native.getAttribute("data-z42-card"));
    assert.doesNotMatch(imported.textContent, /Logged/, "the mark takes the place of who logged it");
    assert.equal(imported.querySelector("[data-q30place]").getAttribute("aria-disabled"), "true");
    assert.equal(renderQuoteCard(dom, viewport, { ...cards[0], importMark: { text: "From <Project>" } }, { readOnly: true })
      .querySelector("[data-q30place]"), null);
  }
});

test("quote uses resolve saved words and boxes by project, item, use and row", () => {
  const one = { ...row, id: "first", text: "First sentence", tokens: [
    { id: "word-one", researchQuoteProvenance: provenance },
    { id: "word-two", researchQuoteProvenance: provenance },
    { id: "word-three", researchQuoteProvenance: { ...provenance, useId: "two" } },
  ], overlayEvents: [{ id: "box-one", quoteBox: { researchProjectId: p, researchQuoteId: item, researchQuoteUseId: "one" } }] };
  const two = { ...row, id: "second", text: "Second sentence", tokens: [], overlayEvents: [
    { id: "box-three", quoteBox: { researchProjectId: p, researchQuoteId: item, researchQuoteUseId: "three" } },
    { id: "foreign", quoteBox: { researchProjectId: other, researchQuoteId: item, researchQuoteUseId: "four" } },
    { id: "other-item", quoteBox: { researchProjectId: p, researchQuoteId: second, researchQuoteUseId: "five" } },
  ] };
  const model = { activeDraft: { blocks: [one, two] }, stash: [{ rows: [row] }] };
  const [card] = projectQuoteCards([quote], model, p);
  const choices = quoteUseChoices(model, card);
  assert.deepEqual(choices.map(choice => [choice.use.useId, choice.label, choice.excerpt]), [
    ["one", "Use 1 · row 1", "First sentence"], ["two", "Use 2 · row 1", "First sentence"],
    ["three", "Use 3 · row 2", "Second sentence"],
  ]);
  assert.equal(card.useCount, choices.length);
  assert.deepEqual(quoteUseTarget(model, card, choices[0].use), { rowId: "first", eventId: "box-one", tokenId: "word-one" });
  assert.deepEqual(quoteUseTarget(model, card, choices[1].use), { rowId: "first", eventId: undefined, tokenId: "word-three" });
  assert.deepEqual(quoteUseTarget(model, card, choices[2].use), { rowId: "second", eventId: "box-three", tokenId: undefined });
  assert.equal(quoteUseTarget(model, card, { rowId: "second", useId: "one" }), null);
  assert.equal(quoteUseTarget({ activeDraft: { blocks: [two] } }, card, choices[0].use), null);
  assert.equal(quoteUseTarget(model, card, { rowId: "second", useId: "four" }), null);
  const legacy = { activeDraft: { blocks: [{ ...two, overlayEvents: [
    { id: "legacy-box", quoteBox: { researchQuoteId: item } },
  ] }] } };
  assert.deepEqual(quoteUseChoices(legacy, card), []);
  const [legacyCard] = projectQuoteCards([quote], legacy, p, true);
  assert.equal(quoteUseTarget(legacy, legacyCard, legacyCard.uses[0]).eventId, "legacy-box");

  const scroller = { scrollTop: 0, getBoundingClientRect: () => ({ top: 10 }) };
  const box = new Node("button"), word = new Node("span"), band = new Node("div"), root = new Node("div");
  for (const [node, attr, id] of [[band, "data-rowband", "first"], [box, "data-z33-card", "box-one"], [word, "data-w", "word-three"]]) {
    node.setAttribute(attr, id);
    node.closest = () => scroller;
    node.getBoundingClientRect = () => ({ top: 200 });
  }
  band.append(box, word);
  root.append(band);
  let flashes = 0;
  const timers = { setTimeout: fn => fn() };
  box.animate = word.animate = () => { flashes++; };
  assert.equal(jumpToQuoteUse(root, model, card, choices[0].use, timers), box);
  assert.equal(jumpToQuoteUse(root, model, card, choices[1].use, timers), word);
  assert.equal(jumpToQuoteUse(root, model, card, choices[2].use, timers), null);
  assert.equal(flashes, 2);
  assert.equal(scroller.scrollTop, 200);
});

test("only used quote controls with a real navigation binding become enabled, including read-only cards", () => {
  for (const viewport of ["1280x800", "1024x768"]) for (const readOnly of [true, false]) {
    const calls = [];
    const uses = { open: (...args) => calls.push(args) };
    const node = renderQuoteCard(dom, viewport, cards[0], { uses, readOnly });
    const pill = node.querySelector("[data-q30used]");
    assert.equal(pill.getAttribute("aria-disabled"), null);
    assert.equal(pill.getAttribute("data-z42-unwired"), null);
    assert.equal(pill.getAttribute("aria-label"), "Used once. Go to it in the script");
    assert.equal(pill.fire("click").prevented, true);
    assert.deepEqual(calls, [[node, pill, cards[0]]]);
    assert.equal(node.querySelector("[data-q30place]") === null, readOnly);
    const unused = renderQuoteCard(dom, viewport, cards[1], { uses, readOnly });
    assert.equal(unused.querySelector("[data-q30used]"), null);
    const multi = renderQuoteCard(dom, viewport, { ...cards[0], useCount: 2 }, { uses, readOnly });
    const many = multi.querySelector("[data-q30used]");
    assert.equal(many.getAttribute("aria-haspopup"), "menu");
    assert.equal(many.getAttribute("aria-expanded"), "false");
  }
});
