import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;

async function editorPage(browser: Browser, h: Fixture, who: string): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
    url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  await context.addInitScript(() => {
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        window.addEventListener("test-network-disconnect", () => { this.close(); }, { once: true });
      }
    };
  });
  const page = await context.newPage();
  await page.goto(h.origin + `/?project=${h.projectId}`);
  await expect.poll(() => page.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
  await page.locator("[data-narration-editor]").first().waitFor();
  return page;
}

it("merges offline and disjoint editor changes and refuses a stale structural command", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const first = (page: Page) => page.locator("[data-narration-editor]").first();
    const original = await first(owner).innerText();
    const puts: string[] = [];
    for (const page of [owner, editor]) {
      page.on("request", (request) => {
        if (request.method() === "PUT" && request.url().endsWith("/document")) puts.push(request.url());
      });
    }

    // Block upgrade ticket renewal and close the editor's real socket
    // through Chromium's offline emulation.
    await editor.context().setOffline(true);
    await editor.evaluate(() => { window.dispatchEvent(new Event("test-network-disconnect")); });
    await expect.poll(() => editor.locator("#save-status").innerText()).toBe("offline");
    await first(editor).fill(original + " Editor draft.");
    await first(owner).fill("Owner draft. " + original);
    await first(owner).blur();
    await first(editor).blur();
    await editor.context().setOffline(false);
    for (const page of [owner, editor]) {
      await expect.poll(() => first(page).innerText(), { timeout: 15_000 }).toContain("Owner draft.");
      await expect.poll(() => first(page).innerText(), { timeout: 15_000 }).toContain("Editor draft.");
    }
    await editor.locator("#undo").click();
    await expect.poll(() => first(owner).innerText()).toContain("Owner draft.");
    await expect.poll(() => first(owner).innerText()).not.toContain("Editor draft.");
    await editor.keyboard.press("Control+Shift+z");
    await expect.poll(() => first(owner).innerText()).toContain("Editor draft.");
    const addRow = (page: Page) => page.getByRole("button", { name: "Add row", exact: true }).last();
    await addRow(owner).click();
    const rows = (page: Page) => page.locator("[data-narration-editor]");
    await expect.poll(() => rows(editor).count()).toBe(2);
    await rows(editor).last().fill("Second row by editor.");
    await first(owner).fill((await first(owner).innerText()) + " First row by owner.");
    await first(owner).blur();
    await rows(editor).last().blur();
    await expect.poll(() => rows(owner).last().innerText()).toContain("Second row by editor.");
    await expect.poll(() => first(editor).innerText()).toContain("First row by owner.");

    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const staged = new Promise<void>((resolve) => { arrived = resolve; });
    await editor.route("**/authoring/command", async (route) => {
      arrived();
      await held;
      await route.continue();
    });
    try {
      await addRow(editor).click();
      await staged;
      await first(owner).fill((await first(owner).innerText()) + " Accepted while command waited.");
      await first(owner).blur();
      await expect.poll(() => owner.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    } finally { release(); }
    await expect.poll(() => editor.locator("#save-status").innerText()).toContain("script changed");
    expect(await rows(editor).count()).toBe(2);
    expect(await first(editor).innerText()).toContain("Accepted while command waited.");
    expect(puts).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 90_000);
