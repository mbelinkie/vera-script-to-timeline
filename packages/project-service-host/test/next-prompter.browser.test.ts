import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, opened, savedTexts, shows, studio } from "./next-live-studio.js";
import { base, camera, clip, follow, narration, script } from "./review-pilot/harbor.js";

// #1181: the Prompter page beside other people's edits and across Back, on the real host.
const rows = (page: Page) => page.locator(".z77-row").allInnerTexts();
const create = (page: Page) => page.getByRole("button", { name: "Create prompter script" });
const long = (word: string) => Array.from({ length: 60 }, (_, index) => word + index).join(" ");

it.each([[1280, 800], [1024, 768]])("simplifies the preview, copied and downloaded text at %ix%i", async (width, height) => {
  const row = narration(1, "Watch the passing ferry now.", at => [
    base(11, camera("wide")), follow(12, at("the passing"), clip(12, "Ferry")), follow(13, at("now."), camera("wide")),
  ]);
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, undefined, script([row]));
  await opened(h, async ({ open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const before = await saved();
    const page = await open("owner", "&float=prompter", async page => {
      await page.setViewportSize({ width, height });
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    });
    const simplify = page.getByRole("checkbox", { name: "Simplify brief camera changes" });
    const download = page.getByRole("button", { name: "Download prompter text" });
    const copy = page.getByRole("button", { name: "Copy prompter text" });
    const drawn = () => page.locator(".z77-row").evaluateAll(nodes => nodes.map(row =>
      [...row.childNodes].map(node => node.nodeType === 3 ? node.textContent : "[" + node.textContent + "]").join(""),
    ).join("\n\n") + "\n");
    const original = "[OC] Watch [VO] the passing ferry [OC] now.\n";
    const simplified = "[OC] Watch the passing ferry now.\n";
    expect(await simplify.getAttribute("aria-checked")).toBe("false");
    await expect.poll(drawn).toBe(original);
    await create(page).press("Enter");
    await download.waitFor();

    await simplify.press("Space");
    expect(await simplify.getAttribute("aria-checked")).toBe("true");
    await expect.poll(drawn).toBe(simplified);
    expect(await download.count()).toBe(0);
    expect(await copy.count()).toBe(0);
    await create(page).press("Enter");
    await copy.waitFor();
    expect(await drawn()).toBe(simplified);
    await copy.press("Enter");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(simplified);
    const [file] = await Promise.all([page.waitForEvent("download"), download.press("Enter")]);
    expect(await readFile(await file.path(), "utf8")).toBe(simplified);

    await page.getByRole("button", { name: /^Pickups only/u }).press("Enter");
    await expect.poll(() => page.locator("[data-z77-prompter]").getAttribute("data-z77-prompter")).toBe("pickups");
    expect(await simplify.count()).toBe(0);
    await page.getByRole("button", { name: "Full script" }).press("Enter");
    await expect.poll(drawn).toBe(simplified);
    await simplify.press("Space");
    await expect.poll(drawn).toBe(original);
    expect(await saved()).toEqual(before);
  });
}, 90_000);

