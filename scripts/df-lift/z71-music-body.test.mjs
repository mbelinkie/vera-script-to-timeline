import assert from "node:assert/strict";
import { test } from "node:test";
import { createMusicBody } from "../../packages/project-service-host/browser/next/z71-music-body.js";
import { savedMusicBody } from "../../packages/project-service-host/browser/next/z71-music-model.js";
import { variants } from "../../packages/project-service-host/browser/next/z71-music-body.generated.js";
import { createRegionRuntime } from "../../packages/project-service-host/browser/next/region-runtime.js";
import z70 from "../../packages/project-service-host/browser/next/96-z70-dark-panel.region.js";
import z71 from "../../packages/project-service-host/browser/next/97-z71-music-cue.region.js";
import { createFloatingPanel } from "../../packages/project-service-host/browser/next/z70-dark-panel.js";
import { trimModel } from "../../packages/project-service-host/browser/next/z71-trim-model.js";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { MUSIC_CUE_ID, musicScene } from "./z71-music-cue-fixture.mjs";
import { answerTiming, stateHook } from "./z71-music-cue.measure-state.mjs";

const walk = el => [el, ...(el.children ?? []).flatMap(walk)];
const text = el => el.text ?? el.children.map(text).join("");
function element(tagName) {
  return { tagName, attrs: {}, children: [], parent: null, style: {}, dataset: {}, events: new Map(),
    get isConnected() { return this.tagName === "main" || !!this.parent?.isConnected; },
    get textContent() { return text(this); },
    set textContent(value) { this.children = [{ text: value, parent: this }]; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener(k, fn) { this.events.set(k, fn); },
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

test("verified live panel binds calculated source pin and refuses duplicate or detached gestures at both sizes", async () => {
  for (const viewport of Object.keys(variants)) {
    const savedProject = receipt();
    const doc = savedProject.head.document;
    for (const row of doc.activeDraft.blocks) {
      row.state = "active"; row.version = 1;
      row.tokens = [{ id: row.id + "-word", value: row.text.split(" ")[0], spoken: true }];
    }
    const cue = doc.rowAudioSpans[0];
    const point = (row, affinity) => ({ kind: "word", anchor: { blockId: row.id, tokenId: row.tokens[0].id,
      quotedWord: row.tokens[0].value, anchorVersion: 1, affinity } });
    cue.timing = { timelineIn: point(doc.activeDraft.blocks[0], "before"), timelineOut: point(doc.activeDraft.blocks[1], "after"), sourceInFrame: 24 };
    const frame = element("main"), calls = [];
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    const ctx = { document, savedProject, frame, slots: new Map(), viewport: () => viewport,
      edits: { writable: true, audioCueId: cue.id, readAudioGeometry: async () => ({ frameRate: { numerator: 24, denominator: 1 },
        sourceFrames: 240, sourceDurationMs: 10000, sourceRange: { startFrame: 24, endFrame: 96 }, fadeInFrames: 0,
        recordRange: { startFrame: 0, endFrame: 72 }, scriptRange: { startFrame: 0, endFrame: 72 }, programEndFrame: 96,
        modeTimelineIn: cue.timing.timelineIn, modeTimelineOut: cue.timing.timelineOut, displayFilename: "tide.wav", shortfall: null,
        fadeOutFrames: 30, maxFadeMs: 1500 }),
      setAudioSettings: async (saved, edit) => { calls.push({ saved, edit }); await waiting; } } };
    z71.prepare(ctx);
    const panel = ctx.composeZ71Music(createFloatingPanel(document, viewport, { id: cue.id, title: "Music" }), cue);
    frame.append(panel);
    assert.equal(panel.attrs["data-audit-audio-timing"], "checking");
    assert.equal(find(panel, "play").attrs["data-z70-unwired"], "");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(panel.attrs["data-audit-audio-timing"], "ready");
    assert.equal(panel.attrs["data-audit-audio-editable"], "true");
    for (const name of ["step-back", "play", "step-fwd", "prange", "loop", "set-in", "set-out"]) {
      assert.equal(find(panel, name).attrs["data-z70-unwired"], undefined);
      assert.equal(find(panel, name).disabled, false);
      assert.ok(find(panel, name).events.has("click"));
    }
    const body = panel.children[1];
    const button = find(body, "sw-sOut");
    assert.equal(button.disabled, false);
    // S17 r11 writes source points as m:ss:ff and never shows a raw frame count.
    assert.match(text(find(body, "pt-sOut")), /0:04:00.*VERA · calculated/u);
    assert.match(text(find(body, "pt-sIn")), /0:01:00.*Pinned/u);
    assert.equal(find(body, "hOut").style.left, "calc(40.000% - 9px)");
    assert.equal(text(find(panel, "tsrcid")), "Audio file · tide.wav · 0:10:00");
    button.events.get("click")();
    button.events.get("click")();
    assert.equal(calls.length, 1);
    assert.equal(button.disabled, true);
    assert.deepEqual(calls[0], { saved: cue, edit: { kind: "timing", timing: {
      timelineIn: cue.timing.timelineIn, timelineOut: cue.timing.timelineOut, sourceOutFrame: 96 } } });
    ctx.disposeZ71Music(panel); panel.remove(); release();
    await Promise.resolve(); await Promise.resolve();
    button.events.get("click")();
    assert.equal(calls.length, 1);
  }
});
const document = { createElement: element, createElementNS: (_ns, tag) => element(tag), createTextNode: value => ({ text: value }) };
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
  assert.deepEqual(styles.slice(-2), ["z71-music-body.generated.css", "z71-trim-live.css"]);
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
  assert.equal(panel(), null, "ambiguous cue must not expose any panel or body");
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

// #2303: S17 r10 2d, on its own words and timing. The parts that match at both sizes are locked.
test("the panel's matching parts are locked, and compare the same part on both sides", async () => {
  const { regions, exceptions } = await loadFidelityInputs();
  const owned = regions.regions.filter(region => region.id.startsWith("s17.dfz-z71-music-body."));
  const whole = "s17.dfz-z71-music-body.measured-shortfall";
  assert.deepEqual(owned.filter(region => region.status === "locked").map(region => region.id.slice(whole.length + 1)).sort(),
    ["bridge", "level", "mix-note", "mode", "remove", "script-heading", "script-points", "sentence", "source-heading", "warning", "zoom"]);
  assert.deepEqual(exceptions.exceptions.filter(item => item.region.startsWith("s17.dfz-z71-")), [], "nothing is masked");
  for (const region of owned) {
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    assert.equal(region.authority, "s17-r10");
    assert.equal(region.app.selector.replace("[data-z70-dark-panel] > [data-z71-music-body]", '[data-f="float"][role="dialog"] > :nth-child(2)'),
      region.design.selector, region.id);
    assert.equal(Boolean(stateHook.plan(region)), region.app.unreachable === undefined, region.id);
  }
});

test("the fidelity fixture says the design's words, and answers only this sound's timing", async () => {
  const model = name => {
    const { document, timing } = musicScene(name);
    return trimModel(document, document.rowAudioSpans[0], timing);
  };
  const short = model("measured-shortfall"), range = model("range-to-end");
  assert.equal(short.sentence, "Plays from “In” to after “out.”, 12 s 14 f of audio ending at End of file.");
  assert.deepEqual(short.warning, { head: "⚠ 50 f (2.1s) at the start has no audio", text: "The file is 10 s 12 f; the cue is 12 s 14 f." });
  assert.equal(range.sentence, "Plays from “The scoreboard…” to End of video, 12 s of audio ending at End of file.");
  assert.equal(range.sources[0].value, "2:48:00");
  const { timing } = musicScene("measured-shortfall");
  const ask = async (command, method = "POST") => {
    const done = [];
    await answerTiming({ request: () => ({ method: () => method, postDataJSON: () => ({ command }) }),
      fulfill: async value => { done.push(value); }, abort: async () => { done.push("refused"); } }, timing);
    assert.equal(done.length, 1);
    return done[0];
  };
  assert.deepEqual(await ask({ kind: "get_row_audio_settings", cueId: MUSIC_CUE_ID }), { json: { ok: true, settings: timing } });
  assert.equal((await ask({ kind: "get_row_audio_waveform", cueId: MUSIC_CUE_ID })).status, 503);
  for (const command of [{ kind: "get_row_audio_settings", cueId: "another" }, { kind: "set_row_audio_settings", cueId: MUSIC_CUE_ID }]) {
    assert.equal(await ask(command), "refused");
  }
  assert.equal(await ask({ kind: "get_row_audio_settings", cueId: MUSIC_CUE_ID }, "GET"), "refused");
});
