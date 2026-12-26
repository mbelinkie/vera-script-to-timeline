/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { seedId } from "../seed-design-script.mjs";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { enrolledContext, recordNextRequests, withSeed } from "./measure-seed.mjs";

// The saved bed's rows, independently of the renderer: the seed report's row
// identities and the saved cue's own pins (the seed moves timelineOut to s18's end).
export function oracle(saved, report, audioVisualOnly = false) {
  const cues = (saved.document.rowAudioSpans ?? []).filter(span => ["music", "effects", "ambience", "dialogue"].includes(span.role ?? "music"));
  assert.equal(cues.length, audioVisualOnly ? 2 : 1, "exact saved music bed count");
  const specs = [{ key: "M1", title: "Harbor Tide Bed", rows: ["s16", "s17", "s18"] }];
  if (audioVisualOnly) specs.push({ key: "Z23-visual-only", title: "Pier Morning Strings", rows: ["s02", "k1", "s03"] });
  return specs.map(spec => {
    const cue = cues.find(span => span.id === seedId("music-cue", spec.key));
    assert.ok(cue, "saved cue " + spec.key);
    const ids = spec.rows.map(key => report.allRows[key]);
    const blocks = saved.document.activeDraft.blocks.filter(row => row.type !== "section" && row.state !== "deleted");
    const rows = blocks.slice(blocks.findIndex(row => row.id === ids[0]), blocks.findIndex(row => row.id === ids.at(-1)) + 1);
    assert.deepEqual(rows.map(row => row.id), ids);
    assert.deepEqual(rows.map(row => row.type), spec.key === "M1"
      ? ["narration", "narration", "narration"] : ["narration", "visual_only", "narration"]);
    assert.deepEqual(cue.timing.timelineIn, { kind: "row_edge", blockId: ids[0], edge: "start" });
    assert.deepEqual(cue.timing.timelineOut, { kind: "row_edge", blockId: ids.at(-1), edge: "end" });
    assert.equal(cue.source.researchSelection.title, spec.title);
    const spoken = row => (row.tokens ?? []).filter(token => token.spoken !== false);
    const words = rows.reduce((sum, row) => sum + spoken(row).length, 0);
    // r36 r24FirstLast, computed from the saved prose, not the product label helper.
    const describe = (row, token) => {
      const names = row.text.replace(/\[[^\]]*\]/gu, " ").match(/\S+/gu) ?? [];
      const excerpt = names.length > 8
        ? names.slice(0, 3).join(" ").replace(/[,;:.]+$/u, "") + "… " + names.slice(-5).join(" ")
        : names.join(" ");
      return `“${token.value}” in “${excerpt}”`;
    };
    const first = spoken(rows[0])[0], last = spoken(rows[2]).at(-1);
    const title = cue.source.researchSelection.title;
    const from = describe(rows[0], first), to = describe(rows[2], last);
    return {
      id: cue.id, title, rows: rows.map(row => row.id),
      startToken: first.id, endToken: last.id,
      faceLabel: `Audio bed ${title}, from ${from} to ${to}.`,
      capLabels: [`Audio bed ${title}, starts on ${from}.`, `Audio bed ${title}, ends on ${to}.`],
      duration: "~" + (words * 0.38).toFixed(1) + "s", texts: rows.map(row => row.type === "narration" ? row.text : undefined),
      primary: spec.key === "M1",
    };
  });
}

