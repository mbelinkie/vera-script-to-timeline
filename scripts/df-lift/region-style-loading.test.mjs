/* global URLSearchParams, EventTarget, structuredClone */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { styleDocument, tick } from "./region-style-fixture.mjs";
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
  const resolved = nextResolve(specifier, context);
  // lift.test.mjs imports all pure tests in one process; earlier tests may
  // already have loaded the Node (unknown-schema) descriptors. Give just the
  // two schema-dependent descriptors and their schema a separate module URL.
  if (/(?:96-z70-dark-panel\.region|98-z72-lower-third\.region|z72-pinned-schema)\.js$/.test(resolved.url)) {
    return { ...resolved, url: resolved.url + "?region-style-fixture" };
  }
  return resolved;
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
  "z44-stash", "z45-comments", "z60-read-only-note", "z62-history", "z70-dark-panel", "z72-lower-third"];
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
  const researchProjectId = "00000000-0000-4000-8000-000000000010";
  const cards = counts.map((scriptCount,index) => {
    const clipId = "00000000-0000-4000-8000-" + String(index+20).padStart(12,"0");
    for (let use = 0; use < scriptCount; use++) blocks.push({id:"use-"+index+"-"+use,type:"visual_only",
      payload:{kind:"visual",pictureKind:"image",researchClip:{researchProjectId,clipId}}});
    return {projectId:researchProjectId,clipId,scriptCount};
  });
  return {
    headerContext: { role }, libraryStatus: status,
    libraryFootage: { status: footage, cards },
    head: { document: { schemaVersion: "script-document/v2", activeDraft: { blocks },
      stash: stash === "invalid" ? {} : stash === "empty" ? [] : [{ rows: [{ id: "stashed", text: "Saved note" }] }],
      rowAudioSpans: music ? [{ id: "cue", role: "music" }] : [{ id: "ambience", role: "ambience" }],
    } },
  };
}
const library = ids.slice(0, 3);
// Normal writable entry can open the lower-third panel without navigating or
// remounting regions. Its shared shell, fields and missing-template CSS must
// already be available, even when no lower third has been placed yet.
const writableFloats = ["z70-dark-panel", "z72-lower-third"];
const eligible = (query, savedProject) => owned.filter(region =>
  region.shouldLoadStyles({ params: new URLSearchParams(query), savedProject })).map(region => region.id);

test("real descriptors follow role, side state, authorized catalog and Stash projection", () => {
  for (const [query, saved, expected] of [
    ["", receipt(), [...library, ...writableFloats]],
    ["panel=unknown", receipt(), [...library, ...writableFloats]],
    ["panel=role-viewer", receipt(), [...library, ...writableFloats]],
    ["panel=stash", receipt(), ["z44-stash", ...writableFloats]],
    ["panel=stash", receipt({ role: "editor", stash: "empty" }), ["z44-stash", ...writableFloats]],
    ["panel=stash", receipt({ stash: "invalid" }), writableFloats],
    ["panel=stash&stash-view=script", receipt(), writableFloats],
    ["panel=comments", receipt(), ["z45-comments", ...writableFloats]],
    ["panel=stash", receipt({ role: "viewer" }), ["z44-stash", "z60-read-only-note"]],
    ["panel=comments", receipt({ role: "viewer" }), ["z45-comments", "z60-read-only-note"]],
    ["", receipt({ role: "researcher" }), [...library, "z60-read-only-note"]],
    ["panel=stash", receipt({ role: "researcher" }), ["z44-stash", "z60-read-only-note"]],
    ["panel=comments", receipt({ role: "researcher" }), ["z45-comments", "z60-read-only-note"]],
    ["panel=stash", receipt({ role: "unknown" }), library],
    ["panel=comments", receipt({ role: null }), library],
    ["", receipt({ status: "empty", counts: [] }), [...library, "z43-library-states", ...writableFloats]],
    ["", receipt({ status: "media", footage: "unavailable" }), ["z40-library", "z42-quotes", "z43-library-states", ...writableFloats]],
    ["", receipt({ status: "unknown", footage: "unavailable" }), ["z40-library", "z42-quotes", ...writableFloats]],
    ["panel=comments", receipt({ status: "empty" }), ["z45-comments", ...writableFloats]],
    ["panel=stash", undefined, []],
  ]) assert.deepEqual(eligible(query, saved), expected, query + " " + saved?.headerContext.role);
});

test("real floating descriptors distinguish shared shell from inline mismatch alert", () => {
  for (const [query, saved, expected] of [
    ["float=music", receipt(), [...library, "z70-dark-panel"]],
    ["float=music", receipt({ music: false }), library],
    ["float=history", receipt(), [...library, "z62-history"]],
    ["float=lower-third", receipt(), [...library, "z70-dark-panel", "z72-lower-third"]],
    ["float=lower-third", receipt({ lowerThird: "absent" }), library],
    ["float=lower-third", receipt({ lowerThird: "multiple" }), library],
    ["float=lower-third", receipt({ role: "viewer" }), [...library, "z60-read-only-note"]],
    ["float=history", receipt({ role: "researcher" }), [...library, "z60-read-only-note", "z62-history"]],
    ["float=lower-third", receipt({ lowerThird: "mismatch" }), [...library, "z72-lower-third"]],
    ["", receipt({ lowerThird: "mismatch" }), [...library, ...writableFloats]],
    ["", receipt({ lowerThird: "absent" }), [...library, ...writableFloats]],
    ["", receipt({ role: "editor", lowerThird: "absent" }), [...library, ...writableFloats]],
    ["", receipt({ role: "viewer", lowerThird: "mismatch" }), [...library, "z60-read-only-note"]],
    ["float=music", receipt({ lowerThird: "mismatch" }), [...library, "z70-dark-panel", "z72-lower-third"]],
    ["panel=stash&float=music", receipt(), ["z44-stash", "z70-dark-panel"]],
    ["panel=comments&float=lower-third", receipt(), ["z45-comments", "z70-dark-panel", "z72-lower-third"]],
  ]) assert.deepEqual(eligible(query, saved), expected, query + " " + saved.headerContext.role);
});

