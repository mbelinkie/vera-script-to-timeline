import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { VIEWPORTS } from "../visual-fidelity.mjs";

const selector = "#next-side-panel > [data-cmt-stash]";
const ready = (page, frame) => page.locator(frame + '[data-state="ready"]').waitFor();
const receipt = page => page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
const openStash = url => url + "&panel=stash";

// The page's own last load is the spelling worker, which starts by itself up to
// seconds after the script shows (#2175). Network idle can come before it.
const spellingWorker = "/spellcheck-worker.js";
const spellingModules = ["/spellcheck-core.js", "/spellcheck-dictionary-key.js", "/spellcheck-vendor.js"];

function watchLoads(page) {
  const started = [], pending = new Set();
  let leaving = false;
  const start = request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) leaving = true;
    started.push(new URL(request.url()).pathname);
    pending.add(request);
  };
  const end = request => pending.delete(request);
  // Until the new page arrives the old one's worker can still ask for its files, and
  // those requests never end. Everything asked for before then is the old page's.
  const arrived = frame => {
    if (!leaving || frame !== page.mainFrame()) return; // Not a change of address within the page.
    leaving = false; started.length = 0; pending.clear();
  };
  page.on("request", start).on("requestfinished", end).on("requestfailed", end).on("framenavigated", arrived);
  return {
    async finished() {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const worker = started.indexOf(spellingWorker);
        const missing = worker < 0 ? [spellingWorker] :
          spellingModules.filter(path => !started.includes(path, worker));
        if (!missing.length && !pending.size) return;
        assert.ok(Date.now() < deadline, "the page did not finish its own loading; not requested: " +
          JSON.stringify(missing) + "; unfinished: " +
          JSON.stringify([...pending].map(request => new URL(request.url()).pathname)));
        await delay(50);
      }
    },
    stop() { page.off("request", start).off("requestfinished", end).off("requestfailed", end).off("framenavigated", arrived); },
  };
}

const note = locator => locator.evaluate(node => {
  const host = node.localName === "input" && node.hasAttribute("data-done") ? node.closest("[data-sitem]") :
    node.localName === "input" ? node.closest("label") : node;
  const after = getComputedStyle(host, "::after");
  return after.display === "none" || after.content === "none" ? null : after.content;
});

