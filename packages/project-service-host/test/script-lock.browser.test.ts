import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, prose, savedTexts, shows, status, studio, type Studio } from "./next-live-studio.js";

// #2046 on the rebuilt screen: each person in their own Chromium, on the real host and database.
const named = () => accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
  { owner: "Dana Reyes", editor: "Alex Kim" });
const strip = (page: Page) => page.locator("#next-script-lock");
const box = (page: Page) => page.getByRole("checkbox", { name: "Lock script for Editors" });
const editable = (page: Page) => page.locator("#z20-script [data-prose][contenteditable]");
const says = (page: Page, words: string | null) => words === null
  ? expect.poll(() => strip(page).count(), { timeout: 5_000 }).toBe(0)
  : expect.poll(() => strip(page).getByRole("status").getAttribute("title"), { timeout: 5_000 }).toBe(words);
const lockedByDana = "Locked by Dana Reyes. You can read and comment.", unlocked = null;
/** Marks this page load, so a reload can't go unnoticed. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { sameLoad: boolean }).sameLoad = true; });
const sameLoad = (page: Page) => page.evaluate(() => (window as unknown as { sameLoad?: boolean }).sameLoad === true);
const lock = async ({ h }: Studio, locked: boolean) => {
  const response = await h.request(`/authoring/projects/${h.projectId}/script-lock`, "owner", { method: "PUT",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ locked }) });
  expect(response.status).toBe(200);
};
const cutNetwork = async (page: Page) => {
  await page.context().setOffline(true);
  await page.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
};

it("every role sees the lock go on and off without reloading, in the approved words", async () => {
  const h = await named();
  await h.addResearcher();
  await studio(["First row", "Second row"], async ({ open }) => {
    const [dana, alex, researcher, viewer] = [await open("owner"), await open("editor"), await open("researcher"), await open("viewer")];
    const everyone = [dana, alex, researcher, viewer];
    for (const page of everyone) await mark(page);
    expect(await box(dana).getAttribute("title")).toBe("Lock script for Editors");
    expect(await box(dana).isChecked()).toBe(false);
    await says(alex, unlocked);
    for (const page of [researcher, viewer]) expect(await strip(page).count()).toBe(0);
    for (const page of [alex, researcher, viewer]) expect(await page.getByRole("checkbox", { name: "Lock script" }).count()).toBe(0);

    await box(dana).check();
    for (const page of [alex, researcher, viewer]) await says(page, lockedByDana);
    await expect.poll(() => editable(alex).count()).toBe(0);
    expect(await box(dana).isChecked()).toBe(true);
    expect(await editable(dana).count()).toBe(2);

    // The Producer goes on writing, and everyone still reads it live.
    await caret(dana, (await dana.locator("[data-prose]").first().getAttribute("data-prose"))!, 9);
    await dana.keyboard.type(" by Dana");
    for (const page of everyone) await shows(page, ["First row by Dana", "Second row"]);

    await box(dana).focus();
    await dana.keyboard.press("Space");
    await says(alex, unlocked);
    await expect.poll(() => editable(alex).count()).toBe(2);
    for (const page of [researcher, viewer]) await expect.poll(() => strip(page).count()).toBe(0);
    expect(await dana.evaluate(() => document.activeElement?.matches("#next-script-lock input"))).toBe(true);
    for (const page of everyone) expect(await sameLoad(page)).toBe(true);

    await caret(alex, (await alex.locator("[data-prose]").nth(1).getAttribute("data-prose"))!, 10);
    await alex.keyboard.type(" by Alex");
    await shows(dana, ["First row by Dana", "Second row by Alex"]);
    // No third row: check both approved sizes and every role, with and without the lock.
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      for (const page of everyone) await page.setViewportSize(size);
      const geometry = (page: Page) => page.evaluate(() => {
        const nav = document.querySelector("#next-z10-header")!.parentElement!;
        const row = document.querySelector("#next-z11-row2 [data-topline2]")!;
        const control = document.querySelector("#next-script-lock");
        const bounds = row.getBoundingClientRect();
        return {
          inHeader: !control || row.contains(control),
          bodyGap: Math.round(document.querySelector("#next-body-row")!.getBoundingClientRect().top - nav.getBoundingClientRect().bottom),
          fits: [...row.children].every(child => {
            const rect = child.getBoundingClientRect();
            return rect.width === 0 || (rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 && rect.bottom <= bounds.bottom + 1);
          }),
        };
      });
      for (const page of everyone) await expect.poll(() => geometry(page)).toEqual({ inHeader: true, bodyGap: 0, fits: true });
      await box(dana).check();
      for (const page of [alex, researcher, viewer]) await says(page, lockedByDana);
      for (const page of everyone) await expect.poll(() => geometry(page)).toEqual({ inHeader: true, bodyGap: 0, fits: true });
      await box(dana).uncheck();
      for (const page of [alex, researcher, viewer]) await says(page, unlocked);
    }
  }, h);
}, 90_000);

it("reports failed lock and unlock in the header without moving the script", async () => {
  await studio(["First row"], async (s) => {
    const dana = await s.open("owner");
    const top = () => dana.locator("#next-body-row").evaluate(node => node.getBoundingClientRect().top);
    const original = await top();
    const fail = async (on: boolean) => {
      await dana.route("**/script-lock", route => route.request().method() === "PUT"
        ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.fallback());
      await box(dana).click();
      await expect.poll(() => strip(dana).getByRole("alert").innerText()).toBe(
        on ? "Couldn’t lock the script. Try again." : "Couldn’t unlock the script. Try again.");
      expect(await box(dana).isChecked()).toBe(!on);
      expect(await top()).toBe(original);
      expect(await strip(dana).evaluate(node => !!node.closest("#next-z11-row2"))).toBe(true);
      await dana.unroute("**/script-lock");
    };
    await fail(true);
    await lock(s, true);
    await expect.poll(() => box(dana).isChecked()).toBe(true);
    await fail(false);
  });
}, 60_000);

