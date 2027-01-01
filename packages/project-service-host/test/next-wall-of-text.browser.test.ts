import { randomUUID } from "node:crypto";
import { chromium, type Page, type Request, type Route } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, place, savedTexts, status, studio, type Fixture } from "./next-live-studio.js";

async function localStudio(work: (page: Page, h: Fixture, spoken: string, empty: string) => Promise<void>,
  beforeLoad?: (page: Page) => Promise<unknown>) {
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
    await beforeLoad?.(page);
    await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    await page.goto(`${h.origin}/next/?project=${h.projectId}`);
    // Loading the Library can remount the script after its controls first appear.
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await work(page, h, spoken.id, empty.id);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await h.stop();
  }
}

const wallCard = (page: Page) => page.locator('[data-z32-kind="wall-of-text"]');
const copyField = (page: Page) => wallCard(page).getByRole("textbox", { name: "Wall of Text copy" });
const routePattern = "**/authoring/projects/*/document";
const focusedSummary = (page: Page) => expect.poll(() => wallCard(page).locator("summary").evaluate(
  node => node === node.ownerDocument.activeElement)).toBe(true);
const settled = (page: Page) =>
  expect.poll(() => page.evaluate('import("/next/app.js").then(app => app.currentEdits()?.settled)')).toBe(true);

it.each(["refused write", "lost receipt"])("adds and edits a Wall of Text while narration saves, then retries the same mutation after a %s", async failure => {
  await localStudio(async (page, h, spoken, empty) => {
    const add = page.locator(`[data-addvisual="${empty}"]`);
    await add.click();
    await page.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();

    const card = wallCard(page);
    const summary = card.locator("summary"), details = card.locator("details");
    const copy = card.getByRole("textbox", { name: "Wall of Text copy" });
    const save = card.getByRole("button", { name: "Save", exact: true });
    const cancel = card.getByRole("button", { name: "Cancel", exact: true });
    await summary.waitFor();
    expect(await details.getAttribute("open")).toBeNull();
    await card.hover();
    expect(await card.evaluate(node => getComputedStyle(node, "::after").display)).toBe("none");
    await expect.poll(() => savedTexts(h)).toEqual(["Narration", "visual_only"]);

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const holdNarration = async (route: Route) => {
      if (route.request().method() === "PUT") await held;
      await route.continue();
    };
    await page.route(routePattern, holdNarration);
    try {
      await caret(page, spoken, "Narration".length);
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
    page.on("request", request => {
      if (request.method() === "PUT" && request.url().endsWith("/document")) writes.push(request.postDataJSON());
    });
    if (failure === "lost receipt") await page.evaluate(() => sessionStorage.setItem("loseWallReceipt", "yes"));
    else {
      let refused = false;
      await page.route(routePattern, route => {
        if (route.request().method() !== "PUT" || refused) return route.continue();
        refused = true;
        return route.fulfill({ status: 422, json: {} });
      });
    }
    const response = page.waitForResponse(res => res.request().method() === "PUT" && res.url().endsWith("/document"));
    await save.click();
    expect((await response).status()).toBe(failure === "lost receipt" ? 200 : 422);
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
    await focusedSummary(page);
    expect(await details.getAttribute("open")).toBeNull();
    await summary.click();
    expect(await copy.inputValue()).toBe("Bonus copy\n\nSecond paragraph.");
    expect(await save.isDisabled()).toBe(true);
    expect(writes).toHaveLength(2);
  }, async page => {
    await page.addInitScript(() => {
      const fetchNormally = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await fetchNormally(input, init);
        if (init?.method === "PUT" && response.url.endsWith("/document") &&
            sessionStorage.getItem("loseWallReceipt") === "yes") {
          sessionStorage.removeItem("loseWallReceipt");
          throw new TypeError("Lost the document save response");
        }
        return response;
      };
    });
  });
}, 60_000);

