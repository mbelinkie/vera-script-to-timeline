// DF-65 (#1174): ordinary ways into a script at the rebuilt address. Each was broken by the
// cutover and found by an independent tester; /classic shows what the old address did.
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, prose, savedTexts, shows, status, studio } from "./next-live-studio.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const local = () => accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

async function withPage(h: Fixture, use: (page: Page) => Promise<void>, who?: string) {
  const context = await browser.newContext();
  try {
    if (who) await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await use(page);
  } finally { await context.close(); await h.stop(); }
}
async function connect(page: Page, h: Fixture) {
  await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
  await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
}
const ready = (page: Page) => page.locator('#next-frame[data-state="ready"]').waitFor();
const chooserReady = (page: Page) => page.locator("#open-project-form button[type=submit]:enabled").waitFor();

it.each(["/classic", "/"])("pressing Start again before the editor arrives makes one project at %s", async (root) => {
  const h = await local();
  await withPage(h, async (page) => {
    await connect(page, h);
    await page.goto(h.origin + root);
    await chooserReady(page);
    if (root === "/") {
      // The editor's page is on its way but has not arrived; home is still on screen.
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      let entries = 0, creates = 0, submits = 0;
      page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/authoring/projects")) creates += 1; });
      await page.exposeFunction("countSubmit", () => { submits += 1; });
      await page.evaluate(() => document.querySelector("#new-project-form")!
        .addEventListener("submit", () => (window as unknown as { countSubmit(): void }).countSubmit()));
      await page.route((url) => url.pathname === "/" && url.searchParams.has("project"), async (route) => {
        entries += 1;
        await held;
        await route.continue().catch(() => undefined); // A second press replaces the first navigation.
      });
      await page.locator("#new-project-title").fill("Pressed twice");
      await page.keyboard.press("Enter");
      await expect.poll(() => entries).toBe(1);
      await page.keyboard.press("Enter");
      await expect.poll(() => submits).toBe(2);
      await new Promise((resolve) => setTimeout(resolve, 500)); // Long enough for a second save to be sent.
      expect(creates).toBe(1);
      release();
      await ready(page);
    } else {
      await page.locator("#new-project-title").fill("Pressed twice");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.locator("#script-rows").waitFor();
    }
    const { rows } = await h.db.query<{ id: string }>("SELECT id FROM stt_projects WHERE title=$1", ["Pressed twice"]);
    expect(rows).toHaveLength(1);
    expect(new URL(page.url()).searchParams.get("project")).toBe(rows[0]!.id);
  });
}, 60_000);

it.each(["/classic", "/"])("a project link with the private launch code connects and opens the script at %s", async (root) => {
  const h = await local();
  await withPage(h, async (page) => {
    await page.goto(`${h.origin}${root}?project=${h.projectId}#launch=${h.host.authoringLaunchCode!}`);
    await page.locator("[data-prose],[data-narration-editor]").first().waitFor();
    await expect.poll(() => page.url()).toBe(`${h.origin}${root}?project=${h.projectId}`);
  });
}, 60_000);

it("a signed-out person can sign in from a project link", async () => {
  const h = await accountFixture();
  await withPage(h, async (page) => {
    await page.goto(`${h.origin}/?project=${h.projectId}`);
    const signIn = page.getByRole("button", { name: "Sign in", exact: true });
    await signIn.waitFor();
    expect(await page.locator("#next-status").innerText()).toContain("You’re signed out.");
    const asked = page.waitForResponse((response) => response.url().endsWith("/authoring/account/sign-in"));
    await signIn.click();
    expect((await asked).status()).toBe(200);
    await page.waitForURL((url) => !url.searchParams.has("project"));
    // Signed in: Back returns to the link, which now opens.
    await page.context().addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    await page.goBack();
    await ready(page);
    expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(h.projectId);
  });
}, 60_000);

it("a refused or missing project, and an unconnected browser, each say what to do", async () => {
  const missing = "00000000-0000-4000-8000-00000000dead";
  const account = await accountFixture();
  await withPage(account, async (page) => {
    await page.goto(`${account.origin}/?project=${missing}`);
    await expect.poll(() => page.locator("#next-status").innerText()).toContain("Couldn’t open that script.");
    expect(await page.getByRole("button", { name: "Sign in", exact: true }).count()).toBe(0);
  }, "editor");
  const h = await local();
  await withPage(h, async (page) => {
    await page.goto(`${h.origin}/?project=${h.projectId}`);
    await expect.poll(() => page.locator("#next-status").innerText()).toContain("Open the private link printed by VERA Authoring");
    await page.getByRole("link", { name: "Back to Authoring home" }).click();
    await chooserReady(page);
    expect(await page.locator("#open-script-link").inputValue()).toBe(h.projectId);
  });
}, 60_000);

