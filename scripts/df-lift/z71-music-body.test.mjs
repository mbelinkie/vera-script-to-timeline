import assert from "node:assert/strict";
import { test } from "node:test";
import { createMusicBody } from "../../packages/project-service-host/browser/next/z71-music-body.js";
import { savedMusicBody } from "../../packages/project-service-host/browser/next/z71-music-model.js";
import { variants } from "../../packages/project-service-host/browser/next/z71-music-body.generated.js";
import { createRegionRuntime } from "../../packages/project-service-host/browser/next/region-runtime.js";
import z70 from "../../packages/project-service-host/browser/next/96-z70-dark-panel.region.js";
import z71 from "../../packages/project-service-host/browser/next/97-z71-music-cue.region.js";

const walk = el => [el, ...(el.children ?? []).flatMap(walk)];
const text = el => el.text ?? el.children.map(text).join("");
function element(tagName) {
  return { tagName, attrs: {}, children: [], parent: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } },
    remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } },
    replaceWith(node) { const parent = this.parent; parent.children[parent.children.indexOf(this)] = node; node.parent = parent; this.parent = null; },
    querySelectorAll(selector) {
      const matches = selector.split(", ").map(s => {
        const attr = s.match(/^\[([^=]+)="([^"]+)"\]$/u);
        return attr ? node => node.attrs?.[attr[1]] === attr[2] : node => node.tagName === s;
      });
      return walk(this).slice(1).filter(node => matches.some(match => match(node)));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
  };
}
const document = { createElementNS: (_ns, tag) => element(tag), createTextNode: value => ({ text: value }) };
const find = (root, f) => root.querySelector('[data-f="' + f + '"]');
function receipt(end = "b", sourceInFrame = 0, fadeOutMs = 1250) {
  return { head: { document: { activeDraft: { blocks: [
    { id: "a", type: "narration", text: "First saved row" },
    { id: "b", type: "narration", text: "Second saved row" },
    { id: "c", type: "narration", text: "Third saved row" },
  ] }, rowAudioSpans: [{ id: "cue", role: "music", startRowId: "a", endRowId: end,
    timing: { sourceInFrame, timelineIn: { kind: "row_edge", blockId: "a", edge: "start" },
      timelineOut: { kind: "row_edge", blockId: end, edge: "end" } },
    source: { researchSelection: { title: "Saved track", startMs: 1000, endMs: 31000 } },
    settings: { fadeInMs: 0, fadeOutMs, level: "low", gainDb: -9 } },
  ] } } };
}

test("complete lifted body at both viewports exposes real saved range, trim and settings; every control inert", () => {
  for (const viewport of Object.keys(variants)) {
    const model = savedMusicBody(receipt().head.document, "cue");
    const root = createMusicBody(document, viewport, model);
    assert.equal(root.attrs["data-df-variant"], viewport);
    assert.equal(root.attrs["data-z71-music-body"], "cue");
    assert.equal(text(find(root, "tsentence")), "Start of First saved row → End of Second saved row");
    assert.match(text(find(root, "pt-sIn")), /Frame 0/u);
    assert.match(text(find(root, "pt-sOut")), /Not set/u);
    assert.equal(find(root, "fd-fadeIn").value, "Off");
    assert.equal(find(root, "fd-fade").value, "1.25 s");
    assert.equal(find(root, "lvl-low").attrs["aria-checked"], "true");
    assert.equal(find(root, "lvl-full").attrs["aria-checked"], "false");
    assert.equal(find(root, "sw-sIn").attrs["aria-checked"], "true");
    assert.equal(find(root, "sw-sOut").attrs["aria-checked"], "false");
    assert.match(text(root), /Saved selection: 30 s/u);
    assert.match(text(root), /Waveform unavailable/u);
    const nodes = walk(root).filter(node => node.tagName);
    assert.equal(nodes.length, 147);
    assert.equal(nodes.filter(node => node.tagName === "canvas").length, 1);
    const controls = root.querySelectorAll("button, input");
    assert.equal(controls.length, 24);
    for (const control of controls) {
      assert.equal(control.disabled, true);
      assert.equal(control.attrs.disabled, "");
      assert.equal(control.attrs["aria-disabled"], "true");
      assert.equal(control.attrs.tabindex, "-1");
    }
    assert.ok(nodes.every(node => !Object.keys(node.attrs).some(key => key.startsWith("on"))));
    const changed = createMusicBody(document, viewport, savedMusicBody(receipt("c", 72, 0).head.document, "cue"));
    assert.equal(text(find(changed, "tsentence")), "Start of First saved row → End of Third saved row");
    assert.match(text(find(changed, "pt-sIn")), /Frame 72/u);
    assert.equal(find(changed, "fd-fade").value, "Off");
    const absent = receipt();
    delete absent.head.document.rowAudioSpans[0].settings.fadeInMs;
    delete absent.head.document.rowAudioSpans[0].settings.fadeOutMs;
    absent.head.document.rowAudioSpans[0].settings.fadeOutFrames = 6;
    const defaults = createMusicBody(document, viewport, savedMusicBody(absent.head.document, "cue"));
    assert.equal(find(defaults, "fd-fadeIn").value, "Default");
    assert.equal(find(defaults, "fd-fade").value, "6 frames");
  }
});

