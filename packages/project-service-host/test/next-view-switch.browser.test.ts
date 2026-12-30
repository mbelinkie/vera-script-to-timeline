import { randomUUID } from "node:crypto";
import type { Page, Request } from "playwright";
import { expect, it } from "vitest";
import { caret, place, prose, savedTexts, shows, status, shareStudio, studio, texts } from "./next-live-studio.js";

const sharedStudio = shareStudio();

// #1982: Library, Stash, Comments, History and Sort rows open in place, by mouse and keyboard,
// for two signed-in people with the same script open.
const row2 = "#next-z11-row2 ";
const buttons = { library: "[data-foot-btn]", stash: "[data-stash-btn]", comments: "[data-cmt-view-btn]", sort: "[data-otosort]", back: "[data-oback]" };
type View = keyof typeof buttons;
const many = Array.from({ length: 60 }, (_, i) => `row ${i} with a few words in it`);
const ready = (page: Page) => page.locator('#next-frame[data-state="ready"]').waitFor();
const top = (page: Page) => page.locator("#next-page-scroller").evaluate(node => node.scrollTop);
const scrollTo = (page: Page, y: number) => page.locator("#next-page-scroller").evaluate((node, y) => { node.scrollTop = y; }, y);
const query = (page: Page) => Object.fromEntries([...new URL(page.url()).searchParams].filter(([key]) => key !== "project"));
const focused = (page: Page) => page.evaluate(() => document.activeElement === document.body ? "body" :
  document.activeElement!.getAttributeNames().filter(name => name.startsWith("data-")).join(" "));
/** Whether the control in focus shows the design's ring: after a key press, never after a mouse press. */
const ringed = (page: Page) => page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle === "solid");
/** Everything that would mean the page was loaded again. */
function navigations(page: Page) {
  const seen: string[] = [];
  page.on("request", request => { if (request.isNavigationRequest()) seen.push(request.url()); });
  page.on("dialog", dialog => { seen.push("dialog: " + dialog.type()); void dialog.accept(); });
  return seen;
}
async function go(page: Page, view: View, key?: "Enter" | "Space") {
  const button = page.locator(row2 + buttons[view]);
  if (key) await button.press(key); else await button.click();
  await page.locator(row2 + (view === "sort" ? buttons.back : view === "back" ? buttons.sort : buttons[view] + '[aria-pressed="true"]')).waitFor();
  await ready(page);
}

it.each([undefined, "Enter", "Space"] as const)("switches panels, Sorting and back without a page load, keeping the place in the script (%s)", async key => {
  await studio(many, async ({ open }) => {
    const page = await open("owner"), seen = navigations(page);
    await scrollTo(page, 1500);
    const at = await top(page);
    expect(at).toBeGreaterThan(1000);
    for (const view of ["stash", "comments", "library"] as const) {
      await go(page, view, key);
      expect(await top(page)).toBe(at);
      expect(query(page)).toEqual(view === "library" ? {} : { panel: view });
      expect(await page.locator("#next-side-panel [data-fpanel]").count()).toBe(view === "library" ? 1 : 0);
      expect(await focused(page)).not.toBe("body");
      expect(await ringed(page)).toBe(!!key);
    }
    await go(page, "sort", key);
    expect(query(page)).toEqual({ "z56-state": "sorting" });
    expect(await page.locator("[data-orow]").count()).toBe(many.length);
    expect(await focused(page)).toContain("data-oback");
    expect(await ringed(page)).toBe(!!key);
    await scrollTo(page, 700);
    await go(page, "back", key);
    expect(await top(page)).toBe(at);
    expect(await focused(page)).toContain("data-otosort");
    expect(query(page)).toEqual({});
    expect(seen).toEqual([]);
    expect(await status(page)).toBe("");
  });
}, 90_000);

