import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { loadRegions } from "./region-index.mjs";
import { createRegionRuntime } from "../../packages/project-service-host/browser/next/region-runtime.js";

// Exercise the actual browser schema import with a synthetic public schema,
// without a server, network, or changes to the production model.
const schema = { revision: "fixture-rev", values: { properties: { country: { enum: ["otis"] } } },
  automatic: { countries: ["Otis"], top: { otis: "Top" }, bottom: { otis: "Bottom" } } };
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "/ev24-lower-third-schema.js") {
    return { url: "data:text/javascript," + encodeURIComponent("export default " + JSON.stringify(schema)), shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });
let regions;
try {
  globalThis.window = {};
  regions = await loadRegions();
} finally {
  delete globalThis.window;
  hook.deregister();
}

const ids = ["z40-library", "z41-library-footage", "z42-quotes", "z43-library-states",
  "z44-stash", "z45-comments", "z70-dark-panel", "z72-lower-third"];
const owned = ids.map(id => {
  const region = regions.find(region => region.id === id);
  assert.ok(region, id);
  return region;
});
function receipt({ role = "producer", footage = "available", status = "healthy", counts = [0, 1, 2],
  stash = "populated", music = true, lowerThird = "matched" } = {}) {
  const blocks = [];
  if (lowerThird !== "absent") {
    blocks.push({
      id: "row", type: "narration", text: "Saved words",
      tokens: [{ id: "first", startOffset: 0, endOffset: 5 }, { id: "last", startOffset: 6, endOffset: 11 }],
      primaryVisualSequence: { slots: [{ id: "primary", kind: "content", boundaryBefore: { kind: "row_start" },
        payload: { kind: "visual", pictureKind: "image", payloadId: "still" } }] },
      overlayEvents: [{
        id: "event", payload: { kind: "visual", pictureKind: "graphic", payloadId: "payload",
          source: { kind: "graphic_revision", graphicId: "graphic", revisionId: "graphic-rev" } },
        timing: { kind: "timed", start: { kind: "word", anchor: { blockId: "row", tokenId: "first" } },
          end: { kind: "audible_word_end", anchor: { blockId: "row", tokenId: "last" } } },
        lowerThird: { templateRevision: lowerThird === "mismatch" ? "older-rev" : "fixture-rev", values: { country: "otis" } },
      }],
    });
    if (lowerThird === "multiple") {
      const second = structuredClone(blocks[0].overlayEvents[0]);
      second.id = "second"; second.payload.payloadId = "second-payload";
      blocks[0].overlayEvents.push(second);
    }
  }
  return {
    headerContext: { role }, libraryStatus: status,
    libraryFootage: { status: footage, cards: counts.map((scriptCount, index) => ({ clipId: String(index), scriptCount })) },
    head: { document: { schemaVersion: "script-document/v2", activeDraft: { blocks },
      stash: stash === "invalid" ? {} : stash === "empty" ? [] : [{ rows: [{ id: "stashed", text: "Saved note" }] }],
      rowAudioSpans: music ? [{ id: "cue", role: "music" }] : [{ id: "ambience", role: "ambience" }],
    } },
  };
}
const library = ids.slice(0, 3);
const eligible = (query, savedProject) => owned.filter(region =>
  region.shouldLoadStyles({ params: new URLSearchParams(query), savedProject })).map(region => region.id);

test("real descriptors follow role, side state, authorized catalog and Stash projection", () => {
  for (const [query, saved, expected] of [
    ["", receipt(), library],
    ["z11-state=unknown", receipt(), library],
    ["z11-state=role-viewer", receipt(), library],
    ["z11-state=stash", receipt(), ["z44-stash"]],
    ["z11-state=stash", receipt({ role: "editor", stash: "empty" }), ["z44-stash"]],
    ["z11-state=stash", receipt({ stash: "invalid" }), []],
    ["z11-state=stash&stash-view=script", receipt(), []],
    ["z11-state=comments", receipt(), ["z45-comments"]],
    ["z11-state=stash", receipt({ role: "viewer" }), library],
    ["z11-state=comments", receipt({ role: "viewer" }), library],
    ["", receipt({ status: "empty", counts: [] }), [...library, "z43-library-states"]],
    ["", receipt({ status: "media", footage: "unavailable" }), ["z40-library", "z42-quotes", "z43-library-states"]],
    ["", receipt({ status: "unknown", footage: "unavailable" }), ["z40-library", "z42-quotes"]],
    ["z11-state=comments", receipt({ status: "empty" }), ["z45-comments"]],
    ["z11-state=stash", undefined, []],
  ]) assert.deepEqual(eligible(query, saved), expected, query + " " + saved?.headerContext.role);
});

test("real floating descriptors distinguish shared shell from inline mismatch alert", () => {
  for (const [query, saved, expected] of [
    ["float=music", receipt(), [...library, "z70-dark-panel"]],
    ["float=music", receipt({ music: false }), library],
    ["float=history", receipt(), library],
    ["float=lower-third", receipt(), [...library, "z70-dark-panel", "z72-lower-third"]],
    ["float=lower-third", receipt({ lowerThird: "absent" }), library],
    ["float=lower-third", receipt({ lowerThird: "multiple" }), library],
    ["float=lower-third", receipt({ role: "viewer" }), library],
    ["float=lower-third", receipt({ lowerThird: "mismatch" }), [...library, "z72-lower-third"]],
    ["", receipt({ lowerThird: "mismatch" }), [...library, "z72-lower-third"]],
    ["float=music", receipt({ lowerThird: "mismatch" }), [...library, "z70-dark-panel", "z72-lower-third"]],
    ["z11-state=stash&float=music", receipt(), ["z44-stash", "z70-dark-panel"]],
    ["z11-state=comments&float=lower-third", receipt(), ["z45-comments", "z70-dark-panel", "z72-lower-third"]],
  ]) assert.deepEqual(eligible(query, saved), expected, query + " " + saved.headerContext.role);
});

