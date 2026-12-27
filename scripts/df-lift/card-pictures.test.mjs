import assert from "node:assert/strict";
import { test } from "node:test";
import { createCardPictures } from "../../packages/project-service-host/browser/next/card-pictures.js";

const body = { timelineProjectId: "p", payloadId: "x", action: "frame", frame: 5 };
const png = (type = "image/png") => new Response(new Blob([new Uint8Array([1, 2, 3])]), { headers: { "Content-Type": type } });
const fakeDecode = async () => true; // Synthetic transport bytes, not a real raster.
const dataUrl = (type = "image/png") => `data:${type};base64,AQID`;

test("posts the saved occurrence once with the verified headers and returns a data URL", async () => {
  const calls = [];
  const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) },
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
  const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1", "X-VERA-CSRF": "t" },
    request: async (_, init) => { seen = init.headers; return png("image/webp"); } });
  assert.equal(await pictures.load("/authoring/research-media", body), dataUrl("image/webp"));
  assert.deepEqual(seen, { "X-VERA-Authoring": "1", "X-VERA-CSRF": "t", "Content-Type": "application/json" });
});

test("accepts only png, jpeg and webp; everything else is null", async () => {
  for (const [type, ok] of [["image/png", true], ["image/jpeg", true], ["image/webp; charset=binary", true],
    ["image/svg+xml", false], ["image/gif", false], ["text/html", false], ["application/json", false], ["", false]]) {
    const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1" }, request: async () => png(type) });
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
    const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1" }, request: async () => reply() });
    assert.equal(await pictures.load("/authoring/research-media", body), null);
  }
});

test("a denied frame releases its unread response before the picture settles", async () => {
  const denied = Response.json({ error: "action_not_allowed" }, { status: 403 });
  const pictures = createCardPictures({ decode: fakeDecode, headers: {}, request: async () => denied });
  assert.equal(await pictures.load("/authoring/research-media", body), null);
  assert.ok(denied.bodyUsed, "do not leave the frame read pending until its abort timer");
});

test("a timeout resolves to null", async () => {
  const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1" }, timeoutMs: 10,
    request: (_, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) });
  assert.equal(await pictures.load("/authoring/research-media", body), null);
});

test("rejects paths outside the authoring host and non-object bodies without a request", async () => {
  let calls = 0;
  const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1" }, request: async () => { calls++; return png(); } });
  for (const path of ["https://example.com/authoring/research-media", "//evil/authoring/x", "/next/x", "/authoring/../x"]) {
    assert.equal(await pictures.load(path, body), null, path);
  }
  assert.equal(await pictures.load("/authoring/research-media", null), null);
  assert.equal(calls, 0);
});

test("a large picture is encoded whole", async () => {
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
  const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1" },
    request: async () => new Response(bytes, { headers: { "Content-Type": "image/jpeg" } }) });
  assert.equal(await pictures.load("/authoring/research-media", body),
    "data:image/jpeg;base64," + Buffer.from(bytes).toString("base64"));
});

