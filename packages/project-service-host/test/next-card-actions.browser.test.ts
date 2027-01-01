import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";
import { PNG } from "pngjs";
import { placeResearchQuoteV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { createPage } from "@vera/contracts/page-revision";
import { EV24_QUOTE_BOX_TEMPLATE_REVISION } from "@vera/contracts/compiler-core-v2";
import type { VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { researchClipTitleV2, transcriptResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { expect, it } from "vitest";
import { boundPrimaryFixture, researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, prose, status, studio, type Fixture, type Studio } from "./next-live-studio.js";

import { creditStill } from "./research-still-credit-fixture.js";
import { createPresentationSeed } from "./youtube-presentation-seed-fixture.js";

// Optional evidence uses the very same mounted account journeys as the tests.
const evidence = process.env.VERA_2226_CAPTURE_DIR;
const evidenceViewport = process.env.VERA_2226_CAPTURE_VIEWPORT;
const openCard = (open: Studio["open"], who: string, query = "") => open(who, query,
  evidenceViewport === "1024x768" ? page => page.setViewportSize({ width: 1024, height: 768 }) : undefined);
async function capture(page: Page, name: string) {
  if (!evidence) return;
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Missing capture viewport");
  const folder = join(evidence, viewport.width + "x" + viewport.height);
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
}

// #2226: use real account cookies, the mounted rebuilt script, the collaboration
// writer and saved SQL document. Do not replace the command or save endpoints.
const saved = (h: Fixture) => h.documents.getDocument(h.projectId, h.actors.owner!);
const clip = (h: Fixture, rowId: string) => async () => {
  const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === rowId);
  if (row?.type !== "narration") throw new Error("Missing clip narration");
  return row.primaryVisualSequence!.slots.find(slot => slot.kind === "content" && slot.payload.kind === "visual");
};
const creditLabel = (card: Locator) =>
  card.locator("xpath=following-sibling::*[1][self::label and @class='z32-still-credit']");
const creditCheckbox = (card: Locator) =>
  creditLabel(card).getByRole("checkbox", { name: "Show credit on screen", exact: true });
const footage = (page: Page, rowId: string) => page.locator(`[data-z31-footage][data-z31-row="${rowId}"]`);
const action = async (page: Page, rowId: string, name: string) => {
  const card = footage(page, rowId);
  await card.hover();
  await card.locator("[data-vmore]").click();
  if (name === "rename") await capture(page, "01-narrated-footage-menu");
  await page.locator(`[data-menu-pop] [data-z51-action="${name}"]`).click();
};
const reload = async (page: Page) => {
  await page.reload();
  await page.locator('#next-frame[data-state="ready"]').waitFor();
};
const undo = (page: Page) => page.locator("[data-undo]").click();
const poll = { timeout: 20_000 };
const pinnedFixture = (doc: ReturnType<typeof boundPrimaryFixture>["doc"], local = false) =>
  accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, local,
    undefined, undefined, undefined, doc);

async function chooseShotType(page: Page, slotId: string) {
  const trigger = page.locator(`[data-vmore="${slotId}"]`);
  await trigger.hover();
  await trigger.click();
  await page.locator('[data-menu-pop] [data-z51-action="type"]').click();
}

async function confirmShotType(page: Page, type: string, accept = true) {
  const dialog = page.waitForEvent("dialog", { timeout: 10_000 });
  const click = page.locator(`[data-menu-pop] [data-z51-action="change:${type}"]`).click();
  const warning = await dialog;
  const message = warning.message();
  if (accept) await warning.accept(); else await warning.dismiss();
  await click;
  expect(message).toContain("The link to the logged Research clip");
  expect(message).toContain("The trim (in and out points) was dropped");
}

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "#2296 Editor replaces exactly one pinned shot and can undo and redo it at $width x $height", async viewport => {
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing pinned shot");
    const originalPayloadId = slot.payload.payloadId;
    const coveredWord = row.tokens[1]!;
    const leading = { ...slot, id: randomUUID(), payload: {
      kind: "visual", payloadId: randomUUID(), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Opening visual" },
      sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
    } } as const;
    slot.relation = { kind: "sequential" };
    slot.boundaryBefore = { kind: "spoken_word", anchor: { blockId: row.id, tokenId: coveredWord.id,
      affinity: "before", quotedWord: coveredWord.value, anchorVersion: 1 } };
    const originalSlots = [leading, slot];
    row.primaryVisualSequence!.slots = originalSlots;
    await opened(await pinnedFixture(doc), async ({ h, open }) => {
      const page = await open("editor", "&panel=comments", page => page.setViewportSize(viewport));
      const trigger = page.locator(`[data-vmore="${slot.id}"]`);
      const menu = page.locator("[data-menu-pop]");
      const documentRow = async () => {
        const found = (await saved(h)).document.activeDraft.blocks.find(block => block.id === row.id);
        if (found?.type !== "narration") throw new Error("Missing narration");
        return found;
      };
      await trigger.hover();
      await trigger.click();
      await menu.locator('[data-z51-action="comment"]').click();
      await page.locator("[data-cmt-composer]").fill("Check this pinned shot");
      await page.locator("[data-cmt-post]").click();
      await page.locator("[data-cmt-msgs]").getByText("Check this pinned shot").waitFor();
      await page.locator("[data-cmt-close]").click();
      const shotComment = (inPage: Page) => inPage.locator("[data-cmt-item]").filter({ hasText: "Check this pinned shot" });
      const comments = shotComment(page);
      const orphans = page.locator('[data-cmt-grp="orph"]');
      const isOrphaned = async () => {
        await orphans.waitFor();
        if (await orphans.getAttribute("aria-expanded") === "false") await orphans.click();
        await expect.poll(() => comments.getAttribute("aria-label"), poll).toContain("Shot replaced");
      };
      await comments.waitFor();
      const beforeCancel = await saved(h);
      await chooseShotType(page, slot.id);
      expect(await menu.getByRole("menuitem").allInnerTexts()).toEqual([
        "On Camera", "Web Capture", "Onscreen Placeholder", "Need to Find", "Visual Undefined",
      ]);
      expect(await menu.innerText()).toContain("Still Image, Graphic and Footage need a source picked.");
      await confirmShotType(page, "needfind", false);
      await menu.waitFor({ state: "hidden" });
      expect(await saved(h)).toEqual(beforeCancel);
      const choices = [
        ["capture", "web-capture", { kind: "visual", source: { kind: "unresolved_visual", wantedPictureKind: "capture" } }],
        ["placeholder", "placeholder", { kind: "visual", pictureKind: "intentional_placeholder" }],
        ["needfind", "need-to-find", { kind: "visual", pictureKind: "unresolved_visual", source: { description: "Need to Find" } }],
        ["undefined", "undefined", { kind: "undefined" }],
        ["oc", "on_camera", { kind: "on_camera" }],
      ] as const;
      for (const [type, drawn, payload] of choices) {
        const before = await saved(h);
        await chooseShotType(page, slot.id);
        await confirmShotType(page, type);
        await expect.poll(async () => (await saved(h)).revision, poll).toBe(before.revision + 1);
        const changed = await documentRow();
        const replacement = changed.primaryVisualSequence?.slots[1];
        expect(replacement).toMatchObject({ kind: "content", boundaryBefore: slot.boundaryBefore, payload });
        if (replacement?.kind !== "content") throw new Error("Missing replacement interval");
        expect(replacement.id).not.toBe(slot.id);
        if (replacement.payload.kind !== "on_camera") expect(replacement.payload.payloadId).not.toBe(originalPayloadId);
        expect(changed.tokens).toEqual(row.tokens);
        expect(changed.unattachedVisuals).toEqual(row.unattachedVisuals);
        await isOrphaned();
        const cardSelector = `[data-z32-kind="${drawn}"][data-z32-occurrence="${replacement.id}"]`;
        if (type !== "oc") await page.locator(cardSelector).waitFor({ state: "visible" });
        const reopened = await page.context().newPage();
        try {
          await reopened.setViewportSize(viewport);
          await reopened.goto(page.url());
          await reopened.locator('#next-frame[data-state="ready"]').waitFor();
          if (type === "oc") {
            const camera = reopened.locator(`[data-z30-card="${replacement.id}:1"]`);
            await camera.waitFor({ state: "visible" });
            expect(await camera.getAttribute("data-z30-end")).toBe(String(row.tokens.length));
          } else {
            await reopened.locator(cardSelector).waitFor({ state: "visible" });
            const caps = prose(reopened, row.id).locator(`[data-z22-slot="${replacement.id}"]`);
            if (type === "undefined") {
              // Visual Undefined draws its card without brackets on the prose.
              expect(await caps.count()).toBe(0);
            } else {
              await expect.poll(() => caps.evaluateAll(nodes => nodes.map(cap => {
                const edge = cap.getAttribute("data-z22-cap");
                const step = edge === "start" ? "nextElementSibling" : "previousElementSibling";
                for (let node = cap[step]; node; node = node[step]) {
                  const word = node.matches("[data-w]") ? node : node.querySelector("[data-w]");
                  if (word) return [edge, word.getAttribute("data-w")];
                }
                return [edge, null];
              })), poll).toEqual([["start", coveredWord.id], ["end", coveredWord.id]]);
            }
          }
          expect(await reopened.locator(`[data-vmore="${slot.id}"]`).count()).toBe(0);
          const reopenedOrphans = reopened.locator('[data-cmt-grp="orph"]');
          await reopenedOrphans.waitFor();
          if (await reopenedOrphans.getAttribute("aria-expanded") === "false") await reopenedOrphans.click();
          await expect.poll(() => shotComment(reopened).getAttribute("aria-label"), poll).toContain("Shot replaced");
        } finally {
          await reopened.close();
          await page.bringToFront();
        }
        await undo(page);
        await expect.poll(async () => (await documentRow()).primaryVisualSequence?.slots, poll).toEqual(originalSlots);
        await expect.poll(() => orphans.count(), poll).toBe(0);
        await comments.waitFor();
        await page.keyboard.press("ControlOrMeta+Shift+z");
        await expect.poll(async () => (await documentRow()).primaryVisualSequence?.slots, poll).toEqual([leading, replacement]);
        await isOrphaned();
        if (type !== "oc") {
          await undo(page);
          await expect.poll(async () => (await documentRow()).primaryVisualSequence?.slots, poll).toEqual(originalSlots);
        }
      }
    });
  }, 180_000);