it("follows someone else's edit in place, and never offers the older file", async () => {
  await studio([long("alpha"), long("beta"), long("gamma"), long("delta"), "epsilon five"], async ({ h, rows: ids, open }) => {
    const [a, b] = await Promise.all([open("owner", "&float=prompter"), open("editor")]);
    await expect.poll(() => rows(a).then(all => all.length)).toBe(5);
    expect(await a.evaluate(() => document.activeElement?.textContent)).toBe("Prompter script");
    await create(a).click();
    const download = a.getByRole("button", { name: "Download prompter text" });
    await download.waitFor();
    await a.getByRole("button", { name: "Show what “Section labels” does" }).click();
    const scroller = a.locator(".z77-scroll");
    await scroller.evaluate(node => { node.scrollTop = 120; });

    // A structural edit, which redraws A's script.
    await caret(b, ids[4]!, 7);
    await b.keyboard.press("Tab");
    await expect.poll(() => rows(a).then(all => all.slice(-2).map(text => text.trim())), { timeout: 10_000 }).toEqual(["epsilon", "five"]);
    expect(await download.count()).toBe(0);
    expect(await scroller.evaluate(node => node.scrollTop)).toBe(120);
    expect(await a.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Hide what “Section labels” does");
    expect(await a.locator(".z77-popup").count()).toBe(1);
    expect((await savedTexts(h)).slice(-2)).toEqual(["epsilon", "five"]);
  });
}, 90_000);

it("shows the script again after writing in it and pressing Back", async () => {
  await studio(["alpha one", "beta two"], async ({ rows: ids, open }) => {
    const page = await open("owner", "&float=prompter");
    await expect.poll(() => rows(page).then(all => all.length)).toBe(2);
    await page.getByRole("button", { name: "← Back to script" }).click();
    await page.waitForURL(url => !url.searchParams.has("float"));
    await shows(page, ["alpha one", "beta two"]);
    // Back while a row is still being written in.
    await caret(page, ids[0]!, 5);
    await page.goBack();
    await expect.poll(() => rows(page).then(all => all.length), { timeout: 10_000 }).toBe(2);
    await expect.poll(() => create(page).getAttribute("aria-disabled")).toBe("false");
    expect(await page.locator("[data-z77-prompter]").innerText()).not.toContain("Save your script");
  });
}, 90_000);

it("lets a Viewer export the saved script while only an author can set the shared baseline", async () => {
  await studio(["Alpha one."], async ({ h, open }) => {
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const path = `/authoring/projects/${h.projectId}/prompter-export`;
    const make = () => ({
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedRevision: saved.revision, expectedDigest: saved.digest, make: true }),
    });
    expect((await h.request(path, "viewer", make())).status).toBe(403);
    const viewer = await open("viewer", "&float=prompter");
    await create(viewer).click();
    await viewer.getByRole("button", { name: "Download prompter text" }).waitFor();
    expect((await h.db.query("SELECT 1 FROM stt_prompter_exports")).rows).toEqual([]);
    expect((await h.request(path, "editor", make())).status).toBe(200);
    expect((await h.db.query("SELECT created_by FROM stt_prompter_exports")).rows)
      .toEqual([{ created_by: h.actors.editor!.principalId }]);
  });
}, 90_000);

it("retries a lost Create response with the original export and timestamp", async () => {
  await studio(["Alpha one."], async ({ h, open }) => {
    const page = await open("owner", "&float=prompter");
    await page.evaluate(() => {
      const realFetch = window.fetch.bind(window);
      const log = [] as { request: unknown; receipt: unknown }[];
      Object.assign(window, { creationLog: log });
      window.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (typeof input === "string" && input.endsWith("/prompter-export") && typeof init?.body === "string") {
          const request = JSON.parse(init.body) as { make?: boolean };
          if (request.make && response.ok) {
            log.push({ request, receipt: await response.clone().json() });
            if (log.length === 1) throw new TypeError("Lost reply after the server saved the export");
          }
        }
        return response;
      };
    });
    await create(page).click();
    await page.getByText("Could not read the saved script.", { exact: false }).first().waitFor();
    await create(page).click();
    await page.getByRole("button", { name: "Download prompter text" }).waitFor();
    expect((await h.db.query("SELECT 1 FROM stt_prompter_exports")).rows).toHaveLength(1);
    const log = await page.evaluate(() => (window as unknown as { creationLog: { request: unknown; receipt: unknown }[] }).creationLog);
    expect(log).toHaveLength(2);
    expect(log[0]?.request).toMatchObject({ creationId: expect.any(String) as string });
    expect(log[1]).toEqual(log[0]);
  });
}, 90_000);

