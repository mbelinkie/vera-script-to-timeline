/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { URL, URLSearchParams } from "node:url";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { audioRegionId, fieldsTitleRegionId, floatingRegionId, lockedRegionIds, sideRegionId, stateHook, trimPartRegionIds } from "./z70-dark-panel.measure-state.mjs";

const selector = "[data-z70-dark-panel]";
const floating = '[data-f="float"], [data-z70-dark-panel], [data-z72-panel]';

async function assertClear(next) {
  assert.equal(await next.locator(floating).count(), 0, "no floating root may be mounted");
}

async function assertSideHits(next, viewport) {
  await next.locator('#next-side-panel[data-df-variant="' + viewport + '"]').waitFor();
  const hits = await next.locator("#next-side-panel").evaluate(panel => {
    const { left, right, top, bottom, width, height } = panel.getBoundingClientRect();
    const view = panel.ownerDocument.defaultView;
    if (width <= 16 || height <= 16 || left < 0 || top < 0 ||
        right > view.innerWidth || bottom > view.innerHeight) throw Error("Side panel is not wholly in viewport");
    return [
      ["centre", left + width / 2, top + height / 2],
      ["top-left", left + 8, top + 8],
      ["top-right", right - 8, top + 8],
      ["bottom-left", left + 8, bottom - 8],
      ["bottom-right", right - 8, bottom - 8],
    ].map(([point, x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return { point, inside: panel.contains(hit) };
    });
  });
  assert.deepEqual(hits, ["centre", "top-left", "top-right", "bottom-left", "bottom-right"]
    .map(point => ({ point, inside: true })), "all five side panel points must be unobstructed");
}

async function ready(next, frame, saved) {
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
}

// The two lifted sizes share one header and shadow, but the approved S17
// audio trim shell has its own width, inset and violet surface.
async function assertChrome(root, viewport, trim, size = VIEWPORTS[viewport]) {
  const compact = viewport === "1024x768";
  const width = trim ? (compact ? 480 : 540) : (compact ? 520 : 560);
  const actual = await root.evaluate(element => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return { width: box.width, left: box.left, top: box.top, right: box.right,
      background: style.backgroundColor, border: [style.borderTopColor, style.borderRightColor,
        style.borderBottomColor, style.borderLeftColor], radius: style.borderTopLeftRadius,
      shadow: style.boxShadow, maxHeight: style.maxHeight };
  });
  const border = trim ? "rgb(74, 65, 112)" : "rgb(42, 47, 56)";
  assert.equal(actual.width, width);
  assert.equal(actual.left, size.width - width - 10);
  assert.equal(actual.right, size.width - 10);
  assert.equal(actual.top, 132);
  assert.equal(actual.background, trim ? "rgb(26, 23, 36)" : "rgb(22, 25, 32)");
  assert.deepEqual(actual.border, Array(4).fill(border));
  assert.equal(actual.radius, "8px");
  assert.equal(actual.shadow, "rgba(0, 0, 0, 0.58) 0px 22px 54px 0px");
  assert.equal(actual.maxHeight, Math.min(656, size.height - 144) + "px");
}

