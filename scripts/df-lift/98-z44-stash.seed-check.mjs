import assert from "node:assert/strict";
import { verifySidePanelHeader } from "./z40-library.measure-state.mjs";
import { VIEWPORTS } from "../visual-fidelity.mjs";

const selector = "#next-side-panel > [data-cmt-stash]";
const ready = (page, frame) => page.locator(frame + '[data-state="ready"]').waitFor();
const receipt = page => page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
const openStash = url => url + "&z11-state=stash";

async function assertInert(root, page) {
  const before = await root.innerHTML();
  const url = page.url();
  const inputs = await root.locator("input").evaluateAll(nodes => nodes.map(input => ({
    disabled: input.disabled, tabIndex: input.tabIndex, checked: input.checked, value: input.value,
  })));
  assert.ok(inputs.length >= 2);
  assert.ok(inputs.every(input => input.disabled && input.tabIndex === -1));
  const buttons = await root.locator("button").evaluateAll(nodes => nodes.map(button => ({
    type: button.type, ariaDisabled: button.getAttribute("aria-disabled"), tabIndex: button.tabIndex,
    controls: button.getAttribute("aria-controls"), popup: button.getAttribute("aria-haspopup"),
  })));
  assert.ok(buttons.length);
  for (const button of buttons) assert.deepEqual(button, {
    type: "button", ariaDisabled: "true", tabIndex: -1, controls: null, popup: null,
  });
  await root.locator("button, input").evaluateAll(nodes => nodes.forEach(node => node.click()));
  for (const button of await root.locator("button").all()) {
    await button.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
  }
  assert.equal(await root.innerHTML(), before);
  assert.deepEqual(await root.locator("input").evaluateAll(nodes => nodes.map(input => ({
    disabled: input.disabled, tabIndex: input.tabIndex, checked: input.checked, value: input.value,
  }))), inputs);
  assert.equal(page.url(), url);
}

async function assertHeader(next, viewport, count) {
  await verifySidePanelHeader({ page: next, viewport, title: "Stash", bodySelector: "[data-cmt-stash]" });
  assert.equal(await next.locator("[data-stash-btn]").getAttribute("aria-label"), `Stash, ${count} ${count === 1 ? "item" : "items"}. Closes Stash in the sidebar.`);
  const url = next.url();
  await next.locator('#next-side-panel > [data-df-lift="z40-library-header"] button').evaluate(button => button.click());
  assert.equal(next.url(), url);
  assert.equal(await next.locator(selector).count(), 1);
}