test("real region runtime composes into Z70 once, replaces on resize and reads new saved receipt after dispose", async () => {
  const frame = element("main"), side = element("aside"), params = new URLSearchParams("float=music");
  const listeners = new Set();
  const compact = { matches: false, addEventListener(_event, fn) { listeners.add(fn); },
    removeEventListener(_event, fn) { listeners.delete(fn); } };
  const runtime = createRegionRuntime({ document, frame, compact, params }, [{
    id: "fixture-side", styleOrder: 1, styles: ["fixture.css"],
    mount(ctx) { ctx.slots.set("sidePanel", side); },
  }, z70, z71]);
  const styles = runtime.prepare();
  assert.equal(styles.at(-1), "z71-music-body.generated.css");
  assert.equal(z71.styleOrder, 171);
  await runtime.mount(receipt());
  const panel = () => frame.querySelector('[data-f="float"]');
  const body = () => panel().children[1];
  assert.equal(frame.children.length, 1);
  assert.equal(panel().children.length, 3);
  assert.equal(panel().children[2].attrs["data-f"], "tfoot");
  assert.equal(panel().attrs["data-z70-dark-panel"], "cue");
  assert.equal(body().attrs["data-z71-music-body"], "cue");
  const oldPanel = panel();
  const oldBody = body();
  compact.matches = true;
  for (const listener of listeners) listener();
  assert.equal(oldPanel.parent, null);
  assert.equal(frame.children.length, 1);
  assert.notEqual(body(), oldBody);
  assert.equal(body().attrs["data-df-variant"], "1024x768");
  runtime.dispose();
  assert.equal(frame.children.length, 0);
  assert.equal(listeners.size, 0);
  await runtime.mount(receipt("c", 72, 0));
  assert.equal(frame.children.length, 1);
  assert.equal(text(find(body(), "tsentence")), "Start of First saved row → End of Third saved row");
  assert.match(text(find(body(), "pt-sIn")), /Frame 72/u);
  assert.equal(find(body(), "fd-fade").value, "Off");
  runtime.dispose();
  const duplicate = receipt();
  duplicate.head.document.rowAudioSpans.push(structuredClone(duplicate.head.document.rowAudioSpans[0]));
  await runtime.mount(duplicate);
  assert.equal(body().attrs["data-z71-music-body"], undefined, "ambiguous cue must not expose another body's data");
  runtime.dispose();
  for (const query of ["", "unknown", "lower-third"]) {
    params.set("float", query);
    await runtime.mount(receipt());
    assert.equal(frame.children.length, 0);
    runtime.dispose();
  }
});

test("#1124 three-pin controls do not misrepresent a calculated fourth edge as a saved pin", () => {
  for (const viewport of Object.keys(variants)) {
    for (const [omitted, control] of [["timelineIn", "pt-tIn"], ["timelineOut", "pt-tOut"],
      ["sourceInFrame", "pt-sIn"], ["sourceOutFrame", "pt-sOut"]]) {
      const doc = receipt().head.document;
      const timing = doc.rowAudioSpans[0].timing;
      timing.sourceOutFrame = 96;
      delete timing[omitted];
      const model = savedMusicBody(doc, "cue");
      const root = createMusicBody(document, viewport, model);
      const point = find(root, control);
      assert.equal(point.attrs["data-pinned"], "false", omitted);
      assert.match(text(point), /Calculated.*timing unavailable/u, omitted);
      assert.match(point.attrs["aria-label"], /Calculated/u, omitted);
      for (const other of ["pt-tIn", "pt-tOut", "pt-sIn", "pt-sOut"].filter(f => f !== control)) {
        assert.equal(find(root, other).attrs["data-pinned"], "true", other);
      }
      if (omitted.startsWith("timeline")) assert.match(text(find(root, "tsentence")), /Calculated/u);
    }
  }
});
