/* global document, getComputedStyle -- callbacks execute in the enrolled browser. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const stressSizes = [
  { width: 1280, height: 800 },
  { width: 1152, height: 784 }, // the narrowest wide layout
  { width: 1025, height: 768 }, // the 1024 layout, stretched
  { width: 1024, height: 768 },
];
const heading = "A synthetic section with a deliberately long heading " + "and many descriptive words ".repeat(4).trim();
const longText = "Synthetic narration for responsive geometry. " + "The harbor is entirely fictional and this sentence has no associated media. ".repeat(5).trim();

// Actual document data with independent entity identities and valid token offsets;
// no captured design strings, intercepted document responses or real media.
export function stressDocument(projectId, count, id = randomUUID) {
  const title = "Authoring geometry synthetic fixture";
  const blocks = [{ type: "section", id: id(), orderKey: "stress-heading", title: heading, version: 1 }];
  for (let index = 0; index < count; index++) {
    const text = index % 2 ? "Short synthetic row." : longText;
    blocks.push({ type: "narration", id: id(), orderKey: "stress-row-" + String(index).padStart(3, "0"),
      text, version: 1, tokens: [...text.matchAll(/\S+/gu)].map(match => ({
        id: id(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
      })), primaryVisualSequence: { id: id(), version: 1, slots: [{
        id: id(), version: 1, kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval",
      }] }, overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] });
  }
  return { schemaVersion: "script-document/v2", id: id(), projectId, title,
    activeDraft: { blocks: count ? blocks : [], supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "0".repeat(64) };
}

// A scrolling row/card can legitimately be outside the visible Y range.
// Its controls must still fit within the owner and the panel horizontally.
export function geometryFailures({ viewport, frame, scrollport, panel, items }, epsilon = 1.5) {
  const failures = [];
  const nonzero = box => box && box.right > box.left && box.bottom > box.top;
  const insideX = (a, b) => a.left >= b.left - epsilon && a.right <= b.right + epsilon;
  const insideY = (a, b) => a.top >= b.top - epsilon && a.bottom <= b.bottom + epsilon;
  if (!nonzero(panel)) return ["panel has no geometry"];
  if (!nonzero(viewport)) return ["viewport has no geometry"];
  if (!nonzero(frame) || !insideX(frame, viewport) || !insideY(frame, viewport)) failures.push("frame outside viewport");
  if (!nonzero(scrollport) || !insideX(scrollport, viewport) || !insideY(scrollport, viewport)) failures.push("scrollport outside viewport");
  if (nonzero(frame) && nonzero(scrollport) && (!insideX(scrollport, frame) || !insideY(scrollport, frame))) failures.push("scrollport outside frame");
  // The document/card stack may extend vertically inside its scrollport, but
  // horizontal displacement is never permitted, including for empty panels.
  if (!insideX(panel, viewport)) failures.push("panel outside viewport");
  if (nonzero(frame) && !insideX(panel, frame)) failures.push("panel outside frame");
  if (nonzero(scrollport) && !insideX(panel, scrollport)) failures.push("panel outside scrollport");
  for (const { name, box, controls } of items) {
    if (!nonzero(box) || !insideX(box, panel)) failures.push(name + ": owner outside panel");
    if (!controls.length) failures.push(name + ": missing controls");
    for (const { name: control, box: rect } of controls) {
      if (!nonzero(rect) || !nonzero(box) || !insideX(rect, box) || !insideY(rect, box)) {
        failures.push(name + ": clipped or collapsed " + control);
      }
    }
    for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i], b = controls[j];
      if (nonzero(a.box) && nonzero(b.box) &&
          Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > epsilon &&
          Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > epsilon) {
        failures.push(name + ": overlapping " + a.name + " / " + b.name);
      }
    }
  }
  return failures;
}

const scriptPanel = { panel: "#next-narration", scrollport: "#next-page-scroller", items: "[data-z30-card]",
  controls: "[data-frame]" };
const sorting = { panel: "#next-sort-body", scrollport: "#next-page-scroller", items: "[data-ohead], [data-orow]",
  controls: "[data-osechandle], [data-ocollapse], [data-ogutter], [data-ohandle]" };
const library = { panel: "#next-side-panel [data-fpanel]", scrollport: "#next-side-panel", items: "[data-z41-card]",
  controls: "[data-ftitle], [data-flabadd], [data-flabrm], [data-flabfilter]" };

async function snapshot(page, config) {
  return page.locator(config.panel).evaluate((panel, { scrollport, items, controls }) => {
    const box = node => {
      if (!node) return null;
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    return { viewport: { left: 0, top: 0, right: globalThis.innerWidth, bottom: globalThis.innerHeight },
      frame: box(document.getElementById("next-frame")), scrollport: box(document.querySelector(scrollport)),
      panel: box(panel), items: (items ? [...panel.querySelectorAll(items)] : []).map((node, i) => ({
      name: "item " + i, box: box(node),
      controls: [...node.querySelectorAll(controls)].map((control, j) => ({
        name: control.getAttribute("aria-label") || "control " + j, box: box(control),
      })),
    })) };
  }, config);
}

async function hitAfterScroll(locator) {
  await locator.scrollIntoViewIfNeeded({ timeout: 30_000 });
  assert.equal(await locator.evaluate(node => {
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return node === hit || node.contains(hit);
  }), true, "last control is reachable, not obscured after scrolling");
}

// Renderer probes append synthetic DOM. Give each Library viewport its own
// page, so a previous probe's scroll/render lifecycle cannot leak into the
// next viewport. A stalled browser evaluation must fail, not consume the
// entire hosted seed job without a useful diagnosis.
export async function withLibraryStressPage(context, size, use, timeout = 120_000) {
  const page = await context.newPage();
  let timer;
  try {
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(30_000);
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(
        "Library stress " + size.width + "x" + size.height + " timed out")), timeout);
    });
    return await Promise.race([Promise.resolve().then(() => use(page)), deadline]);
  } finally {
    clearTimeout(timer);
    await page.close({ runBeforeUnload: false });
  }
}

async function fixture(page, pathname, body) {
  const result = await page.evaluate(async ({ pathname, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method: body === undefined ? "GET" : "POST",
      headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, body });
  assert.ok(result.status >= 200 && result.status < 300, "fixture API " + result.status);
  return result.body;
}

export async function assertContentStress({ next, page, origin, projectId, saved, readSaved, evidence }) {
  const dir = path.join(evidence, "authoring-content-stress-1879");
  await mkdir(dir, { recursive: true });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const records = [];
  const failures = [];
  const trial = await next.context().newPage();
  const ready = (target = trial) => target.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  const capture = async (state, size, observed, expected, errors, target = trial) => {
    const artifact = state + "-" + size.width + "x" + size.height + ".png";
    await target.screenshot({ path: path.join(dir, artifact), fullPage: false, timeout: 30_000 });
    const role = await target.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext?.role ?? "enrolled fixture");
    records.push({ sha, renderer: "Chromium /next", role, state, viewport: size, artifact,
      observed, expected, geometry: errors.length ? "FAIL" : "PASS", errors, visual: "NEEDS_EVIDENCE" });
    failures.push(...errors.map(error => state + " " + size.width + ": " + error));
    await writeFile(path.join(dir, "receipt.json"), JSON.stringify(records, null, 2) + "\n");
  };
  try {
    for (const [state, count] of [["dense", 18], ["short", 1], ["empty", 0]]) {
      const id = randomUUID();
      const doc = stressDocument(id, count);
      await fixture(page, "/authoring/projects", { projectId: id, title: doc.title,
        clientRequestId: randomUUID(), document: doc });
      const receipt = await fixture(page, "/authoring/projects/" + id + "/document");
      assert.equal(receipt.document.activeDraft.blocks.length, count ? count + 1 : 0);
      for (const size of stressSizes) {
        await trial.setViewportSize(size);
        const url = origin + "/next/?project=" + id;
        for (const zoom of state === "dense" ? ["default", "small"] : ["default"]) {
          await trial.goto(url + (zoom === "small" ? "&text=small" : ""));
          await ready();
          const script = trial.locator("#next-doc-body");
          const observed = await script.evaluate(node => ({
            zoom: Number(getComputedStyle(node).zoom), width: node.clientWidth, scrollWidth: node.scrollWidth,
            left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right,
          }));
          const measured = await snapshot(trial, scriptPanel);
          const errors = geometryFailures(measured);
          if (measured.items.length !== count) errors.push("expected " + count + " On Camera cards, found " + measured.items.length);
          if (Math.abs(observed.zoom - (zoom === "small" ? 0.8 : 1)) > 0.01) errors.push("wrong supported script zoom");
          if (observed.scrollWidth > observed.width + 2) errors.push("script content overflows horizontally");
          if (observed.left < measured.panel.left - 1.5 || observed.right > measured.panel.right + 1.5) errors.push("script content outside page horizontally");
          await capture("script-" + state + "-" + zoom, size, { ...observed, ...measured }, "document content fits at requested zoom within viewport and frame", errors);
        }
        if (!count) continue; // no invented empty Sorting entry; existing empty seed checks remain.
        await trial.goto(url + "&z56-state=sorting");
        await ready();
        const rows = trial.locator("#next-sort-body [data-orow]");
        await rows.nth(count - 1).waitFor();
        assert.equal(await rows.count(), count);
        const measured = await snapshot(trial, sorting);
        const errors = geometryFailures(measured);
        const last = rows.last().locator("[data-ohandle]");
        await capture("sorting-" + state, size, { rows: count, ...measured },
          "frame, scrolling panel and row controls remain contained and separate", errors);
        if (errors.length === 0) await hitAfterScroll(last);
        if (state === "dense" && [1280, 1152].includes(size.width) && errors.length === 0) {
          // Mutate only this private page using CSSOM (no inline stylesheet/CSP bypass).
          // A displaced control must be rejected by the SAME geometry assertion.
          const handle = rows.first().locator("[data-ohandle]");
          const displace = async (target, expectedError) => {
            const prior = await target.evaluate(node => {
              const old = { value: node.style.getPropertyValue("transform"), priority: node.style.getPropertyPriority("transform"), hadStyle: node.hasAttribute("style") };
              node.style.setProperty("transform", "translateX(2000px)", "important");
              return old;
            });
            try {
              const mutated = await snapshot(trial, sorting);
              const detected = geometryFailures(mutated);
              assert.ok(detected.some(error => error.includes(expectedError)),
                "negative control must detect " + expectedError);
              return { mutated, detected };
            } finally {
              await target.evaluate((node, value) => {
                node.style.removeProperty("transform");
                if (value.value) node.style.setProperty("transform", value.value, value.priority);
                if (!value.hadStyle && !node.style.length) node.removeAttribute("style");
              }, prior);
            }
          };
          const rowHandle = await displace(handle, "clipped or collapsed");
          assert.deepEqual(geometryFailures(await snapshot(trial, sorting)), []);
          const wholePanel = await displace(trial.locator(sorting.panel), "panel outside viewport");
          assert.deepEqual(geometryFailures(await snapshot(trial, sorting)), []);
          await writeFile(path.join(dir, "negative-control-" + size.width + ".json"), JSON.stringify({ sha, state: "sorting-dense", viewport: size,
            mutation: "translate row handle and whole panel separately 2000px", rowHandle, wholePanel, detected: true, restored: true }, null, 2) + "\n");
        }
        assert.deepEqual(await fixture(page, "/authoring/projects/" + id + "/document"), receipt);
      }
    }
    // Resizing an open Sorting list, without a new page load, refits every row's summary.
    await trial.setViewportSize({ width: 1279, height: 784 });
    await trial.goto(origin + "/next/?project=" + projectId + "&z56-state=sorting");
    await ready();
    for (const width of [1160, 1030, 1279]) {
      await trial.setViewportSize({ width, height: 784 });
      await trial.waitForFunction(() => {
        const texts = [...document.querySelectorAll("#next-sort-body [data-otext]")];
        return texts.length > 0 && texts.every(node => node.scrollWidth <= node.clientWidth + 1);
      }, undefined, { timeout: 10_000 }).catch(() => failures.push("sorting resized to " + width + ": row endings are cut off"));
    }
    await trial.close({ runBeforeUnload: false });
    for (const size of stressSizes) {
      const viewport = size.width + "x" + size.height;
      await withLibraryStressPage(next.context(), size, async libraryPage => {
        console.log("Authoring stress Library " + viewport + ": navigate");
        await libraryPage.setViewportSize(size);
        await libraryPage.goto(origin + "/next/?project=" + projectId);
        await ready(libraryPage);
        const base = libraryPage.locator("[data-z41-card]").first();
        await base.waitFor({ timeout: 30_000 });
        // Private renderer probes, not catalog writes. Use product templates and CSS,
        // preserve existing card ownership and avoid acting on fabricated card IDs.
        await base.evaluate(async node => {
          const { renderFootageCard, ownedLibraryCard } = await import("/next/z41-library-footage.js");
          const card = ownedLibraryCard(node);
          for (let i = 0; i < 8; i++) {
            const probe = renderFootageCard(document, node.getAttribute("data-df-variant"), {
              ...card, clipId: "1879-synthetic-" + i, title: "Very long synthetic clip title " + "with descriptive words ".repeat(5),
              labels: ["LongUnbrokenSyntheticLabel".repeat(5), "Synthetic label with many words ".repeat(3).trim()],
              transcript: "Synthetic transcript only, no media. ".repeat(8),
            });
            node.parentElement.append(probe);
          }
        });
        const probes = libraryPage.locator('[data-z41-card^="1879-synthetic-"]');
        assert.equal(await probes.count(), 8);
        assert.equal(await probes.last().getAttribute("data-z41-media"), "unavailable");
        await probes.first().scrollIntoViewIfNeeded({ timeout: 30_000 });
        const measured = await snapshot(libraryPage, library);
        const errors = geometryFailures(measured);
        await capture("library-dense-missing-media", size, measured,
          "frame, scrolling panel, long title and label controls remain contained, missing media remains explicit", errors, libraryPage);
        console.log("Authoring stress Library " + viewport + ": captured; verify last control");
        if (!errors.length) await hitAfterScroll(probes.last().locator("[data-flabadd]"));
        console.log("Authoring stress Library " + viewport + ": complete");
      });
    }
    assert.deepEqual(await readSaved(), saved, "shared seed remains unchanged");
    assert.deepEqual(failures, [], "stress geometry failures (see exact-state receipts)");
  } finally {
    if (!trial.isClosed()) await trial.close({ runBeforeUnload: false });
  }
}