it("keeps the place in the script, and scrolling and typing, while a panel opened for the first time still reads", async () => {
  await sharedStudio(many, async ({ rows, open }) => {
    const page = await open("owner", "&panel=stash"), seen = navigations(page);
    await scrollTo(page, 1500);
    const at = await top(page);
    // Hold what the Library reads once it is on the page, not what is read before it is shown.
    let release = () => {}, holding = 0;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\/authoring\/research\//u, async route => {
      if (await page.locator("#next-side-panel [data-fpanel]").count()) { holding++; await held; }
      await route.continue();
    });
    await page.locator(row2 + buttons.library).click();
    await page.locator(row2 + buttons.library + '[aria-pressed="true"]').waitFor();
    await expect.poll(() => holding).toBeGreaterThan(0);
    await expect.poll(() => top(page), { timeout: 3_000 }).toBe(at);
    // The writer goes on: neither is undone when the reads arrive.
    await scrollTo(page, 0);
    await caret(page, rows[0]!, 5);
    await page.keyboard.type("!");
    await expect.poll(async () => (await texts(page))[0]).toBe("row 0! with a few words in it");
    await scrollTo(page, 700);
    release();
    await ready(page);
    expect([await top(page), (await texts(page))[0], seen]).toEqual([700, "row 0! with a few words in it", []]);
  });
}, 60_000);

it("opens and saves the script while Research startup requests never answer", async () => {
  await sharedStudio(["Opening words"], async ({ h, rows, open }) => {
    let sawResearch!: (page: Page) => void;
    const requested = new Promise<Page>(resolve => { sawResearch = resolve; });
    const opening = open("owner", "", async page => {
      page.setDefaultTimeout(60_000);
      await page.route("**/authoring/research/**", () => { sawResearch(page); });
    });
    const page = await Promise.race([requested, opening.then(() => { throw Error("No Research request was held"); })]);
    const row = prose(page, rows[0]!);
    await row.waitFor({ timeout: 5_000 });
    expect(await row.innerText()).toBe("Opening words");
    expect(await status(page)).toBe("");
    await caret(page, rows[0]!, 13);
    await page.keyboard.type(" here");
    await expect.poll(() => savedTexts(h), { timeout: 5_000 }).toEqual(["Opening words here"]);
    await page.locator(row2 + "[data-r32hist-btn]").click({ timeout: 5_000 });
    await page.locator("[data-z62-history]").waitFor({ timeout: 5_000 });
    await page.locator("[data-fp-count]").filter({ hasText: /^Library count unavailable$/u }).waitFor({ timeout: 50_000 });
    await opening;
    expect(await row.innerText()).toBe("Opening words here");
  });
}, 90_000);

it("keeps the writer’s selection when the held Library reads finish", async () => {
  await studio(["Opening words"], async ({ rows, open }) => {
    let release!: () => void, sawResearch!: (page: Page) => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const requested = new Promise<Page>(resolve => { sawResearch = resolve; });
    const opening = open("owner", "", async page => {
      await page.route("**/authoring/research/**", async route => {
        sawResearch(page);
        await held;
        await route.fulfill({ status: 403 });
      });
    });
    const page = await Promise.race([requested, opening.then(() => { throw Error("No Research request was held"); })]);
    const row = rows[0]!;
    await caret(page, row, 0, 7);
    expect(await place(page)).toEqual([row, 0, 7]);
    release();
    await page.locator("[data-fp-count]").filter({ hasText: /^Library count unavailable$/u }).waitFor();
    await opening;
    await expect.poll(() => place(page)).toEqual([row, 0, 7]);
  });
}, 30_000);

it("closes the side panel and opens it again in place, giving the script its room (#2061)", async () => {
  await studio(many, async ({ open }) => {
    const page = await open("owner", "&panel=stash&stash-view=script"), seen = navigations(page);
    const width = async () => (await page.locator("#next-page-scroller").boundingBox())!.width;
    const panel = page.locator("#next-side-panel"), divider = page.locator("#next-body-row > [data-stdiv]");
    await scrollTo(page, 900);
    const [at, narrow] = [await top(page), await width()];
    const close = async () => {
      await panel.locator("[data-cmt-side-close]").click();
      await expect.poll(() => panel.isVisible()).toBe(false);
      await ready(page);
      expect(query(page)).toEqual({ panel: "closed", "stash-view": "script" });
      expect(await divider.isVisible()).toBe(false);
      expect(await width()).toBeGreaterThan(narrow);
      expect(await top(page)).toBe(at);
      expect(await focused(page)).toContain("data-stash-btn");
    };
    await close();
    await go(page, "stash");
    expect([await panel.isVisible(), await divider.isVisible(), await width(), await top(page)]).toEqual([true, true, narrow, at]);
    await close();
    await page.goBack();
    await expect.poll(() => panel.isVisible()).toBe(true);
    await ready(page);
    expect(await width()).toBe(narrow);
    expect(seen).toEqual([]);
  });
}, 90_000);