it("a locked script stays locked as an Editor opens another panel in place, and opens up again after", async () => {
  await studio(["First row", "Second row"], async (s) => {
    const alex = await s.open("editor");
    await mark(alex);
    await lock(s, true);
    await says(alex, "Locked by a Producer. You can read and comment.");
    for (const tab of ["[data-stash-btn]", "[data-cmt-view-btn]", "[data-foot-btn]"]) {
      await alex.locator(`#next-z11-row2 ${tab}`).click();
      await expect.poll(() => alex.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      expect(await editable(alex).count()).toBe(0);
      await says(alex, "Locked by a Producer. You can read and comment.");
      expect(await alex.locator("[data-otosort]").getAttribute("aria-disabled")).toBe("true");
    }
    await lock(s, false);
    await says(alex, unlocked);
    await expect.poll(() => editable(alex).count()).toBe(2);
    expect(await sameLoad(alex)).toBe(true);
  });
}, 90_000);

it("saves every key an Editor types while the lock is switched on", async () => {
  await studio(["Start:"], async (s) => {
    const { h, rows, open } = s;
    const alex = await open("editor");
    await caret(alex, rows[0]!, 6);
    let stop = false;
    const typing = (async () => { while (!stop) await alex.keyboard.type("abcdefghij", { delay: 4 }); })();
    await expect.poll(() => prose(alex, rows[0]!).innerText()).toContain("abcdefghijabcdefghij");
    await lock(s, true);
    const [atLock] = await savedTexts(h);
    await says(alex, "Locked by a Producer. You can read and comment.");
    stop = true;
    await typing;
    // What is on the Editor's screen is what was saved, up to the last key it took.
    await shows(alex, [atLock!]);
    expect(atLock).toMatch(/^Start:(?:abcdefghij){2,}a?b?c?d?e?f?g?h?i?j?$/u);
    expect(await savedTexts(h)).toEqual([atLock]);
    expect(await status(alex)).toBe("");
    expect(await alex.locator("[data-save-tone]").getAttribute("data-save-tone")).toBe("saved");
  });
}, 90_000);

it("saves a section name still being typed when the lock is switched on", async () => {
  await studio(["One", "Two"], async (s) => {
    const { h, open } = s;
    const alex = await open("editor");
    await alex.locator("[data-z20-gap-more]").first().dispatchEvent("click");
    await alex.getByRole("menuitem", { name: /Add section/u }).click();
    await alex.keyboard.type("Harbor at dawn");
    await lock(s, true);
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(document.activeDraft.blocks.flatMap(block => block.type === "section" ? [block.title] : [])).toEqual(["Harbor at dawn"]);
    await expect.poll(() => alex.locator("[data-secedit]").count()).toBe(0);
  });
}, 90_000);

it("keeps what an Editor typed offline to copy when it was locked meanwhile, and never says it was saved", async () => {
  await studio(["Kept words", "Untouched"], async (s) => {
    const { h, rows, open } = s;
    const dana = await open("owner"), alex = await open("editor");
    await cutNetwork(alex);
    await caret(alex, rows[0]!, 10);
    await alex.keyboard.type(" typed on the train");
    await expect.poll(() => alex.locator("[data-save-tone]").getAttribute("data-save-tone")).toBe("failed");
    await box(dana).check();
    await expect.poll(() => box(dana).isChecked()).toBe(true);
    await caret(dana, rows[1]!, 9);
    await dana.keyboard.type(" by Dana");
    // Every save label from the moment the connection returns.
    await alex.evaluate(() => {
      const seen: string[] = (window as unknown as { tones: string[] }).tones = [];
      const node = document.querySelector("[data-save-tone]")!;
      new MutationObserver(() => { seen.push(node.getAttribute("data-save-tone")!); }).observe(node, { attributes: true });
    });
    await alex.context().setOffline(false);
    await alex.evaluate(() => { window.dispatchEvent(new Event("online")); });
    await expect.poll(() => status(alex), { timeout: 40_000 }).toContain("Kept words typed on the train");
    expect(await status(alex)).toBe("The script was locked before this was saved. Copy it here: Kept words typed on the train");
    await says(alex, "Locked by a Producer. You can read and comment.");
    await shows(alex, ["Kept words", "Untouched by Dana"]);
    expect(await alex.evaluate(() => (window as unknown as { tones: string[] }).tones)).not.toContain("saved");
    expect(await alex.locator("[data-save-tone]").innerText()).not.toContain("Saved");

    // Unlocking sends nothing by itself; the words are still there to copy.
    await box(dana).uncheck();
    await says(alex, unlocked);
    await expect.poll(() => editable(alex).count()).toBe(2);
    expect(await status(alex)).toContain("Kept words typed on the train");
    expect(await savedTexts(h)).toEqual(["Kept words", "Untouched by Dana"]);
    await caret(alex, rows[1]!, 17);
    await alex.keyboard.type(", then Alex");
    await shows(dana, ["Kept words", "Untouched by Dana, then Alex"]);
  });
}, 120_000);

it("an Editor can read, open the panels and comment while it is locked, and edits nothing", async () => {
  const h = await named();
  const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const rows = [narration("Locked words here"), narration("And more")];
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: saved.revision, clientMutationId: randomUUID(),
    document: { ...saved.document, activeDraft: { ...saved.document.activeDraft, blocks: rows } } });
  await studio(["Locked words here", "And more"], async (s) => {
    await lock(s, true);
    const alex = await s.open("editor");
    await says(alex, lockedByDana);
    // Drawn locked from the start, with no editing controls to press.
    expect(await editable(alex).count()).toBe(0);
    for (const control of ["[data-rowmenu]", "[data-z20-gap-action]", "[data-addvis]"]) expect(await alex.locator("#z20-script " + control).count(), control).toBe(0);
    // Their own role is unchanged: they are an Editor of a locked script, not a Viewer.
    expect(await alex.locator("#next-z10-header [data-role-chip], #next-z10-header").first().innerText()).not.toContain("read only");
    // Undo and Sort rows stay where they are, say why, and do nothing.
    for (const button of ["[data-undo]", "[data-undomenu]", "[data-otosort]"]) {
      const control = alex.locator("#next-z11-row2 " + button);
      expect([await control.getAttribute("aria-disabled"), await control.getAttribute("title"),
        await control.getAttribute("data-z11-unwired")], button).toEqual(["true", "The script is locked", null]);
      await control.dispatchEvent("click");
    }
    expect(alex.url()).not.toContain("sorting");
    expect(await alex.locator("[data-undolist]").count()).toBe(0);
    await alex.evaluate((id) => {
      const node = document.querySelector(`[data-prose="${id}"]`)!;
      const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!;
      document.getSelection()!.setBaseAndExtent(text, 0, text, 6);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, s.rows[0]!);
    await alex.locator("[data-cmt-selbtn='comment']").click();
    await alex.locator("#next-side-panel textarea").first().fill("Should this say harbor?");
    await alex.locator("#next-side-panel").getByRole("button", { name: /^(?:Comment|Post|Add comment|Save)$/u }).first().click();
    await expect.poll(async () => JSON.stringify(await (await s.h.request(`/authoring/projects/${s.h.projectId}/comments`, "owner")).json()),
      { timeout: 10_000 }).toContain("Should this say harbor?");
    expect(await savedTexts(s.h)).toEqual(["Locked words here", "And more"]);
  }, h);
}, 90_000);

