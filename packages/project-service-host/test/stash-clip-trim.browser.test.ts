import { randomUUID } from "node:crypto";

import { chromium } from "playwright";
import { expect, it } from "vitest";

import { researchRangeFixture } from "./research-range-fixture.js";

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
    if (signedIn) await context.addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11), url: f.host.origin,
      httpOnly: true, sameSite: "Strict" }]);
    else await f.open(page);
    await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`);
    const panel = page.getByRole("dialog", { name: "Clip player" });
    const open = async (range: string) => {
      await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
      await page.locator(`[data-cmt-stash] [data-more="${clip.id}"]`).click();
      await page.locator('[data-sact="open"]').click();
      await expect.poll(() => panel.locator("[data-footage-preview-range]").innerText()).toBe(range);
    };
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

    await open(original);
    await edit();
    await panel.getByRole("button", { name: "Save trim", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    const after = await f.head();
    expect(after.revision).toBe(before.revision + 1);
    expect(after.document.activeDraft).toEqual(before.document.activeDraft);
    const row = after.document.stash?.[0]?.rows[0];
    expect(row).toEqual({ ...clip, version: clip.version + 1,
      visualOnlyTiming: { ...clip.visualOnlyTiming, selectedSourceRange: { startFrame: 72, durationFrames: 72 } } });

    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await f.head()).document.stash).toEqual(before.document.stash);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
    await expect.poll(async () => (await f.head()).document.stash).toEqual(after.document.stash);

    await page.reload();
    await open(edited);
    await play();
    await expect.poll(() => playback).toEqual([[26, 30], [26, 30], [27, 30]]);
  } finally {
    await browser.close();
    await f.stop();
  }
}, 90_000);