// Use the actual descriptor registry and runtime, but a minimal link DOM.
// The fake mount only isolates CSS testing from browser rendering.
function fixture(query = "") {
  const links = [], requests = [], settled = new WeakSet();
  const insert = (link, index) => { requests.push(link.href.slice(2)); links.splice(index, 0, link); };
  const params = new URLSearchParams(query);
  const document = {
    createElement() {
      const link = new EventTarget();
      link.before = next => insert(next, links.indexOf(link));
      link.after = next => insert(next, links.indexOf(link) + 1);
      link.remove = () => links.splice(links.indexOf(link), 1);
      return link;
    },
    head: { append: link => insert(link, links.length),
      querySelector: selector => links.find(link => selector === 'link[href="' + link.href + '"]') },
  };
  const runtime = createRegionRuntime({ document, params, compact: new EventTarget() },
    owned.map(region => ({ ...region, mount() {} })));
  runtime.prepare();
  const paths = () => links.map(link => link.href.slice(2));
  const settle = async promise => {
    for (const link of links) if (!settled.has(link)) {
      settled.add(link);
      link.dispatchEvent(new Event("load"));
    }
    await promise;
  };
  const load = async saved => {
    await settle(runtime.loadBaseStyles(saved));
    await settle(runtime.loadStateStyles(saved));
    await runtime.mount(saved);
    runtime.dispose();
  };
  return { params, paths, requests, load };
}
const controls = ["quotes", "footage", "default"].map(name => "z40-library-controls-" + name + ".generated.css");
const footage = ["used-multiple-default", "used-single-plain-default", "unlabeled-plain-default"].map(name => "z41-footage-" + name + ".generated.css");
const quotes = ["used", "unavailable"].map(name => "z42-quote-article-" + name + ".generated.css");
const libraryFiles = [
  "z40-library-shell.generated.css", "z40-library-header.generated.css", "z40-library-controls-base.generated.css",
  ...controls, "z40-library-quotes-list.generated.css", "z40-library-footage-list.generated.css", "z40-library.css",
  "z41-footage-base.generated.css", ...footage, "z42-quote-base.generated.css", ...quotes,
];
const stashBase = "z44-stash-base.generated.css", stashEmpty = "z44-stash-empty.generated.css",
  stashPopulated = "z44-stash-populated.generated.css", stashHand = "z44-stash.css";
const commentsFiles = ["z45-comments-header.generated.css", "z45-comments-list.generated.css", "z45-comments.css"];
const floatFiles = ["z70-floating-shell.generated.css", "z70-side-shell.generated.css", "z70-side-header.generated.css", "z70-dark-panel.css"];
const lowerFiles = ["z72-fields-base.generated.css", "z72-template-missing.generated.css"];

test("cold CSS link and family delta sets match visible real owners", async () => {
  for (const [query, saved, expected] of [
    ["", receipt(), libraryFiles],
    ["z11-state=stash", receipt(), [stashBase, stashPopulated, stashHand]],
    ["z11-state=stash", receipt({ stash: "empty" }), [stashBase, stashEmpty, stashHand]],
    ["z11-state=comments", receipt(), commentsFiles],
    ["float=music", receipt(), [...libraryFiles, ...floatFiles]],
    ["float=history", receipt(), libraryFiles],
    ["float=lower-third", receipt(), [...libraryFiles, ...floatFiles, ...lowerFiles]],
    ["float=lower-third", receipt({ lowerThird: "mismatch" }), [...libraryFiles, ...lowerFiles]],
    ["", receipt({ counts: [], status: "empty" }), [...libraryFiles.filter(file => !footage.includes(file)), "z43-empty.generated.css", "z43-media.generated.css"]],
    ["", receipt({ footage: "unavailable", status: "media" }), [...libraryFiles.filter(file => !file.startsWith("z41-")), "z43-empty.generated.css", "z43-media.generated.css"]],
  ]) {
    const f = fixture(query);
    await f.load(saved);
    assert.deepEqual(f.paths(), expected, query);
    assert.equal(f.requests.length, expected.length);
  }
});

test("real descriptor remounts add missing bases and deltas once in cascade order", async () => {
  const f = fixture("z11-state=stash");
  await f.load(receipt({ stash: "empty" }));
  await f.load(receipt());
  f.params.set("z11-state", "default");
  await f.load(receipt());
  f.params.set("z11-state", "comments");
  f.params.set("float", "lower-third");
  await f.load(receipt());
  const expected = [...libraryFiles, stashBase, stashPopulated, stashEmpty, stashHand,
    ...commentsFiles, ...floatFiles, ...lowerFiles];
  assert.deepEqual(f.paths(), expected);
  const prior = [...f.requests];
  await f.load(receipt());
  assert.deepEqual(f.requests, prior);
  assert.deepEqual(f.paths(), expected);
  assert.equal(new Set(prior).size, expected.length);
});