// Unwired controls retain r36's focus order and unavailable indication. #2267
// connects the add controls without changing their resting shape or saving a draft on cancel.
async function assertInert(root, page, { empty = false } = {}) {
  const before = await root.innerHTML();
  const url = page.url();
  const state = () => root.locator("input").evaluateAll(nodes => nodes.map(input => ({
    disabled: input.disabled, checked: input.checked, value: input.value })));
  const inputs = await state();
  const triggers = await root.locator("[data-more]").evaluateAll(nodes => nodes.map(node => [node.hasAttribute("data-z44-unwired"), node.getAttribute("aria-expanded")]));
  assert.ok(triggers.every(([unwired, expanded]) => !unwired && expanded === "false"));
  assert.ok(inputs.length >= 2);
  assert.ok(inputs.every(input => !input.disabled));
  assert.equal(await root.locator("[data-hidedone]").count(), 1);
  for (const control of await root.locator("[data-hidedone], [data-done]").all()) {
    assert.equal(await control.getAttribute("data-z44-unwired"), null);
    assert.equal(await control.getAttribute("data-unavailable-control"), null);
    assert.equal(await control.isEnabled(), true);
  }
  const controls = await root.locator("button[data-z44-unwired], input[data-z44-unwired]").evaluateAll(nodes => nodes.map(node => ({
    unwired: node.hasAttribute("data-z44-unwired"), ariaDisabled: node.getAttribute("aria-disabled"),
    tabIndex: node.tabIndex, type: node.getAttribute("type") })));
  // #2269 wires the last unavailable control in the empty Stash. The
  // populated seed still has inert controls whose behavior must be checked.
  if (empty) assert.equal(controls.length, 0, "empty Stash has no unavailable controls");
  else assert.ok(controls.length, "populated Stash retains its unavailable controls");
  for (const control of controls) {
    assert.equal(control.unwired, true);
    assert.equal(control.ariaDisabled, null);
    assert.equal(control.tabIndex, 0);
  }
  await page.mouse.move(0, 0);
  for (const control of await root.locator("button[data-z44-unwired], input[data-z44-unwired]").all()) assert.equal(await note(control), null, "note hidden at rest");
  await root.locator("[data-addsec]").hover();
  assert.equal(await note(root.locator("[data-addsec]")), null);
  await root.locator("[data-hidedone]").hover();
  assert.equal(await note(root.locator("[data-hidedone]")), null);
  await page.mouse.move(0, 0);
  await root.locator("[data-addnote]").focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-addnotemenu")), true);
  for (const control of await root.locator("[data-addnote], [data-addnotemenu], [data-addsec], [data-secmorest], [data-secnote], [data-secclip]").all()) {
    assert.equal(await control.getAttribute("data-z44-unwired"), null);
    assert.equal(await control.isEnabled(), true);
  }
  const menuTrigger = root.locator("[data-addnotemenu]");
  assert.equal(await note(menuTrigger), null, "wired add menu has no unavailable note");
  await page.keyboard.press("Enter");
  await root.locator('[data-addmenu] [data-addclip]').waitFor();
  assert.equal(await menuTrigger.getAttribute("aria-expanded"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-addclip")), true);
  await page.keyboard.press("Escape");
  await root.locator("[data-addmenu]").waitFor({ state: "detached" });
  assert.equal(await menuTrigger.getAttribute("aria-expanded"), "false");
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-addnotemenu")), true);
  await root.locator("[data-addsec]").click();
  const newTitle = root.locator("[data-secnew]");
  await newTitle.fill("Discard section draft");
  await newTitle.press("Escape");
  await newTitle.waitFor({ state: "detached" });
  for (const trigger of await root.locator("[data-secmorest]").all()) {
    await trigger.click();
    await root.locator("[data-secact=rename]").click();
    const title = root.locator("[data-secren]");
    await title.fill("Discard rename draft");
    await title.press("Escape");
    await title.waitFor({ state: "detached" });
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  }
  for (const control of await root.locator("[data-addnote], [data-secnote]").all()) {
    await control.focus();
    assert.equal(await note(control), null);
    await page.keyboard.press("Enter");
    const draft = root.locator("[data-z44-new-note] [data-noteedit]");
    await draft.waitFor();
    assert.equal(await draft.evaluate(node => node === node.ownerDocument.activeElement), true);
    await draft.fill("Discard this synthetic draft");
    await page.keyboard.press("Escape");
    await draft.waitFor({ state: "detached" });
    assert.equal(await control.evaluate(node => node === node.ownerDocument.activeElement), true);
  }
  await root.locator("button[data-z44-unwired], input[data-z44-unwired]").evaluateAll(nodes => nodes.forEach(node => node.click()));
  for (const control of await root.locator("button[data-z44-unwired], input[data-z44-unwired]").all()) {
    await control.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowRight");
  }
  for (const box of await root.locator("input[type=checkbox][data-z44-unwired]").all()) await box.click({ force: true });
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await root.innerHTML(), before);
  assert.deepEqual(await state(), inputs);
  assert.equal(page.url(), url);
}

// The shared side-panel header (#1334) sits directly above the Stash body: one
// header, titled Stash, whose Close now performs view-only navigation (#2227).
async function assertHeader(next, viewport) {
  const panel = next.locator("#next-side-panel");
  assert.deepEqual(await panel.locator("[data-cmt-stash]").evaluate(body => {
    const header = body.previousElementSibling;
    return [header?.getAttribute("data-df-lift"), header?.getAttribute("data-df-variant"),
      header?.querySelector("span").textContent.trim()];
  }), ["z40-library-header", viewport, "Stash"]);
  const close = panel.locator("[data-cmt-side-close]");
  assert.equal(await close.count(), 1);
  assert.equal(await close.getAttribute("aria-label"), "Close the sidebar. Drafts are kept.");
  assert.equal(await close.getAttribute("aria-disabled"), null);
  assert.equal(await close.isDisabled(), false);
  assert.equal(await note(close), null, "note hidden at rest");
  await close.hover();
  assert.equal(await note(close), null, "wired Close has no unavailable note");
  await next.mouse.move(0, 0);
}

// Exercise Close after the existing resize and inert-control assertions, so
// those checks still run on the actual open panel at every viewport.
async function assertClose(next, saved) {
  await next.locator("#next-side-panel [data-cmt-side-close]").click();
  await next.waitForURL(url => url.searchParams.get("panel") === "closed");
  await next.locator(selector).waitFor({ state: "detached" });
  assert.deepEqual(await receipt(next), saved, "Close does not change the saved document");
}

async function assertLiveSize(root, next) {
  const slider = root.locator("[data-strel]");
  const tree = root.locator("[data-tree]");
  assert.equal(await slider.getAttribute("data-z44-unwired"), null);
  assert.equal(await slider.isEnabled(), true);
  assert.equal(await slider.inputValue(), "100");
  await slider.focus();
  assert.equal(await note(slider), null, "live size has no unavailable note");
  await next.keyboard.press("ArrowRight");
  assert.equal(await slider.inputValue(), "105");
  assert.equal(await slider.getAttribute("aria-valuetext"), "105% of the Authoring size");
  assert.equal(await tree.evaluate(node => Number(getComputedStyle(node).zoom)), 1.05);
  await slider.dblclick();
  assert.equal(await slider.inputValue(), "100");
  assert.equal(await tree.evaluate(node => Number(getComputedStyle(node).zoom)), 1);
}

async function assertPopulated(next, saved, viewport) {
  const root = next.locator(selector);
  await next.locator(selector + '[data-df-variant="' + viewport + '"]').waitFor();
  assert.equal(await root.count(), 1);
  assert.equal(await root.getAttribute("data-df-lift"), "z44-stash-populated");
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
  assert.equal(await root.locator("[data-breakdown]").innerText(), "5 notes · 3 clips");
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
    const title = clip => [clip.payload?.displayName, clip.researchClip?.video?.title, clip.title]
      .find(value => typeof value === "string" && value.trim()) ?? "Saved clip";
    const footage = row.attachedFootage?.clip ? title(row.attachedFootage.clip) : null;
    assert.equal(item.label, entry.kind === "clip" ? "Clip: " + title(row) :
      "Note: " + row.text + (footage ? ". With footage " + footage : ""));
    assert.equal(item.checked, ["note", "clip"].includes(entry.kind) && row.stashChecklist?.completed === true);
    const disclosure = root.locator('button[data-z44-note-fold="' + entry.rowId + '"]');
    const hasChildren = expected.some(candidate => candidate.parentRowId === entry.rowId);
    assert.equal(await disclosure.count(), hasChildren ? 1 : 0);
    if (hasChildren) {
      assert.equal(await disclosure.getAttribute("data-z44-unwired"), null);
      assert.equal(await disclosure.getAttribute("data-unavailable-control"), null);
      assert.equal(await disclosure.getAttribute("aria-expanded"), "true");
      assert.equal(await disclosure.innerText(), "▾");
      assert.match(await disclosure.getAttribute("aria-label"), /^Collapse items under /u);
      await disclosure.focus();
      assert.equal(await note(disclosure), null, "wired note fold has no unavailable tooltip");
      await disclosure.evaluate(node => node.blur());
    }
    if (row.attachedFootage?.clip) assert.ok(item.attachment.includes(footage));
    else assert.equal(item.attachment, null);
  }
  const counts = { [document.stashSections[0].id]: 6, [document.stashSections[1].id]: 0 };
  assert.deepEqual(await root.locator("[data-sechead]").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    document.stashSections.map(section => "Collapse section " + section.title + ", " + counts[section.id] + " items"));
  assert.match(await root.locator('[data-z44-section-index="2"]').innerText(), /No items yet\. Drag items here, or use \+ Note\./);
  // No adder, date or source availability is in the saved receipt, so none is drawn.
  assert.equal(await root.locator("[data-by]").count(), 0);
  assert.equal(await root.locator("[data-strec]").count(), 0);
  assert.equal(await root.locator("[data-unavail]").count(), 0, "saved snapshot does not establish source unavailability");
  assert.equal(await root.locator("[data-foot]").count(), 1);
  assert.equal(await root.locator("[data-hidedone]").isChecked(), false);
  assert.equal(await root.locator("[data-strel]").inputValue(), "100");
  assert.equal(await next.locator("[data-stash-btn]").getAttribute("aria-pressed"), "true");
  // Preview controls are no longer unfinished. The seed may have an
  // unverified clip; that is a real disabled state, not outstanding UI debt.
  // Do not load external playback in this request-free seed check.
  const previews = root.locator("button[data-clipopen], button[data-footthumb], button[data-foottitle]");
  assert.equal(await previews.count(), 4);
  for (const control of await previews.all()) {
    const intent = await control.evaluate(node => {
      const marker = ["data-clipopen", "data-footthumb", "data-foottitle"].find(key => node.hasAttribute(key));
      return { marker, owner: node.getAttribute(marker), occurrence: node.getAttribute("data-z44-preview-row"),
        identity: node.getAttribute("data-z44-preview-identity") };
    });
    const owner = byId.get(intent.owner);
    const clip = intent.marker === "data-clipopen" ? owner : owner?.attachedFootage?.clip;
    const pin = clip?.researchClip;
    const verified = !!pin && [pin.researchProjectId, pin.clipId].every(id =>
      typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(id)) &&
      Number.isSafeInteger(pin.clipVersion) && pin.clipVersion >= 1;
    assert.equal(await control.getAttribute("data-z44-unwired"), null);
    assert.equal(await control.getAttribute("type"), "button");
    assert.equal(await control.isEnabled(), verified);
    assert.equal(intent.occurrence, verified ? clip.id : null);
    assert.equal(Boolean(intent.identity), verified);
    if (verified) {
      await control.hover();
      assert.notEqual(await note(control), '"Not available yet"');
      await control.focus();
      assert.notEqual(await note(control), '"Not available yet"');
    } else assert.match(await control.getAttribute("title"), /no verified Research version/);
  }
  await assertHeader(next, viewport);
  await assertInert(root, next);
  await assertLiveSize(root, next);
  assert.deepEqual(await receipt(next), saved);
}