it("an Editor sorting rows when it is locked is told, keeps the order, and can accept it after the unlock", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async (s) => {
    const { h, rows, open } = s;
    const alex = await open("editor", "&z56-state=sorting");
    const order = () => alex.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
    await expect.poll(order).toEqual(rows);
    await says(alex, unlocked);
    await alex.locator(`[data-ohandle="${rows[2]!}"]`).click();
    await alex.locator(`[data-z56-dialog] [data-before-row-id="${rows[0]!}"]`).click();
    const sorted = [rows[2], rows[0], rows[1]];
    await expect.poll(order, { timeout: 15_000 }).toEqual(sorted);
    await lock(s, true);
    await says(alex, "Locked by a Producer. You can read and comment.");
    const accept = async () => {
      if (await alex.locator("[data-z56-dialog]").count() === 0) await alex.locator("[data-oback]").click();
      await alex.locator("[data-z56-dialog] [data-oaccept]").click();
    };
    await accept();
    await expect.poll(() => alex.locator("#next-frame").innerText()).toContain("The script is locked, so that change was not made.");
    expect(await order()).toEqual(sorted);
    expect(await savedTexts(h)).toEqual(["alpha one", "beta two", "gamma three"]);
    await lock(s, false);
    await says(alex, unlocked);
    await accept();
    await expect.poll(() => savedTexts(h), { timeout: 15_000 }).toEqual(["gamma three", "alpha one", "beta two"]);
  });
}, 90_000);

