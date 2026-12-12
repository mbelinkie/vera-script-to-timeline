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
  return {
    id: cue.id, title: cue.source.researchSelection.title, rows: rows.map(row => row.id),
    startToken: spoken(rows[0])[0].id, endToken: spoken(rows[2]).at(-1).id,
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
    }));
    const faces = [...root.querySelectorAll("[data-z23-face]")].map(face => ({
      bed: face.dataset.z23Face, cell: face.parentElement.getAttribute("data-leftcell"),
      text: face.textContent, beforeProse: face.nextElementSibling?.hasAttribute("data-prose") ?? false,
      label: face.querySelector("button").getAttribute("aria-label"),
    }));
    const outside = (node, step) => { let n = node[step]; while (n?.dataset?.z22Cap) n = n[step]; return n; };
    const caps = [...root.querySelectorAll("[data-z23-cap]")].map(cap => ({
      edge: cap.dataset.z23Cap, bed: cap.dataset.z23Bed, row: cap.closest("[data-prose]").dataset.prose,
      word: outside(cap, cap.dataset.z23Cap === "s" ? "nextElementSibling" : "previousElementSibling")?.dataset.w,
      glyph: getComputedStyle(cap, "::after").content, tag: cap.tagName, width: cap.getBoundingClientRect().width,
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
    assert.ok(part.height > 0 && /^-?\d+px$/u.test(part.top), "measured " + part.part);
  }
  assert.deepEqual(seen.faces.map(({ bed: id, cell, text, beforeProse }) => ({ id, cell, text, beforeProse })),
    [{ id: bed.id, cell: bed.rows[0], text: "♪" + bed.title + bed.duration, beforeProse: true }]);
  assert.match(seen.faces[0].label, new RegExp("^Audio bed " + bed.title + ", from “"));
  assert.deepEqual(seen.caps.map(({ edge, bed: id, row, word, glyph, tag }) => ({ edge, id, row, word, glyph, tag })), [
    { edge: "s", id: bed.id, row: bed.rows[0], word: bed.startToken, glyph: JSON.stringify("⌈♪⁠"), tag: "SPAN" },
    { edge: "e", id: bed.id, row: bed.rows[2], word: bed.endToken, glyph: JSON.stringify("⁠♪⌋"), tag: "SPAN" },
  ]);
  assert.ok(seen.caps.every(cap => cap.width > 0));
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
  async empty({ next }) { assert.equal(await next.locator("[data-z23-part], [data-z23-face], [data-z23-cap]").count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z23-part], [data-z23-face], [data-z23-cap]").count(), 0); },
};