it("keeps refused Wall of Text copy out of a later narration write after Cancel", async () => {
  await localStudio(async (page, h, spoken, empty) => {
    await page.locator(`[data-addvisual="${empty}"]`).click();
    await page.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    await expect.poll(() => savedTexts(h)).toEqual(["Narration", "visual_only"]);
    const card = wallCard(page);
    await card.locator("summary").click();
    await copyField(page).fill("Refused copy");
    const refuse = (route: Route) => route.request().method() === "PUT"
      ? route.fulfill({ status: 422, json: {} }) : route.continue();
    await page.route(routePattern, refuse);
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => card.getByRole("status").textContent()).toMatch(/save/iu);
    expect(await copyField(page).inputValue()).toBe("Refused copy");
    await page.unroute(routePattern, refuse);
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    await focusedSummary(page);
    await caret(page, spoken, "Narration".length);
    await page.keyboard.type("!");
    await expect.poll(() => savedTexts(h)).toEqual(["Narration!", "visual_only"]);
    await page.reload();
    await card.locator("summary").click();
    expect(await copyField(page).inputValue()).toBe("");
  });
}, 60_000);

it.each([false, true])("reads back a cancelled Wall of Text save whose reply was lost (landed: %s)", async landed => {
  await localStudio(async (page, h, spoken, empty) => {
    await page.locator(`[data-addvisual="${empty}"]`).click();
    await page.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    const card = wallCard(page), summary = card.locator("summary");
    const save = card.getByRole("button", { name: "Save", exact: true });
    await summary.click();
    await copyField(page).fill("Previously saved copy");
    await save.click();
    await focusedSummary(page);

    const writes: unknown[] = [];
    page.on("request", request => {
      if (request.method() === "PUT" && request.url().endsWith("/document")) writes.push(request.postDataJSON());
    });
    await summary.click();
    await copyField(page).fill("Copy with a lost reply");
    await page.evaluate(() => sessionStorage.setItem("loseNextWallReply", "yes"));
    await save.click();
    await expect.poll(() => card.getByRole("status").textContent()).toMatch(/save/iu);
    const sent = writes.length;

    // A newer save must be adopted in full. In the landed case it is also
    // newer than the revision that proves the original mutation succeeded.
    const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = head.document.activeDraft.blocks[1];
    expect(row?.type === "visual_only" && row.payload.source).toEqual({ kind: "wall_of_text",
      text: landed ? "Copy with a lost reply" : "Previously saved copy" });
    head.document.title = "A collaborator's title";
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: head.revision,
      clientMutationId: randomUUID(), document: head.document });

    const read = page.waitForResponse(res => res.request().method() === "GET" && res.url().endsWith("/document"));
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    expect((await read).ok()).toBe(true);
    await page.waitForFunction('import("/next/app.js").then(app => app.currentEdits()?.settled)');
    await focusedSummary(page);
    if (landed) expect(await status(page)).toContain("Your Wall of Text copy was already saved.");
    else expect(await status(page)).toBe("");
    expect(writes).toHaveLength(sent);
    await expect.poll(() => card.locator("textarea").inputValue())
      .toBe(landed ? "Copy with a lost reply" : "Previously saved copy");

    await page.evaluate(() => sessionStorage.setItem("loseNextNarrationReply", "yes"));
    await caret(page, spoken, "Narration".length);
    await page.keyboard.type("!");
    await expect.poll(() => savedTexts(h)).toEqual(["Narration!", "visual_only"]);
    await expect.poll(() => writes.length).toBe(sent + 2);
    await page.waitForFunction('import("/next/app.js").then(app => app.currentEdits()?.settled)');
    expect(writes.at(-1)).toEqual(writes.at(-2));
    expect(writes.at(-1)).toMatchObject({ document: { title: "A collaborator's title" } });
    await page.reload();
    await summary.click();
    expect(await copyField(page).inputValue()).toBe(landed ? "Copy with a lost reply" : "Previously saved copy");
  }, async page => {
    await page.addInitScript(deliver => {
      const fetchNormally = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (init?.method === "PUT" && typeof input === "string" && input.endsWith("/document")) {
          if (sessionStorage.getItem("loseNextWallReply") === "yes") {
            sessionStorage.removeItem("loseNextWallReply");
            if (deliver) await fetchNormally(input, init);
            throw new TypeError("Lost the Wall of Text save response");
          }
          if (sessionStorage.getItem("loseNextNarrationReply") === "yes") {
            sessionStorage.removeItem("loseNextNarrationReply");
            await fetchNormally(input, init);
            throw new TypeError("Lost the narration save response");
          }
        }
        return fetchNormally(input, init);
      };
    }, landed);
  });
}, 60_000);

