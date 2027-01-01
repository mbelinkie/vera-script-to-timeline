/* global document, performance, requestAnimationFrame, sessionStorage, location, MutationObserver, URL */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { AppSession, startHost } from "./seed-design-script.mjs";
import { percentiles } from "./long-script-network.mjs";
import { structuralRequestKind } from "./structural-script-server.mjs";
import { STRUCTURAL_SIZES, complexScript, activeIds, targets, movedOrder, assertMoved,
  assertStashed, assertRestored, assertPlaced } from "./structural-script-fixture.mjs";

const ready = '#next-frame[data-state="ready"]';
const timeout = 120_000;
const undo = "#next-z11-row2 [data-undo]";
const scriptRows = "#z20-script [data-rowband]";
const sortRows = "#next-sort-body [data-orow]";
const storageKey = "structural-benchmark-v1";

// Install before the application captures fetch. Preserve the actual parsed
// response and distinguish browser receipt time from visible state and drain.
// The operation survives the real navigation on sorting accept/discard.
export function installClock(key) {
  const now = () => performance.timeOrigin + performance.now();
  const read = () => JSON.parse(sessionStorage.getItem(key) || "null");
  const write = value => sessionStorage.setItem(key, JSON.stringify(value));
  const update = (id, fn) => {
    const record = read();
    if (record?.id !== id) return;
    fn(record);
    write(record);
  };
  globalThis.structuralArm = config => write({ ...config, start: null, visible: null, frameOpportunity: null, drained: null, requests: [] });
  globalThis.structuralRead = read;
  const onAction = event => {
    const record = read();
    if (!record || record.start !== null || event.type !== record.event || !event.isTrusted) return;
    if (record.selector && !event.target.closest?.(record.selector)) return;
    update(record.id, r => { r.start = now(); });
    performance.mark("structural:" + record.id + ":start");
  };
  for (const type of ["click", "pointerup"]) document.addEventListener(type, onAction, true);
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async function (input, options) {
    const path = new URL(typeof input === "string" ? input : input.url, location.href).pathname;
    const method = options?.method ?? input?.method ?? "GET";
    const kind = method === "POST" && path === "/authoring/command" ? "command"
      : method === "POST" && path === "/authoring/research-insert" ? "clip"
      : method === "POST" && path.endsWith("/sorting-trial") ? "sorting"
      : method === "POST" && path.endsWith("/document/extras-operations") ? "restore"
      : method === "PUT" && path.endsWith("/document") ? "save" : null;
    const record = read();
    if (!kind || !record || record.start === null || record.complete) return original(input, options);
    const startedAt = now(), index = record.requests.length;
    update(record.id, r => r.requests.push({ kind, path, method, startedAt, status: null, ackAt: null }));
    const response = await original(input, options);
    const headerNumber = name => {
      const value = response.headers.get(name);
      return value === null ? null : Number(value);
    };
    update(record.id, r => Object.assign(r.requests[index], { status: response.status,
      cpuMs: headerNumber("x-vera-structural-process-cpu-ms"), handlerMs: headerNumber("x-vera-structural-handler-ms"),
      ...(response.ok ? {} : { ackAt: now() }) }));
    const json = response.json.bind(response);
    response.json = async () => {
      const value = await json();
      update(record.id, r => Object.assign(r.requests[index], {
        ackAt: now(), revision: value.revision ?? value.receipt?.revision ?? null,
        digest: value.digest ?? value.receipt?.digest ?? null, ok: value.ok !== false,
      }));
      return value;
    };
    return response;
  };
  // Observe the exact expected rendered row order and target card/parked state,
  // not a generic spinner or the fetch's success status.
  const inspect = () => {
    const r = read();
    if (!r || r.start === null || r.complete) return;
    const frame = document.querySelector('#next-frame[data-state="ready"]');
    if (!frame) return;
    if (r.visible === null) {
      const order = [...document.querySelectorAll(r.rows)].map(n => n.getAttribute(r.attribute));
      const correct = JSON.stringify(order) === JSON.stringify(r.expected) &&
        (!r.present || document.querySelector(r.present)) &&
        (!r.absent || !document.querySelector(r.absent)) &&
        (!r.cardSelector || document.querySelectorAll(r.cardSelector).length === r.cardCount);
      if (correct) {
        update(r.id, x => { x.visible = now(); });
        performance.mark("structural:" + r.id + ":visible");
        requestAnimationFrame(() => requestAnimationFrame(() => update(r.id, x => { x.frameOpportunity = now(); })));
      }
    }
    if (r.revision !== null && r.drained === null && frame.dataset.save === "saved") {
      // A stale saved flag is not a drain: require the exact writer revision.
      import("/next/app.js").then(app => {
        const state = app.currentEdits();
        if (state?.save === "saved" && state.revision === r.revision && !state.message)
          update(r.id, x => { x.drained ??= now(); });
      });
    }
  };
  new MutationObserver(inspect).observe(document, { subtree: true, childList: true, attributes: true });
  document.addEventListener("DOMContentLoaded", inspect);
}

