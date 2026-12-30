import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { createResearchClipOccurrenceV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";

import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";

import { loggedRange, researchRangeFixture } from "./research-range-fixture.js";
import { researchNote } from "../../contracts/test/issue-367-fixture.js";

const clipPlayer = (page: Page) => page.getByRole("dialog", { name: "Clip player" });
const trimButton = (page: Page, name: string) => clipPlayer(page).getByRole("button", { name, exact: true });
const savedRange = (start: string, end: string) => `Saved range: ${start}–${end} s`;

async function openClip(page: Page, clipId: string, range: string) {
  await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  await page.locator(`[data-cmt-stash] [data-more="${clipId}"]`).click();
  await page.locator('[data-sact="open"]').click();
  await expect.poll(() => clipPlayer(page).locator("[data-footage-preview-range]").innerText()).toBe(range);
}

async function fakeEmbed(page: Page) {
  const playback: Array<[number, number]> = [];
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\/embed\//u, route => route.fulfill({
    contentType: "text/html", body: `<script>
    const emit = (event, info) => parent.postMessage(JSON.stringify({event, info}), "*");
    addEventListener("message", event => {
      const message = JSON.parse(event.data);
      if (message.event === "listening") emit("onReady");
      if (message.func === "loadVideoById") {
        const { startSeconds, endSeconds } = message.args[0];
        fetch("/played?start=" + startSeconds + "&end=" + endSeconds);
        emit("infoDelivery", { playerState: 1, currentTime: startSeconds + 1 });
      }
    });
    </script>`,
  }));
  await page.route(/^https:\/\/www\.youtube-nocookie\.com\/played\?/u, route => {
    const params = new URL(route.request().url()).searchParams;
    playback.push([Number(params.get("start")), Number(params.get("end"))]);
    return route.fulfill({ status: 204 });
  });
  return playback;
}

it.each([
  { width: 1280, height: 800, signedIn: true },
  { width: 1024, height: 768, signedIn: false },
])("saves and cancels just the selected Stash clip trim at $width × $height", async ({ width, height, signedIn }) => {
  const f = await researchRangeFixture({ signedIn, playableStash: true });
  const browser = await chromium.launch();
  try {
    const initial = await f.head();
    const document = structuredClone(initial.document);
    const clip = document.activeDraft.blocks.pop()!;
    if (clip.type !== "visual_only") throw new Error("Missing the saved clip");
    document.stash = [{ id: randomUUID(), rows: [clip], supportingItems: [],
      originalGap: { sectionId: null, afterRowId: document.activeDraft.blocks.at(-1)!.id, beforeRowId: null } }];
    document.stashOutline = [{ rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null }];
    await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
      expectedRevision: initial.revision, clientMutationId: randomUUID(), document });
    const before = await f.head();
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    page.setDefaultTimeout(6_000);
    const playback = await fakeEmbed(page);
    if (signedIn) await context.addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11), url: f.host.origin,
      httpOnly: true, sameSite: "Strict" }]);
    else await f.open(page);
    await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
    const panel = clipPlayer(page);
    const open = (range: string) => openClip(page, clip.id, range);
    const original = "Saved range: 26.000–30.000 s", edited = "Saved range: 27.000–30.000 s";
    const play = async () => {
      await panel.getByRole("button", { name: "Play saved range" }).click();
      await expect.poll(() => panel.locator("[data-footage-player-status]").innerText()).toBe("Playing saved range…");
    };
    const edit = async () => {
      await play();
      await panel.getByRole("button", { name: "Set in", exact: true }).click();
    };
    await open(original);
    await edit();
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    expect(await f.head()).toEqual(before);

    const deliveries: Array<string | null> = [];
    if (!signedIn) {
      await page.route("**/document/extras-operations", async route => {
        deliveries.push(route.request().postData());
        if (deliveries.length > 1) return route.continue();
        const receipt = await f.browser(new URL(route.request().url()).pathname, route.request().postDataJSON() as unknown);
        if (!receipt.ok) return route.fulfill({ status: receipt.status, body: await receipt.text() });
        await route.abort("connectionreset");
      });
    }
    await open(original);
    await edit();
    await panel.getByRole("button", { name: "Save trim", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    if (!signedIn) {
      expect(deliveries).toHaveLength(2);
      expect(deliveries[1]).toBe(deliveries[0]);
    }
    const after = await f.head();
    expect(after.revision).toBe(before.revision + 1);
    expect(after.document.activeDraft).toEqual(before.document.activeDraft);
    const row = after.document.stash?.[0]?.rows[0];
    expect(row).toEqual({ ...clip, version: clip.version + 1,
      visualOnlyTiming: { ...clip.visualOnlyTiming, selectedSourceRange: { startFrame: 72, durationFrames: 72 } } });

    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await f.head()).document.stash).toEqual(before.document.stash);
    if (!signedIn) {
      await expect.poll(() => page.locator("[data-undo]").isDisabled()).toBe(true);
      expect((await f.head()).revision).toBe(before.revision + 2);
    }
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
    await expect.poll(async () => (await f.head()).document.stash).toEqual(after.document.stash);

    await page.reload();
    await open(edited);
    await play();
    await expect.poll(() => playback).toEqual([[26, 30], [26, 30], [27, 30]]);
    if (!signedIn) {
      await trimButton(page, "Set in").click();
      const latest = await f.head();
      const newer = structuredClone(latest.document);
      const newerClip = newer.stash?.[0]?.rows[0];
      if (newerClip?.type !== "visual_only") throw new Error("Missing the saved clip");
      newerClip.visualOnlyTiming.selectedSourceRange = { startFrame: 72, durationFrames: 48 };
      newerClip.version++;
      await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
        expectedRevision: latest.revision, clientMutationId: randomUUID(), document: newer });
      const concurrent = await f.head();
      await trimButton(page, "Save trim").click();
      await clipPlayer(page).getByText("The saved clip or script changed. Reload the saved script before trimming again.",
        { exact: true }).waitFor();
      expect(await f.head()).toEqual(concurrent);
      await page.reload();
      await open(savedRange("27.000", "29.000"));
    }
  } finally {
    await browser.close();
    await f.stop();
  }
}, 90_000);

