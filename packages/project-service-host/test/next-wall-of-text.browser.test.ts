import { randomUUID } from "node:crypto";
import { chromium, type Route } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, savedTexts } from "./next-live-studio.js";

it("adds and edits a Wall of Text while a narration save settles, then retries Save and keeps the copy on reload", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const browser = await chromium.launch();
  try {
    const spoken = narration("Narration"), empty = narration("");
    const document = { ...h.document, activeDraft: { ...h.document.activeDraft, supportingItems: [], blocks: [spoken, empty] } };
    delete document.rowAudioSpans;
    delete document.rowTransitions;
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => { void dialog.accept(); });
    await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    await page.goto(`${h.origin}/next/?project=${h.projectId}`);
    const add = page.locator(`[data-addvisual="${empty.id}"]`);
    await add.click();
    await page.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();

    const card = page.locator('[data-z32-kind="wall-of-text"]');
    const summary = card.locator("summary"), details = card.locator("details");
    const copy = card.getByRole("textbox", { name: "Wall of Text copy" });
    const save = card.getByRole("button", { name: "Save", exact: true });
    const cancel = card.getByRole("button", { name: "Cancel", exact: true });
    await summary.waitFor();
    expect(await details.getAttribute("open")).toBeNull();
    await card.hover();
    expect(await card.evaluate(node => getComputedStyle(node, "::after").display)).toBe("none");
    await expect.poll(() => savedTexts(h)).toEqual(["Narration", "visual_only"]);

    const routePattern = "**/authoring/projects/*/document";
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const holdNarration = async (route: Route) => {
      if (route.request().method() === "PUT") await held;
      await route.continue();
    };
    await page.route(routePattern, holdNarration);
    try {
      await caret(page, spoken.id, spoken.text.length);
      const request = page.waitForRequest(req => req.method() === "PUT" && req.url().endsWith("/document"));
      await page.keyboard.type("!");
      await request;
      await summary.click();
      await copy.fill("Bonus words\n\nSecond paragraph.");
      await copy.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(6, 11, "backward"));
      const response = page.waitForResponse(res => res.request().method() === "PUT" && res.url().endsWith("/document"));
      release();
      expect((await response).ok()).toBe(true);
      await expect.poll(() => savedTexts(h)).toEqual(["Narration!", "visual_only"]);
      // Wait for the writer and any narration blur redraw scheduled by the receipt.
      await page.waitForFunction('import("/next/app.js").then(app => app.currentEdits()?.settled)');
      expect(await details.getAttribute("open")).not.toBeNull();
      expect(await copy.evaluate((node: HTMLTextAreaElement) =>
        [node === window.document.activeElement, node.selectionStart, node.selectionEnd, node.selectionDirection]))
        .toEqual([true, 6, 11, "backward"]);
      await page.keyboard.type("copy");
      expect(await copy.inputValue()).toBe("Bonus copy\n\nSecond paragraph.");
    } finally {
      release();
      await page.unroute(routePattern, holdNarration);
    }

    const writes: unknown[] = [];
    await page.route(routePattern, route => {
      if (route.request().method() !== "PUT") return route.continue();
      writes.push(route.request().postDataJSON());
      return writes.length === 1 ? route.fulfill({ status: 422, json: {} }) : route.continue();
    });
    await save.click();
    await expect.poll(() => card.getByRole("status").textContent()).toMatch(/save/iu);
    expect(await copy.inputValue()).toBe("Bonus copy\n\nSecond paragraph.");
    await save.click();
    await expect.poll(() => details.getAttribute("open")).toBeNull();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);

    await page.reload();
    await summary.waitFor();
    expect(await details.getAttribute("open")).toBeNull();
    await summary.click();
    expect(await copy.inputValue()).toBe("Bonus copy\n\nSecond paragraph.");
    await copy.fill("Do not keep this");
    await cancel.click();
    expect(await details.getAttribute("open")).toBeNull();
    await summary.click();
    expect(await copy.inputValue()).toBe("Bonus copy\n\nSecond paragraph.");
    expect(await save.isDisabled()).toBe(true);
    expect(writes).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 60_000);
