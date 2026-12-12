/* global document, getComputedStyle, URLSearchParams */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";

function canonical(saved) {
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const result = projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8")));
    console.log(JSON.stringify(result.rows.flatMap(row => row.renderable ? row.brackets.flatMap(b => {
      const ordinal = row.slots.find(slot => slot.slotId === b.slotId).humanOrdinal;
      return [{row:row.blockId, slot:b.slotId, token:b.startTokenId, edge:"start", ordinal},
              {row:row.blockId, slot:b.slotId, token:b.lastTokenId, edge:"end", ordinal}];
    }) : [])));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" }));
}

const order = items => items.sort((a,b) => (a.row+a.slot+a.edge).localeCompare(b.row+b.slot+b.edge));
async function verify(next, saved, viewport, expected) {
  await next.locator('[data-z22-cap][data-df-variant="' + viewport + '"]').first().waitFor();
  const actual = await next.locator("[data-z22-cap]").evaluateAll(nodes => nodes.map(node => {
    const edge = node.dataset.z22Cap;
    // r36: "⟦N word " and "word " then "N⟧"; a close follows its word's trailing space.
    let adjacent = edge === "start" ? node.nextElementSibling : node.previousElementSibling;
    // r36 draws an overlay's │n and n│ (DF-34) between a bracket and its word.
    while (adjacent?.hasAttribute("data-overlay-cap")) {
      adjacent = edge === "start" ? adjacent.nextElementSibling : adjacent.previousElementSibling;
    }
    const gap = edge === "end" && adjacent && adjacent.dataset.w === undefined ? adjacent.textContent : null;
    if (gap !== null) adjacent = adjacent.previousElementSibling;
    const rect = node.getBoundingClientRect();
    return {
      row: node.closest("[data-prose]").dataset.prose, slot: node.dataset.z22Slot,
      token: adjacent?.dataset.w, edge, ordinal: Number(node.dataset.z22Ordinal),
      gap, tail: adjacent ? getComputedStyle(adjacent, "::after").content : null,
      label: node.getAttribute("aria-label"), wrap: getComputedStyle(node.parentElement).textWrapMode,
      wordWrap: adjacent ? getComputedStyle(adjacent).textWrapMode : null,
      identity: node.dataset.z22Token, variant: node.dataset.dfVariant,
      width: rect.width, height: rect.height, glyph: getComputedStyle(node, "::after").content,
      tag: node.tagName, pointer: getComputedStyle(node).pointerEvents, drag: node.dataset.z52Drag !== undefined,
    };
  }));
  assert.deepEqual(order(actual.map(({row,slot,token,edge,ordinal}) => ({row,slot,token,edge,ordinal}))), order([...expected]));
  const names = new Map(await next.evaluate(async () => {
    const { z20Blocks } = await import("/next/z20-model.js");
    return z20Blocks((await import("/next/app.js")).currentProject().head.document).map(block => [block.id, block.name]);
  }));
  const values = new Map(saved.document.activeDraft.blocks.flatMap(row => (row.tokens ?? []).map(token => [token.id, token.value])));
  for (const cap of actual) {
    assert.equal(cap.token, cap.identity);
    assert.equal(cap.label, "“" + names.get(cap.row) + "”, visual " + cap.ordinal +
      (cap.edge === "start" ? " starts on “" : " ends on “") + values.get(cap.token) + "”.");
    assert.equal(cap.wrap, "nowrap");
    assert.equal(cap.wordWrap, "nowrap");
    if (cap.edge === "end") {
      // A saved trailing gap, or (at the row's end) r36's space drawn by the word.
      assert.ok(cap.gap === null ? cap.tail === '" "' : /^\s+$/u.test(cap.gap) && cap.tail !== '" "', JSON.stringify(cap));
    }
    assert.equal(cap.variant, viewport);
    assert.equal(cap.tag, "SPAN");
    // An inert mark, unless DF-52 made it a drag control in a writable session.
    assert.equal(cap.pointer, cap.drag ? "auto" : "none");
    assert.ok(cap.width > 0 && cap.height > 0);
    assert.equal(cap.glyph, JSON.stringify(cap.edge === "start" ? "⟦"+cap.ordinal : cap.ordinal+"⟧"));
  }
  const rows = saved.document.activeDraft.blocks.filter(row => row.type === "narration" || row.type === "direction");
  const observed = await next.locator("[data-prose]").evaluateAll(async (nodes, rows) => {
    const { locateWord } = await import("/next/narration-region.js");
    return nodes.map((prose,i) => ({
      id: prose.dataset.prose, text: prose.textContent,
      tokens: rows[i].type === "direction" || rows[i].plainDirection ? [] : rows[i].tokens.map(({id,value}) => {
        const {node,offset} = locateWord(prose,id);
        return [id,node.data.slice(offset,offset+value.length)];
      }),
    }));
  },rows);
  assert.deepEqual(observed, rows.map(row => ({id:row.id,text:row.text,
    tokens: row.type === "direction" || row.plainDirection ? [] : row.tokens.map(t=>[t.id,t.value])})));
  assert.equal(await next.locator("[data-z22-highlight]").count(), 0, "local mode has no authorized comment view");
}