it.each([
  { width: 1280, height: 800, signedIn: true },
  { width: 1024, height: 768, signedIn: false },
])("#2430 native Stash picture and title open the exact saved occurrence without saving at $width × $height", async ({ width, height, signedIn }) => {
  const f = await researchRangeFixture({ signedIn, playableStash: true });
  const browser = await chromium.launch();
  try {
    const initial = await f.head();
    const document = structuredClone(initial.document);
    const clip = document.activeDraft.blocks.pop()!;
    if (clip.type !== "visual_only" || !clip.frameBinding) throw new Error("Missing the bound saved clip");
    // A separate saved occurrence of the same Research pin and title, but a
    // different selected range. The note (not the embedded clip) owns its buttons.
    const attached = createResearchClipOccurrenceV2({
      rowId: randomUUID(), payloadId: randomUUID(), orderKey: "attached-2430",
      candidate: { ...loggedRange, video: { ...loggedRange.video, youtubeVideoId: "synthetic01", canonicalUrl: "https://youtu.be/synthetic01" } },
      frameBinding: clip.frameBinding, selectedRange: { startFrame: 96, endFrame: 168 },
    });
    const note = researchNote(943000);
    note.attachedFootage = { clip: attached };
    document.stash = [
      { id: randomUUID(), rows: [clip], supportingItems: [] },
      { id: randomUUID(), rows: [note], supportingItems: [] },
    ];
    document.stashOutline = [
      { rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null },
      { rowId: note.id, kind: "note", parentRowId: null, sectionId: null },
    ];
    const valid = validateScriptDocumentV2(document);
    expect(valid.valid, JSON.stringify(valid.diagnostics)).toBe(true);
    await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
      expectedRevision: initial.revision, clientMutationId: randomUUID(), document });
    const before = await f.head();
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    page.setDefaultTimeout(6_000);
    const playback = await fakeEmbed(page);
    if (signedIn) await context.addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11), url: f.host.origin,
      httpOnly: true, sameSite: "Strict" }]);
    else await f.open(page);
    await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
    const panel = clipPlayer(page);
    const standalone = page.locator(`[data-cmt-stash] [data-clipopen="${clip.id}"]`);
    const thumb = page.locator(`[data-cmt-stash] [data-footthumb="${note.id}"]`);
    const title = page.locator(`[data-cmt-stash] [data-foottitle="${note.id}"]`);
    const expected: Array<[number, number]> = [];
    const verifyAndClose = async (start: number, end: number, opener: typeof standalone, attachment = false, closeButton = false) => {
      await expect.poll(() => panel.locator("[data-footage-preview-range]").innerText()).toBe(savedRange(start.toFixed(3), end.toFixed(3)));
      expect(await panel.count()).toBe(1);
      // The shared player has always prefixed its heading after loading the clip.
      expect(await panel.locator("[data-footage-preview-title]").innerText()).toBe(`Preview: ${loggedRange.video.title}`);
      if (attachment) {
        expect(await panel.getByRole("button", { name: "Save trim", exact: true }).isVisible()).toBe(false);
        expect(await panel.getByRole("button", { name: "Set in", exact: true }).isVisible()).toBe(false);
      } else {
        await panel.getByRole("button", { name: "Save trim", exact: true }).waitFor();
      }
      await panel.getByRole("button", { name: "Play saved range" }).click();
      expected.push([start, end]);
      await expect.poll(() => playback).toEqual(expected);
      if (closeButton) await panel.getByRole("button", { name: "Close the clip player" }).click();
      else await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await expect.poll(() => opener.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      expect(await f.head()).toEqual(before);
    };
    const errors: string[] = [], writes: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET" && (/\/document(?:\/|$)/u.test(path) || path === "/authoring/command")) writes.push(path);
    });
    const undo = page.locator("[data-undo]");
    const undoBefore = await undo.isDisabled();
    await openClip(page, clip.id, savedRange("26.000", "30.000"));
    await verifyAndClose(26, 30, page.locator(`[data-cmt-stash] [data-more="${clip.id}"]`));
    await standalone.locator("[data-z44-picture-row]").click();
    await verifyAndClose(26, 30, standalone);
    await standalone.locator(":scope > [data-df-node$='.1'] > :first-child").click();
    await verifyAndClose(26, 30, standalone, false, true);
    for (const control of [standalone, thumb, title]) {
      const isAttachment = control !== standalone;
      for (const key of ["Enter", "Space"]) {
        await control.focus();
        await control.press(key);
        await verifyAndClose(isAttachment ? 28 : 26, isAttachment ? 31 : 30, control, isAttachment);
      }
    }
    for (const control of [thumb, title]) {
      await control.click();
      await verifyAndClose(28, 31, control, true);
    }
    // Menu open, direct activation, resize and rapid second click all share
    // one auxiliary owner. Closing a replacement DOM restores the exact button.
    await page.locator(`[data-cmt-stash] [data-more="${note.id}"]`).click();
    await page.locator("[data-smenu]").waitFor();
    await title.dblclick();
    await panel.waitFor();
    expect(await page.locator("[data-smenu]").count()).toBe(0);
    await page.setViewportSize(width === 1280 ? { width: 1024, height: 768 } : { width: 1280, height: 800 });
    await verifyAndClose(28, 31, title, true, true);
    await page.setViewportSize({ width, height });
    await standalone.click();
    await verifyAndClose(26, 30, standalone);

    // Refuse a stale rendered intent, including one that now names a different
    // saved occurrence. No provider request is needed to discover the refusal.
    const catalogPath = `**/clips/${clip.researchClip!.clipId}`;
    const reads: string[] = [];
    page.on("request", request => {
      if (request.url().endsWith("/clips/" + clip.researchClip!.clipId)) reads.push(request.url());
    });
    const originalIdentity = await thumb.getAttribute("data-z44-preview-identity");
    await thumb.evaluate(node => node.removeAttribute("data-z44-preview-identity"));
    await thumb.click();
    expect(await panel.count()).toBe(0);
    await thumb.evaluate((node, identity) => node.setAttribute("data-z44-preview-identity", identity!), originalIdentity);
    await thumb.evaluate((node, id) => node.setAttribute("data-z44-preview-row", id), clip.id);
    await thumb.click();
    expect(await panel.count()).toBe(0);
    expect(reads).toEqual([]);
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();

    // The provider's current clip is not a substitute for the pinned version.
    f.change();
    await thumb.click();
    await panel.getByText("The saved clip version is unavailable from Research.", { exact: true }).waitFor();
    expect(await panel.getByRole("button", { name: "Play saved range" }).isVisible()).toBe(false);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    f.allow(false);
    await title.click();
    await panel.getByText("Research could not load this saved clip.", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    f.allow(true);
    f.change({ ...loggedRange, video: { ...loggedRange.video, youtubeVideoId: "synthetic01", canonicalUrl: "https://youtu.be/synthetic01" } });

    // A response held past navigation must not reopen the old auxiliary.
    let finishRead!: () => void;
    const held = new Promise<void>(resolve => { finishRead = resolve; });
    let started = false;
    await page.route(catalogPath, async route => {
      started = true;
      await held;
      await route.continue().catch(() => {}); // old navigation may cancel the request
    });
    try {
      await title.click();
      await expect.poll(() => started).toBe(true);
      await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=comments`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      finishRead();
      await page.unroute(catalogPath);
      expect(await panel.count()).toBe(0);
    } finally { finishRead(); }
    await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await title.click();
    await verifyAndClose(28, 31, title, true);
    expect(await undo.isDisabled()).toBe(undoBefore);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    expect(await f.head()).toEqual(before);

    // A real read-only role uses the existing Stash access gate.
    if (signedIn) {
      // The fixture provisions a Researcher identity, but membership is opt-in.
      await f.host.addResearcher();
      for (const role of ["viewer", "researcher"] as const) {
        const reader = await browser.newContext({ viewport: { width, height } });
        try {
          await reader.addCookies([{ name: "qa_account", value: f.host.cookies[role]!.slice(11), url: f.host.origin,
            httpOnly: true, sameSite: "Strict" }]);
          const view = await reader.newPage();
          await view.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
          await view.locator('#next-frame[data-state="ready"]').waitFor();
          const controls = view.locator("[data-clipopen], [data-footthumb], [data-foottitle]");
          expect(await controls.count()).toBe(3);
          for (const control of await controls.all()) {
            expect(await control.isDisabled()).toBe(true);
            await control.evaluate(node => (node as HTMLButtonElement).click());
          }
          expect(await clipPlayer(view).count()).toBe(0);
        } finally { await reader.close(); }
      }
    }
    expect(await f.head()).toEqual(before);

    // The first physical click after narration typing must survive the real
    // blur redraw. The typing itself is the only intended saved change.
    const prose = page.locator(`[data-prose="${f.rowId}"]`);
    await prose.click();
    await prose.press("End");
    await page.keyboard.type(" Preview check");
    await expect.poll(async () => (await f.head()).revision).toBeGreaterThan(before.revision);
    await title.click();
    await expect.poll(() => panel.locator("[data-footage-preview-range]").innerText()).toBe(savedRange("28.000", "31.000"));
    const typed = await f.head();
    expect(typed.document.stash).toEqual(before.document.stash);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    expect(await panel.count()).toBe(1);
    expect(await f.head()).toEqual(typed);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    await expect.poll(() => title.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
    expect(await f.head()).toEqual(typed);

    if (signedIn) {
      const editor = await browser.newContext({ viewport: { width, height } });
      try {
        await editor.addCookies([{ name: "qa_account", value: f.host.cookies.editor!.slice(11), url: f.host.origin,
          httpOnly: true, sameSite: "Strict" }]);
        const view = await editor.newPage();
        await view.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
        await view.locator('#next-frame[data-state="ready"]').waitFor();
        const editorTitle = view.locator(`[data-foottitle="${note.id}"]`);
        await expect.poll(() => editorTitle.isEnabled()).toBe(true);
        const lock = await f.host.request(`/authoring/projects/${f.host.projectId}/script-lock`, "owner", {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: true }) });
        expect(lock.status).toBe(200);
        await expect.poll(() => editorTitle.isDisabled()).toBe(true);
        await editorTitle.evaluate(node => (node as HTMLButtonElement).click());
        expect(await clipPlayer(view).count()).toBe(0);
        expect((await f.head()).document.stash).toEqual(typed.document.stash);
      } finally { await editor.close(); }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await f.stop();
  }
}, 120_000);

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "#2430 a clip opened over an unsaved Stash note stays open when that note saves at $width × $height",
  async ({ width, height }) => {
    const f = await researchRangeFixture({ playableStash: true });
    const browser = await chromium.launch();
    try {
      const initial = await f.head();
      const document = structuredClone(initial.document);
      const clip = document.activeDraft.blocks.pop()!;
      if (clip.type !== "visual_only") throw new Error("Missing the saved clip");
      document.stash = [{ id: randomUUID(), rows: [clip], supportingItems: [] }];
      document.stashOutline = [{ rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null }];
      await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
        expectedRevision: initial.revision, clientMutationId: randomUUID(), document });
      const page = await browser.newPage({ viewport: { width, height } });
      page.setDefaultTimeout(6_000);
      await f.open(page);
      await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const panel = clipPlayer(page);
      const opener = page.locator(`[data-cmt-stash] [data-clipopen="${clip.id}"]`);
      await page.locator("[data-addnote]").click();
      await page.keyboard.type("Call the harbor office");
      await opener.click();
      // The saved note appears as an item only once the panel has been redrawn.
      await expect.poll(() => page.locator("[data-cmt-stash] [data-sitem]").count()).toBe(2);
      await expect.poll(() => panel.locator("[data-footage-preview-range]").innerText()).toBe(savedRange("26.000", "30.000"));
      await trimButton(page, "Save trim").waitFor();
      const saved = await f.head();
      expect(saved.document.stash?.flatMap(bundle => bundle.rows)).toHaveLength(2);
      expect(saved.document.stash?.flatMap(bundle => bundle.rows)).toContainEqual(clip);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await expect.poll(() => opener.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      expect(await f.head()).toEqual(saved);
    } finally {
      await browser.close();
      await f.stop();
    }
  }, 60_000);

const viewports = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];

/** A Stash with a section, a clip, and a note with attached footage of another range. */
async function openSectionedStash(page: Page, f: Awaited<ReturnType<typeof researchRangeFixture>>) {
  const initial = await f.head();
  const document = structuredClone(initial.document);
  const clip = document.activeDraft.blocks.pop()!;
  if (clip.type !== "visual_only" || !clip.frameBinding) throw new Error("Missing the bound saved clip");
  const note = researchNote(943100);
  note.attachedFootage = { clip: createResearchClipOccurrenceV2({
    rowId: randomUUID(), payloadId: randomUUID(), orderKey: "attached-2430",
    candidate: { ...loggedRange, video: { ...loggedRange.video, youtubeVideoId: "synthetic01", canonicalUrl: "https://youtu.be/synthetic01" } },
    frameBinding: clip.frameBinding, selectedRange: { startFrame: 96, endFrame: 168 },
  }) };
  const sectionId = randomUUID();
  document.stash = [clip, note].map(row => ({ id: randomUUID(), rows: [row], supportingItems: [] }));
  document.stashSections = [{ id: sectionId, title: "Harbor", rowIds: [] }];
  document.stashOutline = [
    { rowId: clip.id, kind: "clip", parentRowId: null, sectionId },
    { rowId: note.id, kind: "note", parentRowId: null, sectionId },
  ];
  const valid = validateScriptDocumentV2(document);
  expect(valid.valid, JSON.stringify(valid.diagnostics)).toBe(true);
  await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
    expectedRevision: initial.revision, clientMutationId: randomUUID(), document });
  page.setDefaultTimeout(6_000);
  await f.open(page);
  await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return { sectionId,
    clip: { opener: page.locator(`[data-cmt-stash] [data-clipopen="${clip.id}"]`), range: savedRange("26.000", "30.000"), trims: true },
    footage: { opener: page.locator(`[data-cmt-stash] [data-foottitle="${note.id}"]`), range: savedRange("28.000", "31.000"), trims: false } };
}

it.each(viewports.flatMap(size => (["Add section", "Rename"] as const).flatMap(action =>
  (["clip", "footage"] as const).map(kind => ({ ...size, action, kind })))))(
  "#2430 $kind: a player opened while a section name is typed stays open when $action saves at $width × $height",
  async ({ width, height, action, kind }) => {
    const f = await researchRangeFixture({ playableStash: true });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height } });
      const stash = await openSectionedStash(page, f);
      const { opener, range, trims } = stash[kind];
      const before = await f.head();
      if (action === "Rename") {
        await page.locator(`[data-secmorest="${stash.sectionId}"]`).click();
        await page.locator('[data-secact="rename"]').click();
      } else await page.locator("[data-addsec]").click();
      await page.keyboard.type("Night ferry");
      await opener.click();
      // The new name is a heading only once the panel has been redrawn.
      await page.locator("[data-cmt-stash] [data-sechead]").filter({ hasText: "Night ferry" }).waitFor();
      await page.locator("[data-z44-section-editor]").waitFor({ state: "detached" });
      const panel = clipPlayer(page);
      await expect.poll(() => panel.locator("[data-footage-preview-range]").innerText()).toBe(range);
      expect(await panel.count()).toBe(1);
      // A clip can still be trimmed; attached footage never can.
      if (trims) await trimButton(page, "Save trim").waitFor();
      else expect(await trimButton(page, "Save trim").isVisible()).toBe(false);
      const saved = await f.head();
      expect(saved.document.stashSections?.map(section => section.title))
        .toEqual(action === "Rename" ? ["Night ferry"] : ["Harbor", "Night ferry"]);
      expect(saved.document.stash).toEqual(before.document.stash);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await expect.poll(() => opener.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      expect(await f.head()).toEqual(saved);
    } finally {
      await browser.close();
      await f.stop();
    }
  }, 60_000);

it.each(viewports)("#2430 choosing another clip replaces the open player at $width × $height", async ({ width, height }) => {
  const f = await researchRangeFixture({ playableStash: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    const { clip, footage } = await openSectionedStash(page, f);
    const before = await f.head();
    const panel = clipPlayer(page), range = panel.locator("[data-footage-preview-range]");
    await clip.opener.click();
    await expect.poll(() => range.innerText()).toBe(clip.range);
    for (const next of [footage, clip, footage]) {
      // A keyboard press reaches the control wherever the open player sits.
      await next.opener.press("Enter");
      await expect.poll(() => range.innerText()).toBe(next.range);
      expect(await panel.count()).toBe(1);
    }
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    await expect.poll(() => footage.opener.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
    // The player from the ⋯ menu is replaced too, by a real click.
    const id = (await clip.opener.getAttribute("data-clipopen"))!;
    await openClip(page, id, clip.range);
    await footage.opener.click();
    await expect.poll(() => range.innerText()).toBe(footage.range);
    expect(await panel.count()).toBe(1);
    expect(await f.head()).toEqual(before);
  } finally {
    await browser.close();
    await f.stop();
  }
}, 60_000);

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "plays decoded video and saves from its playhead after an ordinary Stash insert at $width × $height",
  async ({ width, height }) => {
    const f = await researchRangeFixture({ playableStash: true });
    const browser = await chromium.launch();
    try {
      const initial = await f.head();
      const existing = initial.document.activeDraft.blocks.at(-1);
      if (existing?.type !== "visual_only" || !existing.researchClip) throw new Error("Expected a Research fixture");
      const { researchProjectId, clipId, clipVersion } = existing.researchClip;
      const response = await f.browser("/authoring/research-insert", {
        timelineProjectId: f.host.projectId, document: initial.document, researchProjectId, clipId, clipVersion,
        expectedDocumentRevision: initial.document.rowEditRevision ?? 0,
        placement: { kind: "stash", sectionId: null, noteRowId: null, replace: false },
      });
      expect(response.status).toBe(200);
      const inserted = await response.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(inserted.ok).toBe(true);
      const clip = inserted.document.stash?.[0]?.rows[0];
      if (clip?.type !== "visual_only") throw new Error("Expected the inserted clip");
      expect(clip.frameBinding).toBeUndefined();
      expect(clip.visualOnlyTiming.selectedSourceRange).toBeUndefined();
      await f.host.documents.putDocument(f.host.projectId, f.host.actors.editor!, {
        expectedRevision: initial.revision, clientMutationId: randomUUID(), document: inserted.document });
      const before = await f.head();

      const page = await browser.newPage({ viewport: { width, height } });
      page.setDefaultTimeout(10_000);
      const bytes = await readFile(join(f.mediaRoot, "v4.mp4"));
      await page.route("https://www.youtube-nocookie.com/synthetic-cut.mp4",
        route => route.fulfill({ contentType: "video/mp4", body: bytes }));
      // The iframe speaks the provider's message protocol, with times taken from
      // Chromium's decoded frames in a synthetic 8 s video on the 24–32 s clock.
      await page.route(/^https:\/\/www\.youtube-nocookie\.com\/embed\/synthetic01\?/u, route => route.fulfill({
        contentType: "text/html", body: `<video muted playsinline src="/synthetic-cut.mp4"></video><script>
        const video = document.querySelector("video");
        const emit = (event, info) => parent.postMessage(JSON.stringify({ event, info }), "*");
        addEventListener("message", async event => {
          const message = JSON.parse(event.data);
          if (message.event === "listening") emit("onReady");
          if (message.func !== "loadVideoById") return;
          const { startSeconds, endSeconds } = message.args[0];
          if (!video.readyState) await new Promise(resolve => video.addEventListener("loadedmetadata", resolve, { once: true }));
          video.currentTime = startSeconds - 24;
          await video.play();
          const present = (_, frame) => {
            const currentTime = 24 + frame.mediaTime;
            emit("infoDelivery", { playerState: 1, currentTime });
            if (currentTime >= Math.min(startSeconds + 1, endSeconds)) {
              video.pause();
              video.dataset.presentedTime = currentTime;
              emit("infoDelivery", { playerState: 2, currentTime });
            } else video.requestVideoFrameCallback(present);
          };
          video.requestVideoFrameCallback(present);
        });
        </script>`,
      }));
      await f.open(page);
      await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
      const play = async () => {
        await trimButton(page, "Play saved range").click();
        const video = clipPlayer(page).frameLocator('iframe[title="YouTube saved-range preview"]').locator("video");
        await expect.poll(() => video.evaluate((element: HTMLVideoElement) => ({
          presented: element.hasAttribute("data-presented-time"), error: element.error?.message ?? null,
        })), { timeout: 10_000 }).toEqual({ presented: true, error: null });
        await expect.poll(() => clipPlayer(page).locator("[data-footage-player-status]").innerText()).toBe("Paused.");
        return video.evaluate((element: HTMLVideoElement) => ({
          time: Number(element.dataset.presentedTime), width: element.videoWidth,
          frames: element.getVideoPlaybackQuality().totalVideoFrames,
        }));
      };
      await openClip(page, clip.id, savedRange("24.000", "32.000"));
      const decoded = await play();
      expect(decoded.width).toBe(320);
      expect(decoded.frames).toBeGreaterThan(1);
      expect(decoded.time).toBeGreaterThanOrEqual(25);
      expect(decoded.time).toBeLessThan(25.2);
      expect(await f.head()).toEqual(before);
      await trimButton(page, "Set in").click();
      await trimButton(page, "Save trim").click();
      await clipPlayer(page).waitFor({ state: "detached" });
      const after = await f.head();
      const trimmed = after.document.stash?.[0]?.rows[0];
      const startFrame = Math.round((decoded.time - 24) * 24);
      expect(after.revision).toBe(before.revision + 1);
      expect(after.document.activeDraft).toEqual(before.document.activeDraft);
      expect(trimmed).toMatchObject({ id: clip.id, version: clip.version + 1, researchClip: clip.researchClip,
        frameBinding: { clipId, clipVersion, loggedStartFrame: 0, loggedEndFrame: 192 },
        visualOnlyTiming: { selectedSourceRange: { startFrame, durationFrames: 192 - startFrame } } });

      await page.locator("[data-undo]").click();
      await expect.poll(async () => (await f.head()).document.stash).toEqual(before.document.stash);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
      await expect.poll(async () => (await f.head()).document.stash).toEqual(after.document.stash);

      await page.reload();
      const savedStart = Math.round(24_000 + startFrame * 1000 / 24) / 1000;
      await openClip(page, clip.id, savedRange(savedStart.toFixed(3), "32.000"));
      expect((await play()).time).toBeGreaterThanOrEqual(savedStart + 0.9);
    } finally {
      await browser.close();
      await f.stop();
    }
  }, 90_000);