it("closes Library, regular Stash and Comments in place by keyboard and pointer (#2227)", async () => {
  await studio(many, async ({ open }) => {
    const page = await open("owner"), seen = navigations(page);
    const panel = page.locator("#next-side-panel");
    const close = panel.locator("[data-cmt-side-close]");
    await scrollTo(page, 900);
    const at = await top(page);
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      const start = await top(page);
      expect(start).toBeGreaterThan(0);
      for (const view of ["library", "stash", "comments"] as const) {
        await go(page, view);
        const narrow = (await page.locator("#next-page-scroller").boundingBox())!.width;
        if (viewport.width === 1280) await close.press("Enter"); else await close.click();
        await expect.poll(() => panel.isVisible()).toBe(false);
        await ready(page);
        expect(query(page)).toEqual({ panel: "closed" });
        expect(await focused(page)).toContain(buttons[view].slice(1, -1));
        expect((await page.locator("#next-page-scroller").boundingBox())!.width).toBeGreaterThan(narrow);
        expect(await top(page)).toBe(start);
        await go(page, view);
        expect(await top(page)).toBe(start);
      }
    }
    expect(at).toBeGreaterThan(0);
    expect(seen).toEqual([]);
  });
}, 90_000);

it("opens History in place, and Back, Forward and reload show the view the address names", async () => {
  await studio(many, async ({ open }) => {
    const page = await open("owner"), seen = navigations(page);
    await scrollTo(page, 900);
    const at = await top(page);
    await go(page, "stash");
    await page.locator(row2 + "[data-r32hist-btn]").click();
    await page.locator("[data-z62-history]").waitFor();
    await ready(page);
    expect(query(page)).toEqual({ panel: "stash", float: "history" });
    expect(await top(page)).toBe(at);
    await go(page, "comments");
    expect(await page.locator("[data-z62-history]").count()).toBe(1);
    // From the keyboard, focus goes into History and comes back to its button.
    await page.locator("[data-z62-history] [data-r32hist-close]").click();
    expect(query(page)).toEqual({ panel: "comments" });
    await page.locator(row2 + "[data-r32hist-btn]").press("Enter");
    await expect.poll(() => focused(page)).toContain("data-z62-history");
    await page.keyboard.press("Escape");
    expect(await focused(page)).toContain("data-r32hist-btn");
    expect(await page.locator("[data-z62-history]").count()).toBe(0);
    await page.goBack();
    await expect.poll(() => query(page)).toEqual({ panel: "comments" });

    const shown = async (expected: Record<string, string>, panel: View) => {
      await expect.poll(() => query(page)).toEqual(expected);
      await page.locator(row2 + buttons[panel] + '[aria-pressed="true"]').waitFor();
      await ready(page);
      expect(await page.locator("[data-z62-history]").count()).toBe(expected.float ? 1 : 0);
      expect(await top(page)).toBe(at);
    };
    await page.goBack(); await shown({ panel: "stash", float: "history" }, "stash");
    await page.goBack(); await shown({ panel: "stash" }, "stash");
    await page.goBack(); await shown({}, "library");
    await page.goForward(); await shown({ panel: "stash" }, "stash");
    await page.goForward(); await shown({ panel: "stash", float: "history" }, "stash");
    expect(seen).toEqual([]);

    // Quick presses end on the last one.
    await page.goBack(); await page.goBack(); await shown({}, "library");
    await page.evaluate(row2 => { for (const name of ["[data-stash-btn]", "[data-cmt-view-btn]"]) document.querySelector<HTMLElement>(row2 + name)!.click(); }, row2);
    await shown({ panel: "comments" }, "comments");
    await page.goBack(); await shown({}, "library");

    await go(page, "sort");
    expect(seen).toEqual([]);
    await page.reload();
    await ready(page);
    expect(await page.locator("[data-orow]").count()).toBe(many.length);
    // The place in the script is still known after the reload.
    await go(page, "back");
    expect(await top(page)).toBe(at);
    expect(seen).toHaveLength(1);
  });
}, 120_000);