// Use actual descriptors and the aggregate CSSOM, isolating only mounting.
function fixture(query = "") {
  const document = styleDocument(), params = new URLSearchParams(query);
  const runtime = createRegionRuntime({ document, params, compact: new EventTarget() },
    owned.map(region => ({ ...region, mount() {} })));
  runtime.prepare();
  const paths = () => (document.css ?? "").split("\n").filter(Boolean).map(rule => rule.slice(1,-3));
  const requests = document.requests;
  const settle = async promise => {
    await tick();
    for (const file of [...document.pending.keys()]) document.finish(file,{css:"."+file+" {}"});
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
const footage = ["used-multiple-default", "used-single-default", "unused-default"].map(name => "z41-footage-" + name + ".generated.css");
const quotes = ["interview","book-unavailable","book","article-shared-used","article-used","article-unavailable","article-shared","article"].map(name => "z42-quote-" + name + ".generated.css");
const libraryFiles = [
  "z40-library-shell.generated.css", "z40-library-header.generated.css", "z40-library-controls-base.generated.css",
  ...controls, "z40-library-quotes-list.generated.css", "z40-library-footage-list.generated.css", "z40-library.css",
  "z41-footage-base.generated.css", ...footage, "z41-library.css", "z42-quote-base.generated.css", ...quotes, "z42-quotes.css",
];
const sharedHeaderFiles = ["z40-library-header.generated.css", "z40-library.css"];
const stashBase = "z44-stash-base.generated.css", stashEmpty = "z44-stash-empty.generated.css",
  stashPopulated = "z44-stash-populated.generated.css", stashHand = "z44-stash.css";
const commentsFiles = ["z45-comments-header.generated.css", "z45-comments-list.generated.css", "z45-comments.css"];
const noteFile = "z60-read-only-note.generated.css";
const historyFiles = ["z62-history.generated.css","z62-checkpoint-label.generated.css","z62-checkpoint-controls.generated.css","z62-history.css","history-visual-compare.css"];
const floatFiles = ["z70-floating-shell.generated.css", "z70-side-shell.generated.css", "z70-side-header.generated.css", "z70-dark-panel.css"];
const lowerFiles = ["z72-fields-base.generated.css", "z72-template-missing.generated.css", "z72-lower-third.css"];
const writableFloatFiles = [...floatFiles, ...lowerFiles];

test("cold CSS sources and family delta sets match visible real owners", async () => {
  for (const [query, saved, expected] of [
    ["", receipt(), [...libraryFiles, ...writableFloatFiles]],
    ["", receipt({ role: "editor", lowerThird: "absent" }), [...libraryFiles, ...writableFloatFiles]],
    ["", receipt({ role: "viewer" }), [...libraryFiles, noteFile]],
    ["panel=stash", receipt(), [...sharedHeaderFiles, stashBase, stashPopulated, stashHand, ...writableFloatFiles]],
    ["panel=stash", receipt({ stash: "empty" }), [...sharedHeaderFiles, stashBase, stashEmpty, stashHand, ...writableFloatFiles]],
    ["panel=comments", receipt(), [...commentsFiles, ...writableFloatFiles]],
    ["panel=comments", receipt({ role: "viewer" }), [...commentsFiles, noteFile]],
    ["", receipt({ role: "researcher" }), [...libraryFiles, noteFile]],
    ["float=music", receipt(), [...libraryFiles, ...floatFiles]],
    ["float=history", receipt(), [...libraryFiles, ...historyFiles]],
    ["float=lower-third", receipt(), [...libraryFiles, ...floatFiles, ...lowerFiles]],
    ["float=lower-third", receipt({ lowerThird: "mismatch" }), [...libraryFiles, ...lowerFiles]],
    ["", receipt({ counts: [], status: "empty" }), [...libraryFiles.filter(file => !footage.includes(file)), "z43-empty.generated.css", "z43-media.generated.css", ...writableFloatFiles]],
    ["", receipt({ footage: "unavailable", status: "media" }), [...libraryFiles.filter(file => !file.startsWith("z41-")), "z43-empty.generated.css", "z43-media.generated.css", ...writableFloatFiles]],
  ]) {
    const f = fixture(query);
    await f.load(saved);
    assert.deepEqual(f.paths(), expected, query);
    assert.equal(f.requests.length, expected.length);
  }
});

test("real descriptor remounts add missing bases and deltas once in cascade order", async () => {
  const f = fixture("panel=stash");
  await f.load(receipt({ stash: "empty" }));
  await f.load(receipt());
  f.params.set("panel", "default");
  await f.load(receipt());
  f.params.set("panel", "comments");
  f.params.set("float", "lower-third");
  await f.load(receipt());
  const expected = [...libraryFiles, stashBase, stashPopulated, stashEmpty, stashHand,
    ...commentsFiles, ...floatFiles, ...lowerFiles];
  assert.deepEqual(f.paths(), expected);
  const prior = [...f.requests];
  await f.load(receipt());
  assert.deepEqual(f.requests, prior);
  assert.deepEqual(f.paths(), expected);
  assert.equal(new Set(prior.map(request => request.file)).size, expected.length);
});