async function verify(next, viewport, bed) {
  await next.locator('[data-z23-face="' + bed.id + '"][data-df-variant="' + viewport + '"]').waitFor();
  const seen = await next.evaluate(id => {
    const root = document.querySelector("#z20-script");
    const parts = [...root.querySelectorAll("[data-z23-part]")].filter(node => node.dataset.z23Bed === id).map(node => ({
      part: node.dataset.z23Part, bed: node.dataset.z23Bed, row: node.dataset.z23Row,
      cell: node.parentElement.getAttribute("data-leftcell"), variant: node.dataset.dfVariant,
      top: node.style.top, height: node.getBoundingClientRect().height, pointer: getComputedStyle(node).pointerEvents,
      width: getComputedStyle(node).width, contentHeight: getComputedStyle(node).height,
      color: getComputedStyle(node).backgroundColor, clip: getComputedStyle(node).backgroundClip,
      select: getComputedStyle(node).userSelect,
    }));
    const faces = [...root.querySelectorAll("[data-z23-face]")].filter(node => node.dataset.z23Face === id).map(face => ({
      bed: face.dataset.z23Face, cell: face.parentElement.getAttribute("data-leftcell"),
      text: face.textContent, beforeProse: face.nextElementSibling?.hasAttribute("data-prose") ?? false,
      label: face.querySelector("button").getAttribute("aria-label"),
      expanded: face.querySelector("button").getAttribute("aria-expanded"),
      unwired: face.querySelector("button").hasAttribute("data-z23-unwired"),
    }));
    const outside = (node, step) => {
      let n = node[step];
      while (n?.dataset?.z22Cap) n = n[step];
      return n?.dataset.w ?? n?.querySelector("[data-w]")?.dataset.w;
    };
    const caps = [...root.querySelectorAll("[data-z23-cap]")].filter(node => node.dataset.z23Bed === id).map(cap => ({
      edge: cap.dataset.z23Cap, bed: cap.dataset.z23Bed, row: cap.closest("[data-prose]").dataset.prose,
      word: outside(cap, cap.dataset.z23Cap === "s" ? "nextElementSibling" : "previousElementSibling"),
      glyph: getComputedStyle(cap, "::after").content, tag: cap.tagName, width: cap.getBoundingClientRect().width,
      label: cap.getAttribute("aria-label"), pointer: getComputedStyle(cap).pointerEvents,
      select: getComputedStyle(cap).userSelect, text: cap.textContent, children: cap.childElementCount,
      nextVisual: cap.nextElementSibling?.dataset.z22Cap ?? null,
      nextVisualToken: cap.nextElementSibling?.dataset.z22Token ?? null,
    }));
    const prose = [...root.querySelectorAll("[data-prose]")].map(p => [p.dataset.prose, p.textContent]);
    return { parts, faces, caps, prose };
  }, bed.id);
  assert.deepEqual(seen.parts.map(({ part, bed, row, cell }) => [part, bed, row, cell]), [
    ["spine", bed.id, bed.rows[0], bed.rows[0]], ["tick-start", bed.id, bed.rows[0], bed.rows[0]],
    ["spine", bed.id, bed.rows[1], bed.rows[1]],
    ["spine", bed.id, bed.rows[2], bed.rows[2]], ["tick-end", bed.id, bed.rows[2], bed.rows[2]],
  ]);
  for (const part of seen.parts) {
    assert.equal(part.variant, viewport);
    assert.equal(part.pointer, "none");
    assert.equal(part.select, "none");
    assert.ok(part.height > 0 && /^-?\d+px$/u.test(part.top), "measured " + part.part);
    assert.equal(part.color, "rgb(110, 75, 143)");
    assert.equal(part.clip, "content-box");
    assert.equal(part.width, part.part === "spine" ? "2px" : "11px");
    if (part.part !== "spine") assert.equal(part.contentHeight, "2px");
  }
  // r36 tick hit area is 5 px; the last tick's visible stroke ends with the rail.
  const [firstSpine, startTick, , lastSpine, endTick] = seen.parts;
  assert.equal(parseFloat(startTick.top), parseFloat(firstSpine.top) - 5);
  assert.equal(parseFloat(endTick.top), parseFloat(lastSpine.top) + parseFloat(lastSpine.contentHeight) - 7);
  assert.deepEqual(seen.faces.map(({ bed: id, cell, text, beforeProse }) => ({ id, cell, text, beforeProse })),
    [{ id: bed.id, cell: bed.rows[0], text: "♪" + bed.title + bed.duration, beforeProse: true }]);
  assert.equal(seen.faces[0].label, bed.faceLabel);
  assert.equal(seen.faces[0].expanded, "false");
  assert.equal(seen.faces[0].unwired, false);
  assert.deepEqual(seen.caps.map(({ edge, bed: id, row, word, glyph, tag }) => ({ edge, id, row, word, glyph, tag })), [
    { edge: "s", id: bed.id, row: bed.rows[0], word: bed.startToken, glyph: JSON.stringify("⌈♪⁠"), tag: "SPAN" },
    { edge: "e", id: bed.id, row: bed.rows[2], word: bed.endToken, glyph: JSON.stringify("⁠♪⌋"), tag: "SPAN" },
  ]);
  assert.ok(seen.caps.every(cap => cap.width > 0));
  assert.deepEqual(seen.caps.map(cap => cap.label), bed.capLabels);
  for (const cap of seen.caps) {
    assert.equal(cap.pointer, "none");
    assert.equal(cap.select, "none");
    assert.equal(cap.text, "");
    assert.equal(cap.children, 0);
  }
  // The saved first s16 word starts a primary still. Its Z22 cap must stay
  // immediately beside that word, with the music start cap outside it.
  if (bed.primary) {
    assert.equal(seen.caps[0].nextVisual, "start");
    assert.equal(seen.caps[0].nextVisualToken, bed.startToken);
  }
  // The caps are drawn by CSS: the saved prose text is unchanged.
  const texts = new Map(seen.prose);
  bed.rows.forEach((row, i) => { if (bed.texts[i] !== undefined) assert.equal(texts.get(row), bed.texts[i]); });
}

