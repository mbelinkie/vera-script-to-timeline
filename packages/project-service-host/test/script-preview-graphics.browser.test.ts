import { createHash, randomUUID } from "node:crypto";
import { PNG } from "pngjs";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { EV24_SETTING_HASH, readEv24AutomaticText } from "@vera/contracts/ev24-lower-third";
import { EV24_TABLE_SETTING_HASH } from "@vera/contracts/ev24-table";
import type { ContentSlot, LowerThirdV2, NarratedVisualPayloadV2, NarrationBlockV2, OverlayEventV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { wordAnchor } from "../../contracts/test/support/generate-v2.js";
import { openPanel, openScript, named, panel, photo, shot, sizes, type OpenOptions, type Opened } from "./script-preview-panel-fixture.js";

// #1923: titles and graphics over the preview's picture, from the saved script through the host's own plan.
type Id = () => string;
interface Graphic { kind: string; startFrame: number; endFrame: number; highlightFrame?: number | null }
interface Plan { graphics: Graphic[]; pictures: { kind: string; startFrame: number; endFrame: number }[]; durationFrames: number }

function over(id: Id, row: NarrationBlockV2, from: number, to: number, more: Partial<OverlayEventV2>): OverlayEventV2 {
  return { id: id(), version: 1, payload: { kind: "visual", payloadId: id(), pictureKind: "graphic", source: { kind: "graphic_revision", graphicId: id(), revisionId: id() }, sourceUsage: null, framingPolicy: "native", audioPolicy: "mute" }, timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(row, from) },
    end: { kind: "audible_word_end", anchor: { ...wordAnchor(row, to), affinity: "after" } } }, ...more };
}
const lowerThird = (values: Partial<LowerThirdV2["values"]> = {}): Pick<OverlayEventV2, "lowerThird"> => ({ lowerThird: { templateRevision: EV24_SETTING_HASH,
  values: { country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: null, badgeOverrideAssetId: null, ...values } } });
const quote = (id: Id, row: NarrationBlockV2, text: string): Pick<OverlayEventV2, "quoteBox"> => ({ quoteBox: { researchQuoteId: id(), displayText: text, speakerName: "Ada Keeper", speakerTitle: "Harbor master",
  citationText: "The Harbor Log, page 4", italicSpan: { start: 0, end: 14 }, templateRevision: `sha256:${createHash("sha256").update("quote").digest("hex")}`, backgroundPayloadId: ((row.primaryVisualSequence!.slots[0] as ContentSlot).payload as { payloadId: string }).payloadId } });
const table = (row: NarrationBlockV2, data: string[][], word: number): Pick<OverlayEventV2, "table"> => ({ table: { templateRevision: EV24_TABLE_SETTING_HASH,
  values: { title: "Ferries each day", tableData: data, layout: "auto", highlightRows: [2], tableTextSize: 60, shrinkToFit: false, highlightWord: wordAnchor(row, word) } } } as unknown as Pick<OverlayEventV2, "table">);
const alone = (id: Id, key: string, payload: VisualOnlyBlockV2["payload"]): VisualOnlyBlockV2 =>
  ({ type: "visual_only", id: id(), orderKey: key, version: 1, payload, visualOnlyTiming: payload.pictureKind === "clip"
    ? { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 72 } } : { kind: "visual_only", durationOverrideMs: 2000 } });
const wall = (id: Id, key: string, text: string) => alone(id, key, { kind: "visual", payloadId: id(), pictureKind: "wall_of_text", source: { kind: "wall_of_text", text }, audioPolicy: "mute" });

