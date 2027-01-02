import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { decodeMessage } from "@vera/project-collaboration";
import { chromium, type Page } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { flat, showFolder } from "./intro-outro-show.js";
import { narration, opened, type Fixture } from "./next-live-studio.js";

vi.setConfig({ testTimeout: 90_000 });
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const sentence = (n: number) => `Sentence number ${n} has seven words here.`;
const long = (from: number, count: number) => Array.from({ length: count }, (_, i) => sentence(from + i)).join(" ");
// 0.4 seconds a word at 150 a minute, so the first long row starts 106 seconds before the last row.
const TEXTS = ["Cold open words go here before the title.", "", long(1, 12), long(13, 16), long(29, 10), "Thanks for watching this one."];

async function fixture(local: boolean, texts = TEXTS): Promise<{ h: Fixture; rows: string[] }> {
  const root = await showFolder();
  roots.push(root);
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, root, undefined, local);
  const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const document = structuredClone(saved.document);
  document.activeDraft.blocks = texts.map(narration);
  document.activeDraft.supportingItems = [];
  delete document.rowAudioSpans;
  delete document.rowTransitions;
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
  return { h, rows: document.activeDraft.blocks.map(row => row.id) };
}
const script = async (h: Fixture): Promise<ScriptDocumentV2> => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
const item = async (h: Fixture, kind: "intro" | "outro") => (await script(h)).introOutro?.find(entry => entry.kind === kind);
const card = (page: Page, kind: "intro" | "outro") => page.locator(`[data-z83-card="${kind}"]`);
const start = (page: Page) => page.locator("[data-z83-start]");
const panel = (page: Page) => page.getByRole("dialog", { name: "Intro · picture" });
const undo = (page: Page) => page.locator("[data-undo]").first().click();
const shown = (page: Page) => page.locator("#z20-script [data-prose]").evaluateAll(nodes => nodes.map(node => node.textContent));

async function add(page: Page, rowId: string, name: "Intro" | "Outro") {
  await page.locator(`[data-addvisual="${rowId}"]`).click();
  await page.getByRole("menuitem", { name: /^Intro \/ Outro/u }).click();
  await page.getByRole("menuitem", { name: new RegExp("^" + name, "u") }).click();
  await card(page, name === "Intro" ? "intro" : "outro").waitFor();
}

async function local(work: (page: Page, h: Fixture, rows: string[]) => Promise<void>, texts?: string[], width = 1280) {
  const { h, rows } = await fixture(true, texts);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: width === 1280 ? 800 : 768 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    await page.goto(`${h.origin}/next/?project=${h.projectId}`);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await work(page, h, rows);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await h.stop();
  }
}

/** Hold back the host's save confirmations, so this page is still saving; or drop the connection for good. */
function heldSaves() {
  const waiting: (() => void)[] = [], open: (() => Promise<void>)[] = [];
  let held = false, down = false;
  return {
    hold: () => { held = true; },
    release: () => { held = false; for (const send of waiting.splice(0)) send(); },
    drop: async () => { down = true; await Promise.all(open.map(close => close())); },
    beforeLoad: (page: Page) => page.routeWebSocket(/\/collaboration/u, socket => {
      if (down) { void socket.close(); return; }
      open.push(() => socket.close());
      const server = socket.connectToServer();
      server.onMessage(bytes => {
        const send = () => socket.send(bytes);
        if (held && typeof bytes !== "string" && decodeMessage(bytes)?.type === "status") waiting.push(send);
        else send();
      });
    }),
  };
}
const toast = (page: Page) => page.locator("[data-cmt-toast]");
const saveState = (page: Page) => page.locator("#next-frame").getAttribute("data-save");

describe("a shared script that is still saving (a slow save is not a refusal)", () => {
  // Need to Find waits 12 s for its confirmation before it answers; the Outro does not wait at all.
  it.each(["Outro", "Need to Find"])("reports %s only once it is saved, with an Undo that works", async name => {
    const { h, rows } = await fixture(false);
    await opened(h, async ({ open }) => {
      const link = heldSaves();
      const page = await open("owner", "", link.beforeLoad);
      link.hold();
      if (name === "Outro") await add(page, rows[5]!, "Outro");
      else {
        await page.locator(`[data-addvisual="${rows[1]!}"]`).click();
        await page.getByRole("menuitem", { name: "Need to Find" }).click();
      }
      await page.waitForTimeout(name === "Outro" ? 1_000 : 14_000);
      expect(await saveState(page)).toBe("saving");
      expect(await toast(page).count()).toBe(0);
      link.release();
      await expect.poll(() => toast(page).innerText()).toContain(`Add ${name} completed.`);
      link.hold();
      await toast(page).locator("[data-cmt-undo]").click();
      await page.waitForTimeout(1_000);
      expect(await saveState(page)).toBe("saving");
      expect(await toast(page).count()).toBe(0);
      link.release();
      await expect.poll(() => toast(page).innerText()).toContain("Action undone.");
      if (name === "Outro") await expect.poll(() => item(h, "outro")).toBeUndefined();
    });
  });

  it("never offers to Undo words typed while the action was still saving", async () => {
    const { h, rows } = await fixture(false);
    await opened(h, async ({ open }) => {
      const link = heldSaves();
      const page = await open("owner", "", link.beforeLoad);
      link.hold();
      await page.locator(`[data-addvisual="${rows[1]!}"]`).click();
      await page.getByRole("menuitem", { name: "Need to Find" }).click();
      await page.locator(`[data-prose="${rows[0]!}"]`).click();
      await page.keyboard.press("End");
      await page.keyboard.type(" Typed meanwhile.");
      await page.waitForTimeout(14_000);
      link.release();
      await expect.poll(() => toast(page).innerText()).toContain("Add Need to Find completed.");
      expect(await toast(page).locator("[data-cmt-undo]").count()).toBe(0);
      expect((await shown(page))[0]).toContain("Typed meanwhile.");
    });
  });

  it("still refuses, in the save's own words, when the save fails", async () => {
    const { h, rows } = await fixture(false);
    await opened(h, async ({ open }) => {
      const link = heldSaves();
      const page = await open("owner", "", link.beforeLoad);
      link.hold();
      await add(page, rows[5]!, "Outro");
      await link.drop();
      await expect.poll(() => toast(page).innerText()).toContain("Couldn’t save the script.");
      expect(await toast(page).locator("[data-cmt-undo]").count()).toBe(0);
    });
  });
});