it("the classic editor follows the lock too, and keeps refused words to copy", async () => {
  await studio(["Classic row"], async (s) => {
    const { h, open } = s;
    const alex = await open("editor");
    await alex.goto(`${h.origin}/classic?project=${h.projectId}`);
    const row = alex.locator("[data-narration-editor]").first(), notice = alex.locator(".collaboration-panel__lock-notice");
    const synced = () => expect.poll(() => alex.locator(".collaboration-panel__sync").innerText(), { timeout: 40_000 }).toBe("Synced");
    await synced();
    await row.click();
    await alex.keyboard.press("End");
    await alex.keyboard.type(" typed");
    await lock(s, true);
    expect(await savedTexts(h)).toEqual(["Classic row typed"]);
    await expect.poll(() => notice.innerText()).toBe("Locked by a Producer. You can read and comment.");
    await expect.poll(() => row.count()).toBe(0);
    // Naming a saved version changes no words, so it still works here too.
    const history = alex.locator("#history-sidebar"), named = history.locator('[data-history-focus="name"]');
    await alex.locator("#open-history").click();
    await named.fill("Before the build");
    await named.press("Enter");
    await expect.poll(() => history.innerText()).toContain("Before the build");
    expect((await h.documents.listCheckpoints(h.projectId, h.actors.owner!)).checkpoints.map(({ name }) => name)).toEqual(["Before the build"]);
    // A write refused by the lock is not lost access: the page stays connected and goes on reading.
    await alex.route("**/checkpoints", (route) => route.request().method() === "POST"
      ? route.fulfill({ status: 403, json: { error: "script_locked" } }) : route.fallback());
    await named.fill("Refused");
    const refused = alex.waitForResponse((response) => response.status() === 403);
    await named.press("Enter");
    await refused;
    await alex.unroute("**/checkpoints");
    expect(await alex.locator("#account-notice").isVisible()).toBe(false);
    await alex.locator("#close-history").click();
    await lock(s, false);
    await expect.poll(() => row.count()).toBe(1);
    await synced();
    await cutNetwork(alex);
    await expect.poll(() => alex.locator(".collaboration-panel__sync").innerText()).toBe("Offline");
    await row.click();
    await alex.keyboard.press("End");
    await alex.keyboard.type(" offline");
    await expect.poll(() => alex.locator(".collaboration-panel__sync").innerText()).toBe("Offline · changes kept here");
    await lock(s, true);
    await alex.context().setOffline(false);
    await expect.poll(() => notice.innerText(), { timeout: 45_000 }).toBe("Locked by a Producer. You can read and comment. " +
      "The script was locked before this was saved. Copy it here: Classic row typed offline");
    expect(await savedTexts(h)).toEqual(["Classic row typed"]);
  });
}, 120_000);