export function sample(record, head = null, events = []) {
  assert.ok(Number.isFinite(record.start), "missing trusted input event");
  assert.ok(Number.isFinite(record.visible) && record.visible >= record.start, "missing correct rendered state");
  assert.ok(record.requests.length, "missing actual request");
  for (const req of record.requests) {
    assert.equal(structuralRequestKind(req.path, req.method), req.kind);
    assert.ok(req.status >= 200 && req.status < 300 && req.ok !== false, "refused operation cannot be a timing success");
    assert.ok(Number.isFinite(req.ackAt) && req.ackAt >= req.startedAt && req.startedAt >= record.start, "missing parsed receipt");
    assert.ok(Number.isFinite(req.cpuMs) && req.cpuMs >= 0 && Number.isFinite(req.handlerMs) && req.handlerMs >= 0, "missing host measurement");
  }
  const receipt = head && record.requests.findLast(r => r.revision === head.revision && r.digest === head.digest);
  if (head) assert.ok(receipt, "no matching durable saved receipt");
  const marks = events.filter(e => e.name === "structural:" + record.id + ":visible");
  const visible = marks.at(-1);
  const paint = visible && events.find(e => e.name === "Paint" && e.pid === visible.pid && e.tid === visible.tid && e.ts >= visible.ts);
  return { clickToCorrectMs: record.visible - record.start,
    paintAfterCorrectMs: paint ? (paint.ts - visible.ts) / 1000 : null,
    frameOpportunityMs: record.frameOpportunity === null ? null : record.frameOpportunity - record.start,
    queueDrainMs: record.drained === null ? null : record.drained - record.start,
    savedReceiptMs: receipt ? receipt.ackAt - record.start : null,
    commandCpuMs: record.requests.filter(r => r.kind !== "save").reduce((n, r) => n + r.cpuMs, 0),
    saveCpuMs: record.requests.filter(r => r.kind === "save").reduce((n, r) => n + r.cpuMs, 0),
    requests: record.requests };
}

export function summarize(samples) {
  const metrics = ["clickToCorrectMs", "paintAfterCorrectMs", "frameOpportunityMs", "queueDrainMs",
    "savedReceiptMs", "commandCpuMs", "saveCpuMs"];
  return Object.fromEntries(metrics.map(key => {
    const values = samples.map(s => s[key]).filter(v => v !== null);
    return [key, { missing: samples.length - values.length, ...(values.length ? percentiles(values) : {}) }];
  }));
}

