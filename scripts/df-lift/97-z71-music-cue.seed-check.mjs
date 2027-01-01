/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import { waitForAsync } from "./wait-async.mjs";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { seedId } from "../seed-design-script.mjs";

const body = '[data-z70-dark-panel] > [data-df-lift="z71-music-body"]';

// Independent oracle: use saved pins, not the production projection or the design's example.
export function expectedSavedRange(document, cueId) {
  const matches = document.rowAudioSpans.filter(cue => cue.id === cueId);
  assert.equal(matches.length, 1);
  const cue = matches[0];
  const endpoint = (pin, fallback, edge) => {
    if (pin?.kind === "frame") return "Frame " + pin.frame;
    const rowId = pin?.kind === "word" ? pin.anchor.blockId : pin?.blockId ?? fallback;
    const rows = document.activeDraft.blocks.filter(row => row.id === rowId);
    assert.equal(rows.length, 1);
    const row = rows[0];
    if (pin?.kind === "word") {
      const words = row.tokens.filter(token => token.id === pin.anchor.tokenId && token.spoken !== false);
      assert.equal(words.length, 1);
      assert.equal(words[0].value, pin.anchor.quotedWord);
      return (pin.anchor.affinity === "before" ? "Before " : "After ") + "“" + words[0].value + "”";
    }
    const text = row.text.replace(/\[[^\]]*\]/gu, " ").trim().split(/\s+/u).filter(Boolean);
    const label = text.length <= 8 ? text.join(" ") :
      text.slice(0, 3).join(" ").replace(/[,;:.]+$/u, "") + "… " + text.slice(-5).join(" ");
    return ((pin?.edge ?? edge) === "start" ? "Start of " : "End of ") + (label || row.id);
  };
  const timing = cue.timing ?? {};
  const exactThree = ["timelineIn", "timelineOut", "sourceInFrame", "sourceOutFrame"]
    .filter(key => timing[key] !== undefined).length === 3;
  const start = exactThree && timing.timelineIn === undefined ? "Calculated"
    : endpoint(timing.timelineIn, cue.startRowId, "start");
  const end = exactThree && timing.timelineOut === undefined ? "Calculated"
    : endpoint(timing.timelineOut, cue.endRowId, "end");
  return start + " → " + end;
}

export async function assertSavedRange(next, document, cueId) {
  const root = next.locator(body);
  assert.equal(await root.count(), 1, "Z71 body is missing from the Z70 shell");
  assert.ok(await root.isVisible());
  const range = root.locator('[data-f="tsentence"]');
  assert.equal(await range.count(), 1);
  assert.equal(await range.innerText(), expectedSavedRange(document, cueId));
}

const shell = "[data-z70-dark-panel]";
const floating = '[data-f="float"]';

async function ready(next, frame) {
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
}
// Keep diagnostics local to the owned hook; never log headers or response bodies.
function navigationDiagnostics(next) {
  const pending = new Map(), failed = [], httpErrors = [], pageErrors = [];
  const onRequest = request => {
    if (request.isNavigationRequest()) {
      pending.clear();
      failed.length = httpErrors.length = pageErrors.length = 0;
    }
    pending.set(request, { method: request.method(), path: new URL(request.url()).pathname, started: Date.now() });
  };
  const onFinished = request => pending.delete(request);
  const onFailed = request => {
    const entry = pending.get(request);
    if (entry) failed.push({ method: entry.method, path: entry.path, failure: request.failure()?.errorText });
    pending.delete(request);
  };
  const onResponse = response => {
    const entry = pending.get(response.request());
    if (entry && response.status() >= 400) httpErrors.push({ path: entry.path, status: response.status() });
  };
  const onPageError = error => pageErrors.push(error.message);
  const listeners = [["request", onRequest], ["requestfinished", onFinished], ["requestfailed", onFailed],
    ["response", onResponse], ["pageerror", onPageError]];
  for (const [event, listener] of listeners) next.on(event, listener);
  return {
    async report(stage, frame) {
      const state = await next.locator(frame).getAttribute("data-state", { timeout: 1000 }).catch(() => null);
      const revision = await next.locator(frame).getAttribute("data-revision", { timeout: 1000 }).catch(() => null);
      console.error("Z71 navigation failure:", JSON.stringify({ stage, path: new URL(next.url()).pathname,
        state, revision, pending: [...pending.values()].slice(0, 30).map(({ method, path, started }) =>
          ({ method, path, elapsedMs: Date.now() - started })),
        failed: failed.slice(-30), httpErrors: httpErrors.slice(-30), pageErrors: pageErrors.slice(-30) }));
    },
    dispose() {
      for (const [event, listener] of listeners) next.off(event, listener);
    },
  };
}
async function assertClear(next) {
  assert.equal(await next.locator(body).count(), 0);
  assert.equal(await next.locator("[data-z71-music-body]").count(), 0);
}

