/* global getComputedStyle */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { isViewerState } from "./measure-region.mjs";
import { assertFocusRoute, assertNamedFocus } from "./z81-focus-order.mjs";

const note = (element) => element.evaluate((button) => {
  const after = getComputedStyle(button, "::after");
  return { display: after.display, content: after.content };
});
const opacity = (element) => element.evaluate((button) => getComputedStyle(button).opacity);

// r36's labels, named from the saved words (never a row number), and the
// unwired controls: hidden at rest, shown on hover or focus with "Not available
// yet", and doing nothing when used.
async function assertFrameControls(page, saved, context) {
  const script = page.locator("#z20-script");
  const blocks = saved.document.activeDraft.blocks;
  const section = blocks.find((block) => block.type === "section");
  const heading = script.locator('[data-z20-block="' + section.id + '"]');
  const more = heading.locator("[data-secmore]");
  assert.equal(await more.getAttribute("aria-label"), "Section actions for " + section.title + ": Rename, Delete break");
  const row = blocks[blocks.indexOf(section) + 1];
  const words = row.text.replace(/\[[^\]]*\]/gu, " ").trim().split(/\s+/u);
  const name = "“" + words.slice(0, 5).join(" ").replace(/[.,;:]+$/u, "") + (words.length > 5 ? "…" : "") + "”";
  const band = script.locator('[data-z20-block="' + row.id + '"]');
  assert.equal(await band.getAttribute("aria-label"), null);
  const menu = band.locator("[data-rowmenu]");
  const comment = band.locator("[data-cmt-addrow]");
  assert.equal(await menu.getAttribute("id"), "rm-" + row.id.replace(/[^A-Za-z0-9_-]/gu, "_"));
  assert.equal(await menu.getAttribute("aria-label"), "Row actions for " + name + ": Stash, Delete row");
  assert.equal(await comment.getAttribute("aria-label"), "Start a discussion on the whole row " + name);
  assert.equal(await comment.innerText(), "+ Comment on row");
  const unwired = script.locator("[data-z20-unwired]");
  // DF-57 (#1164) wires the row ⋯ and #1854 the section ⋯ in a writable session (the seed is an enrolled local Producer).
  assert.equal(await unwired.count(), blocks.filter((block) => block.type !== "section").length);
  const before = await script.innerHTML();
  const url = page.url();
  for (const [control, host] of [[comment, band]]) {
    await page.mouse.move(1, 1);
    assert.equal(await opacity(control), "0");
    assert.equal((await note(control)).display, "none");
    await host.hover({ position: { x: 4, y: 4 } });
    assert.equal(await opacity(control), "1", "r36 shows the control while its heading or row is hovered");
    assert.equal((await note(control)).display, "none");
    await control.hover();
    assert.deepEqual(await note(control), { display: "block", content: '"Not available yet"' });
    await control.click();
    await control.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await control.evaluate((element) => element.blur());
  }
  await page.mouse.move(1, 1);
  // Keyboard focus shows the control and its note too (focus-visible needs a real Tab press).
  const commentStop = { locator: comment, role: "button",
    name: "Start a discussion on the whole row " + name, outline: true };
  await assertFocusRoute(page, [
    { locator: more, role: "button", name: "Section actions for " + section.title + ": Rename, Delete break", outline: true },
    commentStop,
  ], "Z20 first section and row " + context);
  await page.keyboard.press("Tab");
  await assertNamedFocus(page, commentStop, "Z20 comment focus");
  assert.equal(await opacity(comment), "1");
  assert.deepEqual(await note(comment), { display: "block", content: '"Not available yet"' });
  await comment.evaluate((element) => element.blur());
  // The row ⋯ is wired (DF-57): shown on hover with no note; it opens r36's row menu and changes nothing.
  await page.mouse.move(1, 1);
  assert.equal(await opacity(menu), "0");
  await band.hover({ position: { x: 4, y: 4 } });
  assert.equal(await opacity(menu), "1", "r36 shows the row ⋯ while its row is hovered");
  await menu.hover();
  assert.notEqual((await note(menu)).content, '"Not available yet"');
  await menu.click();
  assert.equal(await page.locator("#next-page-scroller [data-cmt-rm]").count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("[data-cmt-rm]").count(), 0);
  // Independent native activation, with cancellation returning to this row's
  // own trigger. The full menu traversal belongs to Z57 in phase 3.
  await menu.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.getByRole("menu", { name: "Row actions for " + name, exact: true }).count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("[data-cmt-rm]").count(), 0);
  await assertNamedFocus(page, { locator: menu, role: "button",
    name: "Row actions for " + name + ": Stash, Delete row", outline: true }, "Z20 row menu return");
  await menu.evaluate((element) => element.blur());
  // The section ⋯ is wired too (#1854). This opening heading is not a break, so it offers only Rename.
  await page.mouse.move(1, 1);
  assert.equal(await opacity(more), "0");
  await heading.hover({ position: { x: 4, y: 4 } });
  assert.equal(await opacity(more), "1", "r36 shows the section ⋯ while its heading is hovered");
  await more.click();
  assert.deepEqual(await heading.locator("[data-secmenu] [role=menuitem]").allInnerTexts(), ["Rename\nEdit the title in place."]);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("[data-secmenu]").count(), 0);
  await more.evaluate((element) => element.blur());
  await page.mouse.move(1, 1);
  assert.equal(await script.innerHTML(), before, "opening the menus and using unwired controls change nothing");
  assert.equal(page.url(), url);
}