export default {
  id: "z44-stash",
  async afterLoad({ next }) {
    assert.equal(await next.locator(selector).count(), 0, "default Library owns the sidebar");
  },
  async afterAllViewports({ next, url, frame, saved, requests, origin }) {
    const loads = watchLoads(next);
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
        await loads.finished();
        const reads = requests.length;
        await next.setViewportSize(VIEWPORTS[alternate]);
        await assertPopulated(next, saved, alternate);
        await next.setViewportSize(size);
        await assertPopulated(next, saved, viewport);
        assert.equal(requests.length, reads, "resize and inert controls make no requests; extra: " +
          JSON.stringify(requests.slice(reads).map(req => req.method + " " + new URL(req.url).pathname)));
        await assertClose(next, saved);
      }
      await next.goto(url + "&panel=comments");
      await ready(next, frame);
      assert.equal(await next.locator(selector).count(), 0);
      assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
    } finally {
      loads.stop();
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
      assert.equal(await root.getAttribute("data-df-variant"), viewport);
      assert.equal(await root.locator("[data-breakdown]").innerText(), "Nothing in Stash");
      assert.match(await root.locator("[data-empty]").innerText(), /Stash is empty/);
      assert.equal(await root.locator("[data-sitem]").count(), 0);
      await assertHeader(next, viewport);
      await assertInert(root, next, { empty: true });
      await assertLiveSize(root, next);
      assert.deepEqual(await receipt(next), emptySaved);
      await assertClose(next, emptySaved);
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(selector).count(), 0);
  },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    await denied.goto(openStash(url));
    await denied.locator(frame + '[data-state="error"]').waitFor();
    await assertDenied(denied);
    assert.equal(await denied.locator(selector).count(), 0);
  },
};