describe("the show's Intro and Outro (#2558)", () => {
  it.each([1280, 1024])("adds, adjusts, undoes, reloads and removes an Intro at %i wide", async width => {
    await local(async (page, h, rows) => {
      await add(page, rows[1]!, "Intro");
      await expect.poll(async () => (await script(h)).rowTransitions).toMatchObject([{ fromRowId: rows[1], toRowId: rows[2], effect: "Swish",
        settings: { durationFrames: 16, alignment: "center" } }]);
      expect(await item(h, "intro")).toMatchObject({ rowId: rows[1], version: { id: "made-up-show-1", name: "Made-up Show 2025" } });
      expect(await page.locator(`[data-rowid="${rows[1]}"] [data-z30-card]`).isVisible()).toBe(false);
      expect(await card(page, "intro").innerText()).toContain("No picture in the bubble yet");

      const border = () => card(page, "intro").evaluate(node => getComputedStyle(node).borderTopColor);
      expect(await page.locator("[data-z83-hit]").first().evaluate(node => getComputedStyle(node).position)).toBe("relative");
      await card(page, "intro").click();
      await page.mouse.move(0, 0);
      await expect.poll(border).toBe("rgb(110, 75, 143)");
      await panel(page).locator("input[type=file]").setInputFiles({ name: "guest.png", mimeType: "image/png", buffer: flat([200, 90, 60, 255]) });
      await panel(page).getByRole("slider", { name: "Size" }).waitFor();
      await expect.poll(async () => (await item(h, "intro") as { picture?: { provenance: unknown } }).picture?.provenance)
        .toEqual({ origin: "local_import", originalFilename: "guest.png" });
      await panel(page).getByRole("slider", { name: "Rotation" }).fill("-4");
      await panel(page).getByRole("slider", { name: "Rotation" }).dispatchEvent("change");
      const mover = panel(page).getByRole("button", { name: /^Drag to place the picture/u });
      await mover.press("ArrowRight");
      await mover.press("ArrowRight");
      const box = (await mover.boundingBox())!;
      const placement = async () => (await item(h, "intro") as { placement: unknown }).placement;
      await expect.poll(placement).toEqual({ size: 100, x: 2, y: 0, rotation: -4, photoBoost: 100 });
      await page.mouse.move(box.x + 100, box.y + 60);
      await page.mouse.down();
      await page.mouse.move(box.x + 100 + box.width / 10, box.y + 60, { steps: 3 });
      await page.mouse.up();
      await expect.poll(placement).toMatchObject({ x: 12 });
      // The panel stays open through every save, and one drag is one Undo.
      await undo(page);
      await expect.poll(placement).toMatchObject({ x: 2, rotation: -4 });
      await panel(page).getByRole("button", { name: "Close" }).press("Escape");
      expect(await panel(page).count()).toBe(0);
      expect(await border()).not.toBe("rgb(110, 75, 143)");

      // Its Swish is an ordinary transition, so its length can change, with or without prepared timing.
      const frames = async () => (await script(h)).rowTransitions?.[0]?.settings?.durationFrames;
      await page.getByRole("button", { name: "Edit Swish" }).click();
      const length = page.getByRole("textbox", { name: /^Duration in frames/u });
      await length.fill("10");
      await length.press("Enter");
      await expect.poll(frames).toBe(10);
      await undo(page);
      await expect.poll(frames).toBe(16);

      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await card(page, "intro").innerText()).toContain("guest.png");
      await page.locator(`[data-addvisual="${rows[5]}"]`).click();
      await page.getByRole("menuitem", { name: /^Intro \/ Outro/u }).click();
      const used = page.getByRole("menuitem", { name: /^Intro/u });
      expect(await page.locator("[data-z51-intro-outro]").evaluate(node => (node as HTMLElement).offsetWidth)).toBe(270);
      expect([await used.getAttribute("aria-disabled"), await used.innerText()]).toEqual(["true", "Intro\nAlready in this script"]);
      await page.keyboard.press("Escape");
      await card(page, "intro").getByRole("button", { name: "Remove" }).click();
      await expect.poll(async () => { const now = await script(h); return [now.introOutro, now.rowTransitions]; }).toEqual([undefined, undefined]);
      expect(await page.locator(`[data-rowid="${rows[1]}"] [data-z30-card]`).isVisible()).toBe(true);
      await undo(page);
      await expect.poll(async () => (await script(h)).rowTransitions?.length).toBe(1);
    }, undefined, width);
  });

  it("starts the Outro's music on a sentence, moves it, and warns when there is not enough music", async () => {
    await local(async (page, h, rows) => {
      await add(page, rows[1]!, "Intro");
      await add(page, rows[5]!, "Outro");
      const before = await script(h), words = before.activeDraft.blocks.flatMap(row => row.type === "narration" ? row.tokens : []);
      const chosen = async () => {
        const outro = await item(h, "outro") as { musicStart: { tokenId: string } };
        return words.findIndex(word => word.id === outro.musicStart.tokenId);
      };
      const cut = words.length - 5, first = await chosen();
      expect(words[first]!.value).toBe("Sentence");
      // The sentence nearest 23 seconds is 56 words before the row.
      expect(cut - first).toBe(56);
      expect(await card(page, "outro").innerText()).toContain("♪ Fades up on “Sentence”, 22 seconds before this row.");

      await start(page).focus();
      await page.keyboard.press("ArrowLeft");
      await expect.poll(chosen).toBe(first - 1);
      await expect.poll(() => start(page).evaluate(node => node === document.activeElement)).toBe(true);
      await undo(page);
      await expect.poll(chosen).toBe(first);

      // Drag to the first row after the Intro: 106 seconds back, and the music has 96.
      const from = (await start(page).boundingBox())!;
      await page.mouse.move(from.x + 8, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, 108, { steps: 3 });
      const target = page.locator(`[data-prose="${rows[2]}"]`);
      await expect.poll(async () => (await target.boundingBox())!.y, { timeout: 20_000 }).toBeGreaterThan(200);
      await page.mouse.move(from.x + 40, 420);
      const to = (await target.boundingBox())!;
      await page.mouse.move(to.x + 12, to.y + 12, { steps: 3 });
      await expect.poll(() => page.locator(".z83-chip").innerText()).toContain("1:46 before the hit");
      await page.mouse.up();
      await expect.poll(chosen).toBe(8);
      expect(await card(page, "outro").innerText()).toContain("but the music only has 1:36 before its hit. The amber words would have no music.");
      expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, Set<unknown>> }).highlights.get("z83-silent")?.size)).toBe(1);
      await card(page, "outro").getByRole("button", { name: /^Start on “Sentence number 5…”/u }).click();
      await expect.poll(chosen).toBe(8 + 7 * 4);
      // The brackets never change a word.
      expect(await shown(page)).toEqual(TEXTS);
    }, undefined);
  });

  it("keeps one of each when two people add at once, and shows a viewer the cards without controls", async () => {
    const { h, rows } = await fixture(false, ["Words before the title go here.", "", "Words after it.", "The end."]);
    await opened(h, async ({ open }) => {
      const [ana, ben] = await Promise.all([open("editor"), open("owner")]);
      await Promise.all([add(ana, rows[1]!, "Intro"), add(ben, rows[1]!, "Intro")]);
      await expect.poll(async () => (await script(h)).introOutro?.length).toBe(1);
      await add(ana, rows[3]!, "Outro");
      await card(ben, "outro").waitFor();
      await expect.poll(async () => (await script(h)).introOutro?.length).toBe(2);
      // Two people on different picture settings: a size held in one while the other saves a turn.
      await card(ana, "intro").click();
      await panel(ana).locator("input[type=file]").setInputFiles({ name: "guest.png", mimeType: "image/png", buffer: flat([200, 90, 60, 255]) });
      await panel(ana).getByRole("slider", { name: "Size" }).waitFor();
      await card(ben, "intro").click();
      await panel(ben).getByRole("slider", { name: "Rotation" }).waitFor();
      await panel(ana).getByRole("slider", { name: "Size" }).fill("130");
      await panel(ben).getByRole("slider", { name: "Rotation" }).fill("-4");
      await panel(ben).getByRole("slider", { name: "Rotation" }).dispatchEvent("change");
      const placed = async () => (await item(h, "intro") as { placement: unknown }).placement;
      await expect.poll(placed).toMatchObject({ rotation: -4 });
      await panel(ana).getByRole("slider", { name: "Size" }).dispatchEvent("change");
      await expect.poll(placed).toMatchObject({ size: 130, rotation: -4 });
      const viewer = await open("viewer");
      await card(viewer, "intro").waitFor();
      expect(await viewer.locator(".z83-remove, [data-z83-start]").count()).toBe(0);
      await card(viewer, "intro").click();
      expect(await panel(viewer).count()).toBe(0);
    });
  });
});