export default {
  id: "z22-annotations",
  setup({saved, report}) {
    const expected = canonical(saved);
    assert.ok(expected.length > 2, "real seed has multiple primary brackets");
    assert.equal(expected.filter(item => item.row === report.allRows.nrq30).length, 2);
    return expected;
  },
  async afterLoad({next,saved,viewport,receipt}, expected) {
    assert.equal(receipt.commentView, null);
    await verify(next,saved,viewport,expected);
    console.log("Z22 real seed cap endpoints:", expected.length, viewport);
  },
  async beforeResize({next}) { return next.locator("[data-z22-cap]").first().elementHandle(); },
  async resized({next,saved,viewport},expected,cap) {
    await verify(next,saved,viewport,expected);
    assert.ok(await cap.evaluate(el => el.isConnected));
  },
  async afterResize(_ctx,_state,cap) { await cap.dispose(); },
  async perViewportStates({next,saved,viewport,url,frame},expected) {
    for (const query of ["&text=small", "&thumbs=0"]) {
      await next.goto(url+query);
      await next.locator(frame+'[data-state="ready"]').waitFor();
      await verify(next,saved,viewport,expected);
    }
    await next.goto(url);
    await next.locator(frame+'[data-state="ready"]').waitFor();
    await verify(next,saved,viewport,expected);
    // Clone the actual saved DOM without annotations, then exercise disposal
    // and rollback on real saved identities without touching the live receipt.
    const result = await next.evaluate(async size => {
      const {mountAnnotations} = await import("/next/z22-annotations.js");
      const {mountNarration} = await import("/next/narration-mounts.js");
      const {narrationTemplate} = await import("/next/narration-region.js");
      const saved = structuredClone((await import("/next/app.js")).currentProject());
      const root = document.querySelector("#z20-script").cloneNode(true);
      root.querySelectorAll("[data-prose]").forEach(p=>p.remove());
      const narration = mountNarration(root,saved.head.document,size,narrationTemplate(new URLSearchParams()));
      const before = root.innerHTML;
      const mounted = mountAnnotations(root,saved,size);
      const count = root.querySelectorAll("[data-z22-cap]").length;
      mounted.dispose();
      const restored = root.innerHTML === before;
      const row = saved.head.document.activeDraft.blocks.findLast(r => r.type === "narration" && !r.plainDirection && r.tokens.length);
      row.tokens.at(-1).id = "wrong-token";
      const broken = root.innerHTML;
      let rejected = false;
      try { mountAnnotations(root,saved,size); } catch { rejected = true; }
      const rolledBack = root.innerHTML === broken;
      narration.dispose();
      return {count,restored,rejected,rolledBack};
    },viewport);
    assert.deepEqual(result,{count:expected.length,restored:true,rejected:true,rolledBack:true});
  },
  async empty({next}) { assert.equal(await next.locator("[data-z22-cap], [data-z22-highlight]").count(),0); },
  async denied({denied}) { assert.equal(await denied.locator("[data-z22-cap], [data-z22-highlight]").count(),0); },
};
