/* global document */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { measureReference } from "./measure-seed.mjs";
import { fullCameraCards } from "../../packages/project-service-host/browser/next/z30-on-camera-data.js";

function canonical(saved) {
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const projection = projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8")));
    console.log(JSON.stringify(projection.rows.map(row => ({ blockId: row.blockId,
      cards: row.cards.filter(c => c.kind === "on_camera" && !c.compact).map(c => ({
        slotId: c.slotId, framing: c.framing ?? "wide", startTokenIndex: c.startTokenIndex,
        endTokenIndexExclusive: c.endTokenIndexExclusive
      })) }))));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" }));
}

async function assertCards(next, expected, viewport, viewer = false) {
  const observed = await next.locator("[data-z30-card]").evaluateAll(elements => elements.map(el => ({
    blockId: el.parentElement.parentElement.getAttribute("data-z20-block"),
    right: el.parentElement.getAttribute("data-rowid"),
    mount: el.parentElement.getAttribute("data-z20-mount"),
    strip: el.parentElement.firstElementChild.getAttribute("data-rowstrip"),
    slotId: el.getAttribute("data-slot"), key: el.getAttribute("data-z30-card"),
    framing: el.getAttribute("data-z30-framing"),
    startTokenIndex: Number(el.getAttribute("data-next-card-start")),
    endTokenIndexExclusive: Number(el.getAttribute("data-z30-end")),
    variant: el.getAttribute("data-df-variant"), template: el.getAttribute("data-df-lift"),
    // Unwired controls keep r36's semantics and focus order; CSS says "Not available yet".
    // DF-51 wires the card's ⋯ in a writable session (z51-visual-menus.js).
    unwired: [...el.querySelectorAll("button:not([data-vmore])")].every(control => control.hasAttribute("data-z30-unwired")) &&
      [el, ...el.querySelectorAll("button")].every(control => !control.hasAttribute("aria-disabled")),
    frames: [...el.querySelectorAll("[data-frame]")].map(control => [
      control.getAttribute("data-frame"), control.getAttribute("aria-pressed")]),
    buttons: el.querySelectorAll("button").length,
    text: el.textContent, rect: el.getBoundingClientRect().toJSON(),
  })));
  assert.deepEqual(observed.map(({ blockId, slotId, framing, startTokenIndex, endTokenIndexExclusive }) =>
    ({ blockId, slotId, framing, startTokenIndex, endTokenIndexExclusive })),
  expected.flatMap(row => row.cards.map(card => ({ blockId: row.blockId, ...card }))));
  for (const card of observed) {
    assert.equal(card.right, card.blockId);
    assert.equal(card.strip, card.blockId);
    assert.equal(card.mount, "right");
    assert.equal(card.key, card.slotId + ":" + card.startTokenIndex);
    assert.equal(card.variant, viewport);
    assert.equal(card.template, "z30-oc-" + (viewer ? "viewer-" : "") + card.framing);
    assert.ok(card.unwired && card.rect.width > 0 && card.rect.height > 0);
    assert.match(card.text, /On Camera/);
    assert.equal(card.buttons, viewer ? 0 : 3);
    assert.deepEqual(card.frames, viewer ? [] : [
      [card.blockId + ":" + card.slotId + ":frame:wide", String(card.framing === "wide")],
      [card.blockId + ":" + card.slotId + ":frame:tight", String(card.framing === "tight")],
    ]);
    assert.match(card.text, viewer ? /Framing: (Wide|Tight)/ : card.framing === "tight" ? /Wide\s*✓ Tight/ : /✓ Wide\s*Tight/);
  }
  assert.equal(new Set(observed.map(card => card.blockId + ":" + card.key)).size, observed.length);
}