it("prevents the original PUT from committing after Cancel reads the old revision", async () => {
  let original: Request | undefined;
  let delay = false;
  await localStudio(async (page, h, spoken, empty) => {
    await page.locator(`[data-addvisual="${empty}"]`).click();
    await page.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    const card = wallCard(page);
    await card.locator("summary").click();
    await copyField(page).fill("Do not save this copy");
    delay = true;
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => card.getByRole("status").textContent()).toMatch(/save/iu);
    const previousSummary = await card.locator("summary").elementHandle();
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    await previousSummary.waitForElementState("hidden");
    await settled(page);
    expect(await card.locator("textarea").inputValue()).toBe("");
    await expect.poll(() => status(page)).toBe("");

    // Deliver the exact original PUT to the real host after Cancel has finished.
    const late = await page.request.fetch(original!, {
      headers: { ...await original!.allHeaders(), "sec-fetch-site": "same-origin" },
    });
    expect(late.status()).toBe(409);
    await caret(page, spoken, "Narration".length);
    await page.keyboard.type("!");
    await expect.poll(() => savedTexts(h)).toEqual(["Narration!", "visual_only"]);
    await page.reload();
    await card.locator("summary").click();
    expect(await copyField(page).inputValue()).toBe("");
  }, page => page.route(routePattern, async route => {
    if (!delay || route.request().method() !== "PUT") return route.continue();
    delay = false;
    original = route.request();
    await route.fulfill({ status: 503, json: {} });
  }));
}, 60_000);

it("keeps a narration caret placed while Cancel waits for the saved copy", async () => {
  let refuseSave = false;
  let takeRead: ((route: Route) => void) | undefined;
  await localStudio(async (page, h, spoken, empty) => {
    await page.locator(`[data-addvisual="${empty}"]`).click();
    await page.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    const card = wallCard(page);
    await card.locator("summary").click();
    await copyField(page).fill("Cancel this copy");
    refuseSave = true;
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => card.getByRole("status").textContent()).toMatch(/save/iu);
    const reading = new Promise<Route>(resolve => { takeRead = resolve; });
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    const read = await reading;
    const previousSummary = await card.locator("summary").elementHandle();
    try {
      await caret(page, spoken, 3);
      await page.keyboard.type("!");
    } finally {
      await read.continue();
    }
    await previousSummary.waitForElementState("hidden");
    await settled(page);
    await expect.poll(() => place(page)).toEqual([spoken, 4, 4]);
    await page.keyboard.type("?");
    await expect.poll(() => savedTexts(h)).toEqual(["Nar!?ration", "visual_only"]);
  }, page => page.route(routePattern, route => {
    if (refuseSave && route.request().method() === "PUT") {
      refuseSave = false;
      return route.fulfill({ status: 503, json: {} });
    }
    if (takeRead && route.request().method() === "GET") {
      const take = takeRead;
      takeRead = undefined;
      take(route);
      return;
    }
    return route.continue();
  }));
}, 60_000);