async function verifyCounts(next, count) {
  for (const [selector, perBed] of [["[data-z23-face]", 1], ["[data-z23-part]", 5], ["[data-z23-cap]", 2]]) {
    assert.equal(await next.locator(selector).count(), count * perBed, selector);
  }
}

export default {
  id: "z23-music-brackets",
  setup({ saved, report }) { return oracle(saved, report)[0]; },
  async afterLoad({ next, viewport }, bed) {
    await verify(next, viewport, bed);
    await verifyCounts(next, 1);
    console.log("Z23 saved music bed:", bed.title, bed.rows.length, "rows", viewport);
  },
  async beforeResize({ next }) { return next.locator("[data-z23-face]").elementHandle(); },
  async resized({ next, viewport }, bed, face) {
    await verify(next, viewport, bed);
    await verifyCounts(next, 1);
    assert.ok(await face.evaluate(el => el.isConnected), "resize keeps the face node");
  },
  async afterResize(_ctx, _state, face) { await face?.dispose(); },
  async perViewportStates({ next, viewport }, bed) {
    // DF-71 turns the saved Music face into the real S17 opener.
    const face = next.locator('[data-z23-face="' + bed.id + '"] button');
    const panel = next.locator('[data-z70-audio-editable]');
    await face.click();
    await panel.waitFor();
    assert.equal(await panel.getAttribute("data-z70-dark-panel"), bed.id);
    assert.equal(await face.getAttribute("aria-expanded"), "true");
    await panel.locator('[data-f="fclose"]').click();
    await panel.waitFor({ state: "detached" });
    await face.focus();
    await next.keyboard.press("Enter");
    await panel.waitFor();
    assert.equal(await panel.getAttribute("data-z70-dark-panel"), bed.id);
    await panel.locator('[data-f="fclose"]').click();
    await panel.waitFor({ state: "detached" });
    await face.blur();
    // Proves the brackets come from saved data: a clone of the real page and receipt,
    // with the bed removed or ending a row earlier, renders that instead.
    const result = await next.evaluate(async ({ size, id, rows }) => {
      const { mountMusicBrackets } = await import("/next/z23-music-brackets.js");
      const saved = (await import("/next/app.js")).currentProject();
      const root = document.querySelector("#z20-script").cloneNode(true);
      root.querySelectorAll("[data-z23-part], [data-z23-face], [data-z23-cap]").forEach(node => node.remove());
      // cloneNode does not copy the text-node index. Rebuild the detached prose just as the app does.
      const { mountNarration } = await import("/next/narration-mounts.js");
      const { mountAnnotations } = await import("/next/z22-annotations.js");
      root.querySelectorAll("[data-prose]").forEach(node => node.remove());
      mountNarration(root, saved.head.document, size);
      mountAnnotations(root, saved, size);
      const before = root.innerHTML;
      const variant = spans => ({ ...saved, head: { ...saved.head, document: { ...saved.head.document, rowAudioSpans: spans } } });
      const cue = saved.head.document.rowAudioSpans.find(span => span.id === id);
      const count = doc => { const m = mountMusicBrackets(root, doc, size); const n = [...root.querySelectorAll("[data-z23-part=spine]")].map(s => s.dataset.z23Row); m.dispose(); return n; };
      const removed = count(variant([]));
      const shorter = count(variant([{ ...cue, timing: { ...cue.timing, timelineOut: { kind: "row_edge", blockId: rows[1], edge: "end" } } }]));
      const full = count(saved);
      return { removed, shorter, full, restored: root.innerHTML === before, live: saved.head.document.rowAudioSpans.length };
    }, { size: viewport, id: bed.id, rows: bed.rows });
    assert.deepEqual(result, { removed: [], shorter: bed.rows.slice(0, 2), full: bed.rows, restored: true, live: 1 });
  },
  async afterAllViewports({ browser, projectId }) {
    // A separate test host, named project and scratch media directory. Never
    // mutate the default receipt or synthesize a /next response.
    await withSeed(async ({ page, origin, projectId: variantId, saved, report, readSaved }) => {
      assert.notEqual(variantId, projectId);
      const beds = oracle(saved, report, true);
      const context = await enrolledContext(browser, page);
      try {
        const next = await context.newPage();
        const { requests, settled } = recordNextRequests(next, origin);
        for (const [viewport, size] of Object.entries(VIEWPORTS)) {
          await next.setViewportSize(size);
          await next.goto(origin + "/next/?project=" + variantId);
          await next.locator('#next-frame[data-state="ready"]').waitFor();
          await settled();
          const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
          assert.equal(receipt.project.projectId, variantId);
          assert.deepEqual(receipt.head, saved);
          await verifyCounts(next, 2);
          for (const bed of beds) await verify(next, viewport, bed);
          const second = next.locator('[data-z23-face="' + beds[1].id + '"] button');
          const panel = next.locator("[data-z70-audio-editable]");
          await second.click();
          await panel.waitFor();
          assert.equal(await panel.getAttribute("data-z70-dark-panel"), beds[1].id);
          await panel.locator('[data-f="fclose"]').click();
          await panel.waitFor({ state: "detached" });
          await second.focus();
          await next.keyboard.press("Enter");
          await panel.waitFor();
          assert.equal(await panel.getAttribute("data-z70-dark-panel"), beds[1].id);
          await panel.locator('[data-f="fclose"]').click();
          await panel.waitFor({ state: "detached" });
          await second.blur();
          await next.mouse.move(0, 0);
          assert.deepEqual(await readSaved(), saved, "variant remains read-only");
          assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
          console.log("Z23 separate saved audio-visual-only fixture:", variantId, viewport);
        }
      } finally { await context.close(); }
    }, { audioVisualOnly: true });
  },
  async empty({ next }) { assert.equal(await next.locator("[data-z23-part], [data-z23-face], [data-z23-cap]").count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z23-part], [data-z23-face], [data-z23-cap]").count(), 0); },
};