export default {
  id: "z30-on-camera",
  async setup({ saved, report, inputs }) {
    const expected = canonical(saved);
    const active = saved.document.activeDraft.blocks.filter(row => row.type === "narration" && row.state === "active");
    assert.deepEqual(active.map(row => ({ blockId: row.id, cards: fullCameraCards(row) })), expected);
    assert.equal(expected.find(row => row.blockId === report.allRows.nrq30).cards.length, 1, "compact return omitted");
    assert.ok(expected.find(row => row.blockId === report.allRows.s02).cards[0].startTokenIndex > 0, "first full camera after still");
    const regions = inputs.regions.regions.filter(region => region.id.startsWith("s03.dfz-z30-"));
    assert.equal(regions.length, 4);
    assert.deepEqual(regions.filter(region => region.status === "locked").map(region => region.id),
      ["s03.dfz-z30-oc-wide.default", "s03.dfz-z30-oc-tight.default"]);
    return { expected, regions };
  },
  async afterLoad({ next, viewport, saved }, { expected }) {
    await assertCards(next, expected, viewport);
    const frame = next.locator('[data-z30-card] [data-frame]').first();
    await frame.dispatchEvent("click");
    await frame.dispatchEvent("keydown", { key: "Enter" });
    await assertCards(next, expected, viewport);
    // "Not available yet" shows only on hover or keyboard focus, and the controls do nothing.
    const note = locator => locator.evaluate(el => {
      const after = getComputedStyle(el, "::after");
      return after.display === "none" ? null : after.content;
    });
    const card = next.locator("[data-z30-card]").first();
    const menu = card.locator("[data-vmore]");
    assert.equal(await note(menu), null);
    await menu.hover();
    assert.equal(await note(menu), '"Not available yet"');
    await next.mouse.move(0, 0);
    assert.equal(await note(menu), null);
    await card.focus();
    await next.keyboard.press("Tab");
    assert.equal(await menu.evaluate(el => el === document.activeElement), true);
    assert.equal(await note(menu), '"Not available yet"');
    for (const key of ["Enter", " "]) await next.keyboard.press(key);
    await next.keyboard.press("Tab");
    const selected = card.locator('[data-frame][aria-pressed="true"]');
    assert.equal(await selected.evaluate(el => el === document.activeElement), true);
    assert.equal(await note(selected), '"Not available yet"');
    for (const key of ["ArrowRight", "ArrowLeft", "Enter", " "]) await next.keyboard.press(key);
    await assertCards(next, expected, viewport);
    await next.evaluate(() => document.activeElement?.blur());
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
  },
  async beforeResize({ next }) {
    return next.locator("[data-z30-card]").first().elementHandle();
  },
  async resized({ next, viewport }, { expected }, handle) {
    await next.locator('[data-z30-card][data-df-variant="' + viewport + '"]').first().waitFor({ state: "attached" });
    assert.ok(await handle.evaluate(el => el.isConnected));
    await assertCards(next, expected, viewport);
  },
  async afterResize(_ctx, _state, handle) { await handle.dispose(); },
  async perViewportStates({ next, url, frame, viewport, saved, requests, origin, browser, server, inputs, staged, evidence }, { expected, regions }) {
    // Viewer cards follow only the real role; the seeded session is a producer.
    {
      const viewer = false;
      requests.length = 0;
      for (const reload of [false, true]) {
        if (reload) await next.reload();
        else await next.goto(url);
        await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
        await assertCards(next, expected, viewport, viewer);
        assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
      }
      assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
      for (const region of regions.filter(item => item.id.endsWith(".default"))) {
        assert.equal(await next.locator(region.app.selector).count(), 1);
        const result = await measureReference({ browser, server, inputs, staged, page: next, region, viewport });
        await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
        console.log("Z30 seeded measurement:", JSON.stringify({ ...result, structure: {
          ...result.structure, differences: result.structure.differences.slice(0, 10),
        } }));
      }
    }
    await next.goto(url);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
  async empty({ next }) { assert.equal(await next.locator("[data-z30-card]").count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z30-card]").count(), 0); },
};