/** The classic editor open on its own page, at the address it keeps after the DF-65 cutover. */
const classic = async ({ h, open }: Studio, who: string) => {
  const page = await open(who);
  await page.goto(`${h.origin}/classic?project=${h.projectId}`);
  await expect.poll(() => page.locator(".collaboration-panel__sync").innerText(), { timeout: 40_000 }).toBe("Synced");
  return page;
};

it("a Producer locks from the classic editor, and an Editor there can still resolve and reopen comments", async () => {
  await studio(["Classic row"], async (s) => {
    const { h, rows } = s, anchor = { kind: "block", blockId: rows[0]! };
    const { revision } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const added = await h.request(`/authoring/projects/${h.projectId}/comments/operations`, "owner", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedCommentRevision: 0, clientMutationId: randomUUID(),
        operation: { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Check this", mentionActorIds: [],
          anchor, anchorCapture: { projectId: h.projectId, documentRevision: revision, anchor } } }) });
    expect(added.status, await added.text()).toBe(200);
    const [dana, alex] = [await classic(s, "owner"), await classic(s, "editor")];
    await mark(alex);
    expect(await box(alex).count()).toBe(0);
    await box(dana).check();
    await expect.poll(() => alex.locator(".collaboration-panel__lock-notice").innerText()).toBe("Locked by a Producer. You can read and comment.");
    await expect.poll(() => alex.locator("[data-narration-editor]").count()).toBe(0);
    expect(await dana.locator("[data-narration-editor]").count()).toBe(1);
    expect(await box(dana).isChecked()).toBe(true);

    await alex.locator("#open-comments").click();
    const panel = alex.locator("#comments-panel");
    await panel.getByText("Check this").first().click();
    await panel.getByRole("button", { name: "Resolve", exact: true }).click();
    await panel.getByRole("button", { name: "Reopen", exact: true }).click();
    await panel.getByRole("button", { name: "Resolve", exact: true }).waitFor();

    await box(dana).uncheck();
    await expect.poll(() => alex.locator("[data-narration-editor]").count()).toBe(1);
    expect(await sameLoad(alex)).toBe(true);
  });
}, 120_000);

