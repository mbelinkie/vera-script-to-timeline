// #1877: supplemental whole-window evidence, not a replacement for locked crops.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

export function assertPanelComposition(sample, label) {
  const { viewport, panel, scrollContainer = panel, content, expectedCount, actualCount } = sample;
  const inside = (outer, inner) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1;
  assert.ok(panel.width > 0 && panel.height > 0, label + ": panel visible");
  assert.ok(inside({ left: 0, right: viewport.width }, scrollContainer) &&
    scrollContainer.top >= -1 && scrollContainer.bottom <= viewport.height + 1,
    label + ": panel escapes viewport");
  assert.ok(inside(scrollContainer, panel), label + ": panel escapes viewport horizontally");
  assert.ok(scrollContainer.scrollWidth <= scrollContainer.clientWidth + 1, label + ": horizontal panel overflow (shell)");
  // The lifted side-panel column owns vertical scrolling; its inner Stash/Extras
  // body can legitimately be taller than the window. Require an actual reachable
  // bottom, not simply a declaration of overflow:auto (which could hide defects).
  if (panel.bottom > scrollContainer.bottom + 1 || panel.top < scrollContainer.top - 1) {
    assert.ok(["auto", "scroll"].includes(scrollContainer.overflowY) &&
      scrollContainer.scrollHeight > scrollContainer.clientHeight &&
      sample.scrollReach?.top >= scrollContainer.top - 1 &&
      sample.scrollReach?.bottom <= scrollContainer.bottom + 1,
      label + ": panel vertical overflow is not reachable by scrolling");
  }
  assert.ok(panel.scrollWidth <= panel.clientWidth + 1, label + ": horizontal panel overflow");
  for (const item of content) {
    assert.ok(item.width > 0 && item.height > 0 && inside(panel, item), label + ": item escapes panel");
  }
  assert.equal(actualCount, expectedCount, label + ": item count");
}

async function samplePanel(root, itemSelector, expectedCount) {
  return root.evaluate((node, { itemSelector, expectedCount }) => {
    const box = element => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const items = [...node.querySelectorAll(itemSelector)].filter(element => element.getClientRects().length);
    const shell = node.closest("#next-side-panel") ?? node;
    const panel = box(node);
    const scrollContainer = { ...box(shell), scrollWidth: shell.scrollWidth,
      clientWidth: shell.clientWidth, scrollHeight: shell.scrollHeight,
      clientHeight: shell.clientHeight, scrollTop: shell.scrollTop,
      overflowY: getComputedStyle(shell).overflowY };
    const content = items.map(box);
    const addNote = node.querySelector("[data-addnote]");
    const addNoteFocus = addNote ? (() => {
      const style = getComputedStyle(addNote);
      return { focused: addNote === document.activeElement, focusVisible: addNote.matches(":focus-visible"),
        outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor,
        outlineOffset: style.outlineOffset, boxShadow: style.boxShadow };
    })() : undefined;
    let scrollReach;
    if (shell !== node && (panel.bottom > scrollContainer.bottom + 1 || panel.top < scrollContainer.top - 1)) {
      const initial = shell.scrollTop;
      try {
        shell.scrollTop = 0;
        const top = box(node).top;
        shell.scrollTop = shell.scrollHeight;
        scrollReach = { top, bottom: box(node).bottom };
      } finally { shell.scrollTop = initial; }
      if (Math.abs(shell.scrollTop - initial) > 1) throw Error("panel scroll position not restored");
    }
    return {
      viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight },
      panel: { ...panel, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth },
      scrollContainer, scrollReach, addNoteFocus, content, expectedCount, actualCount: items.length,
    };
  }, { itemSelector, expectedCount });
}

export async function panelAtlas(page, { evidence, state, role, selector, items, count, authority, negative = false }) {
  assert.match(state, /^[a-z0-9-]+$/u);
  const root = page.locator(selector);
  await root.waitFor();
  assert.equal(await root.count(), 1, state + ": unique panel");
  await page.evaluate(() => globalThis.document.fonts.ready.then(() => true));
  const sample = await samplePanel(root, items, count);
  const viewport = sample.viewport.width + "x" + sample.viewport.height;
  // Save the real window even if the subsequent structural check fails.
  const dir = join(evidence, "panel-atlas-1877");
  await mkdir(dir, { recursive: true });
  const stem = state + "-" + viewport;
  await page.screenshot({ path: join(dir, stem + ".png"), animations: "disabled", fullPage: false });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  assert.match(sha, /^[a-f0-9]{40}$/u);
  const session = await page.evaluate(async () => {
    const context = (await import("/next/app.js")).currentProject().headerContext;
    return { role: context?.role, mode: context?.mode };
  });
  assert.ok(session.role, state + ": actual renderer role");
  await writeFile(join(dir, stem + ".json"), JSON.stringify({
    sha, viewport, role: session.role, sessionMode: session.mode, journey: role, authority, renderer: "next/chromium", state, artifact: stem + ".png",
    visualReview: "NEEDS_EVIDENCE", sample,
  }, null, 2) + "\n");
  assertPanelComposition(sample, stem);
  if (state.startsWith("stash-") || state.startsWith("extras-")) {
    const expectedWidth = sample.viewport.width < 1152 ? 300 : 340;
    assert.ok(Math.abs(sample.scrollContainer.width - expectedWidth) <= 1,
      stem + ": expected " + expectedWidth + "px sidebar, got " + sample.scrollContainer.width);
  }
  if (state === "stash-add-note-focused") assert.ok(sample.addNoteFocus?.focused && sample.addNoteFocus?.focusVisible,
    stem + ": Add note keyboard focus");
  if (state === "stash-populated") assert.ok(sample.scrollContainer.scrollTop <= 1,
    stem + ": freshly opened Stash starts scrolled down");
  if (negative) {
    // Simulate a long item with an oversized minimum width (a plausible
    // flex sizing regression). Restore the exact inline style even on error.
    const item = root.locator(items).first();
    const before = await item.getAttribute("style");
    let mutated;
    try {
      await item.evaluate(node => node.style.setProperty("min-width", "120vw", "important"));
      mutated = await samplePanel(root, items, count);
      assert.throws(() => assertPanelComposition(mutated, stem),
        /panel escapes viewport|horizontal panel overflow|item escapes panel/u);
    } finally {
      await item.evaluate((node, before) => {
        if (before === null) node.removeAttribute("style");
        else node.setAttribute("style", before);
      }, before);
    }
    assert.equal(await item.getAttribute("style"), before);
    const restored = await samplePanel(root, items, count);
    assertPanelComposition(restored, stem);
    await writeFile(join(dir, stem + "-negative.json"), JSON.stringify({
      sha, viewport, state, mutation: "first item min-width: 120vw", rejected: true,
      restored: true, mutated, restoredSample: restored,
    }, null, 2) + "\n");
  }
}