async function exercise(browser, size, report) {
  const host = await startHost({ VERA_FIDELITY_YOUTUBE_PRESENTATION: "1",
    NODE_OPTIONS: [process.env.NODE_OPTIONS, "--import=" + new URL("./structural-script-server.mjs", import.meta.url).href].filter(Boolean).join(" ") });
  let context;
  try {
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    const fixture = await context.newPage();
    await fixture.goto(host.origin + "/#launch=" + host.launchCode);
    await fixture.waitForFunction(() => Boolean(globalThis.localStorage.getItem("vera.authoring.sessionProof")));
    const session = new AppSession(fixture, host.origin);
    const base = host.presentationDocument, doc = complexScript(base, size), id = doc.projectId;
    const path = "/authoring/projects/" + id + "/document";
    await session.request("/authoring/projects", "POST", { projectId: id, title: base.title, clientRequestId: randomUUID(), document: base });
    const initial = await session.request(path);
    await session.request(path, "PUT", { expectedRevision: initial.revision, clientMutationId: randomUUID(), document: doc });
    const read = () => session.request(path);
    const original = await read();
    assert.deepEqual(original.document, doc);
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    await page.addInitScript(installClock, storageKey);
    const cdp = await context.newCDPSession(page);
    const events = [];
    cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value.filter(e => e.name === "Paint" || e.name?.startsWith("structural:"))));
    const address = host.origin + "/next/?project=" + id;
    const stashAddress = address + "&panel=stash";
    const state = () => page.evaluate(async () => (await import("/next/app.js")).currentEdits());
    const open = async url => { await page.goto(url); await page.locator(ready).waitFor(); };
    const click = selector => page.locator(selector).click();
    const saved = async (previous, oracle) => {
      await page.waitForFunction(revision => {
        const frame = document.querySelector('#next-frame[data-state="ready"]');
        return frame?.dataset.save === "saved" && Number(frame.dataset.revision) === revision;
      }, previous.revision + 1, { timeout });
      const head = await read(), current = await state();
      assert.equal(head.revision, previous.revision + 1);
      assert.equal(current.save, "saved");
      assert.equal(current.message, "");
      assert.equal(current.revision, head.revision);
      assert.equal(current.digest, head.digest);
      assert.deepEqual(current.document, head.document);
      oracle(head.document);
      return head;
    };
    const reload = async head => {
      await page.reload(); await page.locator(ready).waitFor();
      const current = await state();
      assert.equal(current.revision, head.revision);
      assert.equal(current.digest, head.digest);
      assert.deepEqual(current.document, head.document);
      assert.deepEqual(await read(), head);
    };
    const pending = [];
    const arm = async (name, selector, expected, options = {}) => {
      const config = { id: randomUUID(), name, selector, expected, event: "click", rows: scriptRows,
        attribute: "data-rowband", revision: null, ...options };
      await page.evaluate(config => globalThis.structuralArm(config), config);
    };
    const finish = async (name, head = null) => {
      await page.waitForFunction(() => {
        const r = globalThis.structuralRead();
        return r?.visible !== null && r?.frameOpportunity !== null && r?.requests.length &&
          r.requests.every(q => q.ackAt !== null) && (r.revision === null || r.drained !== null);
      }, null, { timeout });
      const record = await page.evaluate(() => globalThis.structuralRead());
      assert.equal(record.name, name);
      // The sorting accept navigates to a newly loaded saved head, where
      // no writer queue exists. For ordinary writes the queue must drain.
      if (head && name !== "sort-accept") assert.ok(record.drained !== null, "missing queue drain");
      pending.push({ name, record, head: head && { revision: head.revision, digest: head.digest } });
      await page.evaluate(key => {
        const record = globalThis.structuralRead(); record.complete = true;
        sessionStorage.setItem(key, JSON.stringify(record));
      }, storageKey);
    };
    const target = targets(doc), expected = activeIds(doc);
    const moved = movedOrder(expected, target.moveIds, target.destination.beforeRowId);
    const sortOptions = { rows: sortRows, attribute: "data-orow" };
    await open(stashAddress);
    await cdp.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing", transferMode: "ReportEvents" });
    const move = async () => {
      for (const row of target.moveIds) await click('[data-orow="' + row + '"] [data-ogutter]');
      await click("[data-omoveto]");
      const choice = '[data-z56-destination][data-section-id="' + target.destination.sectionId +
        '"][data-before-row-id="' + target.destination.beforeRowId + '"]';
      await arm("move-preview", choice, moved, sortOptions);
      await click(choice);
      await page.locator('#next-sort-toolbar [data-oundo][aria-disabled="false"]').waitFor();
      await finish("move-preview");
      assert.deepEqual(await read(), original);
    };
    await click("[data-otosort]"); await page.locator(ready).waitFor();
    await move();
    await arm("sort-undo", "[data-oundo]", expected, sortOptions);
    await click("[data-oundo]");
    await page.locator('#next-sort-toolbar [data-oundo][aria-disabled="true"]').waitFor();
    await finish("sort-undo");
    assert.deepEqual(await read(), original);
    // Undo may keep the selection; clear it before repeating the move.
    await page.keyboard.press("Escape");
    await move();
    await click("[data-oback]");
    const confirmation = page.waitForEvent("dialog").then(d => d.accept());
    await arm("sort-discard", "[data-odiscardall]", expected, { absent: "#next-sort-body" });
    await Promise.all([confirmation, click("[data-odiscardall]")]);
    await page.waitForURL(stashAddress); await page.locator(ready).waitFor();
    await finish("sort-discard");
    assert.deepEqual(await read(), original);
    await click("[data-otosort]"); await page.locator(ready).waitFor();
    await move();
    await click("[data-oback]");
    await arm("sort-accept", "[data-oaccept]", moved, { absent: "#next-sort-body" });
    await click("[data-oaccept]");
    await page.waitForURL(stashAddress); await page.locator(ready).waitFor();
    let head = await read();
    assert.equal(head.revision, original.revision + 1);
    assertMoved(doc, head.document, target.moveIds, target.destination.beforeRowId);
    await finish("sort-accept", head);
    await reload(head);
    const sorted = head, rowId = target.stashId;
    const parked = '[data-cmt-stash] [data-sitem="' + rowId + '"]';
    const menu = '[data-rowmenu="' + rowId + '"]';
    const withoutRow = moved.filter(id => id !== rowId);
    await click(menu);
    await arm("stash", '[data-cmt-rm-item="stash"]', withoutRow, { present: parked, revision: head.revision + 1 });
    await click('[data-cmt-rm-item="stash"]');
    head = await saved(head, after => assertStashed(sorted.document, after, rowId));
    await finish("stash", head);
    const stashed = head, gap = head.document.stash.find(b => b.rows.some(row => row.id === rowId)).originalGap;
    await click('[data-cmt-stash] [data-more="' + rowId + '"]');
    await click('[data-smenu] [data-sact="place"]');
    const choices = page.locator("[data-place] [data-gap]");
    const gaps = await choices.evaluateAll(nodes => nodes.map(n => JSON.parse(n.getAttribute("data-gap"))));
    const index = gaps.findIndex(g => JSON.stringify(g) === JSON.stringify([gap.sectionId, gap.afterRowId, gap.beforeRowId]));
    assert.ok(index >= 0, "missing original gap");
    await choices.nth(index).locator("input").check();
    await arm("restore", "[data-placego]", moved, { absent: parked, revision: head.revision + 1 });
    await click("[data-placego]");
    head = await saved(head, after => assertRestored(stashed.document, after, rowId, gap));
    await finish("restore", head);
    await arm("undo-restore", undo, withoutRow, { present: parked, revision: head.revision + 1 });
    await click(undo);
    head = await saved(head, after => assert.deepEqual(after, stashed.document));
    await finish("undo-restore", head);
    await arm("undo-stash", undo, moved, { absent: parked, revision: head.revision + 1 });
    await click(undo);
    head = await saved(head, after => assert.deepEqual(after, sorted.document));
    await finish("undo-stash", head);
    await reload(head);
    await open(address);
    const pin = base.activeDraft.blocks.find(row => row.type === "visual_only").researchClip;
    assert.ok(pin?.clipId, "prepared fixture lacks clip identity");
    const source = page.locator('[data-z53-library][data-z41-card="' + pin.clipId + '"]');
    const column = page.locator('[data-rowid="' + target.clipRowId + '"]');
    await column.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await source.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await source.evaluate(node => node.focus({ preventScroll: true }));
    await page.evaluate(() => new Promise(resolve => {
      let frames = 12; const tick = () => --frames ? requestAnimationFrame(tick) : resolve(); requestAnimationFrame(tick);
    }));
    const point = await source.evaluate(node => {
      const r = node.getBoundingClientRect();
      for (const y of [.5,.25,.75,.1,.9]) for (const x of [.06,.15,.4,.8,.95]) {
        const p = [r.left + r.width*x, r.top + r.height*y], hit = document.elementFromPoint(...p);
        const control = hit?.closest("button,a,input,select,textarea,[contenteditable=true],[role=button],[data-z52-drag]");
        if (hit && node.contains(hit) && (!control || control === node || control.matches("[data-ftitle],[data-fthumb]"))) return p;
      }
      throw Error("No real drag origin");
    });
    const destination = await column.evaluate(node => {
      const r = node.getBoundingClientRect(), band = node.closest("[data-rowband]").getBoundingClientRect();
      const view = document.getElementById("next-page-scroller").getBoundingClientRect();
      const x = r.left+r.width/2, y = Math.max(band.top+18,r.top+18,view.top+80);
      if (y > Math.min(r.bottom-18,band.bottom-18,view.bottom-80) || !node.contains(document.elementFromPoint(x,y))) throw Error("Clip target not visible");
      return [x,y];
    });
    const cards = '[data-rowid="' + target.clipRowId + '"] > [data-next-card-payload]';
    const cardCount = await page.locator(cards).count(), clipBefore = head;
    const previousUndo = (await state()).undo;
    await page.mouse.move(...point); await page.mouse.down();
    try {
      await page.mouse.move(...destination, { steps: 8 });
      await page.locator("[data-z53-line]").waitFor();
      await arm("clip", null, moved, { event: "pointerup", cardSelector: cards, cardCount: cardCount + 1, revision: head.revision + 1 });
    } finally { await page.mouse.up(); }
    await page.waitForFunction(() => {
      const r = globalThis.structuralRead();
      return r.requests.some(q => q.kind === "clip" && q.ackAt !== null);
    }, null, { timeout });
    const clipRequest = (await page.evaluate(() => globalThis.structuralRead())).requests.find(q => q.kind === "clip");
    if (clipRequest.status >= 400 || clipRequest.ok === false) {
      await page.waitForFunction(async () => {
        const state = (await import("/next/app.js")).currentEdits();
        return !!state?.message && state.save !== "saving";
      }, null, { timeout });
      assert.deepEqual(await read(), clipBefore, "refused placement changed persisted head");
      assert.deepEqual((await state()).undo, previousUndo, "refusal changed undo");
      assert.deepEqual((await state()).document, clipBefore.document, "refusal changed local document");
      assert.equal(await page.locator(cards).count(), cardCount);
      report({ size, operation: "clip", status: "refused", request: clipRequest });
    } else {
      let payloadId;
      head = await saved(head, after => { payloadId = assertPlaced(clipBefore.document, after, target.clipRowId, pin); });
      assert.equal(await page.locator(cards + '[data-next-card-payload="' + payloadId + '"]').count(), 1);
      await finish("clip", head);
      // Verify the actual persisted placement with a fresh reader without
      // destroying the active writer's Undo history.
      const reader = await context.newPage();
      try {
        await reader.goto(address); await reader.locator(ready).waitFor({ timeout });
        const reopened = await reader.evaluate(async () => (await import("/next/app.js")).currentEdits());
        assert.equal(reopened.revision, head.revision);
        assert.equal(reopened.digest, head.digest);
        assert.deepEqual(reopened.document, head.document);
        assert.equal(await reader.locator(cards + '[data-next-card-payload="' + payloadId + '"]').count(), 1);
      } finally { await reader.close(); }
      await arm("undo-clip", undo, moved, { cardSelector: cards, cardCount, revision: head.revision + 1 });
      await click(undo);
      head = await saved(head, after => assert.deepEqual(after, clipBefore.document));
      await finish("undo-clip", head);
      await reload(head);
    }
    const done = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end"); await done;
    for (const p of pending) report({ size, operation: p.name, status: "verified", ...sample(p.record, p.head, events) });
  } finally {
    await context?.close();
    await host.stop();
  }
}

async function main() {
  const repetitions = Number(process.env.VERA_STRUCTURAL_REPETITIONS ?? 5);
  assert.ok(Number.isInteger(repetitions) && repetitions > 0);
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const records = [];
  const report = record => { records.push(record); console.log(JSON.stringify(record)); };
  try {
    for (const size of STRUCTURAL_SIZES) for (let i = 0; i < repetitions; i++) {
      await exercise(browser, size, record => report({ repetition: i + 1, ...record }));
    }
    for (const size of STRUCTURAL_SIZES) {
      const rows = records.filter(r => r.size === size);
      for (const operation of new Set(rows.map(r => r.operation))) {
        const all = rows.filter(r => r.operation === operation), verified = all.filter(r => r.status === "verified");
        console.log(JSON.stringify({ size, operation, attempts: all.length, verified: verified.length,
          refused: all.length - verified.length, metrics: summarize(verified) }));
      }
    }
    if (records.some(r => r.status !== "verified")) process.exitCode = 1;
  } finally { await browser.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