it("keeps an open History comparison while the panel beside it changes", async () => {
  await sharedStudio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const { revision } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.actors.owner!, { checkpointId, clientMutationId: randomUUID(), name: "First cut", sourceRevision: revision });
    const page = await open("owner"), seen = navigations(page);
    await caret(page, rows[0]!, 9);
    await page.keyboard.type(" changed");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one changed", "beta two"]);
    await page.locator(row2 + "[data-r32hist-btn]").click();
    await page.locator(`[data-r32cp-compare="${checkpointId}"]`).click();
    const comparison = page.locator("[data-z62-comparison] [data-z62-visual-host]");
    await expect.poll(() => comparison.innerText()).toContain("Current saved revision");
    for (const view of ["stash", "comments", "library"] as const) {
      // The wide comparison covers the tabs; the keyboard still reaches them.
      await go(page, view, "Enter");
      expect(await comparison.innerText()).toContain("Current saved revision");
    }
    expect([seen, await status(page)]).toEqual([[], ""]);
  });
}, 60_000);

it("keeps typing, Undo, the live connection and presence through every switch", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const sockets: string[] = [];
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    a.on("websocket", socket => sockets.push(socket.url()));
    a.on("request", request => { if (/live|ticket|presence/u.test(new URL(request.url()).pathname)) sockets.push(request.url()); });
    const people = (page: Page) => page.locator("#next-z10-header [data-r35pres-label]").textContent();
    expect(await people(b)).toContain("is present");
    await a.locator("#next-z10-header [data-r35pres-label]").evaluate(node => { (node as { kept?: boolean }).kept = true; });
    await caret(a, rows[0]!, 9);
    await a.keyboard.type(" typed");
    // Pressed at once, before the save.
    await go(a, "stash");
    await shows(b, ["alpha one typed", "beta two", "gamma three"]);
    await go(a, "comments");
    await caret(b, rows[1]!, 8);
    await b.keyboard.type(" theirs");
    await shows(a, ["alpha one typed", "beta two theirs", "gamma three"]);
    await go(a, "sort");
    await go(a, "back");
    await go(a, "library");
    await a.locator("[data-undo]").click();
    await shows(b, ["alpha one", "beta two theirs", "gamma three"]);
    // Browser Back from the script keeps the caret where it was.
    await go(a, "stash");
    await caret(a, rows[2]!, 5);
    await a.goBack();
    await a.locator(row2 + buttons.library + '[aria-pressed="true"]').waitFor();
    await ready(a);
    expect(await place(a)).toEqual([rows[2], 5, 5]);
    await a.keyboard.type("X");
    await shows(b, ["alpha one", "beta two theirs", "gammaX three"]);
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one", "beta two theirs", "gammaX three"]);
    expect(sockets).toEqual([]);
    // The other person still sees this one, and what they are doing now.
    await expect.poll(() => people(b)).toContain("edited row 3");
    expect(await a.locator("#next-z10-header [data-r35pres-label]").evaluate(node => (node as { kept?: boolean }).kept)).toBe(true);
  });
}, 90_000);

it("keeps words that are not saved yet through a switch, and saves them when the connection is back", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const page = await open("owner"), seen = navigations(page);
    await page.route("**/collaboration-ticket", route => route.abort());
    await page.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
    await caret(page, rows[0]!, 9);
    await page.keyboard.type(" unsaved");
    for (const view of ["stash", "comments", "library"] as const) {
      await page.locator(row2 + buttons[view]).click();
      await page.locator(row2 + buttons[view] + '[aria-pressed="true"]').waitFor();
      expect(await texts(page)).toEqual(["alpha one unsaved", "beta two"]);
    }
    expect(await savedTexts(h)).toEqual(["alpha one", "beta two"]);
    await page.unroute("**/collaboration-ticket");
    await expect.poll(() => savedTexts(h), { timeout: 30_000 }).toEqual(["alpha one unsaved", "beta two"]);
    expect(seen).toEqual([]);
  });
}, 60_000);