async function assertSavedBlocks(page, saved, viewport) {
  const expected = saved.document.activeDraft.blocks.map((block) => block.type === "section"
    ? { id: block.id, kind: "heading", title: block.title || "Untitled section" }
    : { id: block.id, kind: "row", type: block.type, left: block.id, right: block.id, strip: block.id });
  const actual = await page.locator("#z20-script > [data-z20-block]").evaluateAll((elements) => elements.map((element) => {
    const id = element.getAttribute("data-z20-block");
    const kind = element.getAttribute("data-z20-kind");
    if (kind === "heading") return { id, kind, title: element.querySelector("h2").textContent };
    return { id, kind, type: element.getAttribute("data-z20-row-kind"),
      left: element.querySelector(':scope > [data-z20-mount="left"]').getAttribute("data-leftcell"),
      right: element.querySelector(':scope > [data-z20-mount="right"]').getAttribute("data-rowid"),
      strip: element.querySelector("[data-rowstrip]").getAttribute("data-rowstrip") };
  }));
  assert.deepEqual(actual, expected, "all saved blocks and mounts in exact document order");
  assert.equal(new Set(actual.map((block) => block.id)).size, actual.length);
  assert.ok(actual.some((block) => block.kind === "heading") && actual.some((block) => block.kind === "row"));
  const variants = await page.locator("#z20-script [data-df-lift^='z20-']").evaluateAll(
    (elements) => elements.map((element) => element.getAttribute("data-df-variant")));
  assert.ok(variants.length > 0 && variants.every((variant) => variant === viewport));
}

export default {
  id: "z20-rows",
  async setup({ inputs, region }) {
    const allZ20 = inputs.regions.regions.filter((item) => item.id.startsWith("s03.dfz-z20-"));
    assert.deepEqual(allZ20.map((item) => item.id).sort(), ["s03.dfz-z20-row-frame.default",
      "s03.dfz-z20-row-frame.role-viewer", "s03.dfz-z20-section.default", "s03.dfz-z20-section.role-viewer"]);
    // The Viewer pair is measured only from a real Viewer session (isViewerState); this
    // producer seed cannot reach it, so it stays pending and is not captured here.
    for (const item of allZ20.filter((candidate) => candidate.state === "s03.role-viewer")) {
      assert.equal(item.status, "pending");
      assert.ok(isViewerState(item));
    }
    const z20Regions = allZ20.filter((item) => item.state === region.state);
    assert.deepEqual(z20Regions.map((item) => item.id).sort(),
      ["s03.dfz-z20-row-frame.default", "s03.dfz-z20-section.default"]);
    for (const item of z20Regions) {
      // DF-20 (#1141) locked the section heading. #1649 ancestor CI still has row
      // residuals at both sizes; retain pending until measured green.
      assert.equal(item.status, item.id === "s03.dfz-z20-section.default" ? "locked" : "pending");
      assert.equal(item.state, region.state);
      assert.deepEqual(item.reference, region.reference);
      assert.deepEqual(item.viewports, Object.keys(VIEWPORTS));
    }
    return { z20Regions };
  },
  async afterLoad({ next, saved, viewport, report, reload }) {
    await assertSavedBlocks(next, saved, viewport);
    assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type').count(), 1);
    assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type + [data-z20-kind="row"]').getAttribute("data-z20-block"), report.allRows.nrq30);
    // The row ⋯ opens DF-57's row menu (#1164) and the section ⋯ its own (#1854).
    // Neither saves anything until an action is picked.
    await next.locator("#z20-script [data-rowmenu]").first().dispatchEvent("click");
    assert.equal(await next.locator("#next-page-scroller [data-cmt-rm]").count(), 1);
    await next.keyboard.press("Escape");
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
    await next.locator("#z20-script [data-secmore]").first().dispatchEvent("click");
    assert.equal(await next.locator("#z20-script [data-secmenu]").count(), 1);
    await next.keyboard.press("Escape");
    assert.equal(await next.locator('#z20-script [aria-expanded="true"]').count(), 0);
    await assertFrameControls(next, saved, viewport + (reload ? " reload" : " initial"));
  },

  async beforeResize({ next }) {
    return next.locator('#z20-script [data-z20-mount="left"]').first().elementHandle();
  },
  async resized({ next, saved, viewport }, _state, mount) {
    await next.locator('#z20-script > [data-z20-block]').first().and(next.locator('[data-df-variant="' + viewport + '"]')).waitFor();
    await assertSavedBlocks(next, saved, viewport);
    assert.ok(await mount.evaluate((element) => element.isConnected));
  },
  async afterResize(_context, _state, mount) {
    await mount.dispose();
  },
  async measureDefault({ capture, viewport, evidence }, { z20Regions }) {
    for (const item of z20Regions) {
      const measurement = await capture(item);
      await writeFile(path.join(evidence, item.id + "-" + viewport + ".json"), JSON.stringify(measurement, null, 2) + "\n");
      console.log("Seeded Z20 region measurement:", JSON.stringify({ ...measurement,
        structure: { ...measurement.structure, differences: measurement.structure.differences.slice(0, 10) } }));
    }
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("#z20-script").count(), 0);
  },
};
