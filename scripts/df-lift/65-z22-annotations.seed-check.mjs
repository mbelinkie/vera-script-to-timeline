/* global document, getComputedStyle, URLSearchParams */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { openTypedCopy, readyFrame, liveWordCenter } from "./typed-bracket-fixture.mjs";
import { waitForAsync } from "./wait-async.mjs";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";

function canonical(saved, unresolvedRowId = null) {
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const { document, unresolvedRowId } = JSON.parse(readFileSync(0, "utf8"));
    const result = projectPrimarySequenceV2(document);
    // A valid saved word range is visible even when its source cannot Build.
    // Only the exact synthetic row may have this media-readiness diagnostic.
    if (unresolvedRowId) {
      const row = result.rows.find(row => row.blockId === unresolvedRowId);
      if (!row || row.renderable || !row.diagnostics.length ||
          row.diagnostics.some(d => d.code !== "RESEARCH_MEDIA_UNRESOLVED") ||
          row.tokens.some(t => t.hostState === "unresolved")) {
        throw new Error("Unexpected unresolved row projection: " + JSON.stringify(row?.diagnostics));
      }
    }
    console.log(JSON.stringify(result.rows.flatMap(row => row.renderable || row.blockId === unresolvedRowId ? row.brackets.flatMap(b => {
      const ordinal = row.slots.find(slot => slot.slotId === b.slotId).humanOrdinal;
      return [{row:row.blockId, slot:b.slotId, token:b.startTokenId, edge:"start", ordinal},
              {row:row.blockId, slot:b.slotId, token:b.lastTokenId, edge:"end", ordinal}];
    }) : [])));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify({ document: saved.document, unresolvedRowId }), encoding: "utf8" }));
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
  async afterStates(context) {
    const { next, page, origin, saved, report, evidence } = context;
    const copy = await openTypedCopy(context, { width: 1280, height: 800 });
    const rowOf = head => head.document.activeDraft.blocks.find(r => r.id === report.allRows.s01);
    const row = rowOf(copy.head), words = row.tokens.filter(t => t.spoken !== false);
    assert.match(row.text, /^When the harbor bell sounded just after dawn/);
    const [first, third, fourth] = row.primaryVisualSequence.slots;
    assert.equal(row.primaryVisualSequence.slots.length, 3);
    const clip = report.research.clips.ctk;
    assert.match(clip.sourceFile, /caretaker-schedule_timed_fixture/);
    const request = async (path, method, body) => {
      const result = await page.evaluate(async ({ path, method, body }) => {
        const response = await globalThis.fetch(path, { method, headers: {
          "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "",
          "Content-Type": "application/json",
        }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
      }, { path, method, body });
      assert.ok(result.status >= 200 && result.status < 300, path + ": " + JSON.stringify(result));
      return result.body;
    };
    // Reconstruct the reported extra cutaway with the ordinary authorized Library
    // insertion + document save, not a hand-authored bracket or fixture-only model.
    const placed = await request("/authoring/research-insert", "POST", {
      timelineProjectId: copy.id, document: copy.head.document,
      expectedDocumentRevision: copy.head.document.rowEditRevision ?? 0,
      researchProjectId: report.research.projectId, clipId: clip.id, clipVersion: clip.version,
      placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
        expectedSequenceVersion: row.primaryVisualSequence.version, startTokenId: words[25].id, endTokenId: words[49].id },
    });
    assert.ok(placed.document);
    await request(`/authoring/projects/${copy.id}/document`, "PUT", {
      expectedRevision: copy.head.revision, clientMutationId: randomUUID(), document: placed.document,
    });
    const original = await copy.read();
    const [base, cutaway, returned, later, last] = rowOf(original).primaryVisualSequence.slots;
    assert.deepEqual([base.id, later.id, last.id], [first.id, third.id, fourth.id]);
    assert.equal(cutaway.payload.researchClip.clipId, clip.id);
    assert.equal(cutaway.payload.pictureKind, "unresolved_visual");
    assert.equal(cutaway.payload.frameBinding, undefined);
    assert.equal(cutaway.relation.parentSlotId, base.id);
    assert.equal(returned.kind, "return");
    assert.equal(returned.parentSlotId, base.id);
    const verifyRow = async (head, cutStart) => {
      const persisted = rowOf(head);
      assert.equal(persisted.text, row.text);
      assert.deepEqual(persisted.tokens, row.tokens);
      const slots = persisted.primaryVisualSequence.slots;
      assert.deepEqual(slots.map(s => s.id), [base.id, cutaway.id, returned.id, later.id, last.id]);
      assert.deepEqual(slots[1].payload, cutaway.payload);
      assert.equal(slots[1].relation.parentSlotId, base.id);
      assert.equal(slots[1].boundaryBefore.anchor.tokenId, words[cutStart].id);
      assert.equal(slots[1].boundaryBefore.anchor.affinity, "before");
      assert.equal(slots[2].parentSlotId, base.id);
      const resume = slots[2].inpoint;
      assert.equal(words.findIndex(w => w.id === resume.tokenId) + (resume.affinity === "after" ? 1 : 0), 50);
      const expectedRanges = [[base, 0, 108], [cutaway, cutStart, 50], [later, 108, 197], [last, 197, words.length]];
      const expectedCaps = expectedRanges.flatMap(([slot, start, end], i) => [
        { row: row.id, slot: slot.id, token: words[start].id, edge: "start", ordinal: i + 1 },
        { row: row.id, slot: slot.id, token: words[end - 1].id, edge: "end", ordinal: i + 1 },
      ]);
      assert.deepEqual(order(canonical(head, row.id).filter(c => c.row === row.id)), order([...expectedCaps]));
      const prose = next.locator(`[data-prose="${row.id}"]`);
      assert.equal(await prose.textContent(), row.text);
      const observed = await prose.locator("[data-z22-cap]").evaluateAll(nodes => nodes.map(n => {
        const edge = n.dataset.z22Cap, ordinal = Number(n.dataset.z22Ordinal);
        let adjacent = edge === "start" ? n.nextElementSibling : n.previousElementSibling;
        while (adjacent?.hasAttribute("data-overlay-cap")) {
          adjacent = edge === "start" ? adjacent.nextElementSibling : adjacent.previousElementSibling;
        }
        if (edge === "end" && adjacent && adjacent.dataset.w === undefined) adjacent = adjacent.previousElementSibling;
        const box = n.getBoundingClientRect();
        return { row: n.closest("[data-prose]").dataset.prose, slot: n.dataset.z22Slot,
          token: adjacent?.dataset.w, edge, ordinal, valid: n.dataset.z22Token === adjacent?.dataset.w &&
            box.width > 0 && box.height > 0 && getComputedStyle(n, "::after").content ===
            JSON.stringify(edge === "start" ? "⟦" + ordinal : ordinal + "⟧") };
      }));
      assert.ok(observed.every(c => c.valid));
      assert.deepEqual(order(observed.map(({ valid, ...cap }) => cap)), order([...expectedCaps]));
      const right = next.locator(`[data-rowid="${row.id}"]`);
      assert.deepEqual(await right.locator(":scope > [data-next-card-slot]").evaluateAll(nodes =>
        nodes.map(n => n.getAttribute("data-next-card-slot"))), [base.id, cutaway.id, returned.id, later.id, last.id]);
      for (const [i, [slot, start, end]] of expectedRanges.entries()) {
        const lane = right.locator(`[data-z34-lane="${slot.id}"]`);
        await lane.waitFor({ state: "attached" });
        const actual = await lane.evaluate(n => {
          const cell = n.parentElement, id = n.dataset.z34Lane;
          const card = [...cell.children].find(c => c.getAttribute("data-next-card-slot") === id);
          const cap = document.querySelector(`[data-z22-cap="start"][data-z22-slot="${id}"]`);
          const zoom = cell.currentCSSZoom;
          const capTop = (cap.getBoundingClientRect().top - cell.getBoundingClientRect().top) / zoom;
          return { payload: n.dataset.z34Payload, start: n.dataset.z34Start, last: n.dataset.z34Last,
            ordinal: n.textContent, family: n.dataset.dfLift, width: n.getBoundingClientRect().width,
            pin: parseFloat(n.style.top), capTop,
            dotRight: Math.round((n.children[5].getBoundingClientRect().right - card.getBoundingClientRect().left) / zoom) };
        });
        assert.deepEqual([actual.payload, actual.start, actual.last, actual.ordinal, actual.family],
          [slot.payload.payloadId, words[start].id, words[end - 1].id, String(i + 1),
            slot.id === cutaway.id ? "z34-lane-footage" : "z34-lane-primary"]);
        assert.ok(actual.width > 0 && actual.pin === Math.round(actual.capTop + 3) && actual.dotRight >= 1,
          "connector must reach the matching card from the actual cap: " + JSON.stringify(actual));
      }
    };
    const url = origin + "/next/?project=" + copy.id;
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }, { width: 1600, height: 1000 }]) {
      await next.setViewportSize(size);
      for (const query of ["", "&text=small"]) {
        await next.goto(url + query);
        await next.locator(readyFrame).waitFor({ timeout: 30_000 });
        await verifyRow(await copy.read(), 25);
        if (!query) {
          const key = `1857-s01-${size.width}x${size.height}`;
          const rowBand = next.locator(`[data-rowband="${row.id}"]`);
          await rowBand.evaluate(n => n.scrollIntoView({ block: "start" }));
          await next.screenshot({ path: path.join(evidence, key + "-window.png") });
          await rowBand.screenshot({ path: path.join(evidence, key + "-row.png") });
        }
      }
    }
    // A real keyboard range edit, persistence on reload, and Undo in the
    // original editing session. Existing Z52 browser tests cover pointer/cancel.
    await next.goto(url);
    await next.locator(readyFrame).waitFor({ timeout: 30_000 });
    const start = next.locator(`[data-z22-cap="start"][data-z22-slot="${cutaway.id}"]`);
    const revision = (await copy.read()).revision;
    const prose = next.locator(`[data-prose="${row.id}"]`);
    await start.scrollIntoViewIfNeeded();
    // Cancel a real pointer preview on the unresolved range without a write.
    const startBox = await start.boundingBox();
    assert.ok(startBox && startBox.width > 0);
    await next.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
    await next.mouse.down();
    await next.mouse.move(...await liveWordCenter(prose, words[26]), { steps: 4 });
    await next.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => resolve())));
    const adjacentStart = () => start.evaluate(node => {
      let after = node.nextElementSibling;
      while (after && after.dataset.w === undefined) after = after.querySelector("[data-w]") ?? after.nextElementSibling;
      return after?.dataset.w ?? null;
    });
    assert.equal(await adjacentStart(), words[26].id);
    // The data attribute remains the saved anchor until a committed redraw.
    assert.equal(await start.getAttribute("data-z22-token"), words[25].id);
    await next.keyboard.press("Escape");
    await next.mouse.up();
    await next.mouse.move(0, 0);
    assert.equal(await adjacentStart(), words[25].id);
    assert.equal(await start.getAttribute("data-z22-token"), words[25].id);
    assert.equal((await copy.read()).revision, revision);
    assert.deepEqual((await copy.read()).document, original.document);
    await start.focus();
    await next.keyboard.press("ArrowRight");
    await waitForAsync(next, async revision => {
      const app = await import("/next/app.js"), state = app.currentEdits();
      return state.message || state.save === "saved" && state.revision > revision &&
        app.currentProject()?.head.document === state.document;
    }, revision);
    assert.equal(await next.evaluate(async () => (await import("/next/app.js")).currentEdits().message), "");
    const edited = await copy.read();
    await verifyRow(edited, 26);
    await next.keyboard.press("ControlOrMeta+z");
    await waitForAsync(next, async revision => {
      const app = await import("/next/app.js"), state = app.currentEdits();
      return state.message || state.save === "saved" && state.revision > revision &&
        app.currentProject()?.head.document === state.document;
    }, edited.revision);
    assert.equal(await next.evaluate(async () => (await import("/next/app.js")).currentEdits().message), "");
    const restored = await copy.read();
    assert.deepEqual(restored.document, original.document);
    await next.reload();
    await next.locator(readyFrame).waitFor({ timeout: 30_000 });
    await verifyRow(await copy.read(), 25);
    await next.setViewportSize({ width: 1024, height: 768 });
    await next.goto(origin + "/next/?project=" + saved.document.projectId);
    await next.locator(readyFrame).waitFor({ timeout: 30_000 });
  },
  async empty({next}) { assert.equal(await next.locator("[data-z22-cap], [data-z22-highlight]").count(),0); },
  async denied({denied}) { assert.equal(await denied.locator("[data-z22-cap], [data-z22-highlight]").count(),0); },
};