it("draws Sorting's rows only when the fonts that fit them have arrived, whatever the computer has installed", async () => {
  await sharedStudio(["alpha one", "beta two"], async ({ open }) => {
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const page = await open("owner", "", async page => {
      await page.route(/Inter-MediumItalic\.ttf/u, async route => { await held; await route.continue(); });
      // What the browser answers for a face it has not loaded, where Inter is also installed.
      await page.addInitScript(() => { document.fonts.check = () => true; });
    });
    await page.locator(row2 + buttons.sort).click();
    await page.locator(row2 + buttons.back).waitFor();
    await page.waitForTimeout(500);
    expect(await page.locator("[data-orow]").count()).toBe(0);
    release();
    await ready(page);
    expect(await page.locator("[data-orow]").count()).toBe(2);
  });
}, 60_000);

it("asks about pending Sorting before Back, a tab or the browser's Back leaves it, and never loads the page", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const page = await open("owner"), seen = navigations(page);
    const order = () => page.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
    const move = async (row: number, before: number) => {
      await page.locator(`[data-ohandle="${rows[row]!}"]`).click();
      await page.locator(`[data-z56-dialog] [data-before-row-id="${rows[before]!}"]`).click();
    };
    const question = page.locator("[data-z56-dialog]");
    await go(page, "sort");
    await move(2, 0);
    const sorted = [rows[2], rows[0], rows[1]];
    await expect.poll(order).toEqual(sorted);
    for (const leave of [() => page.locator(row2 + buttons.back).click(), () => page.locator(row2 + buttons.comments).click(),
      () => page.evaluate(() => { history.back(); })]) {
      await leave();
      await question.waitFor();
      expect(query(page)).toEqual({ "z56-state": "sorting" });
      await question.locator("[data-oreturn]").click();
      expect(await order()).toEqual(sorted);
    }
    // Asked again the moment the last question closes, it still asks.
    await page.locator(row2 + buttons.back).click();
    await question.waitFor();
    // The new question stands alone and answers at once, not only when the closed one has gone.
    expect(await page.evaluate(back => {
      const press = (selector: string) => { document.querySelector<HTMLElement>(selector)!.click(); };
      press("[data-z56-dialog] [data-oreturn]");
      press(back);
      const asked = document.querySelectorAll("[data-z56-dialog]").length;
      press("[data-z56-dialog][open] [data-oreturn]");
      return [asked, document.querySelectorAll("[data-z56-dialog][open]").length];
    }, row2 + buttons.back)).toEqual([1, 0]);
    await expect.poll(() => question.count()).toBe(0);
    // Accepted from the browser's Back, it goes back.
    await page.evaluate(() => { history.back(); });
    await question.locator("[data-oaccept]").click();
    await page.locator(row2 + buttons.sort).waitFor();
    await ready(page);
    expect(query(page)).toEqual({});
    await shows(page, ["gamma three", "alpha one", "beta two"]);
    await expect.poll(() => savedTexts(h)).toEqual(["gamma three", "alpha one", "beta two"]);

    // A second visit sorts again, from the new order.
    await go(page, "sort");
    expect(await order()).toEqual(sorted);
    await move(1, 2);
    await expect.poll(order).toEqual([rows[1], rows[2], rows[0]]);
    await page.locator(row2 + buttons.back).click();
    await question.locator("[data-odiscardall]").click();
    await page.locator(row2 + buttons.sort).waitFor();
    await ready(page);
    expect(await texts(page)).toEqual(["gamma three", "alpha one", "beta two"]);
    // Accepted from a tab, Sorting stays open on that panel and can go on.
    await go(page, "sort");
    await move(1, 2);
    await expect.poll(order).toEqual([rows[1], rows[2], rows[0]]);
    await page.locator(row2 + buttons.comments).click();
    await question.locator("[data-oaccept]").click();
    await page.locator(row2 + buttons.comments + '[aria-pressed="true"]').waitFor();
    await ready(page);
    expect(query(page)).toEqual({ "z56-state": "sorting", panel: "comments" });
    expect(await order()).toEqual([rows[1], rows[2], rows[0]]);
    await move(2, 1);
    await expect.poll(order).toEqual([rows[2], rows[1], rows[0]]);
    await page.locator("[data-oundo]").click();
    await expect.poll(order).toEqual([rows[1], rows[2], rows[0]]);
    await expect.poll(() => page.locator("[data-oundo]").getAttribute("aria-disabled")).toBe("true");
    await go(page, "back");
    // The accepted order is one step of the script's own Undo.
    await page.locator("[data-undo]").click();
    await shows(page, ["gamma three", "alpha one", "beta two"]);
    // The one native question was Discard's own.
    expect(seen).toEqual(["dialog: confirm"]);
    // The script can be typed in again.
    await caret(page, rows[0]!, 9);
    await page.keyboard.type("!");
    await expect.poll(() => savedTexts(h)).toEqual(["gamma three", "alpha one!", "beta two"]);
  });
}, 90_000);