it("keeps the focused Wall of Text in place as a collaborator's changes redraw", async () => {
  const paragraphs = Array.from({ length: 10 }, (_, index) => `Narration ${index + 1}`);
  await studio([...paragraphs, "", ...paragraphs], async ({ h, rows, open }) => {
    const first = await open("owner"), wallId = rows[paragraphs.length]!;
    await first.locator(`[data-addvisual="${wallId}"]`).click();
    await first.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    await expect.poll(async () => (await savedTexts(h))[paragraphs.length]).toBe("visual_only");
    const second = await open("editor");
    const card = wallCard(first), summary = card.locator("summary"), copy = copyField(first);
    const save = card.getByRole("button", { name: "Save", exact: true });
    const hold = card.locator("header input");
    const peerHold = wallCard(second).locator("header input");
    const changeHold = async (seconds: string) => {
      await peerHold.fill(seconds);
      await peerHold.press("Tab");
      await expect.poll(async () => {
        const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
        const row = document.activeDraft.blocks[paragraphs.length];
        return row?.type === "visual_only" && row.visualOnlyTiming.durationOverrideMs;
      }).toBe(Number(seconds) * 1000);
    };
    const position = () => summary.evaluate(node => node.getBoundingClientRect().top);
    const redrawn = async (seconds: string) => {
      const top = await position();
      await changeHold(seconds);
      await expect.poll(() => hold.inputValue()).toBe(seconds);
      await focusedSummary(first);
      expect(await position()).toBeCloseTo(top, 0);
    };

    await caret(first, rows[paragraphs.length - 1]!, 2);
    await summary.scrollIntoViewIfNeeded();
    await summary.focus();
    expect(await first.locator("#next-page-scroller").evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await redrawn("5");

    await summary.click();
    // An open editor with no draft and no focus still holds the redraw.
    await first.locator("[data-undo]").first().focus();
    await changeHold("5.5");
    await expect.poll(() => first.evaluate(`import("/next/app.js").then(app =>
      app.currentEdits()?.document.activeDraft.blocks[${paragraphs.length}]?.visualOnlyTiming?.durationOverrideMs)`)).toBe(5500);
    await expect(hold.evaluate(node => new Promise(resolve => {
      const observer = new MutationObserver(() => { if (!node.isConnected) finish(false); });
      const finish = (mounted: boolean) => { observer.disconnect(); resolve(mounted); };
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => finish(node.isConnected), 750);
    }))).resolves.toBe(true);
    expect(await hold.inputValue()).toBe("5");
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => hold.inputValue()).toBe("5.5");

    await summary.click();
    await copy.fill("Unsaved text");
    // Even with focus elsewhere, the open editor and a collapsed draft hold the redraw.
    await first.locator("[data-undo]").first().focus();
    await changeHold("6");
    await first.waitForFunction(`import("/next/app.js").then(app =>
      app.currentEdits()?.document.activeDraft.blocks[${paragraphs.length}]?.visualOnlyTiming?.durationOverrideMs === 6000)`);
    expect(await hold.inputValue()).toBe("5.5");
    await summary.click();
    await changeHold("7");
    await first.waitForFunction(`import("/next/app.js").then(app =>
      app.currentEdits()?.document.activeDraft.blocks[${paragraphs.length}]?.visualOnlyTiming?.durationOverrideMs === 7000)`);
    expect(await hold.inputValue()).toBe("5.5");
    await summary.click();
    expect(await copy.inputValue()).toBe("Unsaved text");
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => hold.inputValue()).toBe("7");
    await focusedSummary(first);
    await redrawn("8");

    await summary.click();
    await copy.fill("Saved text");
    await save.click();
    await focusedSummary(first);
    await redrawn("9");
    await summary.click();
    expect(await copy.inputValue()).toBe("Saved text");
  });
}, 60_000);

it.each(["Save", "Cancel"])("anchors the card on %s after a collaborator adds a row above it", async action => {
  const paragraphs = Array.from({ length: 12 }, (_, index) => `Narration ${index + 1}`);
  await studio([...paragraphs, "", ...paragraphs], async ({ rows, open }) => {
    const [splitId, wallId] = [rows[0]!, rows[paragraphs.length]!];
    const first = await open("owner");
    await first.locator(`[data-addvisual="${wallId}"]`).click();
    await first.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    const second = await open("editor");
    const card = wallCard(first), summary = card.locator("summary");
    await summary.click();
    await copyField(first).fill("New copy");
    const button = card.getByRole("button", { name: action, exact: true });
    await button.scrollIntoViewIfNeeded();
    await caret(second, splitId, "Narration".length);
    await second.keyboard.press("Tab");
    await expect.poll(() => first.evaluate('import("/next/app.js").then(app => app.currentEdits()?.document.activeDraft.blocks.length)'))
      .toBe(rows.length + 1);
    expect(await first.locator("[data-z20-block]").count()).toBe(rows.length);
    const position = () => summary.evaluate(node => node.getBoundingClientRect().top);
    const before = await position();
    await button.click();
    await expect.poll(() => first.locator("[data-z20-block]").count()).toBe(rows.length + 1);
    await focusedSummary(first);
    expect(await position()).toBeCloseTo(before, 0);
    expect(await card.locator("textarea").inputValue()).toBe(action === "Save" ? "New copy" : "");
  });
}, 60_000);

