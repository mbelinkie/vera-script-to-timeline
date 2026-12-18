import assert from "node:assert/strict";
import { test } from "node:test";
import { createCardPictures } from "../../packages/project-service-host/browser/next/card-pictures.js";

const body = { timelineProjectId: "p", payloadId: "x", action: "frame", frame: 5 };
const png = (type = "image/png") => new Response(new Blob([new Uint8Array([1, 2, 3])]), { headers: { "Content-Type": type } });
const dataUrl = (type = "image/png") => `data:${type};base64,AQID`;

test("posts the saved occurrence once with the verified headers and returns a data URL", async () => {
  const calls = [];
  const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) },
    request: async (path, init) => { calls.push({ path, init }); return png(); } });
  const [a, b] = await Promise.all([pictures.load("/authoring/research-media", body),
    pictures.load("/authoring/research-media", { ...body })]);
  assert.equal(a, dataUrl(), "the exact bytes and type");
  assert.equal(b, a, "deduped while pending");
  assert.equal(await pictures.load("/authoring/research-media", body), a, "cached afterwards");
  assert.equal(calls.length, 1);
  const { path, init } = calls[0];
  assert.equal(path, "/authoring/research-media");
  assert.equal(init.method, "POST");
  assert.deepEqual(init.headers, { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64),
    "Content-Type": "application/json" });
  assert.equal(init.credentials, "same-origin");
  assert.equal(init.cache, "no-store");
  assert.equal(init.redirect, "error");
  assert.deepEqual(JSON.parse(init.body), body);
  assert.ok(init.signal instanceof AbortSignal);
});

test("account mode forwards the CSRF header exactly", async () => {
  let seen;
  const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1", "X-VERA-CSRF": "t" },
    request: async (_, init) => { seen = init.headers; return png("image/webp"); } });
  assert.equal(await pictures.load("/authoring/research-media", body), dataUrl("image/webp"));
  assert.deepEqual(seen, { "X-VERA-Authoring": "1", "X-VERA-CSRF": "t", "Content-Type": "application/json" });
});

test("accepts only png, jpeg and webp; everything else is null", async () => {
  for (const [type, ok] of [["image/png", true], ["image/jpeg", true], ["image/webp; charset=binary", true],
    ["image/svg+xml", false], ["image/gif", false], ["text/html", false], ["application/json", false], ["", false]]) {
    const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1" }, request: async () => png(type) });
    const result = await pictures.load("/authoring/research-media", body);
    assert.equal(result, ok ? dataUrl(type.split(";")[0]) : null, type);
  }
});

test("denied, changed, unconfigured, errors and empty bodies resolve to null", async () => {
  const replies = [
    () => new Response(null, { status: 403, headers: { "Content-Type": "image/png" } }),
    () => Response.json({ error: "research_pin_changed" }, { status: 409 }),
    () => Response.json({ error: "research_media_unconfigured" }, { status: 404 }),
    () => new Response(null, { status: 503 }),
    () => new Response(new Blob([]), { headers: { "Content-Type": "image/png" } }),
    () => { throw new TypeError("network"); },
    () => Promise.reject(new Error("boom")),
  ];
  for (const reply of replies) {
    const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1" }, request: async () => reply() });
    assert.equal(await pictures.load("/authoring/research-media", body), null);
  }
});

test("a denied frame releases its unread response before the picture settles", async () => {
  const denied = Response.json({ error: "action_not_allowed" }, { status: 403 });
  const pictures = createCardPictures({ headers: {}, request: async () => denied });
  assert.equal(await pictures.load("/authoring/research-media", body), null);
  assert.ok(denied.bodyUsed, "do not leave the frame read pending until its abort timer");
});

test("a timeout resolves to null", async () => {
  const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1" }, timeoutMs: 10,
    request: (_, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) });
  assert.equal(await pictures.load("/authoring/research-media", body), null);
});

test("rejects paths outside the authoring host and non-object bodies without a request", async () => {
  let calls = 0;
  const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1" }, request: async () => { calls++; return png(); } });
  for (const path of ["https://example.com/authoring/research-media", "//evil/authoring/x", "/next/x", "/authoring/../x"]) {
    assert.equal(await pictures.load(path, body), null, path);
  }
  assert.equal(await pictures.load("/authoring/research-media", null), null);
  assert.equal(calls, 0);
});

test("a large picture is encoded whole", async () => {
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
  const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1" },
    request: async () => new Response(bytes, { headers: { "Content-Type": "image/jpeg" } }) });
  assert.equal(await pictures.load("/authoring/research-media", body),
    "data:image/jpeg;base64," + Buffer.from(bytes).toString("base64"));
});

test("dispose aborts pending requests, drops the cache and refuses later loads", async () => {
  const signals = [];
  let release;
  const pictures = createCardPictures({ headers: { "X-VERA-Authoring": "1" },
    request: (path, init) => {
      signals.push(init.signal);
      if (path.endsWith("done")) return Promise.resolve(png());
      return new Promise(resolve => { release = () => resolve(png()); });
    } });
  assert.equal(await pictures.load("/authoring/done", body), dataUrl());
  const pending = pictures.load("/authoring/pending", body);
  pictures.dispose();
  assert.equal(signals[1].aborted, true);
  release();
  assert.equal(await pending, null, "a late reply after dispose yields no picture");
  assert.equal(await pictures.load("/authoring/done", body), null);
  assert.equal(signals.length, 2);
});

test("readProject hands out exactly the verified headers it read with, only when asked", async () => {
  const { readProject } = await import("../../packages/project-service-host/browser/next/read-project.js");
  const projectId = "00000000-0000-4000-8000-000000000001";
  const digest = "sha256:" + "a".repeat(64);
  const document = { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } };
  const replies = {
    "/authoring/account": [404, { mode: "local" }],
    [`/authoring/projects/${projectId}`]: [200, { project: { projectId, title: "T" } }],
    [`/authoring/projects/${projectId}/document`]: [200, { projectId, revision: 3, digest, document }],
  };
  const seen = [];
  const request = async (path, init) => { seen.push(init.headers); const [status, body] = replies[path]; return Response.json(body, { status }); };
  const proof = "b".repeat(64);
  const plain = await readProject(projectId, proof, request);
  assert.equal(Object.hasOwn(plain, "pictureHeaders"), false);
  const withPictures = await readProject(projectId, proof, request, { includePictureHeaders: true });
  assert.deepEqual(withPictures.pictureHeaders, { "X-VERA-Authoring": "1", "X-VERA-Session": proof });
  assert.deepEqual(withPictures.pictureHeaders, seen.at(-1));
  withPictures.pictureHeaders["X-VERA-Session"] = "x";
  assert.notEqual(seen.at(-1)["X-VERA-Session"], "x");
});