it("adds no listeners or requests however often views are opened and closed", async () => {
  await sharedStudio(["alpha one", "beta two"], async ({ h, open }) => {
    const page = await open("owner");
    await page.addInitScript(() => {
      // Identify requests made by an interval tick without hiding reads made by view mounts.
      const browserWindow: Window = window;
      const schedule = browserWindow.setInterval.bind(browserWindow), send = window.fetch.bind(window);
      let intervalTick: string | undefined;
      browserWindow.setInterval = (handler: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (typeof handler !== "function" || delay !== 5_000) return schedule(handler, delay, ...args);
        let tick = 0;
        const timer = schedule(() => {
          intervalTick = timer + ":" + ++tick;
          try { Reflect.apply(handler, browserWindow, args); } finally { intervalTick = undefined; }
        }, delay);
        return timer;
      };
      window.fetch = (input, init) => {
        if (!intervalTick || typeof input !== "string" || !input.endsWith("/settings")) return send(input, init);
        const headers = new Headers(init?.headers);
        headers.set("X-Test-Interval-Tick", intervalTick);
        return send(input, { ...init, headers });
      };
      const live = new Map<string, number>();
      (window as unknown as { live: Map<string, number> }).live = live;
      const nameOf = (target: EventTarget) => target === window ? "window" : target === document ? "document" :
        target instanceof HTMLElement && (target.id === "next-frame" || target.id === "next-z11-row2" || target.id === "next-side-panel") ? target.id : null;
      const known = new WeakMap<EventTarget, Set<string>>(), ids = new WeakMap<object, number>();
      let next = 0;
      const idOf = (listener: object) => { if (!ids.has(listener)) ids.set(listener, ++next); return ids.get(listener)!; };
      // eslint-disable-next-line @typescript-eslint/unbound-method -- both are called with their own target below.
      const { addEventListener, removeEventListener } = EventTarget.prototype;
      const drop = (target: EventTarget, name: string, key: string) => { if (known.get(target)?.delete(key)) live.set(name, live.get(name)! - 1); };
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        const where = nameOf(this ?? window), signal = typeof options === "object" ? options?.signal : undefined;
        if (where && listener && !(typeof options === "object" && options?.once) && !signal?.aborted) {
          const name = where + " " + type, capture = typeof options === "object" ? !!options?.capture : !!options;
          const key = type + capture + idOf(listener), target = this ?? window;
          if (!known.has(target)) known.set(target, new Set());
          if (!known.get(target)!.has(key)) {
            known.get(target)!.add(key);
            live.set(name, (live.get(name) ?? 0) + 1);
            if (signal) addEventListener.call(signal, "abort", () => drop(target, name, key), { once: true });
          }
        }
        return addEventListener.call(this ?? window, type, listener, options);
      };
      EventTarget.prototype.removeEventListener = function (type, listener, options) {
        const target = this ?? window, where = nameOf(target);
        if (where && listener) drop(target, where + " " + type, type + (typeof options === "object" ? !!options?.capture : !!options) + idOf(listener));
        return removeEventListener.call(target, type, listener, options);
      };
    });
    await page.reload();
    await ready(page);
    // These reads are page-owned and can run at any point in a view switch.
    const buildDisplayRead = (request: Request) =>
      request.method() === "GET" && new URL(request.url()).pathname.endsWith("/builds/latest-display");
    const settingsUrl = h.origin + "/authoring/projects/" + h.projectId + "/settings";
    const presenterTick = (request: Request) => request.method() === "GET" && request.url() === settingsUrl
      ? request.headers()["x-test-interval-tick"] : undefined;
    const presenterReads: string[] = [];
    const requests: string[] = [];
    page.on("request", request => {
      const tick = presenterTick(request);
      if (tick) {
        presenterReads.push(tick);
        return;
      }
      const { pathname } = new URL(request.url());
      if (!/\/comments$|\/account$|\/research\/[^/]+\/projects$/u.test(pathname) && !buildDisplayRead(request)) {
        requests.push(request.method() + " " + pathname);
      }
    });
    const round = async () => {
      requests.length = 0;
      for (const view of ["stash", "comments", "sort", "back", "library"] as const) await go(page, view);
      await page.waitForTimeout(500);
      return { requests: [...requests].sort(), listeners: await page.evaluate(() =>
        Object.fromEntries([...(window as unknown as { live: Map<string, number> }).live].filter(([, count]) => count).sort())) };
    };
    await round();
    const second = await round();
    for (let i = 0; i < 4; i++) await round();
    expect(await round()).toEqual(second);
    expect(Object.keys(second.listeners).length).toBeGreaterThan(5);
    expect(second.requests.some(request => request.includes("library-counts"))).toBe(true);
    // Watch two of the page's scheduled notice reads. The closed Library stays quiet throughout.
    await go(page, "stash");
    const late: string[] = [];
    const notice = `GET ${h.origin}/authoring/account?build-requests=unread`;
    page.on("request", request => {
      if (!request.url().endsWith("/comments") && !buildDisplayRead(request) && !presenterTick(request)) {
        late.push(request.method() + " " + request.url());
      }
    });
    await expect.poll(() => late.filter(request => request === notice).length).toBe(2);
    expect(late).toEqual([notice, notice]);
    expect(presenterReads.length).toBeGreaterThanOrEqual(2);
    expect(new Set(presenterReads).size).toBe(presenterReads.length);
    expect(new Set(presenterReads.map(tick => tick.split(":")[0])).size).toBe(1);
  });
}, 90_000);