async function assertPanel(next, viewport, saved, cueId) {
  const cue = saved.document.rowAudioSpans.find(span => span.id === cueId);
  const panel = next.locator(shell), root = next.locator(body);
  assert.equal(await next.locator(floating).count(), 1);
  assert.equal(await next.locator("[data-z72-panel]").count(), 0);
  assert.equal(await panel.count(), 1);
  assert.equal(await panel.getAttribute("data-z70-dark-panel"), cueId);
  assert.equal(await panel.getAttribute("data-df-lift"), "z70-floating-shell");
  assert.equal(await panel.getAttribute("data-df-variant"), viewport);
  assert.equal(await panel.locator("h3").count(), 1);
  assert.equal(await panel.locator("h3").innerText(), "Trim and timing · ♪ " + cue.source.researchSelection.title);
  assert.equal(await panel.getAttribute("aria-labelledby"), await panel.locator("h3").getAttribute("id"));
  await assertSavedRange(next, saved.document, cueId);
  assert.equal(await root.getAttribute("data-z71-music-body"), cueId);
  assert.equal(await root.getAttribute("data-df-variant"), viewport);
  assert.equal(await panel.evaluate(el => el.children.length), 3);
  assert.equal(await panel.locator(':scope > [data-f="tfoot"]').count(), 1);
  assert.equal(await panel.locator('button[data-f="fclose"]').count(), 1);
  assert.equal(await next.locator("#next-frame > " + shell).count(), 1);
  const actual = await root.evaluate(el => {
    const find = f => el.querySelector('[data-f="' + f + '"]');
    const controls = [...el.querySelectorAll("button, input")];
    return {
      trimIn: find("pt-sIn").innerText, trimOut: find("pt-sOut").innerText,
      fadeIn: find("fd-fadeIn").value, fadeOut: find("fd-fade").value,
      full: find("lvl-full").getAttribute("aria-checked"), low: find("lvl-low").getAttribute("aria-checked"),
      count: controls.length, inert: controls.every(c => c.disabled && c.tabIndex === -1 && c.getAttribute("aria-disabled") === "true"),
      pointer: [el, ...el.querySelectorAll("[data-df-node]")].every(c => getComputedStyle(c).pointerEvents === "none"),
      editable: !!el.querySelector("form, [contenteditable], a[href]"),
      canvas: el.querySelectorAll("canvas").length,
    };
  });
  const expectedFade = (ms, legacy) => ms != null ? (ms === 0 ? "Off" : ms / 1000 + " s")
    : legacy != null ? (legacy === 0 ? "Off" : legacy + " frames") : "Default";
  const frameLabel = value => value == null ? "Not set" : "Frame " + value;
  assert.ok(actual.trimIn.includes(frameLabel(cue.timing?.sourceInFrame)));
  assert.ok(actual.trimOut.includes(frameLabel(cue.timing?.sourceOutFrame)));
  assert.equal(actual.fadeIn, expectedFade(cue.settings?.fadeInMs));
  assert.equal(actual.fadeOut, expectedFade(cue.settings?.fadeOutMs, cue.settings?.fadeOutFrames));
  assert.equal(actual.full, String(cue.settings?.level !== "low"));
  assert.equal(actual.low, String(cue.settings?.level === "low"));
  assert.equal(actual.count, 24);
  assert.equal(actual.inert, true);
  assert.equal(actual.pointer, true);
  assert.equal(actual.editable, false);
  assert.equal(actual.canvas, 1);
  assert.equal(await root.locator('[data-f="zoomnote"]').innerText(), "Waveform unavailable");
}

