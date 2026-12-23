/* global document, localStorage, performance, requestAnimationFrame, structuredClone */
import assert from "node:assert/strict";
import { URL } from "node:url";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

// Keep the original DF-80 fixture and budgets intact. This is a report-only
// diagnostic; correctness assertions are mandatory even on slow runners.
export const NETWORK_DELAYS = [0, 50, 150];
export const SCRIPT_SIZES = [300, 600];
export const NETWORK_WORDS_PER_ROW = { 300: 11, 600: 2 };
export const BURST = "testing";

export function percentiles(samples) {
  assert.ok(samples.length && samples.every(x => Number.isFinite(x) && x >= 0), "missing/invalid samples");
  const sorted = [...samples].sort((a, b) => a - b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { count: sorted.length, p50: at(.5), p95: at(.95), max: sorted.at(-1) };
}

export function requestKind(url, method, projectId) {
  const path = new URL(url).pathname;
  if (method === "POST" && path === "/authoring/command") return "command";
  if (method === "PUT" && path === `/authoring/projects/${projectId}/document`) return "save";
  return null;
}

// Match the browser's actual fetch results to the relay's ordered requests.
// Both sequences are serial within each endpoint; reject mismatches rather
// than infer acknowledgments from wall-clock timestamps across processes.
export function attachBrowserReceipts(requests, browserReceipts) {
  for (const kind of ["command", "save"]) {
    const relayed = requests.filter(r => r.kind === kind);
    const observed = browserReceipts.filter(r => r.kind === kind);
    assert.equal(relayed.length, observed.length, `missing browser ${kind} receipt`);
    for (const [i, record] of relayed.entries()) {
      const receipt = observed[i];
      assert.equal(record.status, receipt.status, "browser/relay status mismatch");
      assert.ok(Number.isFinite(receipt.startedAt) && Number.isFinite(receipt.ackAt) && receipt.ackAt >= receipt.startedAt,
        "invalid browser receipt timing");
      if (kind === "save" && record.status >= 200 && record.status < 300) {
        assert.equal(record.revision, receipt.revision, "browser/relay revision mismatch");
        assert.equal(record.digest, receipt.digest, "browser/relay digest mismatch");
      }
      record.startedAt = receipt.startedAt;
      record.ackAt = receipt.ackAt;
    }
  }
}

// Installed before navigation so the real writer captures the instrumented
// fetch. No second body read, mock success, or extra JSON parsing in the page.
export function installReceiptClock(routePath) {
  const original = globalThis.fetch.bind(globalThis);
  globalThis.networkReceipts = [];
  globalThis.fetch = async function (path, options) {
    const kind = options?.method === "POST" && path === "/authoring/command" ? "command"
      : options?.method === "PUT" && path === routePath ? "save" : null;
    if (!kind) return original(path, options);
    const receipt = { kind, startedAt: performance.now(), status: null, ackAt: null };
    globalThis.networkReceipts.push(receipt);
    const response = await original(path, options);
    receipt.status = response.status;
    if (!response.ok) receipt.ackAt = performance.now(); // writer need not read a 409/503 body
    const json = response.json.bind(response);
    response.json = async () => {
      const value = await json();
      receipt.ackAt = performance.now();
      if (kind === "save" && response.ok) {
        receipt.revision = value.revision;
        receipt.digest = value.digest;
      }
      return value;
    };
    return response;
  };
}

// A coalesced PUT can acknowledge several inputs. Never count a failed PUT,
// an earlier prefix, or an unrelated row as an acknowledgment.
export function ackLatencies(inputs, requests) {
  return inputs.map(({ at, text }) => {
    const ack = requests.find(r => r.kind === "save" && r.status >= 200 && r.status < 300 &&
      Number.isSafeInteger(r.revision) && /^sha256:[0-9a-f]{64}$/u.test(r.digest ?? "") &&
      r.ackAt >= at && typeof r.text === "string" && r.text.startsWith(text));
    assert.ok(ack, `no successful save containing input ${text}`);
    return ack.ackAt - at;
  });
}

export function maxUnacknowledged(inputs, requests) {
  const latencies = ackLatencies(inputs, requests);
  return Math.max(...inputs.map(({ at }, i) => inputs.slice(0, i + 1)
    .filter((input, j) => input.at + latencies[j] > at).length));
}

export function summarizeRequests(requests) {
  return Object.fromEntries(["command", "save"].map(kind => {
    const rows = requests.filter(r => r.kind === kind);
    const served = rows.filter(r => r.serviceMs !== null);
    return [kind, {
      count: rows.length, requestBytes: rows.reduce((n, r) => n + r.requestBytes, 0),
      responseBytes: rows.reduce((n, r) => n + r.responseBytes, 0),
      statuses: rows.map(r => r.status),
      serviceRoundTripMs: served.length ? percentiles(served.map(r => r.serviceMs)) : null,
      serverHandlerMs: served.length ? percentiles(served.map(r => r.serverHandlerMs)) : null,
      injectedWaitMs: rows.length ? percentiles(rows.map(r => r.injectedWaitMs)) : null,
    }];
  }));
}

// Same monotonic Chrome trace clock for input, visible DOM observation and
// actual renderer Paint. Do not credit a paint before the text is observable.
export function paintLatencies(events, count) {
  const starts = events.filter(e => /^network-input-\d+$/u.test(e.name));
  assert.equal(starts.length, count, "missing browser input trace marks");
  return Array.from({ length: count }, (_, i) => {
    const start = starts.find(e => e.name === "network-input-" + i);
    assert.ok(start, "missing indexed input");
    const visible = events.find(e => e.name === "network-visible-" + i && e.pid === start.pid &&
      e.tid === start.tid && e.ts >= start.ts);
    assert.ok(visible, "missing visible text trace mark");
    const paint = events.filter(e => e.name === "Paint" && e.pid === start.pid &&
      e.tid === start.tid && e.ts >= visible.ts).sort((a, b) => a.ts - b.ts)[0];
    assert.ok(paint, "no renderer paint after input");
    return (paint.ts + (paint.dur ?? 0) - start.ts) / 1000;
  });
}

export function assertHead(head, state, expectedRows, editedId, expectedText) {
  assert.equal(state.save, "saved");
  assert.equal(head.revision, state.revision);
  assert.match(head.digest, /^sha256:[0-9a-f]{64}$/u);
  assert.equal(head.digest, state.digest);
  assert.equal(head.document.activeDraft.blocks.length, expectedRows);
  assert.equal(head.document.activeDraft.blocks.find(b => b.id === editedId)?.text, expectedText);
  assert.deepEqual(head.document, state.document);
}

async function waitSaved(page, row, text, rows, previousRevision) {
  const handle = await page.waitForFunction(({ id, text, rows, revision }) => {
    const state = globalThis.networkEdits();
    return state.save === "saved" && state.revision > revision &&
      state.document.activeDraft.blocks.length === rows &&
      state.document.activeDraft.blocks.find(b => b.id === id)?.text === text &&
      document.querySelector(`[data-prose="${id}"]`)?.textContent === text &&
      { revision: state.revision, digest: state.digest, save: state.save, document: state.document, observedAt: performance.now() };
  }, { id: row.id, text, rows, revision: previousRevision }, { timeout: 120_000 });
  try { return await handle.jsonValue(); } finally { await handle.dispose(); }
}

async function runCase(browser, host, session, fixture, size, rtt, mode = "normal") {
  const script = fixture.longScript(size, NETWORK_WORDS_PER_ROW[size]);
  const initial = await fixture.seedLongScript(session, script);
  const row = script.activeDraft.blocks[size / 2];
  const routePath = `/authoring/projects/${script.projectId}/document`;
  const page = await browser.newPage({ storageState: await session.page.context().storageState() });
  const requests = [];
  const errors = [];
  let injectFailure = mode === "retry" || mode === "conflict";
  let external;
  await page.addInitScript(installReceiptClock, routePath);
  const cdp = await page.context().newCDPSession(page);
  const events = [];
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  try {
    await page.goto(host.origin + "/next/?project=" + script.projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const prose = page.locator(`[data-prose="${row.id}"]`);
    await prose.evaluate(el => el.scrollIntoView({ block: "center" }));
    assert.equal(await prose.textContent(), row.text);
    await page.evaluate(async () => {
      globalThis.networkEdits = (await import("/next/app.js")).currentEdits;
      globalThis.networkInputs = [];
    });
    // Intercept only real writer mutations. Split the requested RTT equally
    // before/after the actual server request; use the same route at zero delay.
    // No response is mocked except the explicit transient failure case.
    await page.route(url => url.pathname === "/authoring/command" || url.pathname === routePath, async route => {
      const request = route.request();
      const kind = requestKind(request.url(), request.method(), script.projectId);
      if (!kind) return route.continue();
      const body = request.postDataBuffer();
      const data = JSON.parse(body.toString("utf8"));
      const record = { kind, command: data.command?.kind ?? null, requestBytes: body.length,
        responseBytes: 0, serviceMs: null, serverHandlerMs: null, injectedWaitMs: 0, status: 0,
        text: data.document.activeDraft.blocks.find(b => b.id === row.id)?.text,
        expectedRevision: data.expectedRevision ?? null, startedAt: null, ackAt: null };
      requests.push(record);
      const wait = async () => {
        if (!rtt) return;
        const before = performance.now();
        await delay(rtt / 2);
        record.injectedWaitMs += performance.now() - before;
      };
      try {
        await wait();
        if (kind === "save" && injectFailure && mode === "conflict") {
          injectFailure = false;
          // Advance the real server head via an independent authenticated page.
          const other = structuredClone(script);
          other.title = "Concurrent synthetic edit";
          external = await session.request(routePath, "PUT", fixture.savePayload(other, initial.revision));
          assert.ok(external.revision > initial.revision);
        }
        if (kind === "save" && injectFailure && mode === "retry") {
          injectFailure = false;
          const body = '{"error":"synthetic transient failure"}';
          record.status = 503;
          record.responseBytes = Buffer.byteLength(body);
          await wait();
          await route.fulfill({ status: 503, contentType: "application/json", body });
        } else {
          const before = performance.now();
          // Playwright's Node relay omits Fetch Metadata. Preserve the real
          // same-origin browser request just as the existing z50 seed does.
          const headers = { ...await request.allHeaders(), "sec-fetch-site": "same-origin" };
          const response = await route.fetch({ headers, maxRedirects: 0, maxRetries: 0 });
          const bytes = await response.body();
          record.serviceMs = performance.now() - before;
          const serverTiming = response.headers()["x-vera-benchmark-handler-ms"];
          assert.match(serverTiming ?? "", /^\d+(?:\.\d+)?$/u, "missing fixture server timing");
          record.serverHandlerMs = Number(serverTiming);
          record.status = response.status();
          record.responseBytes = bytes.length;
          await wait();
          if (kind === "save" && response.ok()) {
            const receipt = JSON.parse(bytes.toString("utf8"));
            assert.ok(Number.isSafeInteger(receipt.revision) && receipt.revision > data.expectedRevision);
            assert.match(receipt.digest, /^sha256:[0-9a-f]{64}$/u);
            record.revision = receipt.revision;
            record.digest = receipt.digest;
          }
          await route.fulfill({ response, body: bytes });
        }
      } catch (error) {
        errors.push(error.message);
        console.error(JSON.stringify({ size, rtt, mode, kind, error: error.message }));
        await route.abort().catch(() => {});
      }
    });
    await prose.focus();
    await page.keyboard.press("Control+End");
    const burst = mode === "normal" ? BURST : "x";
    await page.evaluate(({ id, original }) => {
      globalThis.addEventListener("beforeinput", event => {
        if (event.inputType !== "insertText" || event.target.closest("[data-prose]")?.getAttribute("data-prose") !== id) return;
        const inputs = globalThis.networkInputs;
        const index = inputs.length;
        performance.mark("network-input-" + index);
        const text = (inputs.at(-1)?.text ?? original) + event.data;
        const input = { text, at: performance.now(), visible: false };
        inputs.push(input);
        requestAnimationFrame(() => {
          input.visible = document.querySelector(`[data-prose="${id}"]`)?.textContent.startsWith(text) ?? false;
          if (input.visible) performance.mark("network-visible-" + index);
        });
      }, true);
      globalThis.addEventListener("keydown", event => {
        if (event.key === "Tab" && globalThis.networkActionAt === undefined)
          globalThis.networkActionAt = performance.now();
      }, true);
    }, { id: row.id, original: row.text });
    await cdp.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing" });
    // Capture failure states continuously, not only after the retry succeeds.
    await page.evaluate(id => {
      globalThis.networkStates = [];
      const tick = () => {
        const state = globalThis.networkEdits();
        const last = globalThis.networkStates.at(-1);
        const latest = globalThis.networkInputs.at(-1)?.text;
        if (last?.save !== state.save || last?.revision !== state.revision || last?.latest !== latest)
          globalThis.networkStates.push({ save: state.save, revision: state.revision,
            latest, text: state.document.activeDraft.blocks.find(b => b.id === id)?.text,
            at: performance.now() });
        requestAnimationFrame(tick);
      };
      tick();
    }, row.id);
    for (const key of burst) {
      await page.keyboard.press(key);
      await delay(40);
    }
    const expected = row.text + burst;
    let saved, drainAt, splitAt;
    if (mode === "normal") {
      // Immediately request a structural action, without waiting for a save.
      await page.keyboard.press("Tab");
      splitAt = await page.evaluate(() => globalThis.networkActionAt);
      assert.ok(Number.isFinite(splitAt), "missing action timestamp");
      saved = await waitSaved(page, row, expected, size + 1, initial.revision);
      drainAt = saved.observedAt;
      const blocks = saved.document.activeDraft.blocks;
      assert.equal(blocks[size / 2 + 1].type, "narration");
      assert.equal(blocks[size / 2 + 1].text, "");
      assert.deepEqual(blocks.filter(b => b.id !== row.id && b.id !== blocks[size / 2 + 1].id),
        script.activeDraft.blocks.filter(b => b.id !== row.id), "unrelated rows changed");
      assertHead(await session.request(routePath), saved, size + 1, row.id, expected);
    } else if (mode === "retry") {
      saved = await waitSaved(page, row, expected, size, initial.revision);
      drainAt = saved.observedAt;
      assertHead(await session.request(routePath), saved, size, row.id, expected);
    } else {
      await page.waitForFunction(() => globalThis.networkEdits().save === "conflict", null, { timeout: 120_000 });
      const state = await page.evaluate(() => globalThis.networkEdits());
      assert.equal(state.document.activeDraft.blocks.find(b => b.id === row.id).text, expected);
      assert.equal(state.revision, initial.revision);
      const head = await session.request(routePath);
      assert.equal(head.revision, external.revision);
      assert.equal(head.digest, external.digest);
      assert.equal(head.document.title, "Concurrent synthetic edit");
      assert.equal(head.document.activeDraft.blocks.find(b => b.id === row.id).text, row.text);
    }
    const complete = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end");
    await complete;
    const inputs = await page.evaluate(() => globalThis.networkInputs);
    const states = await page.evaluate(() => globalThis.networkStates);
    assert.equal(inputs.length, burst.length);
    assert.ok(inputs.every((input, i) => input.visible && input.text === row.text + burst.slice(0, i + 1)),
      "optimistic input not visible or edits reordered");
    assert.ok(states.every(s => s.save !== "saved" || s.latest === undefined || s.text === s.latest),
      "Saved was shown before the latest typed text entered the writer document");
    assert.deepEqual(errors, []);
    attachBrowserReceipts(requests, await page.evaluate(() => globalThis.networkReceipts));
    assert.ok(requests.every(r => r.ackAt !== null && r.status >= 200), "unfinished request");
    if (drainAt !== undefined) {
      assert.ok(drainAt >= inputs.at(-1).at && requests.every(r => r.ackAt <= drainAt), "saved observed before receipt");
      if (splitAt !== undefined) assert.ok(splitAt >= inputs.at(-1).at && drainAt >= splitAt, "invalid action ordering");
    }
    if (mode === "retry") {
      assert.ok(states.some(s => s.save === "failed"), "transient failure never surfaced");
      assert.equal(requests.filter(r => r.status === 503).length, 1);
    }
    if (mode === "conflict") {
      assert.ok(requests.some(r => r.status === 409), "no real revision conflict");
      assert.ok(!states.some(s => s.save === "saved" && s.revision > initial.revision), "false Saved after conflict");
    }
    const result = { size, rtt, mode, inputToPaintMs: percentiles(paintLatencies(events, burst.length)),
      editToAckMs: mode === "conflict" ? null : percentiles(ackLatencies(inputs, requests)),
      maxUnacknowledgedInputs: mode === "conflict" ? null : maxUnacknowledged(inputs, requests),
      backlogDrainMs: drainAt === undefined ? null : drainAt - inputs.at(-1).at,
      immediateActionToSavedMs: splitAt === undefined ? null : drainAt - splitAt,
      requests: summarizeRequests(requests), requestTrace: requests.map(({ text, ...record }) => ({
        ...record, textLength: text?.length ?? null })), states };
    if (mode === "normal") {
      // Undo split, then the entire typing group. Verify the saved head at
      // each step; no stale receipt may claim the document is saved.
      await page.keyboard.press("Control+z");
      let undone = await waitSaved(page, row, expected, size, saved.revision);
      assertHead(await session.request(routePath), undone, size, row.id, expected);
      await page.keyboard.press("Control+z");
      undone = await waitSaved(page, row, row.text, size, undone.revision);
      assertHead(await session.request(routePath), undone, size, row.id, row.text);
      assert.deepEqual(undone.document.activeDraft.blocks, script.activeDraft.blocks);
      await prose.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("x");
      saved = await waitSaved(page, row, row.text + "x", size, undone.revision);
    }
    await page.unrouteAll({ behavior: "wait" });
    assert.deepEqual(errors, []);
    const reloadHead = await session.request(routePath);
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const reloaded = await page.evaluate(async () => (await import("/next/app.js")).currentEdits());
    const reloadText = mode === "normal" ? row.text + "x" : mode === "retry" ? expected : row.text;
    assertHead(reloadHead, reloaded, size, row.id, reloadText);
    assert.equal(await prose.textContent(), reloadText);
    if (mode !== "conflict") assert.equal(reloadHead.revision, saved.revision);
    return result;
  } catch (error) {
    // Report the first real refusal or state divergence, not only a timeout.
    const state = await page.evaluate(id => {
      const state = globalThis.networkEdits?.();
      return state && { save: state.save, revision: state.revision, message: state.message,
        rows: state.document.activeDraft.blocks.length,
        text: state.document.activeDraft.blocks.find(b => b.id === id)?.text,
        visible: document.querySelector(`[data-prose="${id}"]`)?.textContent,
        inputs: globalThis.networkInputs };
    }, row.id).catch(() => null);
    console.error(JSON.stringify({ size, rtt, mode, state, errors,
      requests: requests.map(({ kind, status, command, expectedRevision, revision }) => ({ kind, status, command, expectedRevision, revision })) }));
    throw error;
  } finally {
    await page.close();
  }
}

export function selectCases(args) {
  const all = [...NETWORK_DELAYS.map(rtt => [rtt, "normal", SCRIPT_SIZES]), [150, "retry", [300]], [150, "conflict", [300]]];
  if (!args.length) return all;
  assert.ok(args.length % 2 === 0, "expected --case SIZE:RTT:MODE");
  const requested = new Set();
  for (let i = 0; i < args.length; i += 2) {
    assert.equal(args[i], "--case", "expected --case SIZE:RTT:MODE");
    const key = args[i + 1];
    assert.ok(all.some(([rtt, mode, sizes]) => sizes.some(size => key === `${size}:${rtt}:${mode}`)), "unknown benchmark case");
    assert.ok(!requested.has(key), "duplicate benchmark case");
    requested.add(key);
  }
  return all.map(([rtt, mode, sizes]) => [rtt, mode, sizes.filter(size => requested.has(`${size}:${rtt}:${mode}`))])
    .filter(([, , sizes]) => sizes.length);
}

async function main() {
  const fixture = await import("./long-script.mjs");
  const { AppSession, startHost } = await import("./seed-design-script.mjs");
  const { chromium } = await import("playwright");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  console.log(JSON.stringify({ sha, node: process.version, platform: process.platform,
    timingNote: "serverHandlerMs is host request-start to response headers (incl. parsing, computation and DB wait, not CPU self time); serviceRoundTripMs includes loopback HTTP/body transfer. Injected wait measured separately. Input, action, parsed save receipt and Saved observation use the same browser monotonic clock. Non-success receipt is observed at response status." }));
  const browser = await chromium.launch();
  try {
    for (const [rtt, mode, sizes] of selectCases(process.argv.slice(2))) {
      const host = await startHost({ NODE_OPTIONS: [process.env.NODE_OPTIONS,
        "--import=" + new URL("./long-script-network-server.mjs", import.meta.url).href].filter(Boolean).join(" ") });
      try {
        const page = await browser.newPage();
        await page.goto(host.origin + "/#launch=" + host.launchCode);
        await page.waitForFunction(() => Boolean(localStorage.getItem("vera.authoring.sessionProof")));
        const session = new AppSession(page, host.origin);
        for (const size of sizes) {
          const result = await runCase(browser, host, session, fixture, size, rtt, mode);
          console.log(JSON.stringify({ ...result, typingTargetMiss: result.inputToPaintMs.p95 >= 100 }));
        }
        await page.close();
      } finally { await host.stop(); }
    }
  } finally { await browser.close(); }
}

if (import.meta.main) await main();