it("keeps an unsent comment, a reply and an open edit while another panel is showing", async () => {
  await sharedStudio(["hello wide world", "second row"], async ({ rows, open }) => {
    const page = await open("owner"), seen = navigations(page);
    const start = async (from: number, to: number) => {
      await caret(page, rows[0]!, from, to);
      await prose(page, rows[0]!).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="comment"]').click();
    };
    const composer = page.locator("[data-cmt-composer]"), item = page.locator("[data-cmt-item]");
    // From the Library: Comments opens in place, on the chosen words.
    await start(6, 10);
    await composer.fill("About wide");
    expect(query(page)).toEqual({ panel: "comments" });
    // Another panel and back: the words come back with the comment, whatever is selected next.
    await go(page, "library");
    await go(page, "comments");
    await start(0, 5);
    expect(await composer.inputValue()).toBe("About wide");
    expect(await page.locator("[data-z58-discussion]").innerText()).toContain("Finish or discard this draft");
    await page.locator("[data-cmt-post]").click();
    await page.locator("[data-cmt-msg]", { hasText: "About wide" }).waitFor();

    await composer.fill("Not sent yet");
    await page.locator("[data-cmt-editbtn]").click();
    await page.locator("[data-cmt-edit]").fill("About wide, corrected");
    await go(page, "stash");
    await go(page, "comments");
    await item.click();
    expect(await composer.inputValue()).toBe("Not sent yet");
    expect(await page.locator("[data-cmt-edit]").inputValue()).toBe("About wide, corrected");
    expect(seen).toEqual([]);
    expect(await status(page)).toBe("");
  });
}, 90_000);

it("still opens panels in place, and Sorting by loading it, for an Editor whose live connection never opened", async () => {
  await studio(["hello wide world", "second row"], async ({ open }) => {
    const page = await open("editor");
    await page.route("**/collaboration-client.js", route => route.abort());
    await page.reload();
    await ready(page);
    expect(await page.locator("[data-prose][contenteditable=true]").count()).toBe(0);
    const seen = navigations(page);
    await go(page, "stash");
    await go(page, "library");
    await go(page, "comments");
    expect(seen).toEqual([]);
    await go(page, "sort");
    expect(await page.locator("[data-orow]").count()).toBe(2);
    await go(page, "back");
    expect(seen).toHaveLength(2);
  });
}, 60_000);

