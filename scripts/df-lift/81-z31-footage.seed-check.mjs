/* global document */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { URL, URLSearchParams } from "node:url";
import { measureRegions } from "./seed-measure.mjs";
import { assertUnique, unreachableReason, withMeasurementState } from "./measure-region.mjs";
import { measureReference, recordNextRequests } from "./measure-seed.mjs";
import { footageVariant, stateHook } from "./z31-footage.measure-state.mjs";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";

// Use the canonical contracts projection as the independent oracle rather
// than the browser model, including text and the canonical cue ordinal.
function expectedCards(saved) {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { listSavedResearchClipOccurrencesV2, projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const doc = JSON.parse(readFileSync(0, "utf8"));
    const projection = projectPrimarySequenceV2(doc);
    const cards = listSavedResearchClipOccurrencesV2(doc).filter(o =>
      o.surface === "script" && o.location.kind !== "attached" && o.pictureKind === "clip");
    console.log(JSON.stringify(cards.map(o => {
      const { rowId, placementId, kind } = o.location;
      const row = projection.rows.find(r => r.blockId === rowId);
      const slot = row?.cards.find(c => c.slotId === placementId && !c.compact);
      const block = doc.activeDraft.blocks.find(b => b.id === rowId);
      const visual = kind === "visual_only" ? [block, ...(block.additionalVisuals ?? [])].find(v => v.payload.payloadId === o.payloadId) : null;
      const payload = kind === "visual_only" ? visual.payload
        : kind === "primary" ? block.primaryVisualSequence.slots.find(s => s.id === placementId).payload
        : kind === "overlay" ? block.overlayEvents.find(e => e.id === placementId).payload
        : block.unattachedVisuals.find(v => v.slotId === placementId).payload;
      const displayName = payload.displayName?.trim() || null;
      const sourceTitle = o.snapshot.video.title?.trim() || payload.source.description?.trim() || "Footage";
      const title = displayName || sourceTitle;
      const transcript = o.snapshot.englishText?.trim() || o.snapshot.loggedSelection.text?.trim() || sourceTitle;
      if (kind === "primary" && row?.renderable && !slot) throw Error("Missing canonical primary card");
      return { rowId, placementId, kind, payloadId: o.payloadId, clipId: o.snapshot.clipId,
        clipVersion: String(o.snapshot.clipVersion), startFrame: String(o.selectedSourceRange.startFrame),
        endFrame: String(o.selectedSourceRange.startFrame + o.selectedSourceRange.durationFrames),
        repeatCount: String(cards.filter(c => c.snapshot.clipId === o.snapshot.clipId &&
          c.snapshot.researchProjectId === o.snapshot.researchProjectId).length),
        repeatIndex: String(cards.slice(0, cards.indexOf(o) + 1).filter(c => c.snapshot.clipId === o.snapshot.clipId &&
          c.snapshot.researchProjectId === o.snapshot.researchProjectId).length),
        cue: kind === "primary" ? String(slot.startTokenIndex) : null,
        ordinal: kind === "primary" ? String(slot.humanOrdinal) : null,
        title, transcript, displayName,
        // r36 durationLine: a narrated card's words at 2.6 a second, else the selected seconds
        // at the receipt's own logged frames per logged milliseconds.
        duration: (b => kind !== "visual_only" && slot ? "~" + ((slot.endTokenIndexExclusive - slot.startTokenIndex) / 2.6).toFixed(1) + "s needed"
          : (o.selectedSourceRange.durationFrames * (o.snapshot.loggedSelection.exportEndMs - o.snapshot.loggedSelection.exportStartMs) /
            (b.loggedEndFrame - b.loggedStartFrame) / 1000).toFixed(1) + "s selected")(visual ? visual.frameBinding : payload.frameBinding),
        audio: ({ mute: "No sound", quiet: "Quiet sound", full: "Full sound" })[payload.audioPolicy] ?? "Sound unavailable" };
    })));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" });
  return JSON.parse(output);
}

// The host can read a first frame for the visual-only row itself and for
// primary or waiting narrated footage; every other card makes no request.
const hasFrame = card => card.kind === "visual_only"
  ? card.placementId === card.rowId : ["primary", "unattached"].includes(card.kind);

async function assertCards(next, saved, viewport, expected) {
  await next.locator('[data-z31-footage][data-df-variant="' + viewport + '"]').first().waitFor();
  for (const card of expected.filter(hasFrame)) {
    await next.locator('[data-z31-footage][data-z31-placement="' + card.placementId + '"][data-z31-media="frame"]')
      .waitFor({ timeout: 60_000 });
  }
  const actual = await next.locator("[data-z31-footage]").evaluateAll(elements => elements.map(el => ({
    rowId: el.getAttribute("data-z31-row"), placementId: el.getAttribute("data-z31-placement"),
    payloadId: el.getAttribute("data-z31-payload"), kind: el.getAttribute("data-z31-kind"),
    clipId: el.getAttribute("data-z31-clip"), clipVersion: el.getAttribute("data-z31-clip-version"),
    startFrame: el.getAttribute("data-z31-start-frame"), endFrame: el.getAttribute("data-z31-end-frame"),
    repeatCount: el.getAttribute("data-z31-repeat-count"),
    repeatIndex: el.getAttribute("data-z31-repeat-index"),
    cue: el.getAttribute("data-z31-cue"),
    ordinal: el.getAttribute("data-z31-kind") === "primary" ? el.querySelector('[data-df-node="0.0.0.0"]').textContent.trim() : null,
    body: el.querySelector('[data-df-node="0.1.1.0.0"]').textContent.trim(),
    rangeLabel: el.querySelector('[data-df-node="0.1.1.1.0"]').textContent.trim(),
    sound: (el.querySelector("[data-z31-sound]") ?? el.querySelector('[data-df-node="0.1.1.2.0"]'))?.textContent.trim() ?? null,
    thumbnail: el.querySelector('[role="img"]').getAttribute("aria-label"),
    template: el.getAttribute("data-df-lift"),
    label: el.getAttribute("aria-label"),
    buttons: el.querySelectorAll("button:not([data-reselect])").length,
    box: { width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height },
    slot: el.getAttribute("data-slot"), right: el.parentElement.getAttribute("data-rowid"),
    mount: el.parentElement.getAttribute("data-z20-mount"), variant: el.getAttribute("data-df-variant"),
    media: el.getAttribute("data-z31-media"),
    paint: (style => [style.backgroundColor, style.backgroundImage.startsWith('url("data:image/'),
      style.backgroundSize, style.backgroundPosition])(globalThis.getComputedStyle(el.querySelector('[role="img"]'))),
    inert: el.hasAttribute("data-z31-unwired"),
    chromeIntact: !el.hasAttribute("aria-disabled") &&
      // DF-51 wires the card's ⋯ in a writable session (z51-visual-menus.js).
      [...el.querySelectorAll("button")].every(b => b.type === "button" && (b.hasAttribute("data-vmore") || b.hasAttribute("data-reselect") || b.hasAttribute("data-z31-unwired")) &&
        !b.hasAttribute("aria-disabled")),
    more: el.querySelector("[data-vmore]")?.getAttribute("aria-label") ?? null,
    remote: !!el.querySelector("img[src], video, audio, a[href], iframe"),
    strip: el.parentElement.querySelector(":scope > [data-rowstrip]")?.getAttribute("data-rowstrip"),
  })));
  const without = (record, fields) => Object.fromEntries(
    Object.entries(record).filter(([key]) => !fields.includes(key)));
  assert.deepEqual(actual.map(card => without(card, ["slot", "right", "mount", "variant", "media", "inert",
    "chromeIntact", "remote", "strip", "more", "body", "rangeLabel", "sound", "thumbnail", "template", "label",
    "buttons", "box", "paint"])),
  expected.map(card => without(card, ["title", "transcript", "displayName", "duration", "audio"])));
  for (const [index, card] of actual.entries()) {
    const oracle = expected[index];
    const standalone = oracle.kind === "visual_only";
    const headline = standalone ? "“" + oracle.transcript + "”" : oracle.title;
    assert.equal(card.body, headline);
    assert.equal(card.rangeLabel, oracle.duration);
    const savedRow = saved.document.activeDraft.blocks.find(block => block.id === oracle.rowId);
    assert.equal(card.sound, standalone ? { mute: "No sound", quiet: "Quiet sound", full: "Full sound" }[savedRow.payload.audioPolicy] : oracle.audio);
    assert.equal(card.thumbnail, hasFrame(oracle) ? "“" + oracle.transcript + "”" : headline, "r36 thumbAria");
    // A saved alias is the accessible card name, while the wordless body and
    // frame description retain the source transcript.
    const accessibleHeadline = standalone && oracle.displayName ? oracle.displayName : headline;
    assert.ok(card.label.includes("Footage, " + accessibleHeadline + ". ") && card.label.endsWith(" — activate for details"), card.label);
    // The seed is a local enrollment with pinned Research footage. The menu
    // names exactly its admitted actions, not all actions in the r36 mockup.
    // A primary clip can be reselected, replaced or deleted. A standalone row can
    // be stashed whole when it contains that one picture and no cleared text.
    assert.ok(oracle.kind === "primary" || standalone, "seed has primary or standalone footage");
    const row = saved.document.activeDraft.blocks.find(block => block.id === oracle.rowId);
    assert.ok(row);
    const actions = ["Rename", ...(standalone ? [] : ["Reselect range"]), "Trim"];
    if (standalone && row.frameBinding && row.payload.pictureKind === "clip" && !row.clearedNarration) actions.push("Full sound", "No sound");
    if (!standalone) actions.push("Change type");
    if (!standalone || (!row.additionalVisuals?.length && !row.clearedNarration)) actions.push("Stash");
    if (!standalone) actions.push("Delete");
    assert.equal(card.more, "Visual actions: " + actions.join(", "));
    assert.equal(card.template, "z31-footage-" + (standalone ? "wordless" : "narrated"));
    assert.equal(card.buttons, 1, "producer overflow, no fabricated comment count");
    assert.ok(card.box.width > 0 && card.box.height > 0, "whole card occupies real layout");
    assert.equal(card.slot, card.placementId);
    assert.equal(card.right, card.rowId);
    assert.equal(card.strip, card.rowId);
    assert.equal(card.mount, "right");
    assert.equal(card.variant, viewport);
    assert.equal(card.media, hasFrame(oracle) ? "frame" : "unavailable");
    if (hasFrame(oracle)) assert.deepEqual(card.paint, ["rgb(15, 17, 22)", true, "cover", "50% 50%"]);
    assert.equal(card.inert, !hasFrame(oracle));
    assert.equal(card.chromeIntact, true);
    assert.equal(card.remote, false);
  }
  const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
  assert.deepEqual(receipt.head, saved);
  assert.equal(receipt.headerContext.role, "producer", "actual enrolled role, not a query override");
}

function cardAppearance(card) {
  return card.evaluate(el => {
    const row = el.closest("[data-rowband]");
    const cell = el.parentElement;
    const style = globalThis.getComputedStyle(el);
    const cellStyle = globalThis.getComputedStyle(cell);
    const box = el.getBoundingClientRect(), backing = row.getBoundingClientRect();
    return {
      tint: globalThis.getComputedStyle(row).backgroundColor,
      cellBackground: cellStyle.backgroundColor,
      cellBottomBorder: cellStyle.borderBottomWidth,
      cardBackground: style.backgroundColor,
      radius: style.borderRadius,
      borderColor: style.borderTopColor,
      borderBottomWidth: style.borderBottomWidth,
      geometry: [box.width, box.height, box.bottom - backing.bottom],
    };
  });
}

export default {
  id: "z31-footage",
  async setup({ saved, report, inputs }) {
    const expected = expectedCards(saved);
    assert.equal(expected.length, 6);
    assert.deepEqual(new Set(expected.map(c => c.rowId)),
      new Set(["nrq30", "k1", "k2", "fpr1", "fpr2", "fpr3"].map(key => report.allRows[key])));
    const regions = inputs.regions.regions.filter(r => stateHook.matches(r));
    assert.equal(regions.length, 16);
    assert.ok(regions.every(r => r.status === "pending"));
    console.log("Z31 canonical live seed oracle:", JSON.stringify(expected));
    return { expected, regions, allRows: report.allRows };
  },
  async afterLoad({ next, saved, viewport, requests }, { expected, allRows }) {
    await assertCards(next, saved, viewport, expected);
    const cards = next.locator("[data-z31-footage]");
    const before = requests.length;
    const url = next.url();
    const markup = await cards.evaluateAll(elements => elements.map(el => el.outerHTML));
    const scroller = next.locator("#next-page-scroller");
    const originalScroll = await scroller.evaluate(el => el.scrollTop);
    // "Not available yet" shows only on hover or keyboard focus, on the card. Its ⋯ is wired
    // by DF-51 in a writable session (z51-visual-menus.js), so it has no note.
    const note = locator => locator.evaluate(el => {
      const after = globalThis.getComputedStyle(el, "::after");
      // A wired card (no data-z31-unwired) generates no ::after at all: content "none" is no note.
      return after.display === "none" || after.content === "none" ? null : after.content;
    });
    const first = cards.first(), menu = first.locator("[data-vmore]");
    assert.equal(await note(first), null);
    assert.notEqual(await note(menu), '"Not available yet"');
    await first.hover();
    assert.equal(await note(first), hasFrame(expected[0]) ? null : '"Not available yet"');
    await menu.hover();
    assert.notEqual(await note(menu), '"Not available yet"');
    assert.equal(await note(first), null, "one note at a time");
    await next.mouse.move(0, 0);
    await first.focus();
    await next.keyboard.press("Tab");
    assert.equal(await menu.evaluate(el => el === document.activeElement), true);
    assert.notEqual(await note(menu), '"Not available yet"');
    await next.keyboard.press("Shift+Tab");
    assert.equal(await note(first), hasFrame(expected[0]) ? null : '"Not available yet"');
    await next.evaluate(() => document.activeElement?.blur());
    const primary = expected.find(c => c.kind === "primary");
    assert.ok(primary, "seeded narrated Footage occurrence");
    const anchored = next.locator(`[data-z31-placement="${primary.placementId}"]`);
    const more = anchored.locator("[data-vmore]");
    await anchored.scrollIntoViewIfNeeded();
    const header = await more.boundingBox();
    await anchored.focus();
    const reselect = anchored.locator("[data-reselect]");
    await reselect.waitFor({ state: "visible" });
    assert.equal(await reselect.getAttribute("data-reselect"), primary.placementId);
    assert.deepEqual(await more.boundingBox(), header, "Footage Reselect leaves header in place");
    await reselect.hover();
    assert.equal(await note(anchored), null, "no unavailable note over working Reselect");
    await reselect.press("Enter");
    const review = next.locator("[data-z51-reselect-panel]");
    await next.waitForFunction(() => document.activeElement?.hasAttribute("data-prose") &&
      !!document.querySelector('[data-reselect][aria-pressed="true"]'));
    assert.equal(await reselect.getAttribute("aria-pressed"), "true");
    assert.equal(await reselect.innerText(), "Select new words · Enter to review · Esc keeps the current range");
    assert.equal(await review.count(), 1, "review owner is mounted");
    assert.equal(await review.isVisible(), false, "no confirmation before selecting a range");
    await next.keyboard.press("Escape");
    await review.waitFor({ state: "detached" });
    assert.equal(await reselect.getAttribute("aria-pressed"), "false");
    assert.equal(await reselect.evaluate(el => document.activeElement === el), true);
    await next.evaluate(() => document.activeElement?.blur());
    await next.mouse.move(0, 0);
    for (const [index, oracle] of expected.entries()) {
      const card = cards.nth(index);
      const isK2 = oracle.rowId === allRows.k2;
      let resting;
      if (isK2) {
        await next.mouse.move(0, 0);
        await next.evaluate(() => document.activeElement?.blur());
        resting = await cardAppearance(card);
      }
      // The hover Reselect control is inserted between the header and body.
      // A forced centre click on the pre-hover card can land on that distinct
      // control after layout moves. Exercise the actual Footage details target
      // after hover, with normal pointer actionability (not a forced click).
      await card.hover();
      await card.getByRole("img").click();
      assert.equal(await next.locator("[data-z51-reselect-active]").count(), 0,
        `Footage body click must not enter Reselect (${oracle.kind}, ${index})`);
      if (hasFrame(oracle)) {
        const panel = next.locator("[data-next-occurrence-footage]");
        await panel.waitFor({ state: "visible" });
        assert.equal(await card.getAttribute("aria-expanded"), "true");
        assert.equal(await panel.locator("[data-occurrence-toggle]").count(), 1);
        const close = panel.locator("[data-occurrence-preview-close]");
        if (isK2) {
          await close.hover();
          assert.equal(await card.evaluate(el => el.matches(":hover, :focus")), false);
          assert.equal(await card.getAttribute("aria-expanded"), "true");
          assert.deepEqual(await cardAppearance(card), resting, "open K2 keeps its resting paint and geometry when the pointer is in the panel");
        }
        await close.click();
        await panel.waitFor({ state: "detached" });
      } else {
        assert.equal(await next.locator("[data-next-occurrence-footage]:visible").count(), 0);
      }
      assert.equal(await card.getAttribute("aria-expanded"), "false");
    }
    // Interactions on distant cards must not change the shared frame crop.
    await next.evaluate(() => document.activeElement?.blur());
    await next.mouse.move(0, 0);
    await scroller.evaluate((el, top) => { el.scrollTop = top; }, originalScroll);
    await next.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
    assert.equal(next.url(), url);
    assert.ok(requests.slice(before).every(r => r.method === "GET" || (r.method === "POST" && new globalThis.URL(r.url).pathname === "/authoring/research-media")), "opening and closing Footage only reads");
    // Those reads are this check's own; the page-load GET-only assertion runs after it.
    requests.splice(before);
    await assertCards(next, saved, viewport, expected);
    assert.deepEqual(await cards.evaluateAll(elements => elements.map(el => el.outerHTML)), markup);
    const beforeJump = requests.length;
    // The footage jump (r36 r12Goto): each use of a repeated clip lands 90 px below the script
    // pane's top and flashes. It reads nothing and changes nothing saved.
    const repeated = expected.find(card => Number(card.repeatCount) > 1);
    for (let index = 0; index < Number(repeated.repeatCount); index++) {
      const landed = await next.evaluate(async ({ clipId, index }) => {
        document.dispatchEvent(new globalThis.CustomEvent("vera:footage-jump", { detail: { clipId, index } }));
        await new Promise(resolve => globalThis.setTimeout(resolve, 120));
        const card = [...document.querySelectorAll("[data-z31-footage]")].filter(el => el.getAttribute("data-z31-clip") === clipId)[index];
        const pane = card.closest("[data-scroller]");
        return { offset: card.getBoundingClientRect().top - pane.getBoundingClientRect().top,
          max: pane.scrollTop >= pane.scrollHeight - pane.clientHeight - 1, flashing: card.getAnimations().length };
      }, { clipId: repeated.clipId, index });
      assert.ok(landed.max || Math.abs(landed.offset - 90) < 1, JSON.stringify(landed));
      assert.equal(landed.flashing, 1);
    }
    await scroller.evaluate((el, top) => { el.scrollTop = top; }, originalScroll);
    const jumpRequests = requests.slice(beforeJump).map(({ method, url: address }) =>
      ({ method, path: new globalThis.URL(address).pathname }));
    assert.deepEqual(jumpRequests, [], "the jump performs no requests");
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
  },
  async beforeResize({ next }) {
    return next.locator("[data-z31-footage], [data-rowstrip]").elementHandles();
  },
  async resized({ next, saved, viewport }, { expected }, handles) {
    await assertCards(next, saved, viewport, expected);
    for (const handle of handles) assert.ok(await handle.evaluate(el => el.isConnected), "resize preserves card and rowstrip nodes");
  },
  async afterResize(_ctx, _state, handles) {
    await Promise.all(handles.map(handle => handle.dispose()));
  },
  async perViewportStates({ next, saved, viewport, size, url, frame, requests, origin, browser, server, inputs, staged, evidence, account },
    { expected, regions, allRows }) {
    for (const state of ["default", "thumbs-off", "text-small", "role-viewer", "made-viewer"]) {
      const selected = regions.filter(r => footageVariant(r) === state);
      assert.ok(selected.length, state);
      const plan = stateHook.plan(selected[0]);
      if (!plan) {
        for (const region of selected) console.log("Z31 state not reachable:", region.id, viewport,
          unreachableReason(region) ?? "no authorized viewer receipt; no synthetic substitution");
        continue;
      }
      const query = new URLSearchParams(plan.query);
      requests.length = 0;
      await next.goto(url + (query.size ? "&" + query : ""));
      await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
      await next.evaluate(() => document.fonts.ready);
      await assertCards(next, saved, viewport, expected);
      const capture = async region => {
        const logical = region.id.slice("s03.dfz-z31-".length).split(".")[0];
        const oracle = expected.find(card => card.rowId === allRows[logical]);
        assert.ok(oracle, logical);
        const ownPlan = stateHook.plan(region);
        const compare = async page => {
          await assertUnique(page, region.app.selector, "live app");
          const card = page.locator(region.app.selector);
          assert.equal(await card.getAttribute("data-z31-row"), oracle.rowId);
          assert.equal(await card.getAttribute("data-z31-placement"), oracle.placementId);
          return withMeasurementState(ownPlan, { page, viewport }, () =>
            measureReference({ browser, server, inputs, staged, page, region, viewport, fixture: ownPlan.label }));
        };
        if (!ownPlan.signedIn) return compare(next);
        assert.ok(account, "the canonical seed supplies an authorized account");
        const page = await browser.newPage({ storageState: account.storageState, viewport: size,
          deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" });
        const recorded = recordNextRequests(page, account.origin);
        try {
          await page.goto(account.origin + "/next/?project=" + saved.projectId);
          await page.locator(frame + '[data-state="ready"]').waitFor({ timeout: 120_000 });
          await recorded.settled();
          const receipt = await page.evaluate(async () => (await import("/next/app.js")).currentProject());
          assert.deepEqual(receipt.head, saved);
          assert.equal(receipt.headerContext.mode, "account");
          // Compare the actual saved clip's marker to the legacy authoring
          // paint path, which calls cardCommentCount without an assumed
          // Research discussion. A Research pin alone is not thread evidence.
          const legacyCount = await page.evaluate(async ({ projectId, rowId, payloadId, clipId }) => {
            const { cardCommentCount } = await import("/comments-panel.js");
            // Account GETs require the authoring header and the session's CSRF
            // proof. Reuse the real read transport rather than an unauthenticated
            // fetch (the account gateway correctly rejects it).
            const { readProjectSession } = await import("/next/read-project.js");
            const { get } = await readProjectSession(projectId);
            const response = await get("/authoring/projects/" + projectId + "/comments");
            if (!response.ok) throw Error("Missing legacy comment receipt: HTTP " + response.status);
            const view = await response.json();
            const card = [...document.querySelectorAll("[data-z31-footage]")].find(el =>
              el.getAttribute("data-z31-row") === rowId &&
              el.getAttribute("data-z31-payload") === payloadId &&
              el.getAttribute("data-z31-clip") === clipId);
            if (!card) throw Error("Missing exact seeded clip");
            return { count: cardCommentCount(view, rowId, payloadId), revision: view.documentRevision,
              marker: card.querySelector("[data-cmt-marker]")?.textContent };
          }, { projectId: saved.projectId, rowId: oracle.rowId, payloadId: oracle.payloadId, clipId: oracle.clipId });
          assert.equal(legacyCount.revision, saved.revision);
          assert.equal(legacyCount.count, 1, "one real script thread for this seeded Research clip");
          assert.equal(legacyCount.marker, "❝ " + legacyCount.count);
          // The classic app must actually paint the same saved occurrence's count.
          const classic = await browser.newPage({ storageState: account.storageState, viewport: size });
          try {
            await classic.goto(account.origin + "/classic?project=" + saved.projectId);
            const sameClip = classic.locator('[data-row-id="' + oracle.rowId + '"] .visual-card[data-payload-id="' +
              oracle.payloadId + '"][data-footage-placement="' + oracle.placementId + '"]');
            const classicMarker = sameClip.locator("[data-comment-marker]");
            await classicMarker.waitFor({ state: "attached", timeout: 60_000 });
            assert.equal(await sameClip.count(), 1);
            assert.equal(await classicMarker.innerText(), legacyCount.count + " comment");
          } finally { await classic.close(); }
          // The row, not the card box or a screenshot mask, supplies the corner tint.
          const card = page.locator(region.app.selector);
          await page.mouse.move(0, 0);
          const rest = await cardAppearance(card);
          assert.equal(rest.tint, "rgba(0, 0, 0, 0)", "resting row has no hover tint");
          assert.equal(rest.cellBackground, "rgba(0, 0, 0, 0)", "right cell exposes the row tint at corners and bottom");
          assert.equal(rest.cellBottomBorder, "0px", "right cell adds no contrasting bottom border");
          assert.equal(rest.radius, "8px", "card keeps its rounded corners");
          const tinted = { ...rest, tint: "rgb(253, 253, 252)", borderColor: "rgb(107, 152, 181)" };
          await card.hover();
          assert.deepEqual(await cardAppearance(card), tinted, "hover tints the backing without changing card geometry or fill");
          await page.mouse.move(0, 0);
          await card.focus();
          assert.deepEqual(await cardAppearance(card), tinted, "focus uses the same backing without changing geometry or fill");
          await card.evaluate(el => el.blur());
          assert.deepEqual(await cardAppearance(card), rest, "leaving hover and focus restores the resting appearance");
          const result = await compare(page);
          assert.ok(recorded.requests.every(req => req.method === "GET" && new URL(req.url).origin === account.origin));
          return result;
        } finally { await page.close(); }
      };
      await measureRegions(capture, selected, viewport, evidence, "Z31 whole-card baseline:");
      assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
    }
    await next.goto(url);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await assertCards(next, saved, viewport, expected);
  },
  async empty({ next }) {
    assert.equal(await next.locator("[data-z31-footage]").count(), 0);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator("[data-z31-footage]").count(), 0);
  },
};
