/* global document, getComputedStyle */
import assert from "node:assert/strict";

// The saved bed's rows, independently of the renderer: the seed report's row
// identities and the saved cue's own pins (the seed moves timelineOut to s18's end).
function oracle(saved, report) {
  const cues = (saved.document.rowAudioSpans ?? []).filter(span => (span.role ?? "music") === "music");
  assert.equal(cues.length, 1, "the seed saves one music bed");
  const [cue] = cues;
  assert.deepEqual(cue.timing.timelineIn, { kind: "row_edge", blockId: report.allRows.s16, edge: "start" });
  assert.deepEqual(cue.timing.timelineOut, { kind: "row_edge", blockId: report.allRows.s18, edge: "end" });
  const rows = ["s16", "s17", "s18"].map(key => saved.document.activeDraft.blocks.find(row => row.id === report.allRows[key]));
  const spoken = row => row.tokens.filter(token => token.spoken !== false);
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
    duration: "~" + (words * 0.38).toFixed(1) + "s", texts: rows.map(row => row.text),
  };
}

async function verify(next, viewport, bed) {
  await next.locator('[data-z23-face][data-df-variant="' + viewport + '"]').waitFor();
  const seen = await next.evaluate(() => {
    const root = document.querySelector("#z20-script");
    const parts = [...root.querySelectorAll("[data-z23-part]")].map(node => ({
      part: node.dataset.z23Part, bed: node.dataset.z23Bed, row: node.dataset.z23Row,
      cell: node.parentElement.getAttribute("data-leftcell"), variant: node.dataset.dfVariant,
      top: node.style.top, height: node.getBoundingClientRect().height, pointer: getComputedStyle(node).pointerEvents,
      width: getComputedStyle(node).width, contentHeight: getComputedStyle(node).height,
      color: getComputedStyle(node).backgroundColor, clip: getComputedStyle(node).backgroundClip,
      select: getComputedStyle(node).userSelect,
    }));
    const faces = [...root.querySelectorAll("[data-z23-face]")].map(face => ({
      bed: face.dataset.z23Face, cell: face.parentElement.getAttribute("data-leftcell"),
      text: face.textContent, beforeProse: face.nextElementSibling?.hasAttribute("data-prose") ?? false,
      label: face.querySelector("button").getAttribute("aria-label"),
      expanded: face.querySelector("button").getAttribute("aria-expanded"),
      unwired: face.querySelector("button").hasAttribute("data-z23-unwired"),
    }));
    const outside = (node, step) => { let n = node[step]; while (n?.dataset?.z22Cap) n = n[step]; return n; };
    const caps = [...root.querySelectorAll("[data-z23-cap]")].map(cap => ({
      edge: cap.dataset.z23Cap, bed: cap.dataset.z23Bed, row: cap.closest("[data-prose]").dataset.prose,
      word: outside(cap, cap.dataset.z23Cap === "s" ? "nextElementSibling" : "previousElementSibling")?.dataset.w,
      glyph: getComputedStyle(cap, "::after").content, tag: cap.tagName, width: cap.getBoundingClientRect().width,
      label: cap.getAttribute("aria-label"), pointer: getComputedStyle(cap).pointerEvents,
      select: getComputedStyle(cap).userSelect, text: cap.textContent, children: cap.childElementCount,
      nextVisual: cap.nextElementSibling?.dataset.z22Cap ?? null,
      nextVisualToken: cap.nextElementSibling?.dataset.z22Token ?? null,
    }));
    const prose = [...root.querySelectorAll("[data-prose]")].map(p => [p.dataset.prose, p.textContent]);
    return { parts, faces, caps, prose };
  });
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
  assert.equal(seen.faces[0].unwired, true);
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
  assert.equal(seen.caps[0].nextVisual, "start");
  assert.equal(seen.caps[0].nextVisualToken, bed.startToken);
  // The caps are drawn by CSS: the saved prose text is unchanged.
  const texts = new Map(seen.prose);
  bed.rows.forEach((row, i) => assert.equal(texts.get(row), bed.texts[i]));
}

export default {
  id: "z23-music-brackets",
  setup({ saved, report }) { return oracle(saved, report); },
  async afterLoad({ next, viewport }, bed) {
    await verify(next, viewport, bed);
    // The face looks as designed and is not wired: "Not available yet" only on hover or focus.
    const face = next.locator('[data-z23-face="' + bed.id + '"] button');
    const note = () => face.evaluate(el => getComputedStyle(el, "::after").display);
    assert.equal(await note(), "none");
    await face.hover();
    assert.equal(await note(), "block");
    assert.equal(await face.evaluate(el => getComputedStyle(el, "::after").content), JSON.stringify("Not available yet"));
    await face.click();
    await next.mouse.move(0, 0);
    await face.focus();
    await next.keyboard.press("Enter");
    assert.equal(await face.getAttribute("aria-expanded"), "false");
    await face.blur();
    console.log("Z23 saved music bed:", bed.title, bed.rows.length, "rows", viewport);
  },
  async beforeResize({ next }) { return next.locator("[data-z23-face]").elementHandle(); },
  async resized({ next, viewport }, bed, face) {
    await verify(next, viewport, bed);
    assert.ok(await face.evaluate(el => el.isConnected), "resize keeps the face node");
  },
  async afterResize(_ctx, _state, face) { await face?.dispose(); },
  async perViewportStates({ next, viewport }, bed) {
    // Proves the brackets come from saved data: a clone of the real page and receipt,
    // with the bed removed or ending a row earlier, renders that instead.
    const result = await next.evaluate(async ({ size, id, rows }) => {
      const { mountMusicBrackets } = await import("/next/z23-music-brackets.js");
      const saved = (await import("/next/app.js")).currentProject();
      const root = document.querySelector("#z20-script").cloneNode(true);
      root.querySelectorAll("[data-z23-part], [data-z23-face], [data-z23-cap]").forEach(node => node.remove());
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
  async empty({ next }) { assert.equal(await next.locator("[data-z23-part], [data-z23-face], [data-z23-cap]").count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z23-part], [data-z23-face], [data-z23-cap]").count(), 0); },
};