const words = "One ferry leaves at dawn and nine more follow it before the harbor bell rings twice at noon.";
async function open(size: typeof sizes[number], build: (id: Id, row: NarrationBlockV2) => ReturnType<NonNullable<OpenOptions["build"]>>) {
  let plan: Plan | undefined;
  const opened = await openScript(size, { texts: [words], build: (id, rows) => {
    (rows[0]!.primaryVisualSequence!.slots[0] as ContentSlot).payload = photo(id, "Ferry at dawn");
    return build(id, rows[0]!);
  } });
  opened.page.on("response", response => { if (/preview-plan/u.test(response.url()) && response.ok()) void response.json().then(body => { plan = (body as { plan: Plan }).plan; }, () => undefined); });
  await openPanel(opened.page);
  await expect.poll(() => plan).toBeTruthy();
  return { ...opened, plan: () => plan! };
}
const graphic = (page: Page, kind: string) => panel(page).locator(`[data-graphic="${kind}"]`);
/** Puts the playhead on an exact project frame. */
async function at(page: Page, frame: number) {
  await panel(page).getByRole("slider").evaluate((node, value) => { (node as HTMLInputElement).value = String(value); for (const type of ["input", "change"]) node.dispatchEvent(new Event(type, { bubbles: true })); }, frame);
}
const only = (plan: Plan, kind: string) => plan.graphics.find(item => item.kind === kind)!;
/** There from its first frame to its last, and not one frame either side. */
async function expectSpan(page: Page, kind: string, { startFrame, endFrame }: { startFrame: number; endFrame: number }) {
  for (const [frame, count] of [[startFrame - 1, 0], [startFrame, 1], [endFrame - 1, 1], [endFrame, 0]] as const) {
    if (frame < 0) continue;
    await at(page, frame);
    expect(await graphic(page, kind).count(), `${kind} at ${frame}`).toBe(count);
  }
  await at(page, startFrame);
}
/** The text is inside its panel and the panel is inside the picture, at no less than this many pixels. */
async function expectReadable(page: Page, kind: string, least: number) {
  const seen = await graphic(page, kind).evaluate((node): { inside: boolean; spills: boolean; size: number } => {
    const box = node.getBoundingClientRect(), frame = node.parentElement!.getBoundingClientRect();
    const texts = [...node.querySelectorAll("p, th, td")].filter(text => text.textContent);
    return { inside: box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1,
      spills: node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1, size: Math.min(...texts.map(text => parseFloat(getComputedStyle(text).fontSize))) };
  });
  expect(seen).toMatchObject({ inside: true, spills: false });
  expect(seen.size).toBeGreaterThanOrEqual(least);
}
// #2577 intentionally uses the native citation size (4/7 of the quote size),
// not the old Inter placeholder's minimum point size. Check the frame-relative native size.
async function expectNativeQuoteReadable(page: Page, quoteSize: number) {
  const stage = (await panel(page).locator(".preview-picture").boundingBox())!;
  await expectReadable(page, "quote_box", Math.max(26, quoteSize * 4 / 7) * stage.width / 1920 - 0.1);
  expect(await graphic(page, "quote_box").evaluate(node => Number((node as HTMLElement).style.getPropertyValue("--quote-size")))).toBe(quoteSize);
}
const finish = async ({ errors, stop }: Opened, run: () => Promise<void>) => { try { await run(); expect(errors).toEqual([]); } finally { await stop(); } };