it("#2296 Editor can change a pinned shot's type straight after typing", async () => {
  const { doc, row, slot } = boundPrimaryFixture();
  await opened(await pinnedFixture(doc), async ({ h, open }) => {
    const page = await open("editor");
    await caret(page, row.id, row.text.length);
    await page.keyboard.type(" today");
    await chooseShotType(page, slot.id);
    const savedRow = async () => (await saved(h)).document.activeDraft.blocks.find(block => block.id === row.id);
    await expect.poll(savedRow, poll).toMatchObject({ text: row.text + " today" });
    const typed = await saved(h);
    const typedRow = typed.document.activeDraft.blocks.find(block => block.id === row.id);
    await confirmShotType(page, "needfind");
    await expect.poll(async () => (await saved(h)).revision, poll).toBe(typed.revision + 1);
    await page.locator(`[data-z32-row="${row.id}"][data-z32-kind="need-to-find"]`).waitFor();

    await undo(page);
    await expect.poll(async () => (await saved(h)).revision, poll).toBe(typed.revision + 2);
    await page.locator(`[data-vmore="${slot.id}"]`).waitFor({ state: "attached" });
    const restored = await saved(h);
    expect(restored.revision).toBe(typed.revision + 2);
    const restoredRow = restored.document.activeDraft.blocks.find(block => block.id === row.id);
    if (typedRow?.type !== "narration" || restoredRow?.type !== "narration") throw new Error("Missing narration");
    expect(restoredRow.text).toBe(typedRow.text);
    expect(restoredRow.tokens).toEqual(typedRow.tokens);
    expect(restoredRow.primaryVisualSequence?.slots).toEqual(typedRow.primaryVisualSequence?.slots);
  });
}, 90_000);

it("#2296 refuses a confirmed shot choice held behind a second editor's saved choice", async () => {
  const { doc, row, slot } = boundPrimaryFixture();
  await opened(await pinnedFixture(doc), async ({ h, open }) => {
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    const first = await open("editor", "", async page => {
      await page.route("**/document", async route => {
        if (route.request().method() !== "PUT") return route.continue();
        await released;
        await route.continue();
      });
    });
    try {
      const second = await open("owner");
      const before = await saved(h);
      await chooseShotType(first, slot.id);
      const held = first.waitForRequest(request => request.method() === "PUT" && request.url().endsWith("/document"), { timeout: 10_000 });
      await confirmShotType(first, "needfind");
      await held;
      await chooseShotType(second, slot.id);
      await confirmShotType(second, "placeholder");
      await second.locator(`[data-z32-row="${row.id}"][data-z32-kind="placeholder"]`).waitFor();
      const winner = await saved(h);
      expect(winner.revision).toBe(before.revision + 1);
      const refused = first.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith("/document"));
      release();
      expect((await refused).status()).toBe(409);
      await expect.poll(() => status(first), poll).toContain("Choose the card’s type again");
      await first.locator(`[data-z32-row="${row.id}"][data-z32-kind="placeholder"]`).waitFor();
      expect(await first.locator("[data-undo]").isDisabled()).toBe(true);
      expect(await saved(h)).toEqual(winner);
    } finally { release(); }
  });
}, 90_000);

it("#2296 Undo reattaches the shot comment and keeps a peer's newer words on the same row", async () => {
  const { doc, row, slot } = boundPrimaryFixture();
  await opened(await pinnedFixture(doc), async ({ h, open }) => {
    const page = await open("editor", "&panel=comments"), peer = await open("owner");
    const trigger = page.locator(`[data-vmore="${slot.id}"]`);
    await trigger.hover();
    await trigger.click();
    await page.locator('[data-menu-pop] [data-z51-action="comment"]').click();
    await page.locator("[data-cmt-composer]").fill("Keep this shot note");
    await page.locator("[data-cmt-post]").click();
    await page.locator("[data-cmt-msgs]").getByText("Keep this shot note").waitFor();
    await page.locator("[data-cmt-close]").click();
    await chooseShotType(page, slot.id);
    await confirmShotType(page, "needfind");
    await peer.locator(`[data-z32-row="${row.id}"][data-z32-kind="need-to-find"]`).waitFor();
    await caret(peer, row.id, row.text.length);
    await peer.keyboard.type(" today");
    const current = async () => (await saved(h)).document.activeDraft.blocks.find(block => block.id === row.id);
    await expect.poll(current, poll).toMatchObject({ text: row.text + " today" });
    await expect.poll(() => prose(page, row.id).textContent(), poll).toBe(row.text + " today");
    const orphans = page.locator('[data-cmt-grp="orph"]');
    await orphans.waitFor();
    if (await orphans.getAttribute("aria-expanded") === "false") await orphans.click();
    const comment = page.locator("[data-cmt-item]").filter({ hasText: "Keep this shot note" });
    await expect.poll(() => comment.getAttribute("aria-label"), poll).toContain("Shot replaced");
    await undo(page);
    await expect.poll(current, poll).toMatchObject({ text: row.text + " today", primaryVisualSequence: { slots: [slot] } });
    await expect.poll(() => orphans.count(), poll).toBe(0);
    await comment.waitFor();
  });
}, 90_000);