/** A Wall of Text, a section and a narration row: each has words typed in a field with its own Save button. */
const withDrafts = async (work: (s: Studio, wall: string) => Promise<void>) => {
  const h = await accountFixture(), wall = randomUUID();
  const saved = await h.documents.getDocument(h.projectId, h.actors.owner!), document = structuredClone(saved.document);
  document.activeDraft.blocks = [{ type: "section", id: randomUUID(), title: "Act I", orderKey: "a", version: 1 }, { ...narration("Row"), orderKey: "b" },
    { type: "visual_only", id: wall, orderKey: "c", version: 1, visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Old copy" }, audioPolicy: "mute" } }];
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
  await opened(h, (s) => work(s, wall));
};
const typeDrafts = async (page: Page, wall: string) => {
  await page.locator("#open-stash").click();
  await page.locator("#stash-note").fill("A note not added yet");
  const copy = page.locator(`[data-row-id="${wall}"] [data-wall-copy]`);
  await copy.locator("summary").click();
  await copy.locator("textarea").fill("New \"copy\"\nnot saved yet");
  // Last, because a click anywhere else cancels a rename.
  await page.getByRole("button", { name: /Section actions for/u }).click();
  await page.getByRole("menuitem", { name: "Rename section" }).click();
  await page.getByRole("textbox", { name: "Rename section title" }).fill("Act One");
};

it("the classic editor saves what is still in fields with their own Save button before the lock", async () => {
  await withDrafts(async (s, wall) => {
    const alex = await classic(s, "editor");
    await typeDrafts(alex, wall);
    await lock(s, true);
    const { document } = await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!);
    const words = JSON.stringify(document);
    for (const text of ["A note not added yet", "Act One", 'New "copy"\nnot saved yet'])
      expect(words, text).toContain(JSON.stringify(text).slice(1, -1));
    await expect.poll(() => alex.locator(".collaboration-panel__lock-notice").innerText()).toBe("Locked by a Producer. You can read and comment.");
  });
}, 120_000);

it("the classic editor hands back what was in those fields when the lock came while it was offline", async () => {
  await withDrafts(async (s, wall) => {
    const alex = await classic(s, "editor");
    await cutNetwork(alex);
    await expect.poll(() => alex.locator(".collaboration-panel__sync").innerText()).toBe("Offline");
    await typeDrafts(alex, wall);
    const before = JSON.stringify((await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!)).document);
    await lock(s, true);
    await alex.context().setOffline(false);
    const notice = alex.locator(".collaboration-panel__lock-notice");
    await expect.poll(() => notice.innerText(), { timeout: 45_000 }).toContain("The script was locked before this was saved. Copy it here:");
    for (const text of ["A note not added yet", "Act One", 'New "copy" not saved yet']) expect(await notice.innerText()).toContain(text);
    expect(JSON.stringify((await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!)).document)).toBe(before);
  });
}, 120_000);

/** Copy typed over the one Wall of Text card. */
const retype = async (page: Page, wall: string, text: string) => {
  const copy = page.locator(`[data-row-id="${wall}"] [data-wall-copy]`);
  await copy.locator("summary").click();
  await copy.locator("textarea").fill(text);
};
const savedCopy = async (h: Studio["h"]) => {
  const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const card = document.activeDraft.blocks.find((block) => block.type === "visual_only");
  return card?.type === "visual_only" && card.payload.kind === "visual" && card.payload.source.kind === "wall_of_text" ? card.payload.source.text : null;
};

it("the classic editor saves cleared Wall of Text copy before the lock, as its Save button would", async () => {
  await withDrafts(async (s, wall) => {
    const alex = await classic(s, "editor");
    await retype(alex, wall, "");
    await lock(s, true);
    expect(await savedCopy(s.h)).toBe("");
    await expect.poll(() => alex.locator(".collaboration-panel__lock-notice").innerText()).toBe("Locked by a Producer. You can read and comment.");
  });
}, 120_000);

it("the classic editor saves copy that matches words already in the script, and does not call it lost", async () => {
  await withDrafts(async (s, wall) => {
    const alex = await classic(s, "editor");
    await retype(alex, wall, "Row");
    await lock(s, true);
    expect(await savedCopy(s.h)).toBe("Row");
    await expect.poll(() => alex.locator(".collaboration-panel__lock-notice").innerText()).toBe("Locked by a Producer. You can read and comment.");
  });
}, 120_000);

it("the classic editor hands back refused copy even when the same words are elsewhere in the script", async () => {
  await withDrafts(async (s, wall) => {
    const alex = await classic(s, "editor");
    await cutNetwork(alex);
    await expect.poll(() => alex.locator(".collaboration-panel__sync").innerText()).toBe("Offline");
    await retype(alex, wall, "Row");
    await lock(s, true);
    await alex.context().setOffline(false);
    await expect.poll(() => alex.locator(".collaboration-panel__lock-notice").innerText(), { timeout: 45_000 })
      .toBe("Locked by a Producer. You can read and comment. The script was locked before this was saved. Copy it here: Row");
    expect(await savedCopy(s.h)).toBe("Old copy");
  });
}, 120_000);