it.each(["viewer", "researcher"])("shows a %s the same as today, in place", async who => {
  await sharedStudio(many, async ({ h, open }) => {
    if (who === "researcher") await h.addResearcher();
    const page = await open(who), seen = navigations(page);
    await scrollTo(page, 1200);
    const at = await top(page);
    for (const key of [undefined, "Enter"] as const) {
      await go(page, "comments", key);
      expect(query(page)).toEqual({ panel: "comments" });
      expect(await page.locator("[data-r32ro-note]").count()).toBe(1);
      expect(await page.locator("[data-undo], [data-otosort], [data-cmt-stash]").count()).toBe(0);
      await go(page, "library", key);
      expect(await page.locator("[data-r32ro-note]").count()).toBe(1);
      expect(await top(page)).toBe(at);
    }
    expect(await page.locator("[data-prose][contenteditable=true]").count()).toBe(0);
    expect(seen).toEqual([]);
  });
}, 60_000);

it("switches in place at VERA's own address, which names the project in its path", async () => {
  await sharedStudio(many, async ({ h, open }) => {
    const page = await open("owner"), own = `${h.origin}/p/${h.projectId}/authoring`;
    // Research serves this same page there.
    await page.route(url => url.pathname === `/p/${h.projectId}/authoring`, async route =>
      route.fulfill({ response: await route.fetch({ url: h.origin + "/next/" }) }));
    await page.goto(own);
    await ready(page);
    const seen = navigations(page);
    await scrollTo(page, 1500);
    const at = await top(page);
    for (const view of ["stash", "comments", "library"] as const) {
      await go(page, view);
      expect(await top(page)).toBe(at);
      expect(page.url()).toBe(own + (view === "library" ? "" : "?panel=" + view));
    }
    await go(page, "sort");
    await go(page, "back");
    expect(await top(page)).toBe(at);
    await go(page, "stash");
    await page.goBack();
    await page.locator(row2 + buttons.library + '[aria-pressed="true"]').waitFor();
    await ready(page);
    expect([page.url(), await top(page), seen]).toEqual([own, at, []]);
  });
}, 90_000);

it.each(["post", "deletion"])("finishes a comment's %s that starts while the next panel is being read, and only then opens it", async what => {
  await sharedStudio(["hello wide world", "second row"], async ({ rows, open }) => {
    const page = await open("owner"), seen = navigations(page);
    await caret(page, rows[0]!, 6, 10);
    await prose(page, rows[0]!).dispatchEvent("mouseup");
    await page.locator('[data-cmt-selbtn="comment"]').click();
    await page.locator("[data-cmt-composer]").fill("About wide");
    if (what === "deletion") {
      await page.locator("[data-cmt-post]").click();
      await page.locator("[data-cmt-delbtn]").click();
    }
    // Hold the Library's own read, then the comment's answer.
    const held: Record<string, () => void> = {};
    const hold = (name: string, matches: (url: URL, method: string) => boolean) => page.route("**/*", async route => {
      if (held[name] || !matches(new URL(route.request().url()), route.request().method())) return route.fallback();
      await new Promise<void>(resolve => { held[name] = resolve; });
      return route.continue();
    });
    await hold("view", url => /research|library/u.test(url.pathname) && !url.pathname.endsWith(".js"));
    await hold("answer", (url, method) => method === "POST" && url.pathname.endsWith("/operations"));
    await page.locator(row2 + buttons.library).click();
    await expect.poll(() => !!held.view).toBe(true);
    await page.locator(what === "post" ? "[data-cmt-post]" : "[data-cmt-delok]").click();
    await expect.poll(() => !!held.answer).toBe(true);
    held.view!();
    await page.waitForTimeout(500);
    // The panel that asked is still there to hear the answer.
    expect(await page.locator("[data-z58-discussion]").count()).toBe(1);
    held.answer!();
    await page.locator(row2 + buttons.library + '[aria-pressed="true"]').waitFor();
    await ready(page);
    await go(page, "comments");
    // Posted once with no draft left to post again; or gone.
    expect(await page.locator("[data-cmt-item]").count()).toBe(what === "post" ? 1 : 0);
    if (what === "post") {
      await page.locator("[data-cmt-item]").click();
      expect(await page.locator("[data-cmt-composer]").inputValue()).toBe("");
    }
    expect([seen, await status(page)]).toEqual([[], ""]);
  });
}, 60_000);