async function assertPopulated(next, saved, viewport) {
  const root = next.locator(selector);
  await next.locator(selector + '[data-df-variant="' + viewport + '"]').waitFor();
  assert.equal(await root.count(), 1);
  assert.equal(await root.getAttribute("data-df-lift"), "z44-stash-populated");
  await assertHeader(next, viewport, 8);
  assert.equal(await root.locator("[data-stashctl]").count(), 1);
  assert.equal(await root.locator("[data-empty]").count(), 0);
  assert.equal(await root.locator("[data-tree]").getAttribute("role"), "tree");
  const document = saved.document;
  const byId = new Map(document.stash.flatMap(bundle => bundle.rows).map(row => [row.id, row]));
  const sectionIds = [null, ...document.stashSections.map(section => section.id)];
  const expected = sectionIds.flatMap(sectionId => document.stashOutline.filter(entry => entry.sectionId === sectionId));
  assert.equal(expected.length, 7);
  assert.equal(expected.filter(entry => entry.kind === "note").length, 5);
  assert.equal(expected.filter(entry => entry.kind === "clip").length, 2);
  assert.equal(await root.locator("[data-breakdown]").innerText(), "8 items · 5 notes · 3 clips · 0 saved rows");
  const actual = await root.locator("[data-sitem]").evaluateAll(nodes => nodes.map(node => ({
    id: node.getAttribute("data-sitem"), kind: node.getAttribute("data-kind"),
    parent: node.getAttribute("data-z44-parent"), level: Number(node.getAttribute("aria-level")),
    label: node.getAttribute("aria-label"), checked: node.querySelector("[data-done]")?.checked,
    attachment: node.querySelector("[data-foottitle]")?.textContent ?? null,
  })));
  assert.deepEqual(actual.map(item => item.id), expected.map(item => item.rowId));
  for (const [index, entry] of expected.entries()) {
    const row = byId.get(entry.rowId), item = actual[index];
    let level = 1;
    for (let parent = entry.parentRowId; parent; parent = expected.find(item => item.rowId === parent).parentRowId) level++;
    assert.equal(item.kind, entry.kind);
    assert.equal(item.parent, entry.parentRowId ?? "");
    assert.equal(item.level, level);
    assert.equal(item.label, entry.kind === "clip" ? row.researchClip.video.title : row.text);
    assert.equal(item.checked, entry.kind === "note" && row.stashChecklist?.completed === true);
    if (row.attachedFootage?.clip) assert.ok(item.attachment.includes(row.attachedFootage.clip.researchClip.video.title));
    else assert.equal(item.attachment, null);
  }
  assert.deepEqual(await root.locator("[data-sechead]").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    document.stashSections.map(section => section.title));
  assert.equal(await root.locator("[data-unavail]").count(), 0, "saved snapshot does not establish source unavailability");
  assert.equal(await root.locator("[data-foot]").count(), 1);
  assert.equal(await root.locator("[data-hidedone]").isChecked(), false);
  assert.equal(await root.locator("[data-strel]").inputValue(), "100");
  assert.equal(await next.locator("[data-stash-btn]").getAttribute("aria-pressed"), "true");
  await assertInert(root, next);
  assert.deepEqual(await receipt(next), saved);
}

export default {
  id: "z44-stash",
  async afterLoad({ next }) {
    assert.equal(await next.locator(selector).count(), 0, "default Library owns the sidebar");
  },
  async afterAllViewports({ next, url, frame, saved, requests, origin }) {
    try {
      for (const [viewport, size] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize(size);
        await next.goto(openStash(url));
        await ready(next, frame);
        await assertPopulated(next, saved, viewport);
        await next.reload();
        await ready(next, frame);
        await assertPopulated(next, saved, viewport);
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        const reads = requests.length;
        await next.setViewportSize(VIEWPORTS[alternate]);
        await assertPopulated(next, saved, alternate);
        await next.setViewportSize(size);
        await assertPopulated(next, saved, viewport);
        assert.equal(requests.length, reads, "resize and inert controls make no requests");
      }
      await next.goto(url + "&z11-state=comments");
      await ready(next, frame);
      assert.equal(await next.locator(selector).count(), 0);
      assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
  },
  async empty({ next, origin, emptyId, emptySaved, frame, viewport }) {
    const url = origin + "/next/?project=" + emptyId;
    try {
      await next.goto(openStash(url));
      await ready(next, frame);
      const root = next.locator(selector);
      assert.equal(await root.count(), 1);
      assert.equal(await root.getAttribute("data-df-lift"), "z44-stash-empty");
      await assertHeader(next, viewport, 0);
      assert.equal(await root.getAttribute("data-df-variant"), viewport);
      assert.equal(await root.locator("[data-breakdown]").innerText(), "Nothing in Stash");
      assert.match(await root.locator("[data-empty]").innerText(), /Stash is empty/);
      assert.equal(await root.locator("[data-sitem]").count(), 0);
      await assertInert(root, next);
      assert.deepEqual(await receipt(next), emptySaved);
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(selector).count(), 0);
    assert.equal(await denied.locator('[data-df-lift="z40-library-header"]').count(), 0);
  },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    await denied.goto(openStash(url));
    await denied.locator(frame + '[data-state="error"]').waitFor();
    await assertDenied(denied);
    assert.equal(await denied.locator(selector).count(), 0);
    assert.equal(await denied.locator('[data-df-lift="z40-library-header"]').count(), 0);
  },
};