it("clears the visible count when another author makes a script at the same revision", async () => {
  await studio(["Alpha one."], async ({ h, rows: ids, open }) => {
    const [owner, editor] = await Promise.all([open("owner", "&float=prompter"), open("editor")]);
    const badge = owner.locator("[data-prompter-btn] [data-prompter-count]");
    const download = (page: Page) => page.getByRole("button", { name: "Download prompter text" });
    await create(owner).click();
    await download(owner).waitFor();
    await owner.getByRole("button", { name: "← Back to script" }).click();
    await caret(owner, ids[0]!, 6, 9);
    await owner.keyboard.insertText("two");
    await expect.poll(() => badge.textContent(), { timeout: 10_000 }).toBe("1");
    const revision = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).revision;
    const before = await revision();
    await editor.locator("[data-prompter-btn]").click();
    await expect.poll(() => rows(editor)).toEqual(["OC Alpha two."]);
    await create(editor).click();
    await download(editor).waitFor();
    expect(await revision()).toBe(before);
    await expect.poll(() => badge.count(), { timeout: 12_000 }).toBe(0);
  });
}, 90_000);

it("keeps full exports and updates the toolbar when words change, are typed back, or are deleted", async () => {
  await studio(["Alpha one.", "Beta two."], async ({ h, rows: ids, open }) => {
    const page = await open("owner");
    const prompter = page.locator("[data-prompter-btn]");
    const badge = prompter.locator("[data-prompter-count]");
    const tooltip = prompter.getByRole("tooltip");
    const back = page.getByRole("button", { name: "← Back to script" });
    const copy = page.getByRole("button", { name: "Copy prompter text" });
    const history = async () => (await h.db.query<{
      created_at: Date; snapshot: { scope: string; text: string; lines: { rowId: string }[] };
    }>("SELECT created_at,snapshot FROM stt_prompter_exports ORDER BY sequence")).rows;
    await prompter.click();
    await expect.poll(() => rows(page).then(all => all.length), { timeout: 10_000 }).toBe(2);
    expect(await history()).toEqual([]);
    await create(page).click();
    await copy.waitFor();
    const [first] = await history();
    expect(first?.created_at).toBeInstanceOf(Date);
    expect(first?.snapshot).toMatchObject({ scope: "full", text: "[OC] Alpha one.\n\nBeta two.\n" });
    expect(first?.snapshot.lines.map(line => line.rowId)).toEqual(ids);
    await back.click();

    await caret(page, ids[0]!, 6, 9);
    await page.keyboard.insertText("six");
    await expect.poll(() => badge.textContent(), { timeout: 10_000 }).toBe("1");
    await prompter.hover();
    expect(await tooltip.innerText()).toContain("1 line has changed since the last script");
    await page.mouse.move(0, 0);
    await prompter.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    expect(await tooltip.isVisible()).toBe(true);
    expect(await prompter.getAttribute("aria-describedby")).toBe(await tooltip.getAttribute("id"));

    await caret(page, ids[0]!, 6, 9);
    await page.keyboard.insertText("one");
    await expect.poll(() => badge.count(), { timeout: 10_000 }).toBe(0);
    expect(await savedTexts(h)).toEqual(["Alpha one.", "Beta two."]);
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(),
      document: { ...saved.document, activeDraft: { ...saved.document.activeDraft, blocks: saved.document.activeDraft.blocks.slice(0, 1) } },
    });
    await page.reload();
    await expect.poll(() => badge.textContent(), { timeout: 10_000 }).toBe("1");
    await prompter.click();
    await expect.poll(() => create(page).getAttribute("aria-disabled")).toBe("false");
    await create(page).click();
    await copy.waitFor();
    await back.click();
    await expect.poll(() => badge.count(), { timeout: 10_000 }).toBe(0);
    const exports = await history();
    expect(exports).toHaveLength(2);
    expect(exports[0]).toEqual(first);
    expect(exports[1]?.snapshot.lines.map(line => line.rowId)).toEqual(ids.slice(0, 1));
  });
}, 90_000);