test("dispose aborts pending requests, drops the cache and refuses later loads", async () => {
  const signals = [];
  let release;
  const pictures = createCardPictures({ decode: fakeDecode, headers: { "X-VERA-Authoring": "1" },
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

const pictureBase = "/authoring/research/00000000-0000-4000-8000-000000000001/projects/00000000-0000-4000-8000-000000000002/clips/00000000-0000-4000-8000-000000000003/picture";
const picturePath = pictureBase + "?version=2";

test("versioned picture GET uses the same verified headers and caches per exact path and method", async () => {
  const calls = [];
  const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64), "X-VERA-CSRF": "t" };
  const pictures = createCardPictures({ decode: fakeDecode, headers, request: async (path, init) => { calls.push({ path, init }); return png(); } });
  assert.deepEqual(await Promise.all([pictures.loadClipPicture(picturePath), pictures.loadClipPicture(picturePath)]),
    [dataUrl(), dataUrl()]);
  assert.equal(await pictures.loadClipPicture(picturePath), dataUrl());
  assert.equal(calls.length, 1);
  const { path, init } = calls[0];
  assert.equal(path, picturePath);
  assert.equal(init.method, "GET");
  assert.deepEqual(init.headers, headers);
  assert.equal(Object.hasOwn(init, "body"), false);
  assert.equal(init.credentials, "same-origin");
  assert.equal(init.cache, "no-store");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(await pictures.loadClipPicture(pictureBase + "?version=3"), dataUrl());
  assert.equal(await pictures.load(pictureBase, body), dataUrl());
  assert.deepEqual(calls.map(call => [call.path, call.init.method]),
    [[picturePath, "GET"], [pictureBase + "?version=3", "GET"], [pictureBase, "POST"]]);
  assert.equal(await pictures.load(picturePath, body), null, "POST still rejects query paths");
  assert.equal(calls.length, 3);
});

test("GET refuses malformed identity, version or unrelated path before any request", async () => {
  let calls = 0;
  const pictures = createCardPictures({ decode: fakeDecode, headers: {}, request: async () => { calls++; return png(); } });
  for (const bad of [null, 2, pictureBase, pictureBase + "?version=0", pictureBase + "?version=02",
    pictureBase + "?version=-2", pictureBase + "?version=1.5", pictureBase + "?version=2e0",
    pictureBase + "?version=9007199254740992", picturePath + "&version=2", picturePath + "&x=1",
    picturePath + "#x", picturePath + "\n", picturePath + " ", "https://example.test" + picturePath,
    "//example.test" + picturePath, "/authoring/research-media?version=2",
    picturePath.replace("00000000-0000-4000-8000-000000000001", "../x"),
    picturePath.replace("00000000-0000-4000-8000-000000000002", "not-a-uuid"),
    picturePath.replace("00000000-0000-4000-8000-000000000003", "not-a-uuid")]) {
    assert.equal(await pictures.loadClipPicture(bad), null, String(bad));
  }
  assert.equal(calls, 0);
});

test("GET shares image validation, denied-body cancellation and cached null results", async () => {
  const replies = [
    ...[403, 404, 409, 503].map(status => [new Response("denied", { status, headers: { "Content-Type": "image/png" } }), null]),
    [png("image/svg+xml"), null], [png("text/html"), null], [png("image/jpeg"), dataUrl("image/jpeg")],
    [png("image/webp; charset=binary"), dataUrl("image/webp")],
    [new Response(new Blob([]), { headers: { "Content-Type": "image/png" } }), null],
  ];
  for (const [reply, expected] of replies) {
    let calls = 0;
    const pictures = createCardPictures({ decode: fakeDecode, headers: {}, request: async () => { calls++; return reply; } });
    assert.equal(await pictures.loadClipPicture(picturePath), expected);
    assert.equal(await pictures.loadClipPicture(picturePath), expected);
    assert.equal(calls, 1);
    assert.ok(reply.bodyUsed);
  }
  const pictures = createCardPictures({ decode: fakeDecode, headers: {}, request: async () => { throw new TypeError("redirect or network failure"); } });
  assert.equal(await pictures.loadClipPicture(picturePath), null);
});

test("GET observes timeout and disposal, including late responses", async () => {
  const timed = createCardPictures({ decode: fakeDecode, headers: {}, timeoutMs: 10,
    request: (_, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) });
  assert.equal(await timed.loadClipPicture(picturePath), null);
  let release, signal;
  const pictures = createCardPictures({ decode: fakeDecode, headers: {}, request: (_, init) => {
    signal = init.signal;
    return new Promise(resolve => { release = () => resolve(png()); });
  } });
  const pending = pictures.loadClipPicture(picturePath);
  pictures.dispose();
  assert.equal(signal.aborted, true);
  release();
  assert.equal(await pending, null);
  assert.equal(await pictures.loadClipPicture(picturePath), null);
});

test("failed or rejected decode is cached for both POST and GET", async () => {
  for (const reject of [false, true]) {
    let requests = 0, decodes = 0;
    const pictures = createCardPictures({
      headers: {}, request: async () => { requests++; return png(); },
      decode: async () => { decodes++; if (reject) throw new Error("bad raster"); return false; },
    });
    try {
      for (const load of [() => pictures.load("/authoring/research-media", body),
        () => pictures.loadClipPicture(picturePath)]) {
        assert.deepEqual(await Promise.all([load(), load()]), [null, null]);
        assert.equal(await load(), null);
      }
      assert.equal(requests, 2);
      assert.equal(decodes, 2);
    } finally { pictures.dispose(); }
  }
});

test("only successful nonempty allowed replies reach the decoder, with normalized MIME", async () => {
  for (const load of [p => p.load("/authoring/research-media", body), p => p.loadClipPicture(picturePath)]) {
    for (const [reply, expected] of [
      [png("image/webp; charset=binary"), dataUrl("image/webp")],
      [png("image/svg+xml"), null],
      [new Response("denied", { status: 403, headers: { "Content-Type": "image/png" } }), null],
      [new Response(null, { headers: { "Content-Type": "image/png" } }), null],
    ]) {
      const decoded = [];
      const pictures = createCardPictures({ headers: {}, request: async () => reply,
        decode: async blob => { decoded.push(blob.type); return true; } });
      try {
        assert.equal(await load(pictures), expected);
        assert.deepEqual(decoded, expected ? ["image/webp"] : []);
      } finally { pictures.dispose(); }
    }
  }
});

test("dispose and timeout settle a pending decoder without waiting for its result", { timeout: 3000 }, async () => {
  for (const load of [p => p.load("/authoring/research-media", body), p => p.loadClipPicture(picturePath)]) {
    for (const timeout of [false, true]) {
      let start, release, signal;
      const started = new Promise(resolve => { start = resolve; });
      const decoding = new Promise(resolve => { release = resolve; });
      const pictures = createCardPictures({ headers: {}, timeoutMs: timeout ? 50 : 5000,
        request: async (_, init) => { signal = init.signal; return png(); },
        decode: () => { start(); return decoding; } });
      try {
        const pending = load(pictures);
        assert.equal(await Promise.race([started.then(() => "decoding"), pending.then(() => "settled")]), "decoding");
        if (!timeout) pictures.dispose();
        assert.equal(await pending, null);
        assert.equal(signal.aborted, true);
        release(true);
        await decoding;
        assert.equal(await load(pictures), null, "late success cannot revive the cached picture");
      } finally { release(true); pictures.dispose(); }
    }
  }
});

test("dispose during post-decode byte conversion cannot publish a data URL", { timeout: 3000 }, async () => {
  for (const load of [p => p.load("/authoring/research-media", body), p => p.loadClipPicture(picturePath)]) {
    let start, release;
    const started = new Promise(resolve => { start = resolve; });
    const bytes = new Promise(resolve => { release = () => resolve(new Uint8Array([1, 2, 3]).buffer); });
    const response = png();
    const blob = await response.blob();
    blob.arrayBuffer = () => { start(); return bytes; };
    response.blob = async () => blob;
    const pictures = createCardPictures({ headers: {}, decode: fakeDecode, request: async () => response });
    try {
      const pending = load(pictures);
      await started;
      pictures.dispose();
      release();
      assert.equal(await pending, null);
    } finally { release(); pictures.dispose(); }
  }
});