it("#2296 a local Editor's lock refusal discards the choice, while an uncertain save retries the same mutation", async () => {
  const { doc, row, slot } = boundPrimaryFixture();
  const h = await pinnedFixture(doc, true);
  try {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const path = `/v1/projects/${h.projectId}/script-lock`;
      const lock = async (locked: boolean) => {
        const response = await fetch(h.origin + path, { method: "PUT", body: JSON.stringify({ locked }),
          headers: { authorization: h.bearers.owner!, "content-type": "application/json" } });
        expect(response.status).toBe(200);
      };
      await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
      await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
      const bodies: unknown[] = [];
      await page.route("**/document", async route => {
        if (route.request().method() !== "PUT") return route.continue();
        bodies.push(route.request().postDataJSON());
        if (bodies.length === 1) await lock(true);
        await route.continue();
      });
      await page.addInitScript(() => {
        const request = window.fetch.bind(window);
        let lost = false;
        window.fetch = async (input, options) => {
          const response = await request(input, options);
          if (!lost && response.ok && options?.method === "PUT" && response.url.endsWith("/document")) {
            lost = true;
            return new Response(null, { status: 503 });
          }
          return response;
        };
      });
      await page.goto(`${h.origin}/next/?project=${h.projectId}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const before = await saved(h);
      await chooseShotType(page, slot.id);
      const refused = page.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith("/document"));
      await confirmShotType(page, "needfind");
      expect(await (await refused).json()).toMatchObject({ error: "script_locked" });
      await expect.poll(() => status(page), poll).toContain("The script is locked");
      await lock(false);
      const retry = page.getByRole("button", { name: "Try again", exact: true });
      expect(await retry.count()).toBe(0);
      expect(await saved(h)).toEqual(before);
      expect(bodies).toHaveLength(1);
      await chooseShotType(page, slot.id);
      await confirmShotType(page, "placeholder");
      await retry.click();
      await page.locator(`[data-z32-row="${row.id}"][data-z32-kind="placeholder"]`).waitFor();
      expect(bodies).toHaveLength(3);
      expect(bodies[2]).toEqual(bodies[1]);
      expect(bodies[1]).not.toMatchObject({ clientMutationId: (bodies[0] as { clientMutationId: string }).clientMutationId });
      expect((await saved(h)).revision).toBe(before.revision + 1);
      await undo(page);
      await page.locator(`[data-vmore="${slot.id}"]`).waitFor({ state: "attached" });
      expect((await saved(h)).revision).toBe(before.revision + 2);
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await page.locator(`[data-z32-row="${row.id}"][data-z32-kind="placeholder"]`).waitFor();
      expect((await saved(h)).revision).toBe(before.revision + 3);
    } finally { await browser.close(); }
  } finally { await h.stop(); }
}, 90_000);

async function withClip(work: (s: Studio) => Promise<void>) {
  const h = await accountFixture();
  try {
    const before = await saved(h);
    const document = structuredClone(before.document);
    const row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Expected clip fixture");
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.pictureKind !== "clip")
      throw new Error("Expected clip payload");
    slot.payload.selectedSourceRange = { startFrame: 0, durationFrames: 1 };
    document.activeDraft.blocks.push(narration("A separate destination"));
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document,
    });
  } catch (error) {
    await h.stop();
    throw error;
  }
  await opened(h, work);
}

it("#2226 Rename changes only this placement, cancels without a save, reloads and undoes", async () => {
  await withClip(async ({ h, rows, open }) => {
    const rowId = rows[0]!, current = clip(h, rowId);
    const original = await current();
    if (original?.kind !== "content") throw new Error("Missing original clip");
    const page = await openCard(open, "editor");
    await action(page, rowId, "rename");
    const before = await saved(h);
    await page.locator("[data-r20renin]").fill("Not saved");
    await capture(page, "02-rename-focused");
    await page.locator("[data-r20rencancel]").click();
    expect(await saved(h)).toEqual(before);
    await action(page, rowId, "rename");
    await page.locator("[data-r20renin]").fill("Local placement alias");
    // Switching to another app keeps the half-typed name.
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect(await page.locator("[data-r20renin]").inputValue()).toBe("Local placement alias");
    await page.locator("[data-r20rensave]").click();
    await expect.poll(current, poll).toMatchObject({ id: original.id, payload: { ...original.payload, displayName: "Local placement alias" } });
    await expect.poll(() => footage(page, rowId).innerText(), poll).toContain("Local placement alias");
    await capture(page, "03-renamed");
    await undo(page);
    await expect.poll(async () => { const slot = await current(); return slot?.kind === "content" ? slot.payload : null; }, poll).toEqual(original.payload);
    await action(page, rowId, "rename");
    await page.locator("[data-r20renin]").fill("Survives reload");
    await page.locator("[data-r20rensave]").click();
    await expect.poll(current, poll).toMatchObject({ payload: { displayName: "Survives reload" } });
    await reload(page);
    await expect.poll(() => footage(page, rowId).innerText(), poll).toContain("Survives reload");
  });
}, 120_000);

it("#2226 Stash moves the exact clip out and Place returns it, with reload and one Undo", async () => {
  await withClip(async ({ h, rows, open }) => {
    const rowId = rows[0]!, current = clip(h, rowId);
    const original = await current();
    if (original?.kind !== "content" || original.payload.kind !== "visual") throw new Error("Missing clip");
    const payload = original.payload, destinationId = rows.at(-1)!;
    const page = await openCard(open, "editor", "&panel=stash");
    const parked = async () => (await saved(h)).document.stash?.flatMap(bundle => bundle.rows)
      .find(row => row.type === "visual_only" && row.payload.payloadId === payload.payloadId);
    const parkedExpected = { payload: { payloadId: payload.payloadId, kind: payload.kind, pictureKind: payload.pictureKind,
      source: payload.source, audioPolicy: payload.audioPolicy, framingPolicy: payload.framingPolicy },
      visualOnlyTiming: { selectedSourceRange: payload.selectedSourceRange } };
    await action(page, rowId, "stash");
    await expect.poll(current, poll).toBeUndefined();
    await expect.poll(parked, poll).toMatchObject(parkedExpected);
    await expect.poll(() => footage(page, rowId).count(), poll).toBe(0);
    await page.locator(`[data-more="${(await parked())!.id}"]`).waitFor();
    await capture(page, "04-stashed");
    await undo(page);
    await expect.poll(current, poll).toMatchObject({ id: original.id, payload: original.payload });
    await expect.poll(parked, poll).toBeUndefined();
    await action(page, rowId, "stash");
    await expect.poll(parked, poll).toBeTruthy();
    await reload(page);
    const stashId = (await parked())!.id;
    await page.locator(`[data-more="${stashId}"]`).click();
    await page.locator('[data-sact="place"]').click();
    const destinationKey = JSON.stringify(["visual", destinationId]);
    const choice = page.locator("[data-place] [data-gap=" + JSON.stringify(destinationKey) + "]");
    await choice.click();
    await page.locator("[data-placego]").click();
    await expect.poll(parked, poll).toBeUndefined();
    const returned = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === destinationId);
      return row?.type === "narration" ? row.unattachedVisuals?.find(visual => visual.payload.payloadId === payload.payloadId) : undefined;
    };
    await expect.poll(returned, poll).toMatchObject({ payload });
    await expect.poll(() => footage(page, destinationId).count(), poll).toBe(1);
    await undo(page);
    await expect.poll(parked, poll).toMatchObject(parkedExpected);
    await expect.poll(returned, poll).toBeUndefined();
  });
}, 120_000);

it("#2519 the first credit label click after typing saves the same still and Undo keeps the words", async () => {
  await withClip(async ({ h, rows, open }) => {
    const rowId = rows[0]!, before = await saved(h);
    const document = structuredClone(before.document), row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Missing row");
    const slot = row.primaryVisualSequence!.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing still slot");
    slot.payload = creditStill(slot.payload.payloadId);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document,
    });
    const page = await openCard(open, "editor");
    const card = page.locator(`[data-z32-row="${rowId}"][data-z32-occurrence="${slot.id}"]`);
    const label = creditLabel(card);
    const checkbox = label.getByRole("checkbox");
    await label.waitFor();
    expect(await checkbox.isChecked()).toBe(false);
    const currentRow = async () => {
      const found = (await saved(h)).document.activeDraft.blocks.find(item => item.id === rowId);
      if (found?.type !== "narration") throw new Error("Missing saved narration");
      return found;
    };
    await caret(page, rowId, row.text.length);
    await page.keyboard.type(" today");
    await expect.poll(async () => (await currentRow()).text, poll).toBe(row.text + " today");
    const typed = await saved(h), typedRow = await currentRow();
    expect(await page.locator(`[data-prose="${rowId}"]`).evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
    // A real label click, with time for blur reconciliation between down and up.
    // Do not retry the gesture or click a replacement checkbox.
    await card.hover();
    await expect.poll(() => label.evaluate(element => getComputedStyle(element).opacity)).toBe("1");
    await label.click({ delay: 150 });
    await expect.poll(async () => (await currentRow()).primaryVisualSequence?.slots[0], poll)
      .toMatchObject({ id: slot.id, payload: { ...slot.payload, showResearchStillCredit: true } });
    await expect.poll(async () => (await saved(h)).revision, poll).toBe(typed.revision + 1);
    expect((await currentRow()).tokens).toEqual(typedRow.tokens);
    await expect.poll(() => checkbox.isChecked(), poll).toBe(true);
    await undo(page);
    await expect.poll(async () => (await currentRow()).primaryVisualSequence?.slots, poll)
      .toEqual(typedRow.primaryVisualSequence?.slots);
    expect((await currentRow()).text).toBe(typedRow.text);
    expect((await saved(h)).revision).toBe(typed.revision + 2);
  });
}, 120_000);

it("#2519 a Research still credit saves, reloads, turns off and undoes once", async () => {
  await withClip(async ({ h, rows, open }) => {
    const rowId = rows[0]!, before = await saved(h);
    const document = structuredClone(before.document), row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Missing row");
    const slot = row.primaryVisualSequence!.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing visual");
    const payload = slot.payload = creditStill(slot.payload.payloadId);
    const waiting = { slotId: randomUUID(), version: 1,
      payload: { ...structuredClone(payload), payloadId: randomUUID() } };
    row.unattachedVisuals = [waiting];
    const blankRow = narration("Still without credit"), plainRow = narration("Ordinary still");
    const blankSlot = blankRow.primaryVisualSequence!.slots[0]!;
    const plainSlot = plainRow.primaryVisualSequence!.slots[0]!;
    if (blankSlot.kind !== "content" || plainSlot.kind !== "content") throw new Error("Missing fixture slot");
    const { credit, ...noCredit } = creditStill().researchStill;
    expect(credit).toBe("Synthetic archive");
    blankSlot.payload = { ...creditStill(), researchStill: noCredit };
    const { researchStill, ...plain } = creditStill();
    expect(researchStill.credit).toBe("Synthetic archive");
    plainSlot.payload = plain;
    document.activeDraft.blocks.push(blankRow, plainRow);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: before.revision, clientMutationId: randomUUID(), document });
    const seeded = await saved(h);
    const current = clip(h, rowId);
    const page = await openCard(open, "editor");
    const card = page.locator(`[data-z32-row="${rowId}"][data-z32-occurrence="${slot.id}"][data-z32-kind="still"]`);
    await card.waitFor();
    const checkbox = creditCheckbox(card);
    await expect.poll(() => checkbox.count()).toBe(1);
    expect(await checkbox.isEnabled()).toBe(true);
    expect(await checkbox.isChecked()).toBe(false);
    const waitingCard = page.locator(`[data-z32-occurrence="${waiting.slotId}"]`);
    const waitingCheckbox = creditCheckbox(waitingCard);
    const blank = creditCheckbox(page.locator(`[data-z32-occurrence="${blankSlot.id}"]`));
    await blank.waitFor();
    expect(await blank.isDisabled()).toBe(true);
    expect(await blank.isChecked()).toBe(false);
    const ordinary = page.locator(`[data-z32-occurrence="${plainSlot.id}"]`);
    await ordinary.waitFor();
    expect(await creditCheckbox(ordinary).count()).toBe(0);
    expect(await waitingCheckbox.isChecked()).toBe(false);
    await checkbox.focus();
    await expect.poll(() => creditLabel(card).evaluate(element => getComputedStyle(element).opacity)).toBe("1");
    await checkbox.press("Space");
    await expect.poll(current, poll).toMatchObject({ payload: { ...payload, showResearchStillCredit: true } });
    await expect.poll(async () => (await saved(h)).revision, poll).toBe(seeded.revision + 1);
    await reload(page);
    expect(await checkbox.isChecked()).toBe(true);
    await card.hover();
    await checkbox.uncheck();
    await expect.poll(current, poll).toMatchObject({ payload: { ...payload, showResearchStillCredit: false } });
    await expect.poll(async () => (await saved(h)).revision, poll).toBe(seeded.revision + 2);
    await undo(page);
    await expect.poll(current, poll).toMatchObject({ payload: { ...payload, showResearchStillCredit: true } });
    await expect.poll(() => checkbox.isChecked(), poll).toBe(true);
    const final = await saved(h);
    expect(final.revision).toBe(seeded.revision + 3);
    const finalRow = final.document.activeDraft.blocks.find(item => item.id === rowId);
    if (finalRow?.type !== "narration") throw new Error("Missing saved row");
    expect(finalRow).toMatchObject({ text: row.text, tokens: row.tokens, unattachedVisuals: [waiting] });
    expect(await waitingCheckbox.isChecked()).toBe(false);
    await waitingCard.hover();
    await waitingCheckbox.check();
    const expectedWaiting = { ...waiting, version: waiting.version + 1,
      payload: { ...waiting.payload, showResearchStillCredit: true } };
    const waitingSaved = async () => {
      const item = (await saved(h)).document.activeDraft.blocks.find(item => item.id === rowId);
      return item?.type === "narration" ? item.unattachedVisuals : undefined;
    };
    await expect.poll(waitingSaved, poll).toEqual([expectedWaiting]);
    expect(await current()).toEqual({ ...slot, payload: { ...payload, showResearchStillCredit: true } });
    const enabled = await saved(h);
    expect(enabled.revision).toBe(final.revision + 1);
    const command = { kind: "set_research_still_credit", blockId: rowId,
      slotId: waiting.slotId, payloadId: waiting.payload.payloadId, show: false };
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const post = (who: string, expectedSequenceVersion: number) => h.request("/authoring/command", who, {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ document: enabled.document, command, expectedSequenceVersion }),
    });
    const stale = await post("editor", finalRow.primaryVisualSequence!.version);
    expect(await stale.json()).toMatchObject({ ok: false, diagnostics: [{ code: "SEQUENCE_VERSION_STALE" }] });
    const viewer = await openCard(open, "viewer");
    const viewerCard = viewer.locator(`[data-z32-occurrence="${waiting.slotId}"]`);
    await viewerCard.waitFor();
    expect(await creditCheckbox(viewerCard).count()).toBe(0);
    const denied = await post("viewer", finalRow.primaryVisualSequence!.version + 1);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await saved(h)).toEqual(enabled);
    await undo(page);
    await expect.poll(waitingSaved, poll).toEqual([waiting]);
    expect((await saved(h)).revision).toBe(enabled.revision + 1);
  });
}, 120_000);
it("#2343 a Research still on words is stashed and placed again with its Research record, reload and one Undo", async () => {
  await withClip(async ({ h, rows, open }) => {
    const rowId = rows[0]!, destinationId = rows.at(-1)!, before = await saved(h);
    const document = structuredClone(before.document), row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Missing row");
    const slot = row.primaryVisualSequence!.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing visual");
    const payload = slot.payload = { kind: "visual" as const, payloadId: slot.payload.payloadId, pictureKind: "image" as const,
      source: { kind: "media_reference" as const, mediaReferenceId: randomUUID() }, sourceUsage: null, audioPolicy: "mute" as const,
      researchStill: { researchProjectId: randomUUID(), itemId: randomUUID(), itemVersion: 3, sourceId: randomUUID(),
        title: "Harbor at dawn", credit: "Synthetic archive", licence: "CC BY",
        provenance: { kind: "url" as const, sourceUrl: "https://offline.example.invalid/still.webp", inputSha256: "a".repeat(64) },
        original: { versionId: "original-v1", sha256: "a".repeat(64), byteCount: 34, mimeType: "image/webp" as const, width: 1, height: 1 } } };
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: before.revision, clientMutationId: randomUUID(), document });
    const current = clip(h, rowId);
    const page = await openCard(open, "editor", "&panel=stash");
    const card = (id: string) => page.locator(`[data-z32-row="${id}"][data-z32-kind="still"]`).filter({ hasText: "Harbor at dawn" });
    const stashIt = async () => {
      await card(rowId).hover();
      await card(rowId).locator("[data-vmore]").click();
      await page.locator('[data-menu-pop] [data-z51-action="stash"]').click();
    };
    const parked = async () => (await saved(h)).document.stash?.flatMap(bundle => bundle.rows)
      .find(item => item.type === "narration" && item.primaryVisualSequence?.slots.some(entry =>
        entry.kind === "content" && entry.payload.kind === "visual" && entry.payload.payloadId === payload.payloadId));
    await stashIt();
    await expect.poll(current, poll).toBeUndefined();
    await expect.poll(parked, poll).toMatchObject({ primaryVisualSequence: { slots: [{ payload }] } });
    await expect.poll(() => card(rowId).count(), poll).toBe(0);
    await undo(page);
    await expect.poll(current, poll).toMatchObject({ payload });
    await expect.poll(parked, poll).toBeUndefined();
    await stashIt();
    await expect.poll(parked, poll).toBeTruthy();
    await reload(page);
    const more = page.locator(`[data-more="${(await parked())!.id}"]`);
    await expect.poll(() => more.getAttribute("aria-label"), poll).toContain("Harbor at dawn");
    await more.click();
    await page.locator('[data-sact="place"]').click();
    await page.locator("[data-place] [data-gap=" + JSON.stringify(JSON.stringify(["visual", destinationId])) + "]").click();
    // It only goes back onto a row with words: a row of its own could not be built.
    expect(await page.locator("[data-place] [data-gap]").count()).toBe(rows.length);
    await page.locator("[data-placego]").click();
    const returned = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === destinationId);
      return row?.type === "narration" ? row.unattachedVisuals?.[0]?.payload : undefined;
    };
    await expect.poll(returned, poll).toEqual(payload);
    await expect.poll(parked, poll).toBeUndefined();
    await expect.poll(() => card(destinationId).count(), poll).toBe(1);
    await undo(page);
    await expect.poll(returned, poll).toBeUndefined();
    await expect.poll(parked, poll).toMatchObject({ primaryVisualSequence: { slots: [{ payload }] } });

    // #2239: a saved still is an empty narration note, not a visual_only row.
    // Delete the historic row, then choose new spoken words in the actual Sorting picker.
    const lost = await saved(h), missing = structuredClone(lost.document);
    missing.activeDraft.blocks = missing.activeDraft.blocks.filter(block => block.id !== rowId);
    const target = missing.activeDraft.blocks.find(block => block.id === destinationId);
    if (target?.type !== "narration") throw new Error("Missing destination narration");
    const stillId = (await parked())?.id;
    if (!stillId) throw new Error("Missing saved still");
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: lost.revision, clientMutationId: randomUUID(), document: missing });
    await page.goto(page.url().replace(/&?stash-view=[^&]*/u, "") + "&stash-view=script");
    const restore = page.locator(`[data-xrestore="${stillId}"]`);
    await expect.poll(() => restore.innerText(), poll).toBe("Restore in Sorting…");
    const baseline = await saved(h);
    const dialog = page.locator("[data-z56-dialog][open]");
    await restore.click();
    await dialog.locator("[data-extra-attach-row]").filter({ hasText: target.text }).click();
    const selects = dialog.locator("[data-extra-word-picker] select");
    const words = target.tokens.filter(token => token.spoken !== false);
    await selects.nth(0).selectOption(words[0]!.id);
    await selects.nth(1).selectOption(words[1]!.id);
    await dialog.getByRole("button", { name: "Attach to these words" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(await saved(h)).toEqual(baseline);
    await page.locator("[data-oback]").click();
    await page.locator("[data-oaccept]").click();
    const restoredStill = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === destinationId);
      return row?.type === "narration" ? row.primaryVisualSequence?.slots.find(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.payloadId === payload.payloadId) : undefined;
    };
    await expect.poll(restoredStill, poll).toMatchObject({ payload });
    await expect.poll(parked, poll).toBeUndefined();
    expect((await saved(h)).revision).toBe(baseline.revision + 1);
    await undo(page);
    await expect.poll(parked, poll).toBeTruthy();
  });
}, 120_000);

it("#2397 stashes and places a captured page with its pinned revision and framing", async () => {
  await studio(["Read this page", "Place it here"], async ({ h, rows, open }) => {
    const [rowId, destinationId] = [rows[0]!, rows[1]!];
    const owner = h.actors.owner!, head = await saved(h);
    const document = structuredClone(head.document), row = document.activeDraft.blocks[0];
    const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
    if (slot?.kind !== "content") throw new Error("Missing page slot");
    const occurrenceId = randomUUID();
    slot.payload = { kind: "visual", pictureKind: "capture", payloadId: occurrenceId, sourceUsage: null,
      source: { kind: "url", url: "https://example.com/harbor-archive" }, audioPolicy: "mute", framingPolicy: "contain" };
    const prepared = await h.documents.putDocument(h.projectId, owner, {
      expectedRevision: head.revision, clientMutationId: randomUUID(), document });
    const revision = createPage({ pageId: randomUUID(), sourceId: randomUUID(), savedAt: "2026-12-15T01:00:00.000Z",
      capture: { captureId: randomUUID(), width: 800, height: 1200, rasterDigest: "sha256:" + "a".repeat(64) } }).revisions[0]!;
    const basis = { occurrenceId, expectedRevision: prepared.revision, expectedDigest: prepared.digest, clientMutationId: randomUUID() };
    await h.documents.applyPageOperation(h.projectId, owner, { ...basis,
      command: { kind: "insert_research", target: { researchProjectId: randomUUID(), sourceId: revision.sourceId,
        pageId: revision.pageId, revision: revision.revision, revisionHash: revision.revisionHash },
        framing: { startPercent: 25, endPercent: 80, target: { kind: "box", rect: { x: 30, y: 400, width: 340, height: 200 } } } },
    }, { target: revision });
    const pinned = await saved(h), current = clip(h, rowId), original = await current();
    if (original?.kind !== "content" || original.payload.kind !== "visual") throw new Error("Missing pinned page");
    const payload = original.payload;
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const denied = await h.request("/authoring/command", "viewer", {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ document: pinned.document, expectedRowEditRevision: pinned.document.rowEditRevision ?? 0,
        command: { kind: "stash_visual", rowId, slotId: slot.id, bundleId: randomUUID(), stashRowId: randomUUID(),
          sectionId: null, parentRowId: null, afterRowId: null } }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await saved(h)).toEqual(pinned);
    const page = await openCard(open, "editor", "&panel=stash");
    const card = page.locator(`[data-z32-row="${rowId}"][data-z32-kind="web-capture"]`);
    const stashIt = async () => {
      await card.hover();
      await card.locator("[data-vmore]").click();
      await page.locator('[data-menu-pop] [data-z51-action="stash"]').click();
    };
    const parked = async () => (await saved(h)).document.stash?.flatMap(bundle => bundle.rows)
      .find(item => item.type === "visual_only" && item.payload.payloadId === occurrenceId);
    await stashIt();
    await expect.poll(current, poll).toBeUndefined();
    await expect.poll(parked, poll).toMatchObject({ payload: { source: payload.source } });
    await undo(page);
    await expect.poll(current, poll).toEqual(original);
    await expect.poll(parked, poll).toBeUndefined();
    await stashIt();
    await expect.poll(parked, poll).toBeDefined();
    await reload(page);
    const stashed = await parked();
    const placeIt = async () => {
      await page.locator(`[data-more="${stashed!.id}"]`).click();
      const menu = page.locator(`[data-smenu="${stashed!.id}"]`);
      await menu.waitFor();
      expect(await menu.locator('[data-sact="copy"]').count()).toBe(0);
      await menu.locator('[data-sact="place"]').click();
      await page.locator("[data-place] [data-gap=" + JSON.stringify(JSON.stringify(["visual", destinationId])) + "]").click();
      await page.locator("[data-placego]").click();
    };
    const returned = async () => {
      const to = (await saved(h)).document.activeDraft.blocks.find(block => block.id === destinationId);
      return to?.type === "narration" ? to.unattachedVisuals?.[0]?.payload : undefined;
    };
    await placeIt();
    await expect.poll(returned, poll).toEqual(payload);
    await expect.poll(parked, poll).toBeUndefined();
    await undo(page);
    await expect.poll(returned, poll).toBeUndefined();
    await expect.poll(parked, poll).toEqual(stashed);
    await placeIt();
    await expect.poll(returned, poll).toEqual(payload);
    const destinationCard = page.locator(`[data-z32-row="${destinationId}"][data-z32-kind="web-capture"]`);
    await caret(page, destinationId, 0, "Place it".length);
    await destinationCard.getByRole("button", { name: "Attach to words", exact: true }).click();
    const placed = clip(h, destinationId);
    await expect.poll(placed, poll).toMatchObject({ payload });
    await expect.poll(returned, poll).toBeUndefined();
    await reload(page);
    await destinationCard.waitFor();
    await expect.poll(placed, poll).toMatchObject({ payload });
  });
}, 120_000);

it("#2226 Comment posts on the exact card and its marker opens that discussion after reload", async () => {
  await withClip(async ({ h, rows, open }) => {
    const rowId = rows[0]!, original = await clip(h, rowId)();
    if (!original) throw new Error("Missing clip");
    const page = await openCard(open, "editor");
    await action(page, rowId, "comment");
    await page.locator("[data-cmt-composer]").fill("Check this exact picture");
    await capture(page, "05-comment-composer");
    await page.locator("[data-cmt-post]").click();
    const threads = async () => {
      const body = await (await h.request(`/authoring/projects/${h.projectId}/comments`)).json() as { threads: unknown };
      return body.threads;
    };
    await expect.poll(threads, poll).toMatchObject([{ attachment: { status: "attached",
      anchor: { kind: "card", blockId: rowId, cardId: original.id } },
      messages: [{ body: "Check this exact picture" }] }]);
    await reload(page);
    // #2227: Close goes back to the marker when it opened the panel, and to the toolbar when the toolbar did.
    const marker = footage(page, rowId).locator("[data-cmt-marker]"), close = page.locator("#next-side-panel [data-cmt-side-close]");
    const focused = (selector: string) => page.evaluate(name => document.activeElement?.matches(name) ?? false, selector);
    await page.goto(page.url().replace("panel=comments", "panel=closed"));
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    for (const press of [() => marker.click(), () => marker.press("Enter")]) {
      await press();
      await page.locator("[data-cmt-panel]").filter({ hasText: "Check this exact picture" }).waitFor();
      await close.click();
      await close.waitFor({ state: "hidden" });
      await expect.poll(() => focused("[data-z31-footage] [data-cmt-marker]"), poll).toBe(true);
    }
    await page.locator("#next-z11-row2 [data-cmt-view-btn]").click();
    await close.click();
    await close.waitFor({ state: "hidden" });
    await expect.poll(() => focused("[data-cmt-view-btn]"), poll).toBe(true);
    await marker.click();
    await expect.poll(() => page.locator("[data-cmt-msgs]").innerText(), poll).toContain("Check this exact picture");
    await capture(page, "06-comment-discussion");
  });
}, 120_000);

it("#2226 Wide and Tight update the saved camera passage, survive reload and Undo", async () => {
  await studio(["Camera passage"], async ({ h, rows, open }) => {
    const page = await openCard(open, "editor"), id = rows[0]!;
    const camera = page.locator("[data-z30-card]");
    const framing = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === id);
      if (row?.type !== "narration") throw new Error("Missing camera row");
      const slot = row.primaryVisualSequence!.slots[0];
      if (slot?.kind !== "content" || slot.payload.kind !== "on_camera") throw new Error("Missing camera");
      return slot.payload.framing ?? "wide";
    };
    await camera.getByRole("button", { name: "Tight", exact: true }).click();
    await expect.poll(framing, poll).toBe("tight");
    await expect.poll(() => camera.getAttribute("data-z30-framing"), poll).toBe("tight");
    await reload(page);
    await expect.poll(() => camera.getAttribute("data-z30-framing"), poll).toBe("tight");
    // The selected framing is the sole tab stop in the locked r36 group.
    // Reach Wide from Tight with the keyboard, using the same saved edit path.
    await camera.getByRole("button", { name: "Tight", exact: true }).press("ArrowLeft");
    await expect.poll(framing, poll).toBe("wide");
    await expect.poll(() => camera.getAttribute("data-z30-framing"), poll).toBe("wide");
    await capture(page, "07-camera-wide");
    await undo(page);
    await expect.poll(framing, poll).toBe("tight");
  });
}, 120_000);

it("#2226 Tight works straight after typing in the row, before the script is drawn again", async () => {
  await studio(["Camera passage"], async ({ h, rows, open }) => {
    const page = await openCard(open, "editor"), id = rows[0]!;
    const row = async () => {
      const found = (await saved(h)).document.activeDraft.blocks.find(block => block.id === id);
      if (found?.type !== "narration") throw new Error("Missing camera row");
      const slot = found.primaryVisualSequence!.slots[0];
      return { text: found.text, framing: slot?.kind === "content" && slot.payload.kind === "on_camera" ? slot.payload.framing ?? "wide" : null };
    };
    await caret(page, id, 0);
    await page.keyboard.type("New ");
    await page.locator("[data-z30-card]").getByRole("button", { name: "Tight", exact: true }).click();
    await expect.poll(row, poll).toEqual({ text: "New Camera passage", framing: "tight" });
  });
}, 120_000);

it("#2226 + Visual, Rename and Stash work straight after typing in the same row", async () => {
  await withClip(async ({ h, rows, open }) => {
    const page = await openCard(open, "editor"), rowId = rows[0]!;
    const row = async () => {
      const found = (await saved(h)).document.activeDraft.blocks.find(block => block.id === rowId);
      if (found?.type !== "narration") throw new Error("Missing row");
      return found;
    };
    const type = async (words: string) => { await caret(page, rowId, 0); await page.keyboard.type(words); };
    await type("One ");
    await page.locator(`[data-addvisual="${rowId}"]`).click();
    await page.locator('[data-menu-pop] [data-z51-action="add:placeholder"]').click();
    await expect.poll(async () => (await row()).unattachedVisuals?.length, poll).toBe(1);
    await type("Two ");
    const first = footage(page, rowId).first();
    await first.locator("[data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="rename"]').click();
    await page.locator("[data-r20renin]").fill("Named after typing");
    await page.locator("[data-r20rensave]").click();
    await expect.poll(async () => JSON.stringify((await row()).primaryVisualSequence), poll).toContain("Named after typing");
    await type("Three ");
    await first.locator("[data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="stash"]').click();
    await expect.poll(async () => (await saved(h)).document.stash?.length ?? 0, poll).toBe(1);
    expect((await row()).text).toMatch(/^Three Two One /u);
  });
}, 120_000);

it("#2226 Wide and Tight on OC resumes change the returning camera only, survive reload and undo in one step", async () => {
  await studio(["One two three four five six"], async ({ h, rows, open }) => {
    const page = await openCard(open, "editor"), id = rows[0]!;
    /** Where each camera framing starts, by word; the picture sits on "three". */
    const cameras = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === id);
      if (row?.type !== "narration") throw new Error("Missing row");
      return row.primaryVisualSequence!.slots.map(slot => slot.kind === "content" && slot.payload.kind === "on_camera" ? slot.payload.framing ?? "wide" : slot.kind);
    };
    await caret(page, id, "One two ".length, "One two three".length);
    await prose(page, id).dispatchEvent("mouseup");
    await page.locator('[data-cmt-selbtn="visual"]').click();
    await page.locator('[data-menu-pop] [data-z51-action="select:placeholder"]').click();
    const chip = page.locator("[data-z35-return]");
    await chip.waitFor();
    const before = ["wide", "content", "return"];
    await expect.poll(cameras, poll).toEqual(before);
    await chip.getByRole("button", { name: "Tight", exact: true }).click();
    await expect.poll(async () => (await cameras()).includes("tight"), poll).toBe(true);
    const shown = () => page.locator("[data-z30-card], [data-z35-return]").evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("data-z30-framing") ?? node.getAttribute("data-z35-framing")));
    await expect.poll(shown, poll).toEqual(["wide", "tight"]);
    await undo(page);
    await expect.poll(cameras, poll).toEqual(before);
    await chip.getByRole("button", { name: "Tight", exact: true }).click();
    await expect.poll(shown, poll).toEqual(["wide", "tight"]);
    await reload(page);
    expect(await shown()).toEqual(["wide", "tight"]);
  });
}, 120_000);

it("#2226 On Camera's Change type puts the new visual on its words, survives reload and undoes in one step", async () => {
  await studio(["Camera passage"], async ({ h, rows, open }) => {
    const page = await openCard(open, "editor"), id = rows[0]!;
    const slots = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === id);
      if (row?.type !== "narration") throw new Error("Missing camera row");
      return row.primaryVisualSequence!.slots.map(slot => slot.kind !== "content" ? slot.kind :
        slot.payload.kind === "visual" ? slot.payload.pictureKind : slot.payload.kind);
    };
    const camera = page.locator("[data-z30-card]");
    await camera.hover();
    await camera.locator("[data-vmore]").click();
    const items = page.locator("[data-menu-pop] [role=menuitem]");
    expect(await items.allInnerTexts()).toEqual(["Change type…", "Comment"]);
    await capture(page, "07b-camera-menu");
    await items.first().click();
    await page.locator('[data-menu-pop] [data-z51-action="change:placeholder"]').click();
    await expect.poll(slots, poll).toEqual(["intentional_placeholder"]);
    await expect.poll(() => camera.count(), poll).toBe(0);
    await reload(page);
    await expect.poll(() => page.locator('[data-z32-kind="placeholder"]').count(), poll).toBe(1);
    await page.locator('[data-z32-kind="placeholder"]').hover();
    await page.locator("[data-z32-kind] [data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="type"]').click();
    await page.locator('[data-menu-pop] [data-z51-action="change:needfind"]').click();
    await expect.poll(() => page.locator('[data-z32-kind="need-to-find"]').count(), poll).toBe(1);
    await undo(page);
    await expect.poll(() => page.locator('[data-z32-kind="placeholder"]').count(), poll).toBe(1);
  });
}, 120_000);

it("#2226 Viewer cannot change a card or framing, even with a forged valid Rename command", async () => {
  await withClip(async ({ h, rows, open }) => {
    const page = await openCard(open, "viewer"), rowId = rows[0]!;
    await footage(page, rowId).waitFor();
    await footage(page, rowId).hover();
    await capture(page, "11-viewer-hover");
    expect(await page.locator("[data-frame],[data-addvisual],[data-undo]").count()).toBe(0);
    const more = footage(page, rowId).locator("[data-vmore]");
    if (await more.isVisible()) {
      await more.click();
      expect(await page.locator('[data-z51-action="rename"],[data-z51-action="stash"],[data-z51-action="delete"]').count()).toBe(0);
    }
    const before = await saved(h), slot = await clip(h, rowId)();
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing clip");
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const denied = await h.request("/authoring/command", "viewer", {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ document: before.document, expectedRowEditRevision: before.document.rowEditRevision ?? 0,
        command: { kind: "rename_visual_placement", rowId, payloadId: slot.payload.payloadId, name: "Forbidden" } }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await saved(h)).toEqual(before);
  });
}, 120_000);

it("#2248 edits only the chosen visual-only hold, refuses invalid values, saves, undoes and reloads", async () => {
  const h = await accountFixture();
  const rowId = randomUUID(), firstId = randomUUID(), secondId = randomUUID();
  try {
    const before = await saved(h);
    const document = structuredClone(before.document);
    const picture = (payloadId: string, description: string) => ({
      kind: "visual" as const, payloadId, pictureKind: "unresolved_visual" as const,
      source: { kind: "unresolved_visual" as const, wantedPictureKind: "image" as const, description },
      audioPolicy: "mute" as const, framingPolicy: "contain" as const,
    });
    const row: VisualOnlyBlockV2 = {
      type: "visual_only", id: rowId, orderKey: "row-" + rowId, version: 1,
      payload: picture(firstId, "First still"),
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      additionalVisuals: [{ payload: picture(secondId, "Second still"),
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 2500 } }],
    };
    document.activeDraft.blocks.push(row);
    const validation = validateScriptDocumentV2(document);
    expect(validation.valid, JSON.stringify(validation.diagnostics)).toBe(true);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document,
    });
  } catch (error) { await h.stop(); throw error; }
  await opened(h, async ({ open }) => {
    const page = await open("editor");
    const card = (p: Page, id: string) => p.locator(`[data-z32-row="${rowId}"][data-z32-payload="${id}"]`);
    const field = (p: Page, id: string) => card(p, id).locator("[data-holdin]");
    const target = field(page, secondId);
    const holds = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === rowId);
      if (row?.type !== "visual_only") throw new Error("Missing synthetic visual-only row");
      return [row, ...(row.additionalVisuals ?? [])].map(item =>
        [item.payload.payloadId, item.visualOnlyTiming.durationOverrideMs]);
    };
    const expected = (ms: number) => [[firstId, 4000], [secondId, ms]];
    expect(await target.inputValue()).toBe("2.5");
    await target.click();
    expect(await target.getAttribute("data-z32-unwired")).toBeNull();
    expect(await target.isEditable()).toBe(true);
    await target.hover();
    expect(await card(page, secondId).evaluate(node => getComputedStyle(node, "::after").display)).toBe("none");
    const untouched = await saved(h);
    for (const invalid of ["0", "-1", "1.0009", "1e2"]) {
      await target.fill(invalid);
      await target.press("Enter");
      expect(await target.inputValue()).toBe("2.5");
    }
    await target.fill("6");
    await target.press("Escape");
    expect(await target.inputValue()).toBe("2.5");
    expect(await saved(h)).toEqual(untouched);
    await target.fill("1.001");
    await target.press("Enter");
    await expect.poll(holds, poll).toEqual(expected(1001));
    await expect.poll(() => target.inputValue(), poll).toBe("1.001");
    await undo(page);
    await expect.poll(holds, poll).toEqual(expected(2500));
    await expect.poll(() => target.inputValue(), poll).toBe("2.5");
    await target.fill("3.125");
    await target.press("Tab");
    await expect.poll(holds, poll).toEqual(expected(3125));
    await reload(page);
    expect(await target.inputValue()).toBe("3.125");
    expect(await field(page, firstId).inputValue()).toBe("4.0");
    const viewer = await open("viewer");
    await card(viewer, secondId).waitFor();
    expect(await field(viewer, secondId).count()).toBe(0);
    expect(await card(viewer, secondId).innerText()).toContain("3.125");
    const before = await saved(h);
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const denied = await h.request("/authoring/command", "viewer", {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ document: before.document, expectedRowEditRevision: before.document.rowEditRevision ?? 0,
        command: { kind: "set_visual_only_hold", rowId, payloadId: secondId, holdSeconds: 5 } }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await saved(h)).toEqual(before);
  });
}, 120_000);


it("#2226 Add visual opens the authorized Library picker, cancel is inert and choose saves one waiting placement", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-card-picker-"));
  try {
    const seed = await createPresentationSeed(root);
    const { researchCatalog, ...infrastructure } = seed.infrastructure;
    const still = { itemId: randomUUID(), itemVersion: 1, researchProjectId: researchCandidate().projectId, title: "Harbor reference still", credit: "Synthetic fixture", topics: [] };
    const catalog = { ...researchCatalog!, members: (projectId: string) => Promise.resolve(projectId === researchCandidate().projectId ? [{ userId: researchCandidate().createdBy!, displayName: "Synthetic Researcher" }] : []), stills: (projectId: string) => Promise.resolve({ stills: projectId === still.researchProjectId ? [still] : [], nextOffset: null }),
      still: () => Promise.resolve({ researchProjectId: still.researchProjectId, itemId: still.itemId, itemVersion: 1, sourceId: randomUUID(),
        title: still.title, credit: still.credit, original: { versionId: "synthetic-still", sha256: "a".repeat(64), byteCount: 34, mimeType: "image/webp" as const, width: 1, height: 1 },
        provenance: { kind: "url" as const, sourceUrl: "https://offline.example.invalid/still.webp", pageUrl: "https://offline.example.invalid/article", inputSha256: "a".repeat(64) } }),
      stillThumbnail: (projectId: string, itemId: string, itemVersion: number) => {
        if (projectId !== still.researchProjectId || itemId !== still.itemId || itemVersion !== still.itemVersion) return Promise.reject(Error("Still unavailable"));
        return Promise.resolve({ mimeType: "image/webp" as const, bytes: new Uint8Array(Buffer.from("UklGRhwAAABXRUJQVlA4TBAAAAAvAAAAAAcQBSxg/wMR0f8A", "base64")) });
      } };
    seed.document.activeDraft.blocks.push(narration("Choose a new picture for these words"));
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { ...infrastructure, accountResearchCatalog: () => catalog }, seed.document);
    await opened(h, async ({ rows, open }) => {
      const page = await openCard(open, "editor"), rowId = rows.at(-1)!;
      const standalone = footage(page, rows[1]!);
      await standalone.hover();
      await standalone.locator("[data-vmore]").click();
      await page.locator("[data-menu-pop]").waitFor();
      await capture(page, "01b-standalone-footage-menu");
      await page.keyboard.press("Escape");

      const before = await saved(h);
      await caret(page, rowId, 0, "Choose a new".length);
      await prose(page, rowId).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="visual"]').click();
      await page.locator("[data-z51-selection-menu]").waitFor();
      await capture(page, "08-selected-words-add");
      await page.keyboard.press("Escape");
      const add = page.locator('[data-addvisual="' + rowId + '"]');
      const menu = page.locator("[data-menu-pop]");
      const picker = page.locator("[data-z51-library-picker]");
      // #2227: + Visual opened the Library, so closing it goes back to + Visual and drops the picker.
      const close = page.locator("#next-side-panel [data-cmt-side-close]");
      await close.click();
      await close.waitFor({ state: "hidden" });
      await add.click();
      await menu.locator('[data-z51-action="pick:clip"]').click();
      await picker.waitFor();
      await close.press("Enter");
      await close.waitFor({ state: "hidden" });
      await expect.poll(() => add.evaluate(node => node === document.activeElement), poll).toBe(true);
      expect(await picker.count()).toBe(0);
      await add.click();
      await menu.waitFor();
      await capture(page, "09-row-add");
      await menu.locator('[data-z51-action="pick:clip"]').click();
      await picker.waitFor();
      await picker.getByRole("checkbox", { name: "Show used" }).check();
      const choose = page.locator("[data-z51-choose-clip]").first();
      await choose.waitFor();
      await picker.getByRole("searchbox").fill("no matching clip zzq");
      await expect.poll(() => choose.count(), poll).toBe(0);
      await picker.getByRole("searchbox").fill("");
      await choose.waitFor();
      await expect.poll(() => choose.innerText(), poll).toContain("Logged by Synthetic Researcher");
      await capture(page, "10-library-picker");
      await picker.getByRole("button", { name: "Cancel" }).click();
      await picker.waitFor({ state: "detached" });
      expect(await saved(h)).toEqual(before);
      await add.click();
      await menu.locator('[data-z51-action="pick:clip"]').click();
      await picker.getByRole("checkbox", { name: "Show used" }).check();
      await choose.waitFor();
      await choose.click();
      const waiting = async () => {
        const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === rowId);
        return row?.type === "narration" ? row.unattachedVisuals ?? [] : [];
      };
      await expect.poll(async () => (await waiting()).length, poll).toBe(1);
      const placed = (await waiting())[0]!;
      expect(placed.payload.kind).toBe("visual");
      expect(placed.payload).toMatchObject({ researchClip: { clipId: researchCandidate().id } });
      await expect.poll(() => footage(page, rowId).count(), poll).toBe(1);
      await undo(page);
      await expect.poll(waiting, poll).toEqual([]);
      await reload(page);
      await expect.poll(() => footage(page, rowId).count(), poll).toBe(0);
      await add.click();
      await menu.locator('[data-z51-action="pick:still"]').click();
      await picker.getByRole("button", { name: "Choose Harbor reference still" }).waitFor();
      await capture(page, "10b-still-picker");
      const beforeStillCancel = await saved(h);
      await picker.getByRole("button", { name: "Cancel" }).click();
      await picker.waitFor({ state: "detached" });
      expect(await saved(h)).toEqual(beforeStillCancel);
      // Chosen, a still waits in the row; a clip chosen for selected words goes on exactly those words.
      await add.click();
      await menu.locator('[data-z51-action="pick:still"]').click();
      await picker.getByRole("button", { name: "Choose Harbor reference still" }).click();
      await expect.poll(waiting, poll).toMatchObject([{ payload: { pictureKind: "image", researchStill: { itemId: still.itemId, title: still.title } } }]);
      await undo(page);
      await expect.poll(waiting, poll).toEqual([]);
      const covered = async () => {
        const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === rowId);
        if (row?.type !== "narration") throw new Error("Missing row");
        return row.primaryVisualSequence!.slots.map(slot => slot.kind !== "content" ? slot.kind : slot.payload.kind !== "visual" ? slot.payload.kind :
          [slot.payload.researchClip?.clipId ?? slot.payload.researchStill?.itemId, slot.boundaryBefore.kind]);
      };
      const original = await covered();
      for (const [type, chosen] of [["clip", researchCandidate().id], ["still", still.itemId]] as const) {
        const choose = async () => {
          await caret(page, rowId, 0, "Choose a new".length);
          await prose(page, rowId).dispatchEvent("mouseup");
          await page.locator('[data-cmt-selbtn="visual"]').click();
          await page.locator(`[data-z51-selection-menu] [data-z51-action="select:${type}"]`).click();
          await picker.waitFor();
          if (type === "clip") await picker.getByRole("checkbox", { name: "Show used" }).check();
          await picker.locator(`[data-z51-choose-${type}]`).first().click();
        };
        await choose();
        await expect.poll(covered, poll).toEqual([[chosen, "row_start"], "on_camera"]);
        await undo(page);
        await expect.poll(covered, poll).toEqual(original);
        await choose();
        await expect.poll(covered, poll).toEqual([[chosen, "row_start"], "on_camera"]);
        await reload(page);
        expect(await covered()).toEqual([[chosen, "row_start"], "on_camera"]);
        // A reloaded page has nothing to undo, so put the script back as it was for the next choice.
        await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: (await saved(h)).revision,
          clientMutationId: randomUUID(), document: beforeStillCancel.document });
        await reload(page);
        expect(await covered()).toEqual(original);
      }
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

// A bound synthetic Research clip, not an unresolved local placeholder, owns
// the narrated menu and Stash capture. Keep the existing separate account
// control journeys and assertions as well.
it("#2226 verified narrated footage shows Trim, source alias and exact Stash", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-card-verified-"));
  try {
    const seed = await createPresentationSeed(root);
    const { researchCatalog, ...infrastructure } = seed.infrastructure;
    const original = seed.document.activeDraft.blocks[1];
    const researchClip = original?.type === "visual_only" ? transcriptResearchClipV2(original.researchClip) : undefined;
    if (original?.type !== "visual_only" || original.payload.pictureKind !== "clip" || original.payload.source.kind === "wall_of_text" || !researchClip || !original.frameBinding ||
        !original.visualOnlyTiming.selectedSourceRange) throw Error("Missing verified clip");
    const sourceTitle = researchClipTitleV2(researchClip);
    const row = { ...narration("Here is the verified footage"), id: original.id };
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw Error("Missing base slot");
    const range = original.visualOnlyTiming.selectedSourceRange;
    slot.payload = { ...original.payload, pictureKind: "clip", source: original.payload.source, audioPolicy: "mute", researchClip, frameBinding: original.frameBinding,
      selectedSourceRange: range, sourceUsage: { sourceInFrame: range.startFrame } };
    seed.document.activeDraft.blocks = [row, narration("A separate destination")];
    const validation = validateScriptDocumentV2(seed.document);
    if (!validation.valid) throw Error("Invalid narrated seed: " + JSON.stringify(validation));
    await opened(await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { ...infrastructure, accountResearchCatalog: () => researchCatalog }, seed.document), async ({ h, rows, open }) => {
      const rowId = rows[0]!;
      let frameRequests = 0;
      // Like main's #1332 test: signed-in card frame reads lack a write lease.
      // Stub only this saved narrated payload's raster; commands, save, and all
      // other media reads remain real. This is not host media authorization evidence.
      const png = PNG.sync.write(new PNG({ width: 16, height: 9 }));
      const page = await open("editor", "&panel=stash", async page => {
        if (evidenceViewport === "1024x768") await page.setViewportSize({ width: 1024, height: 768 });
        await page.route("**/authoring/research-media", async route => {
          const request = route.request();
          const body = request.method() === "POST" ? request.postDataJSON() as {
            action?: string; payloadId?: string; timelineProjectId?: string; frame?: number
          } : null;
          if (body?.action !== "frame" || body.payloadId !== original.payload.payloadId ||
              body.timelineProjectId !== h.projectId || body.frame !== range.startFrame) return route.continue();
          frameRequests++;
          await route.fulfill({ status: 200, contentType: "image/png", body: png });
        });
      });
      const card = footage(page, rowId);
      await expect.poll(() => card.getAttribute("data-z31-media"), poll).toBe("frame");
      expect(frameRequests).toBeGreaterThan(0);
      await card.hover();
      await card.locator("[data-vmore]").click();
      const menu = page.locator("[data-menu-pop]");
      await menu.getByRole("menuitem", { name: /Trim/ }).waitFor();
      await capture(page, "01-verified-narrated-footage-menu");
      await menu.locator('[data-z51-action="rename"]').click();
      await page.locator("[data-r20renin]").fill("Not saved");
      await capture(page, "02-verified-rename-focused");
      await page.locator("[data-r20renin]").fill("Harbor placement");
      await page.locator("[data-r20rensave]").click();
      await expect.poll(() => card.locator("[data-z51-renamed-title]").innerText(), poll).toBe("Harbor placement");
      await expect.poll(() => card.locator('[data-df-node="0.1.1.0"]').innerText(), poll).toBe("Harbor placement");
      await expect.poll(() => card.locator("[data-z51-source-name]").innerText(), poll).toContain("Source: " + sourceTitle);
      await capture(page, "03-verified-renamed");
      await action(page, rowId, "stash");
      const parked = async () => (await saved(h)).document.stash?.flatMap(bundle => bundle.rows)
        .find(item => item.type === "visual_only" && item.payload.payloadId === original.payload.payloadId);
      await expect.poll(parked, poll).toMatchObject({ payload: { displayName: "Harbor placement" },
        researchClip, frameBinding: original.frameBinding, visualOnlyTiming: { selectedSourceRange: range } });
      await page.locator(`[data-more="${(await parked())!.id}"]`).waitFor();
      await capture(page, "04-verified-stashed");
      await undo(page);
      await expect.poll(parked, poll).toBeUndefined();
      await expect.poll(() => card.count(), poll).toBe(1);
      await action(page, rowId, "comment");
      await page.locator("[data-cmt-composer]").fill("Check this exact picture");
      await expect.poll(() => card.getAttribute("data-z51-comment-open"), poll).toBe("");
      await expect.poll(() => card.locator("[data-z51-new-comment]:not([data-z51-comment-hidden])").innerText(), poll).toBe("❝ New ✎");
      const newMarker = card.locator("[data-z51-new-comment]:not([data-z51-comment-hidden])");
      expect(await newMarker.evaluate(el => el.nextElementSibling?.getAttribute("data-df-node"))).toBe("0.0.2");
      expect(await newMarker.evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgb(109, 83, 22)");
      await capture(page, "05-verified-comment-composer");
      await page.locator("[data-cmt-post]").click();
      await expect.poll(() => page.locator("[data-cmt-msgs]").innerText(), poll).toContain("Check this exact picture");
      await expect.poll(() => card.locator("[data-cmt-marker]:not([data-z51-comment-hidden])").evaluate(el => getComputedStyle(el).backgroundColor), poll).toBe("rgb(109, 83, 22)");
      await capture(page, "06-verified-comment-discussion");
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

// Every source-free type r36 draws, from both places it draws them, on words the author can still see.
it("#2226 Add a visual saves each source-free type on the selected words and from + Visual, and undoes in one step", async () => {
  await studio(["One two three four five six"], async ({ h, rows, open }) => {
    const page = await openCard(open, "editor"), id = rows[0]!;
    const row = async () => {
      const found = (await saved(h)).document.activeDraft.blocks.find(block => block.id === id);
      if (found?.type !== "narration") throw new Error("Missing row");
      return found;
    };
    const kindOf = (payload: { kind: string; pictureKind?: string }) => payload.pictureKind ?? payload.kind;
    /** What fills each word, as [kind, first word]. */
    const cover = async () => {
      const found = await row();
      return found.primaryVisualSequence!.slots.map(slot => {
        const word = slot.kind === "content" && slot.boundaryBefore.kind === "spoken_word" ? slot.boundaryBefore.anchor.quotedWord : null;
        return [slot.kind === "content" ? kindOf(slot.payload) : slot.kind, word];
      });
    };
    const waiting = async () => ((await row()).unattachedVisuals ?? []).map(visual => kindOf(visual.payload));
    const select = async (from: number, to: number) => {
      await caret(page, id, from, to);
      await prose(page, id).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="visual"]').click();
    };
    const menu = page.locator("[data-menu-pop]");
    const before = await cover(), last = "One two three ".length, end = "One two three four five six".length;
    for (const [type, kind, drawn] of [["placeholder", "intentional_placeholder", "placeholder"], ["needfind", "unresolved_visual", "need-to-find"], ["capture", "unresolved_visual", "web-capture"], ["undefined", "undefined", "undefined"]] as const) {
      await select(last, end);
      await menu.locator(`[data-z51-action="select:${type}"]`).click();
      await expect.poll(cover, poll).toEqual([["on_camera", null], [kind, "four"]]);
      await expect.poll(() => page.locator(`[data-z32-kind="${drawn}"]`).count(), poll).toBe(1);
      expect((await row()).text).toBe("One two three four five six");
      await undo(page);
      await expect.poll(cover, poll).toEqual(before);
    }
    // On Camera takes words back from the visual that covers them.
    await select(last, end);
    await menu.locator('[data-z51-action="select:placeholder"]').click();
    await expect.poll(cover, poll).toEqual([["on_camera", null], ["intentional_placeholder", "four"]]);
    await select("One two three four ".length, end);
    await menu.locator('[data-z51-action="select:oc"]').click();
    await expect.poll(cover, poll).toEqual([["on_camera", null], ["intentional_placeholder", "four"], ["on_camera", "five"]]);
    await reload(page);
    expect(await page.locator("[data-z30-card]").count()).toBeGreaterThan(0);
    expect(await page.locator('[data-z32-kind="placeholder"]').count()).toBe(1);

    const add = page.locator(`[data-addvisual="${id}"]`);
    await add.click();
    expect(await menu.locator("[role=menuitem]").evaluateAll(items => items.map(item => item.getAttribute("data-z51-action")).filter(action => action === null))).toEqual([]);
    await page.keyboard.press("Escape");
    for (const [type, kind] of [["placeholder", "intentional_placeholder"], ["needfind", "unresolved_visual"], ["capture", "unresolved_visual"]] as const) {
      await add.click();
      await menu.locator(`[data-z51-action="add:${type}"]`).click();
      await expect.poll(waiting, poll).toEqual([kind]);
      await undo(page);
      await expect.poll(waiting, poll).toEqual([]);
    }
    // A type that must cover words asks for them, then saves on them.
    const covers = await cover();
    await add.click();
    await menu.locator('[data-z51-action="range:oc"]').click();
    await page.locator("[data-z51-range-pick]").waitFor();
    await select(last, "One two three four".length);
    await expect.poll(async () => (await cover()).map(([kind]) => kind).includes("intentional_placeholder"), poll).toBe(false);
    await undo(page);
    await expect.poll(cover, poll).toEqual(covers);
    await add.click();
    await menu.locator('[data-z51-action="range:undefined"]').click();
    await page.locator("[data-z51-range-pick]").waitFor();
    await select(0, "One two".length);
    await expect.poll(cover, poll).toEqual([["undefined", null], ["on_camera", "three"], ["intentional_placeholder", "four"], ["on_camera", "five"]]);
    await add.click();
    await menu.locator('[data-z51-action="add:capture"]').click();
    await expect.poll(waiting, poll).toEqual(["unresolved_visual"]);
    await reload(page);
    expect(await waiting()).toEqual(["unresolved_visual"]);
    expect(await page.locator('[data-z32-kind="web-capture"]').count()).toBe(1);
  });
}, 180_000);

it("#2330 On Camera on words in the middle of a visual: the footage resumes, with reload, one Undo and Delete", async () => {
  await withClip(async ({ h, open }) => {
    const before = await saved(h), document = structuredClone(before.document), first = document.activeDraft.blocks[0];
    if (first?.type !== "narration") throw new Error("Missing row");
    const own = first.primaryVisualSequence!.slots[0]!, text = "One two three four five six seven eight";
    const line = narration(text);
    line.primaryVisualSequence!.slots = [own];
    document.activeDraft.blocks[0] = line;
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: before.revision, clientMutationId: randomUUID(), document });
    const page = await openCard(open, "editor"), rowId = line.id;
    const slots = async () => {
      const row = (await saved(h)).document.activeDraft.blocks.find(block => block.id === rowId);
      return row?.type === "narration" ? row.primaryVisualSequence!.slots : [];
    };
    const kinds = async () => (await slots()).map(slot => [slot.kind === "content" ? slot.payload.kind : slot.kind,
      slot.kind === "return" ? slot.inpoint?.quotedWord : slot.boundaryBefore.kind === "spoken_word" ? slot.boundaryBefore.anchor.quotedWord : null]);
    const middle = [["visual", null], ["on_camera", "four"], ["return", "six"]];
    const camera = page.locator(`[data-rowid="${rowId}"] [data-z30-card]`);
    const chooseCamera = async () => {
      await caret(page, rowId, "One two three ".length, "One two three four five".length);
      await prose(page, rowId).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="visual"]').click();
      await page.locator('[data-menu-pop] [data-z51-action="select:oc"]').click();
      await expect.poll(kinds, poll).toEqual(middle);
    };
    expect(await camera.count()).toBe(0);
    await chooseCamera();
    // The same source, trim and timing: the footage's own slot is untouched.
    expect((await slots())[0]).toEqual(own);
    await expect.poll(() => camera.count(), poll).toBe(1);
    await expect.poll(() => page.locator(`[data-rowid="${rowId}"] [data-z35-return]`).count(), poll).toBe(1);
    await capture(page, "12-on-camera-mid-visual");
    await undo(page);
    await expect.poll(slots, poll).toEqual([own]);
    await expect.poll(() => camera.count(), poll).toBe(0);
    await chooseCamera();
    await reload(page);
    expect(await kinds()).toEqual(middle);
    expect(await camera.count()).toBe(1);
    await camera.getByRole("button", { name: "Tight", exact: true }).click();
    await expect.poll(async () => (await slots())[1], poll).toMatchObject({ payload: { kind: "on_camera", framing: "tight" } });
    await camera.hover();
    await camera.locator("[data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="delete"]').click();
    await expect.poll(slots, poll).toEqual([own]);
    await expect.poll(() => camera.count(), poll).toBe(0);
  });
}, 120_000);

it("#2226 a visuals-only card can be renamed, commented on and stashed, each saved and undone in one step", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-card-wordless-"));
  try {
    const seed = await createPresentationSeed(root);
    const { researchCatalog, ...infrastructure } = seed.infrastructure;
    await opened(await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { ...infrastructure, accountResearchCatalog: () => researchCatalog }, seed.document), async ({ h, open }) => {
      const original = seed.document.activeDraft.blocks.find(block => block.type === "visual_only")!;
      if (original.type !== "visual_only") throw new Error("Missing visuals-only row");
      const page = await openCard(open, "editor"), rowId = original.id, card = footage(page, rowId);
      const row = async () => (await saved(h)).document.activeDraft.blocks.find(block => block.id === rowId);
      await card.hover();
      await card.locator("[data-vmore]").click();
      const labels = await page.locator("[data-menu-pop] [role=menuitem]").evaluateAll(items =>
        items.map(item => item.getAttribute("data-z51-action")));
      expect(labels).toEqual(["rename", "trim", "stash", "comment"]);
      await page.keyboard.press("Escape");

      await action(page, rowId, "rename");
      await page.locator("[data-r20renin]").fill("Wordless alias");
      await page.locator("[data-r20rensave]").click();
      await expect.poll(row, poll).toMatchObject({ payload: { displayName: "Wordless alias" }, researchClip: original.researchClip });
      await reload(page);
      await expect.poll(() => card.locator("[data-z51-renamed-title]").innerText(), poll).toBe("Wordless alias");
      await action(page, rowId, "rename");
      await page.locator("[data-r20renin]").fill("");
      await page.locator("[data-r20rensave]").click();
      await expect.poll(async () => { const now = await row(); return now?.type === "visual_only" ? now.payload.displayName ?? null : undefined; }, poll).toBeNull();
      await undo(page);
      await expect.poll(row, poll).toMatchObject({ payload: { displayName: "Wordless alias" } });

      // #2227: closed without posting, the card has no marker yet, so focus goes back to its ⋯.
      await action(page, rowId, "comment");
      await page.locator("[data-cmt-composer]").waitFor();
      const close = page.locator("#next-side-panel [data-cmt-side-close]");
      await close.click();
      await close.waitFor({ state: "hidden" });
      await expect.poll(() => card.locator("[data-vmore]").evaluate(node => node === document.activeElement), poll).toBe(true);
      await action(page, rowId, "comment");
      await page.locator("[data-cmt-composer]").fill("About this picture");
      await page.locator("[data-cmt-post]").click();
      await expect.poll(async () => (await (await h.request(`/authoring/projects/${h.projectId}/comments`)).json() as { threads: unknown }).threads, poll)
        .toMatchObject([{ attachment: { status: "attached", anchor: { kind: "card", blockId: rowId, cardId: original.payload.payloadId } } }]);

      await action(page, rowId, "stash");
      const parked = async () => (await saved(h)).document.stash?.flatMap(bundle => bundle.rows).find(item => item.type === "visual_only");
      await expect.poll(parked, poll).toMatchObject({ payload: { payloadId: original.payload.payloadId }, researchClip: original.researchClip,
        visualOnlyTiming: original.visualOnlyTiming });
      expect(await row()).toBeUndefined();
      await undo(page);
      await expect.poll(row, poll).toMatchObject({ payload: { payloadId: original.payload.payloadId } });
      expect(await parked()).toBeUndefined();
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 180_000);

it.each(["local", "shared", "missing", "classic"] as const)("shows the saved quote passage in the %s editor", async mode => {
  const { doc, row } = boundPrimaryFixture();
  const quoteId = randomUUID();
  const projectId = randomUUID();
  const sourceId = randomUUID();
  const top = randomUUID(), passage = randomUUID();
  const image = new PNG({ width: 2, height: 2 });
  image.data.fill(255);
  const topPng = PNG.sync.write(image);
  image.data[0] = 0;
  const passagePng = PNG.sync.write(image);
  const original = (png: Buffer) => ({ versionId: "kept", sha256: createHash("sha256").update(png).digest("hex"),
    byteCount: png.length, mimeType: "image/png" as const, width: 2, height: 2 });
  const result = placeResearchQuoteV2(doc, {
    researchQuoteId: quoteId, researchProjectId: projectId, researchSourceId: sourceId, researchQuoteVersion: 1,
    spokenText: "A saved quote", displayText: "A saved quote", speakerName: "", speakerTitle: "", citationText: "",
    italicSpan: null, templateRevision: EV24_QUOTE_BOX_TEMPLATE_REVISION,
    ...(mode === "missing" ? {} : { passage: {
      picture: { researchProjectId: projectId, ownerKind: "quote", ownerId: quoteId, revisionId: passage, original: original(passagePng) },
      rectangles: [{ x: 1, y: 0, width: 1, height: 1 }],
    } }),
  }, { kind: "still_image", picture: { researchProjectId: projectId, ownerKind: "source", ownerId: sourceId,
    revisionId: top, original: original(topPng) } }, { expectedDocumentRevision: doc.rowEditRevision ?? 0,
    destination: { kind: "gap", sectionId: null, afterRowId: row.id, beforeRowId: null } });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  const quoteRow = result.document.activeDraft.blocks.at(-1)!;
  if (quoteRow.type !== "narration") throw new Error("Expected placed quote row");
  const box = quoteRow.overlayEvents[0]!.quoteBox!;
  const h = await pinnedFixture(result.document, mode !== "shared");
  const run = async (page: Page, peer: Page | undefined, passageReads: number[]) => {
    const classic = mode === "classic";
    const highlight = async () => (await saved(h)).document.activeDraft.blocks
      .flatMap(block => block.type === "narration" ? block.overlayEvents : [])
      .find(event => event.quoteBox?.researchQuoteId === quoteId)?.quoteBox?.highlightPassage;
    const card = page.locator(`[data-rowid="${quoteRow.id}"] [data-z32-occurrence]`);
    const checked = page.getByRole(classic ? "checkbox" : "menuitemcheckbox", { name: /Highlight the passage/u });
    const checkedValue = async () => classic ? String(await checked.isChecked()) : checked.getAttribute("aria-checked");
    const openMenu = async () => { if (!classic) { await card.hover(); await card.locator("[data-vmore]").click(); } };
    const imageOf = (target: Page) => target.locator(classic
      ? `[data-row-id="${quoteRow.id}"] [data-quote-picture-media] img`
      : `[data-rowid="${quoteRow.id}"] img.z32-quote-picture`);
    const picture = imageOf(page);
    await picture.waitFor();
    const topSrc = await picture.getAttribute("src");
    const firstPixel = () => picture.evaluate(async node => {
      const rendered = node as HTMLImageElement;
      await rendered.decode();
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d")!;
      context.drawImage(rendered, 0, 0);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    });
    if (classic) expect(await firstPixel()).toEqual([255, 255, 255, 255]);
    else expect(topSrc).toBe("data:image/png;base64," + topPng.toString("base64"));
    if (peer) await imageOf(peer).waitFor();
    await openMenu();
    expect(await checkedValue()).toBe("false");
    await checked.click();
    if (mode === "missing") {
      await expect.poll(() => status(page), poll).toContain("saved passage picture and highlight rectangles");
      expect(await highlight()).toBeUndefined();
      return;
    }
    await expect.poll(highlight, poll).toBe(true);
    const passageSrc = "data:image/png;base64," + passagePng.toString("base64");
    if (classic) await expect.poll(firstPixel, poll).toEqual([0, 255, 255, 255]);
    else await expect.poll(() => picture.getAttribute("src"), poll).toBe(passageSrc);
    if (peer) await expect.poll(() => imageOf(peer).getAttribute("src"), poll).toBe(passageSrc);
    if (!classic) expect(passageReads.slice(0, peer ? 2 : 1).every(reads => reads >= 2)).toBe(true);
    await openMenu();
    expect(await checkedValue()).toBe("true");
    await checked.click();
    await expect.poll(highlight, poll).toBeUndefined();
    if (classic) await expect.poll(firstPixel, poll).toEqual([255, 255, 255, 255]);
    else await expect.poll(() => picture.getAttribute("src"), poll).toBe(topSrc);
    if (peer) await expect.poll(() => imageOf(peer).getAttribute("src"), poll).toBe(topSrc);
    if (classic) expect(await checked.isChecked()).toBe(false);
    if (mode === "local") {
      await openMenu();
      await checked.click();
      await expect.poll(highlight, poll).toBe(true);
      await openMenu();
      await page.locator('[data-menu-pop] [data-z51-action="delete"]').click();
      await picture.waitFor({ state: "hidden" });
      expect(await highlight()).toBe(true);
      await undo(page);
      await expect.poll(() => picture.getAttribute("src"), poll).toBe(passageSrc);
      await openMenu();
      expect(await checkedValue()).toBe("true");
      await page.keyboard.press("Escape");

      // #2549: a quote uses the highlight or the blur. Each swap is one edit and one Undo step.
      const both = async () => {
        const event = (await saved(h)).document.activeDraft.blocks
          .flatMap(block => block.type === "narration" ? block.overlayEvents : [])
          .find(item => item.quoteBox?.researchQuoteId === quoteId)!;
        return { highlight: event.quoteBox!.highlightPassage ?? false, blur: event.backgroundEffect?.enabled };
      };
      const highlighted = { highlight: true, blur: false }, blurred = { highlight: false, blur: true };
      const quoteCard = page.locator(`[data-rowid="${quoteRow.id}"] [data-z33-quote]`);
      const blur = quoteCard.getByRole("checkbox", { name: "Blur and darken the background" });
      const openQuoteCard = async () => {
        if (!await blur.isVisible()) await quoteCard.click({ position: { x: 12, y: 12 } });
        await blur.waitFor();
      };
      await openQuoteCard();
      expect(await both()).toEqual(highlighted);
      expect(await blur.isChecked()).toBe(false);
      await blur.check();
      await expect.poll(both, poll).toEqual(blurred);
      await expect.poll(() => picture.getAttribute("src"), poll).toBe(topSrc);
      await undo(page);
      await expect.poll(both, poll).toEqual(highlighted);
      await openQuoteCard();
      expect(await blur.isChecked()).toBe(false);
      await blur.check();
      await expect.poll(both, poll).toEqual(blurred);
      // The reverse, from the picture's menu. Close the quote box card first: closing it redraws the row, which drops an open menu.
      await quoteCard.click({ position: { x: 12, y: 12 } });
      await blur.waitFor({ state: "detached" });
      await openMenu();
      await checked.click();
      await expect.poll(both, poll).toEqual(highlighted);
      await openQuoteCard();
      expect(await blur.isChecked()).toBe(false);
      await undo(page);
      await expect.poll(both, poll).toEqual(blurred);
      await openQuoteCard();
      expect(await blur.isChecked()).toBe(true);
    }
  };
  const passageReads = [0, 0];
  const pictures = (index: number) => async (page: Page) => {
    await page.route(url => url.pathname.endsWith("/quote-pictures/" + box.backgroundPayloadId), async route => {
      const revision = new URL(route.request().url()).searchParams.get("revision")!;
      if (mode !== "classic" && revision === passage && ++passageReads[index]! === 1) {
        // One viewer reaches the saved-head gate early. The other loses a response.
        if (index === 1) await route.fulfill({ status: 404 });
        else await route.abort("connectionreset");
        return;
      }
      const head = (await saved(h)).document;
      const row = head.activeDraft.blocks.find(block => block.id === quoteRow.id);
      const highlighted = row?.type === "narration" && row.overlayEvents[0]?.quoteBox?.highlightPassage;
      if (revision !== (highlighted ? passage : top)) {
        await route.fulfill({ status: 404 });
        return;
      }
      await route.fulfill({ body: revision === top ? topPng : passagePng, contentType: "image/png" });
    });
  };
  if (mode === "shared") {
    await opened(h, async ({ open }) => {
      const page = await open("editor", "", pictures(0));
      const peer = await open("owner", "", pictures(1));
      await run(page, peer, passageReads);
    });
  } else {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
      await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
      await pictures(0)(page);
      await page.goto(`${h.origin}/${mode === "classic" ? "classic" : "next/"}?project=${h.projectId}`);
      if (mode !== "classic") await page.locator('#next-frame[data-state="ready"]').waitFor();
      await run(page, undefined, passageReads);
    } finally {
      try { await browser.close(); } finally { await h.stop(); }
    }
  }
}, 60_000);