async function assertPanel(next, viewport, cue) {
  const root = next.locator(selector);
  assert.equal(await root.count(), 1);
  assert.equal(await next.locator(floating).count(), 1);
  assert.equal(await next.locator("[data-z72-panel]").count(), 0);
  assert.ok(await root.isVisible());
  assert.equal(await root.getAttribute("data-z70-dark-panel"), cue.id);
  assert.equal(await root.getAttribute("data-z70-shell-tone"), "audio-trim");
  assert.equal(await root.getAttribute("data-f"), "float");
  assert.equal(await root.getAttribute("role"), "dialog");
  assert.equal(await root.getAttribute("data-df-lift"), "z70-floating-shell");
  assert.equal(await root.getAttribute("data-df-variant"), viewport);
  await assertChrome(root, viewport, true);
  assert.equal(await root.locator("h3").innerText(), "Trim and timing · ♪ " + cue.source.researchSelection.title);
  assert.equal(await root.getAttribute("aria-labelledby"), await root.locator("h3").getAttribute("id"));
  assert.equal(await root.locator('button[data-f="fclose"]').count(), 1);
  assert.equal(await root.evaluate(el => getComputedStyle(el).pointerEvents), "none");
  const close = root.locator('button[data-f="fclose"]');
  assert.equal(await close.getAttribute("aria-disabled"), "true");
  assert.equal(await close.getAttribute("tabindex"), "-1");
  assert.equal(await close.isDisabled(), true);
  assert.equal(await close.evaluate(el => getComputedStyle(el).pointerEvents), "none");
  assert.deepEqual(await root.locator("[data-df-node]").evaluateAll(nodes =>
    nodes.filter(el => getComputedStyle(el).pointerEvents !== "none")
      .map(el => el.getAttribute("data-df-node"))), [], "all lifted descendants must be pointer-transparent");
  const body = root.locator(':scope > :nth-child(2)[data-z71-music-body]');
  assert.equal(await body.count(), 1);
  assert.equal(await body.getAttribute("data-z71-music-body"), cue.id);
  assert.ok(await body.evaluate(el => el.children.length > 0));
  assert.match(await root.locator('[data-f="tsrcid"]').innerText(), /^Audio file · (?:saved selection \d+:\d{2}|length not saved)/u);
  const footer = root.locator(':scope > [data-f="tfoot"]');
  // The app's status bar must not cover the footer (it hid the second row of buttons).
  assert.ok(await footer.evaluate(el => {
    const frame = document.querySelector("#next-frame"), bar = document.querySelector("#next-footer");
    const panel = el.parentElement, f = el.getBoundingClientRect(), b = bar.getBoundingClientRect();
    return panel.parentElement === frame && bar.parentElement === frame && f.bottom > b.top
      && Number(getComputedStyle(panel).zIndex) > Number(getComputedStyle(bar).zIndex);
  }), "the trim footer paints above the status bar it overlaps");
  assert.equal(await footer.count(), 1);
  assert.deepEqual(await footer.locator("button").evaluateAll(nodes => nodes.map(node => ({
    f: node.getAttribute("data-f"), inert: node.disabled && node.tabIndex === -1 && getComputedStyle(node).pointerEvents === "none",
  }))), ["step-back", "play", "step-fwd", "prange", "loop", "set-in", "set-out"].map(f => ({ f, inert: true })));
  assert.equal(await footer.locator('[data-f="phlabel"]').innerText(), "—");
  assert.equal(await next.locator("#next-frame > " + selector).count(), 1);
  assert.deepEqual(await next.locator("#next-body-row").evaluate(el =>
    [...el.children].map(child => child.id || child.getAttribute("role"))),
  ["next-page-scroller", "separator", "next-side-panel"]);
  assert.equal(await next.locator("#next-side-panel " + selector).count(), 0);
  assert.equal(await next.locator("#next-frame > #next-body-row + #next-footer").count(), 1);
}