it.each(sizes)("shows a lower third, a quote, a table and a credit on their own words at $width", async size => {
  const opened = await open(size, (id, row) => {
    const picture = (row.primaryVisualSequence!.slots[0] as ContentSlot).payload as NarratedVisualPayloadV2;
    Object.assign(picture, { showResearchStillCredit: true, researchStill: { title: "Ferry", credit: "Photo: A. Keeper", itemId: id(), itemVersion: 1, sourceId: id(), researchProjectId: id(),
      provenance: { kind: "file", inputSha256: "a".repeat(64) }, original: { versionId: "v1", sha256: "b".repeat(64), byteCount: 1000, mimeType: "image/png", width: 960, height: 540 } } });
    row.overlayEvents.push(over(id, row, 1, 4, lowerThird()), over(id, row, 6, 9, quote(id, row, "The bell rang twice, and then nobody rang it again.")),
      over(id, row, 11, 15, table(row, [["Day", "Out", "Back"], ["Monday", "10", "10"], ["Tuesday", "12", "11"], ["Wednesday", "9", "9"]], 13)));
    return [row];
  });
  const { page, plan } = opened;
  await finish(opened, async () => {
    await expectSpan(page, "lower_third", only(plan(), "lower_third"));
    const text = readEv24AutomaticText(), lines = [text.top.entries["2024|Switzerland"]!, text.bottom.entries["2024|Switzerland"]!];
    expect(await graphic(page, "lower_third").locator("p").allTextContents(), "the text the build uses").toEqual(lines);
    const strip = (await graphic(page, "lower_third").boundingBox())!, picture = (await panel(page).locator(".preview-picture").boundingBox())!;
    expect(strip.x - picture.x).toBeLessThan(picture.width * 0.06);
    expect(strip.y).toBeGreaterThan(picture.y + picture.height / 2);
    expect(await graphic(page, "lower_third").evaluate(node => [getComputedStyle(node).backgroundColor, getComputedStyle(node).color])).toEqual(["rgba(18, 21, 26, 0.86)", "rgb(255, 255, 255)"]);
    await expectReadable(page, "lower_third", size.width === 1280 ? 11 : 10);
    expect(await graphic(page, "photo_credit").innerText()).toBe("Photo: A. Keeper");
    await expectReadable(page, "photo_credit", 8);
    await shot(page, "g1-lower-third", size);

    await expectSpan(page, "quote_box", only(plan(), "quote_box"));
    const lineUp = await graphic(page, "quote_box").locator("p").evaluateAll(nodes => nodes.map(node => [node.textContent, getComputedStyle(node).textAlign]));
    expect(lineUp).toEqual([["“The bell rang twice, and then nobody rang it again.”", "start"], ["Ada Keeper, Harbor master", "right"], ["The Harbor Log, page 4", "start"]]);
    expect(await graphic(page, "quote_box").locator("i").innerText()).toBe("The Harbor Log");
    await expectNativeQuoteReadable(page, 70);
    await at(page, only(plan(), "quote_box").startFrame + 18);
    await shot(page, "g2-quote", size);

    const placed = only(plan(), "table");
    await expectSpan(page, "table", placed);
    expect(await graphic(page, "table").locator("th, td").allTextContents()).toEqual(["Day", "Out", "Back", "Monday", "10", "10", "Tuesday", "12", "11", "Wednesday", "9", "9"]);
    expect(await graphic(page, "table").locator("tr.preview-highlight").innerText()).toMatch(/^Tuesday/u);
    const lit = () => graphic(page, "table").locator("tr.preview-highlight").evaluate(node => getComputedStyle(node).backgroundColor);
    expect(await lit(), "not before its word").toBe("rgba(0, 0, 0, 0)");
    await at(page, placed.highlightFrame!);
    expect(await lit()).toBe("rgb(196, 155, 80)");
    await expectReadable(page, "table", size.width === 1280 ? 11 : 10);
    await shot(page, "g3-table", size);
    // The very end of the script is after the last picture, so nothing is drawn over it.
    await at(page, plan().durationFrames);
    expect(await panel(page).locator("[data-graphic]").count()).toBe(0);
    await at(page, placed.highlightFrame!);
    // The same share of a larger picture.
    await named(page, "Enlarge preview").click();
    await expectReadable(page, "table", 20);
    await shot(page, "g4-table-large", size);
  });
}, 60_000);

it("derives the quote backdrop from the scrubbed frame without filtering the graphic", async () => {
  const opened = await open(sizes[0], (id, row) => {
    row.overlayEvents.push(over(id, row, 2, 12, { ...quote(id, row, "The bell rang twice."), backgroundEffect: { enabled: true, blur: .015, darken: .4 } }));
    return [row];
  });
  const { page, plan } = opened;
  await finish(opened, async () => {
    const span = only(plan(), "quote_box");
    const backdrop = panel(page).locator(".script-preview-backdrop");
    const filter = () => backdrop.evaluate(node => getComputedStyle(node).backdropFilter);
    await at(page, span.startFrame - 1);
    await expect.poll(() => panel(page).locator(".script-preview-stage img").evaluateAll(images => images.some(image => (image as HTMLElement).style.zIndex === "1"))).toBe(true);
    expect(await filter()).toBe("none");
    await at(page, span.startFrame + 2);
    expect(await filter()).toBe("none");
    await at(page, span.startFrame + 14);
    const held = await filter();
    expect(held).toMatch(/blur\([\d.]+px\) brightness\(0.6\)/u);
    // It covers the pictures, and the quote box is outside it.
    expect(await backdrop.evaluate(node => [...node.parentElement!.children].every(item => item === node || Number(getComputedStyle(item).zIndex) < 2))).toBe(true);
    expect(await graphic(page, "quote_box").evaluate(node => node.closest(".script-preview-stage") === null && getComputedStyle(node).filter)).toBe("none");
    await at(page, span.endFrame - 1);
    expect(await filter()).toBe("none");
    await at(page, span.startFrame + 14);
    expect(await filter()).toBe(held);
    await at(page, span.endFrame);
    expect(await filter()).toBe("none");
  });
}, 60_000);