it("an empty or malformed link stays on home, and home from classic keeps the project", async () => {
  const h = await local();
  await withPage(h, async (page) => {
    await connect(page, h);
    for (const query of ["?project=", "?project", "?project=abc", `?project=${h.projectId}/`]) {
      await page.goto(`${h.origin}/${query}`);
      await expect.poll(() => page.locator("#home-status").innerText(), { message: query }).toBe("Enter a saved script link or project ID.");
    }
    await page.goto(`${h.origin}/classic?project=${h.projectId}`);
    await page.locator("[data-narration-editor]").first().waitFor();
    await page.locator("#project-home").click();
    await chooserReady(page);
    expect(await page.locator("#other-editor").innerText()).toBe("Use rebuilt Authoring");
    await page.locator("#other-editor").click();
    await page.waitForURL(`${h.origin}/?open=${h.projectId}`);
    await chooserReady(page);
    // The home address itself is a link the Open form accepts.
    await page.locator("#open-script-link").fill(page.url());
    await page.locator("#open-project-form button[type=submit]").click();
    await ready(page);
    expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(h.projectId);
  });
}, 60_000);

it("the other everyday actions work at the root address: split, join, Undo, a visual, Stash and restore", async () => {
  await studio(["alpha one", "beta two words", "gamma three"], async ({ h, rows, open }) => {
    const page = await open("editor"), root = `${h.origin}/?project=${h.projectId}`;
    await page.goto(root);
    await ready(page);
    const start = ["alpha one", "beta two words", "gamma three"];
    const both = async (expected: string[]) => {
      await shows(page, expected);
      await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(expected);
    };
    const undo = () => page.keyboard.press("ControlOrMeta+z");

    // A named checkpoint to come back to.
    await page.locator("button[data-r32hist-btn]").click();
    const history = page.locator('[data-z62-history="available"]');
    await expect.poll(() => history.locator("#r32-cp-name").isEnabled()).toBe(true);
    await history.locator("#r32-cp-name").fill("Before the edits");
    await history.locator("[data-r32cp-save]").click();
    const checkpoint = history.locator("[data-r32cp]").filter({ hasText: "Before the edits" });
    await checkpoint.waitFor();
    await history.locator("[data-r32hist-close]").click();

    // Split, Undo, split again, type in the new row, then join.
    const split = ["alpha", "one", ...start.slice(1)];
    await caret(page, rows[0]!, 5);
    await page.keyboard.press("Tab");
    await both(split);
    await undo();
    await both(start);
    await caret(page, rows[0]!, 5);
    await page.keyboard.press("Tab");
    await both(split);
    await page.keyboard.type("big ");
    await both(["alpha", "big one", ...start.slice(1)]);
    await caret(page, (await page.locator("#z20-script [data-prose]").nth(1).getAttribute("data-prose"))!, 0);
    await page.keyboard.press("Backspace");
    const joined = ["alpha\nbig one", ...start.slice(1)];
    await both(joined);

    // A visual on some words, and one Undo to take it off.
    const cards = page.locator(`[data-rowband="${rows[1]!}"] [data-next-card-slot]`);
    const slots = async () => {
      const block = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(({ id }) => id === rows[1]);
      return block?.type === "narration" ? block.primaryVisualSequence!.slots.length : 0;
    };
    const drawn = await cards.count(), saved = await slots();
    await caret(page, rows[1]!, 5, 8);
    await prose(page, rows[1]!).dispatchEvent("mouseup");
    await page.locator('[data-cmt-selbtn="visual"]').click();
    // Named, not the first one offered: Graphic now comes first, and it opens a form (#1176).
    await page.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    await expect.poll(() => cards.count()).toBeGreaterThan(drawn);
    await expect.poll(slots, { timeout: 10_000 }).toBeGreaterThan(saved);
    await page.locator("[data-undo]").click();
    await expect.poll(() => cards.count()).toBe(drawn);
    await expect.poll(slots, { timeout: 10_000 }).toBe(saved);

    // Stash a row, and find the script still like that after a reload.
    await prose(page, rows[2]!).hover();
    await page.locator(`[data-rowmenu="${rows[2]!}"]`).click();
    await page.locator('[data-cmt-rm-item="stash"]').click();
    await both(joined.slice(0, 2));
    await page.goto(root + "&panel=stash");
    await ready(page);
    await shows(page, joined.slice(0, 2));
    await page.locator(`[data-more="${rows[2]!}"]`).waitFor();

    // Restore brings every row back as it was named.
    await page.locator("button[data-r32hist-btn]").click();
    await expect.poll(() => checkpoint.locator("[data-r32cp-restore]").isEnabled()).toBe(true);
    await checkpoint.locator("[data-r32cp-restore]").click();
    await page.locator("[data-z62-restore-confirm]").click();
    await both(start);
    // The restore reopens the page: its rows are drawn just before the loading message goes.
    await expect.poll(() => status(page)).toBe("");
    expect(new URL(page.url()).pathname).toBe("/");
  });
}, 90_000);