export default {
  id: "z70-dark-panel",
  async setup({ saved, inputs }) {
    const cue = saved.document.rowAudioSpans.find(span => (span.role ?? "music") === "music");
    assert.ok(cue?.id && cue.source?.researchSelection?.title, "seed has a saved named music cue");
    const regions = inputs.regions.regions.filter(stateHook.matches);
    assert.deepEqual(regions.map(region => region.id), [floatingRegionId, audioRegionId, sideRegionId, fieldsTitleRegionId, ...trimPartRegionIds]);
    assert.deepEqual(regions.filter(region => region.status === "locked").map(region => region.id), lockedRegionIds);
    assert.ok(regions.every(region => region.authority === "s17-r10"));
    return { cue, fieldsRegion: regions[0], audioRegion: regions[1] };
  },
  async afterLoad({ next, viewport }) {
    await assertClear(next);
    await assertSideHits(next, viewport);
  },
  async resized({ next, viewport }) {
    await assertClear(next);
    await assertSideHits(next, viewport);
  },
  async perViewportStates({ next, url, frame, saved, viewport, size, requests, frames, origin }, { cue, fieldsRegion, audioRegion }) {
    const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
    try {
      for (const [query, side] of [
        ["float=unknown", "#next-side-panel > [data-fpanel]"],
        ["panel=stash", "#next-side-panel > [data-cmt-stash]"],
        ["panel=comments", "#next-side-panel[data-z45-comments-panel]"],
      ]) {
        await next.goto(url + "&" + query);
        await ready(next, frame, saved);
        assert.equal(await next.locator(side).count(), 1, query + " side state");
        await assertClear(next);
        await assertSideHits(next, viewport);
      }
      const audioPlan = stateHook.plan(audioRegion);
      await next.goto(url + "&" + new URLSearchParams(audioPlan.query));
      await ready(next, frame, saved);
      await audioPlan.verify({ page: next, viewport });
      await assertPanel(next, viewport, cue);
      const before = requests.length, beforeFrames = frames.length, musicUrl = next.url();
      await next.locator(selector + ' button[data-f="fclose"]').evaluate(button => {
        button.focus();
        if (document.activeElement === button) throw Error("Disabled music close acquired focus");
        button.click();
      });
      assert.equal(next.url(), musicUrl);
      assert.equal(requests.length, before, "music close sends no requests");
      assert.equal(frames.length, beforeFrames, "music close reads no frames");
      await assertPanel(next, viewport, cue);
      for (const target of [alternate, viewport]) {
        const { width, height } = VIEWPORTS[target];
        await next.setViewportSize({ width, height });
        await next.locator(selector + '[data-df-variant="' + target + '"]').waitFor();
        await assertPanel(next, target, cue);
      }
      // Cross the real app's layout breakpoint at widths between the two
      // approved screens; the floating chrome must not leave the window.
      for (const [width, target] of [[1160, "1280x800"], [1100, "1024x768"]]) {
        const intermediate = { width, height: 768 };
        await next.setViewportSize(intermediate);
        const root = next.locator(selector + '[data-df-variant="' + target + '"]');
        await root.waitFor();
        await assertChrome(root, target, true, intermediate);
      }
      await next.setViewportSize(size);
      await next.locator(selector + '[data-df-variant="' + viewport + '"]').waitFor();
      await assertPanel(next, viewport, cue);
      await ready(next, frame, saved);
      assert.equal(requests.length, before, "music close and resize send no requests");
      assert.equal(frames.length, beforeFrames, "music close and resize read no frames");
      assert.equal(next.url(), musicUrl);

      // Exercise the exact state and selector used for the Z70 fidelity capture.
      const plan = stateHook.plan(fieldsRegion);
      await next.goto(url + "&" + new URLSearchParams(plan.query));
      await ready(next, frame, saved);
      const fieldsBefore = requests.length, fieldsBeforeFrames = frames.length, fieldsUrl = next.url();
      await plan.verify({ page: next, viewport });
      const root = next.locator(fieldsRegion.app.selector);
      const body = root.locator(':scope > [data-df-family="z72-fields"]');
      assert.equal(await next.locator(floating).count(), 1);
      assert.equal(await next.locator(selector).count(), 0);
      await assertChrome(root, viewport, false);
      assert.equal(await root.locator("h3").innerText(), "EV24 Lower third · fields");
      assert.ok(await root.isVisible() && await body.isVisible());
      // S17's own names: Country, Year and both Override boxes take theirs from their labels.
      for (const control of [body.getByRole("combobox", { name: "Country", exact: true }), body.getByRole("spinbutton", { name: "Year", exact: true }),
        ...["Override top line", "Override bottom line"].map(title => body.getByRole("checkbox", { name: "Override", exact: true }).and(body.locator('[title="' + title + '"]')))]) {
        assert.equal(await control.count(), 1);
        assert.ok(await control.isVisible() && await control.isDisabled());
      }
      assert.deepEqual(await root.locator("input, select, button").evaluateAll(controls =>
        ({ count: controls.length, disabled: controls.every(control => control.disabled) })),
      { count: 7, disabled: true });
      await ready(next, frame, saved);
      assert.equal(requests.length, fieldsBefore, "fields inspection sends no requests");
      assert.equal(frames.length, fieldsBeforeFrames, "fields inspection reads no frames");
      assert.equal(next.url(), fieldsUrl);
    } finally {
      await next.setViewportSize(size);
      await next.goto(url);
      await ready(next, frame, saved);
      await assertClear(next);
      await assertSideHits(next, viewport);
    }
    assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
  },
  async empty({ next }) {
    await assertClear(next);
  },
  async denied({ denied }) {
    await assertClear(denied);
  },
};