// Enrolled fixture API only; never modify the shared seed or fabricate a /next response.
async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
  return result.body;
}
async function settledAs(next, rowId, text) {
  await waitForAsync(next, async ({ rowId, text }) => {
    const state = (await import("/next/app.js")).currentEdits();
    return state?.save === "saved" && state.document.activeDraft.blocks.find(row => row.id === rowId)?.text === text;
  }, { rowId, text }, { timeout: 15_000 });
}
async function remountedAs(next, oldBody, head) {
  await next.waitForFunction(old => !old.isConnected, oldBody, { timeout: 15_000 });
  await waitForAsync(next, async revision => {
    const app = await import("/next/app.js"), state = app.currentEdits();
    return state?.save === "saved" && state.revision === revision && app.currentProject()?.head.document === state.document;
  }, head.revision, { timeout: 15_000 });
  const current = await next.evaluate(async () => {
    const app = await import("/next/app.js"), state = app.currentEdits();
    return { revision: state.revision, digest: state.digest, document: app.currentProject().head.document };
  });
  assert.equal(current.revision, head.revision);
  assert.equal(current.digest, head.digest);
  assert.deepEqual(current.document, head.document);
  await oldBody.dispose();
}

export default {
  id: "z71-music-cue",
  setup({ saved }) {
    const cue = saved.document.rowAudioSpans.find(span => (span.role ?? "music") === "music");
    assert.equal(cue.id, seedId("music-cue", "M1"));
    expectedSavedRange(saved.document, cue.id);
    return cue.id;
  },
  async afterLoad({ next }) {
    await assertClear(next);
    assert.equal(await next.locator(floating).count(), 0);
  },
  async perViewportStates({ next, url, frame, saved, viewport, size, requests, frames }, cueId) {
    const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
    try {
      for (const query of ["unknown", "lower-third"]) {
        await next.goto(url + "&float=" + query);
        await ready(next, frame);
        await assertClear(next);
        assert.equal(await next.locator(floating).count(), query === "lower-third" ? 1 : 0);
        assert.equal(await next.locator("[data-z72-panel]").count(), query === "lower-third" ? 1 : 0);
      }
      await next.goto(url + "&float=music");
      await ready(next, frame);
      await assertPanel(next, viewport, saved, cueId);
      const before = requests.length, beforeFrames = frames.length, musicUrl = next.url();
      await next.locator(shell).evaluate(el => {
        for (const control of el.querySelectorAll("button, input")) {
          control.focus();
          if (document.activeElement === control) throw Error("Disabled music control acquired focus");
          control.click();
        }
      });
      for (const target of [alternate, viewport]) {
        const old = await next.locator(body).elementHandle();
        await next.setViewportSize(VIEWPORTS[target]);
        await next.locator(body + '[data-df-variant="' + target + '"]').waitFor();
        assert.equal(await old.evaluate(el => el.isConnected), false);
        await old.dispose();
        await assertPanel(next, target, saved, cueId);
      }
      assert.equal(next.url(), musicUrl);
      assert.equal(requests.length, before, "music controls and resize send no requests");
      assert.equal(frames.length, beforeFrames, "music controls and resize read no frames");
      assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
    } finally {
      await next.setViewportSize(size);
      await next.goto(url);
      await ready(next, frame);
      await assertClear(next);
    }
  },
  async afterStates({ next, page, origin, url, frame, saved }, cueId) {
    const copyId = randomUUID(), size = next.viewportSize();
    const copy = JSON.parse(JSON.stringify(saved.document).replaceAll(saved.document.projectId, copyId));
    copy.id = randomUUID();
    const cue = copy.rowAudioSpans.find(span => span.id === cueId);
    // A different valid row-edge range in a disposable document. The source
    // frame/fade variations are covered by pure tests: the seed host lacks
    // prepared build inputs for cue settings commands.
    assert.equal(cue.timing.timelineOut.kind, "row_edge");
    assert.equal(cue.timing.timelineOut.edge, "end");
    assert.notEqual(cue.startRowId, cue.timing.timelineOut.blockId);
    cue.timing.timelineOut.edge = "start";
    const path = "/authoring/projects/" + copyId;
    const diagnostics = navigationDiagnostics(next);
    let originalError, restorationError;
    try {
      await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
        clientRequestId: randomUUID(), document: copy });
      const original = await fixture(page, path + "/document");
      assert.notEqual(expectedSavedRange(original.document, cueId), expectedSavedRange(saved.document, cueId));
      const row = original.document.activeDraft.blocks.find(block => block.type === "narration" && !block.plainDirection &&
        block.id !== cue.startRowId && block.id !== cue.endRowId && block.text.length > 20);
      assert.ok(row, "disposable copy has an unrelated editable narration");
      await next.setViewportSize(VIEWPORTS["1280x800"]);
      await next.goto(origin + "/next/?project=" + copyId + "&float=music");
      await ready(next, frame);
      await assertPanel(next, "1280x800", original, cueId);
      const old = await next.locator(body).elementHandle();
      const prose = next.locator('[data-prose="' + row.id + '"]');
      await prose.focus();
      await prose.evaluate(el => {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const selection = el.ownerDocument.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await next.keyboard.type(" ahoy");
      await settledAs(next, row.id, row.text + " ahoy");
      const edited = await fixture(page, path + "/document");
      assert.ok(edited.revision > original.revision);
      assert.equal(edited.document.activeDraft.blocks.find(block => block.id === row.id).text, row.text + " ahoy");
      await next.keyboard.press("Escape");
      await remountedAs(next, old, edited);
      await assertPanel(next, "1280x800", edited, cueId);
      const beforeUndo = await next.locator(body).elementHandle();
      await next.locator("#next-z11-row2 [data-undo]").click();
      await settledAs(next, row.id, row.text);
      const restored = await fixture(page, path + "/document");
      assert.deepEqual(restored.document, original.document);
      await remountedAs(next, beforeUndo, restored);
      await assertPanel(next, "1280x800", restored, cueId);
    } catch (error) {
      originalError = error;
      console.error("Z71 afterStates original failure:", error);
      await diagnostics.report("disposable clone", frame).catch(reportError => console.error("Z71 diagnostic failed:", reportError));
    } finally {
      try {
        await next.setViewportSize(size);
        await next.goto(url);
        await ready(next, frame);
        await waitForAsync(next, async revision =>
          (await import("/next/app.js")).currentProject()?.head.revision === revision, saved.revision);
        assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
        await assertClear(next);
      } catch (restoreError) {
        console.error("Z71 afterStates restoration failure:", restoreError);
        await diagnostics.report("restore default", frame).catch(reportError => console.error("Z71 diagnostic failed:", reportError));
        restorationError = restoreError;
      } finally {
        diagnostics.dispose();
      }
    }
    if (originalError && restorationError) {
      throw new AggregateError([originalError, restorationError], "Z71 afterStates and restoration both failed", { cause: originalError });
    }
    if (originalError) throw originalError;
    if (restorationError) throw restorationError;
  },
  async empty({ next, origin, emptyId, frame }) {
    await assertClear(next);
    const url = next.url();
    try {
      await next.goto(origin + "/next/?project=" + emptyId + "&float=music");
      await ready(next, frame);
      await assertClear(next);
      assert.equal(await next.locator(floating).count(), 0);
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
  },
  async denied({ denied }) { await assertClear(denied); },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    await denied.goto(url + "&float=music");
    await denied.locator(frame + '[data-state="error"]').waitFor();
    await assertDenied(denied);
    assert.equal(await denied.locator(floating).count(), 0);
  },
};