it("saves both halves of a quote box, though saving the first redraws the second", async () => {
  await studio(["Classic row"], async (s) => {
    const page = await classic(s, "editor");
    await page.route("**/quote-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: `
      import { trackTypedDrafts } from "/typed-drafts.js";
      const root = document.body.appendChild(document.createElement("div")), saved = ["Old words", "Old citation"];
      const all = name => [...root.querySelectorAll(name)];
      const draw = () => {
        root.innerHTML = '<figure data-overlay-id="q"><details open class="visual-card__quote-editor">' +
          "<label><textarea></textarea></label><button></button>".repeat(2) + "</details></figure>";
        all("textarea").forEach((field, i) => { field.value = saved[i]; });
        all("button").forEach((button, i) => { button.onclick = () => { saved[i] = all("textarea")[i].value; draw(); }; });
      };
      draw();
      const drafts = trackTypedDrafts([root], () => saved);
      all("textarea").forEach((field, i) => {
        field.focus(); field.value = ["New words", "New citation"][i]; field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await drafts.save(async () => true);
      root.remove();
      window.savedQuote = saved;` }));
    await page.addScriptTag({ type: "module", url: "/quote-test.js" });
    await expect.poll(() => page.evaluate(() => (window as unknown as { savedQuote?: string[] }).savedQuote)).toEqual(["New words", "New citation"]);
  });
}, 60_000);

it("counts words as saved only when the row they were typed in gained them", async () => {
  await studio(["Classic row"], async (s) => {
    const page = await classic(s, "editor");
    await page.route("**/draft-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: `
      import { trackTypedDrafts } from "/typed-drafts.js";
      const handedBack = savedIn => {
        const root = document.body.appendChild(document.createElement("div"));
        const rows = [{ id: "typed-in", text: "Old" }, { id: "elsewhere", text: "Old" }];
        root.innerHTML = '<div data-row-id="typed-in"><textarea>Old</textarea></div>';
        const drafts = trackTypedDrafts([root], () => ({ rows })), field = root.querySelector("textarea");
        field.focus(); field.value = "New"; field.dispatchEvent(new Event("input", { bubbles: true }));
        drafts.hold();
        root.remove();
        rows.find(row => row.id === savedIn).text = "New";
        return drafts.unsaved();
      };
      window.handedBack = [handedBack("typed-in"), handedBack("elsewhere")];` }));
    await page.addScriptTag({ type: "module", url: "/draft-test.js" });
    await expect.poll(() => page.evaluate(() => (window as unknown as { handedBack?: string[][] }).handedBack)).toEqual([[], ["New"]]);
  });
}, 60_000);

it("recognizes a save before the lock even when the field has not redrawn yet", async () => {
  await studio(["Classic row"], async (s) => {
    const page = await classic(s, "editor");
    await page.route("**/draft-save-test.js", (route) => route.fulfill({ contentType: "text/javascript", body: `
      import { trackTypedDrafts } from "/typed-drafts.js";
      const root = document.body.appendChild(document.createElement("div"));
      root.innerHTML = '<form data-row-id="row"><textarea>Old</textarea></form>';
      const row = { id: "row", text: "Old" }, field = root.querySelector("textarea");
      const drafts = trackTypedDrafts([root], () => ({ row }));
      root.querySelector("form").addEventListener("submit", event => {
        event.preventDefault();
        row.text = field.value;
        // The save was acknowledged while the editor still showed the old form.
        drafts.release();
      });
      field.focus();
      field.value = "New";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await drafts.save(async () => true);
      window.handedBack = drafts.unsaved();
      root.remove();` }));
    await page.addScriptTag({ type: "module", url: "/draft-save-test.js" });
    await expect.poll(() => page.evaluate(() => (window as unknown as { handedBack?: string[] }).handedBack)).toEqual([]);
  });
}, 60_000);