it("names an empty graphic in its place, and shrinks or shortens long text without spilling", async () => {
  const long = "Every boat in the harbor has a name and every name has a story that somebody on the dock still tells. ".repeat(3).trim();
  const essay = "The harbor was built by hand, stone by stone, over eleven winters. ".repeat(12).trim();
  const opened = await open(sizes[1], (id, row) => {
    row.overlayEvents.push(over(id, row, 0, 1, lowerThird({ year: 1901 })), over(id, row, 3, 4, quote(id, row, "")), over(id, row, 6, 7, quote(id, row, long)),
      over(id, row, 9, 10, lowerThird({ topLineOverride: long.repeat(4), bottomLineOverride: "Harbor master" })),
      over(id, row, 12, 14, table(row, [["Boat", "Berth"], ...Array.from({ length: 13 }, (_, i) => [`Boat number ${i + 1}`, `Berth ${i + 1}`])], 12)));
    // Far too much for any size: a paragraph in every cell, a title and a speaker as long as a quote.
    const crowded = over(id, row, 15, 15, table(row, [["Boat", "Berth"], ...Array.from({ length: 13 }, (_, i) => [`${i + 1} ${long}`, long])], 15));
    Object.assign(crowded.table!.values, { title: long, highlightRows: [13] });
    const wordy = over(id, row, 16, 17, quote(id, row, "The bell rang."));
    Object.assign(wordy.quoteBox!, { speakerName: long.repeat(12), citationText: "The Harbor Log, page 4" });
    row.overlayEvents.push(crowded, wordy);
    return [row, wall(id, "r1", essay), wall(id, "r2", essay.repeat(12))];
  });
  const { page, plan } = opened;
  await finish(opened, async () => {
    const thirds = plan().graphics.filter(item => item.kind === "lower_third"), quotes = plan().graphics.filter(item => item.kind === "quote_box");
    await at(page, thirds[0]!.startFrame);
    expect(await graphic(page, "lower_third").innerText()).toBe("Lower third: no text yet");
    await at(page, quotes[0]!.startFrame);
    expect(await graphic(page, "quote_box").innerText()).toBe("Quote box: no quote yet");
    expect(await panel(page).locator(".script-preview-stage img").evaluateAll(images => images.some(image => (image as HTMLElement).style.zIndex === "1")), "the picture stays up behind it").toBe(true);
    await at(page, quotes[1]!.startFrame);
    expect(await graphic(page, "quote_box").locator("p").first().innerText()).toBe(`“${long}”`);
    const longSize = await graphic(page, "quote_box").evaluate(node => Number((node as HTMLElement).style.getPropertyValue("--quote-size")));
    expect([70, 58, 50]).toContain(longSize);
    await expectNativeQuoteReadable(page, longSize);
    await at(page, Math.floor((quotes[1]!.startFrame + quotes[1]!.endFrame) / 2));
    await shot(page, "g5-long-quote", sizes[1]);
    await at(page, thirds[1]!.startFrame);
    expect(await graphic(page, "lower_third").locator("p").first().innerText()).toMatch(/^Every boat .+…$/u);
    expect(await graphic(page, "lower_third").locator("p").last().innerText()).toBe("Harbor master");
    await expectReadable(page, "lower_third", 5);
    await at(page, only(plan(), "table").startFrame);
    expect(await graphic(page, "table").locator("tr:visible").count(), "a full single table still fits").toBe(14);
    await expectReadable(page, "table", 5);
    await at(page, plan().graphics.filter(item => item.kind === "table")[1]!.startFrame);
    await expectReadable(page, "table", 5);
    expect(await graphic(page, "table").locator("tr.preview-highlight").isVisible(), "the highlighted row is the last to go").toBe(true);
    expect(await graphic(page, "table").innerText()).toContain("…");
    await at(page, quotes[2]!.startFrame);
    await expectNativeQuoteReadable(page, 50);
    expect(await graphic(page, "quote_box").locator(".preview-speaker").innerText()).toMatch(/…$/u);
    expect(await graphic(page, "quote_box").locator("i").innerText(), "a citation that fits keeps its italics").toBe("The Harbor Log");
    const walls = plan().pictures.filter(item => item.kind === "wall_of_text");
    await at(page, walls[0]!.startFrame);
    expect(await graphic(page, "wall").innerText()).toBe(essay);
    expect(await graphic(page, "wall").evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(0, 0, 0)");
    await expectReadable(page, "wall", 4.5);
    await shot(page, "g6-wall", sizes[1]);
    await at(page, walls[1]!.startFrame);
    expect(await graphic(page, "wall").innerText()).toMatch(/^The harbor .+…$/su);
    await expectReadable(page, "wall", 4.5);
  });
}, 60_000);

it("plays the Producer's countdown over the end of the previous clip, ending on its last frame", async () => {
  // Each frame of the artwork is a white bar as long as its number, over nothing.
  const count = 12, artwork = Array.from({ length: count }, (_, index) => {
    const png = new PNG({ width: 1920, height: 1080 });
    for (let y = 0; y < 200; y += 1) for (let x = 0; x < (index + 1) * 160; x += 1) png.data.fill(255, (y * 1920 + x) * 4, (y * 1920 + x) * 4 + 4);
    return PNG.sync.write(png);
  });
  const opened = await openScript(sizes[0], { texts: [words], build: (id, rows) => [rows[0]!,
    alone(id, "r1", { kind: "visual", payloadId: id(), pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id() }, audioPolicy: "mute", framingPolicy: "contain" }),
    wall(id, "r2", "Read this.")] });
  const { h, page } = opened;
  await finish(opened, async () => {
    const send = async (path: string, method: string, body: BodyInit, headers: Record<string, string>) => {
      const response = await fetch(`${h.origin}/v1/projects/${h.projectId}${path}`, { method, body, headers: { authorization: h.bearers.owner!, ...headers } });
      expect(response.status, path).toBeLessThan(300);
      return await response.json() as { assetId: string; nextOffset: number };
    };
    const json = { "content-type": "application/json" };
    const { assetId } = await send("/countdown/uploads", "POST", JSON.stringify({ folderName: "countdown", frameCount: count }), json);
    for (const [index, bytes] of artwork.entries()) for (let offset = 0; offset < bytes.length; offset += 262_144) {
      await send(`/countdown/uploads/${assetId}/frames/${index + 1}`, "PUT", new Uint8Array(bytes.subarray(offset, offset + 262_144)), { "content-type": "application/octet-stream",
        "x-vera-frame-name": `f${String(index + 1).padStart(3, "0")}.png`, "x-vera-frame-length": String(bytes.length), "x-vera-frame-offset": String(offset) });
    }
    const finished = await fetch(`${h.origin}/v1/projects/${h.projectId}/countdown/uploads/${assetId}/finish`, { method: "POST", headers: { authorization: h.bearers.owner! } });
    expect(finished.status).toBe(200);
    await send("/settings", "PATCH", JSON.stringify({ baseSettingsRevision: (await h.documents.getSettings(h.projectId, h.actors.owner!)).settingsRevision, setting: "wallOfTextCountdown", value: await finished.json() as object, clientMutationId: randomUUID() }), json);

    const answered = page.waitForResponse(response => /preview-plan/u.test(response.url()) && response.ok());
    await openPanel(page);
    const { plan } = await (await answered).json() as { plan: Plan }, countdown = only(plan, "countdown"), clip = plan.pictures.find(item => item.kind === "clip")!;
    expect(countdown.endFrame, "ends with the clip").toBe(clip.endFrame);
    expect(countdown.endFrame - countdown.startFrame).toBe(count);
    /** How many twelfths of the canvas's top edge the bar covers: the number of the frame on screen. */
    const bar = () => graphic(page, "countdown").locator("canvas").evaluate(node => {
      const canvas = node as HTMLCanvasElement, row = canvas.getContext("2d")!.getImageData(0, 20, canvas.width, 1).data;
      return Math.round(Array.from({ length: canvas.width }, (_, x) => row[x * 4 + 3]! > 128 ? 1 : 0).reduce<number>((sum, on) => sum + on, 0) / 80);
    });
    await expectSpan(page, "countdown", countdown);
    await expect.poll(bar).toBe(1);
    await at(page, countdown.endFrame - 1);
    await expect.poll(bar, { message: "the artwork's last frame is on the clip's last frame" }).toBe(count);
    await shot(page, "g7-countdown", sizes[0]);
    await at(page, countdown.startFrame + 5);
    await expect.poll(bar).toBe(6);
    // The host fails, then recovers: the panel says so, and then shows the right frame by itself.
    await at(page, 0);
    let refused = 0;
    await page.route("**/countdown/assets/**", route => { refused += 1; return route.fulfill({ status: 503, json: {} }); });
    await at(page, countdown.startFrame + 8);
    await expect.poll(() => graphic(page, "countdown").innerText()).toBe("Countdown: couldn’t load the artwork");
    await page.unroute("**/countdown/assets/**");
    await expect.poll(bar).toBe(9);
    expect(refused).toBeGreaterThan(0);
    expect(await graphic(page, "countdown").innerText()).toBe("");
    await at(page, countdown.endFrame);
    expect(await graphic(page, "countdown").count()).toBe(0);
    // A countdown saved in Project settings reaches the open preview.
    const again = page.waitForResponse(response => /preview-plan/u.test(response.url()) && response.ok());
    await page.evaluate(() => document.getElementById("next-frame")!.dispatchEvent(new CustomEvent("vera-countdown")));
    await again;
    expect(await graphic(page, "wall").innerText()).toBe("Read this.");
  });
}, 60_000);