it("keeps an open read-only disclosure and its selection through a collaborator redraw", async () => {
  await studio(["Narration", ""], async ({ rows, open }) => {
    const owner = await open("owner");
    await owner.locator(`[data-addvisual="${rows[1]}"]`).click();
    await owner.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    await wallCard(owner).locator("summary").click();
    await copyField(owner).fill("Copy the Viewer is reading");
    await wallCard(owner).getByRole("button", { name: "Save", exact: true }).click();
    await focusedSummary(owner);

    const viewer = await open("viewer");
    const card = wallCard(viewer), field = copyField(viewer);
    await card.getByText("Read text", { exact: true }).click();
    await field.focus();
    await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(5, 12, "backward"));
    const hold = wallCard(owner).locator("header input");
    await hold.fill("9");
    await hold.press("Tab");
    await card.getByText("Hold 9 s").waitFor();
    expect(await card.locator("details").getAttribute("open")).not.toBeNull();
    expect(await field.evaluate((node: HTMLTextAreaElement) =>
      [node === document.activeElement, node.selectionStart, node.selectionEnd, node.selectionDirection]))
      .toEqual([true, 5, 12, "backward"]);
  });
}, 60_000);

it("refreshes a stale card from the collaborator's saved copy when Cancel returns focus", async () => {
  await studio(["Narration", ""], async ({ h, rows, open }) => {
    const first = await open("owner");
    await first.locator(`[data-addvisual="${rows[1]}"]`).click();
    await first.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    await expect.poll(() => savedTexts(h)).toEqual(["Narration", "visual_only"]);
    const second = await open("editor");
    await wallCard(first).locator("summary").click();
    await copyField(first).fill("Stale draft");
    await wallCard(second).locator("summary").click();
    await copyField(second).fill("Collaborator copy");
    await wallCard(second).getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => {
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const row = document.activeDraft.blocks[1];
      return row?.type === "visual_only" ? row.payload.source : null;
    }).toEqual({ kind: "wall_of_text", text: "Collaborator copy" });
    await first.waitForFunction(`import("/next/app.js").then(app =>
      app.currentEdits()?.document.activeDraft.blocks[1]?.payload?.source?.text === "Collaborator copy")`);
    await wallCard(first).getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => wallCard(first).getByRole("status").textContent()).toMatch(/changed/iu);
    expect(await copyField(first).inputValue()).toBe("Stale draft");
    await wallCard(first).getByRole("button", { name: "Cancel", exact: true }).click();
    await focusedSummary(first);
    await wallCard(first).locator("summary").click();
    expect(await copyField(first).inputValue()).toBe("Collaborator copy");
  });
}, 60_000);

it("shows a Wall of Text's saved words when Sorting opens its row, without saving", async () => {
  const words = Array.from({ length: 12 }, (_, index) => `Wall line ${index + 1}`).join("\n");
  await localStudio(async (page, h, _spoken, empty) => {
    await page.locator(`[data-addvisual="${empty}"]`).click();
    await page.getByRole("menuitem", { name: "Wall of Text", exact: true }).click();
    await wallCard(page).locator("summary").click();
    await copyField(page).fill(words);
    await wallCard(page).getByRole("button", { name: "Save", exact: true }).click();
    await focusedSummary(page);
    await settled(page);
    const writes: string[] = [];
    page.on("request", request => { if (request.method() === "PUT") writes.push(request.url()); });

    await page.locator("[data-otosort]").first().click();
    const row = page.locator(`#next-sort-body [data-orow="${empty}"]`);
    await row.locator("[data-obody]").click();
    expect(await row.getAttribute("aria-expanded")).toBe("true");
    const detail = page.locator(`#next-sort-body [data-z56-detail="${empty}"]`);
    const copy = detail.locator("textarea");
    expect(await copy.isVisible()).toBe(true);
    expect(await copy.inputValue()).toBe(words);
    expect(await copy.evaluate((node: HTMLTextAreaElement) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Tab");
    expect(await detail.evaluate(node => node.contains(window.document.activeElement))).toBe(false);
    await row.focus();
    await page.keyboard.press("Escape");
    expect(await detail.count()).toBe(0);
    await page.keyboard.press("Enter");
    expect(await detail.count()).toBe(1);
    expect(writes).toEqual([]);
    expect(await savedTexts(h)).toEqual(["Narration", "visual_only"]);
  });
}, 60_000);
