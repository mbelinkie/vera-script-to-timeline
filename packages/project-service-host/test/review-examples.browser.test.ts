import { chromium, type Browser, type Page } from "playwright";
import type { Server } from "node:http";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { examples } from "./review-pilot/examples.js";
import { bank, base, camera, clip, cutaway, five, follow, id, narration, ORDER, rows, TEXT, type Row } from "./review-pilot/harbor.js";
import { directionsOf, KEYS, review, startReviewPilot } from "./review-pilot/server.js";
import { states } from "./review-pilot/r14.js";

type Status = { kind: string; status: string };
const module = async (name: string): Promise<unknown> => import(new URL(`../browser/next/${name}.js`, import.meta.url).href);
const { reviewChange, reviewSides } = await module("review-marks") as { reviewSides: (change: object, direction: string) => { sides: Record<string, { structure: { kind: string } | null; marks: { kind: string }[] }> }; reviewChange: (older: ScriptDocumentV2, newer: ScriptDocumentV2, known?: { moved?: string[] }) => { marks: object[]; structure: object | null } };
const { reviewStatus, reviewTotals } = await module("review-wording") as {
  reviewStatus: (direction: string, answer: string | boolean | null, text: object) => Status;
  reviewTotals: (direction: string, states: Status[], text?: { version?: number }) => { ready: boolean; sub: string } };

let browser: Browser, server: Server, origin: string;
beforeAll(async () => {
  ({ origin, server } = await startReviewPilot());
  browser = await chromium.launch(process.platform === "darwin" ? { channel: "chrome" } : {});
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const sizes = { "1280": [1280, 800], "1024": [1024, 768] } as const;
async function open(example: string, direction = "inbound", state = "", size: keyof typeof sizes = "1280"): Promise<Page> {
  const [width, height] = sizes[size];
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(20_000);
  await page.goto(`${origin}/?${new URLSearchParams({ example, direction, ...(state ? { state } : {}) }).toString()}`);
  await page.locator('#next-frame[data-state="ready"], body[data-failed]').first().waitFor();
  expect(await page.evaluate(() => document.body.dataset.failed ?? "")).toBe("");
  return page;
}
const settled = (page: Page) => page.evaluate(() => (window as unknown as { review: { settled(): Promise<void> } }).review.settled());
const view = async (page: Page, surface: string) => { await page.getByRole("tab", { name: surface }).click(); await settled(page); };
// Every mark on screen with the visual, heading or bed it belongs to, and every sealed copy of something old.
const drawn = (page: Page) => page.evaluate(() => {
  const short = (value: string | null | undefined) => value?.replace(/^00000000-0000-4000-8000-0*/u, "").replace(/-0+:/u, ":") ?? "";
  const root = document.querySelector("#review-stage #z20-script")!;
  const marks = [...root.querySelectorAll("[data-review-mark]")].map(node => {
    const kind = node.getAttribute("data-review-mark");
    const words = kind === "words" || kind === "cut" ? node.textContent.trim() : "";
    const owner = node.closest("[data-next-card-slot]")?.getAttribute("data-next-card-slot") ?? node.getAttribute("data-z22-slot") ?? node.getAttribute("data-z34-cap");
    return `${kind} ${words || (owner ? short(owner) : "")}`.trim();
  });
  const frames = [...root.querySelectorAll("[data-review-tone]:not(.review-badge):not(.review-band-header)")].map(node => `${node.getAttribute("data-review-tone")} row ${short(node.getAttribute("data-z20-block"))}`);
  const old = [...root.querySelectorAll("[data-review-old]")].filter(node => node.parentElement === root || node.matches(".review-old-cards")).map(node => {
    const shadow = node.querySelector(".review-old-rows")!.shadowRoot!;
    const cards = [...shadow.querySelectorAll("[data-review-gone]")].map(card => short(card.getAttribute("data-next-card-slot")));
    return `old ${node.getAttribute("data-review-old")} ${(cards.length ? cards : [...shadow.querySelectorAll("[data-z20-block]")].map(row => short(row.getAttribute("data-z20-block")))).join(",")}`;
  });
  return [...marks, ...frames, ...old].sort();
});

// What each example marks on its newer side. Numbers are the sample's own row and visual ids.
const NEWER: Record<string, string[]> = {
  C01: ["frame 181"],
  C02: ["edge 82", "time 82", "cut beneath the surface"],
  C03a: ["edge 62", "time 62", "chip 67"],
  C03b: ["overlay-edge 132"],
  C04: ["added row 4"],
  C06: ["new row 11", "new row 12", "new row 13", "old moved 11,12,13"],
  C08: ["card 31", "edge 31", "edge 31", "time 31", "old removed 31"],
  C10: ["clear-card 9022", "overlay-edge 9022", "overlay-edge 9022"],
  C11: ["old removed 72"],
  C12: ["clear-card 85", "overlay-edge 85", "overlay-edge 85", "new row 8"],
  C13: ["card 62", "edge 62", "edge 62", "time 62", "old removed 62", "card 72", "edge 72", "edge 72", "time 72", "old removed 72"],
  C14: ["card 214", "old removed 212,213"],
  C15a: ["music", "edge", "edge"],
  C15b: ["music-removed", "removed-edge", "removed-edge"],
  C15c: ["music", "edge", "edge", "music-removed", "removed-edge", "removed-edge"],
  C16: ["music-changed"],
  C18: ["edge 62", "edge 62", "chip 67"],
  I01: ["card 92", "edge 92", "edge 92", "time 92", "edge 91", "time 91", "card 103", "edge 103", "edge 103", "time 103", "edge 101", "neutral row 9", "neutral row 3001", "neutral row 10"],
  I02: ["card 86", "edge 86", "edge 86", "time 86", "old dormant 81,84,82,83"],
  I03: ["card 173", "edge 173", "edge 173", "time 173"],
  I08: ["overlay-edge 132"],
  O03: ["words words that are"],
  O05: ["added row 21"],
  O07a: ["old removed 3002"],
  O07b: ["section"],
  O07c: ["section", "old moved 3003"],
};
const OLDER: Record<string, string[]> = { C12: ["neutral row 8", "neutral row 9"] };
const sorted = (list: string[]) => [...list].sort();
const editing = '[contenteditable="true"], [draggable="true"], [data-rowmenu], [data-vmore], [data-secmore], [data-addvisual], [data-cmt-addrow]';
const fits = (page: Page) => page.locator(".review-scroller").evaluate(node => node.scrollWidth <= node.clientWidth);

describe("the remaining r14 review examples on the live script rows", () => {
  it("covers every example r14 lists", () => {
    const single = Object.keys(NEWER), special = ["C05", "C07", "C09", "C17a", "C17b", "I07", "O01a", "O01b", "O02", "O08", "O09", "O10", "CR-I", "CR-O"];
    expect(sorted([...single, ...special])).toEqual(sorted(KEYS));
  });

  it.concurrent.each(Object.keys(NEWER))("%s marks only the newer side, in each direction and size", async example => {
    for (const direction of directionsOf(example)) for (const size of ["1280", "1024"] as const) {
      const page = await open(example, direction, "", size), [newer, older] = direction === "inbound" ? ["RESOLVE", "SCRIPT"] as const : ["SCRIPT", "RESOLVE"] as const;
      expect(await drawn(page), `${direction} ${size}`).toEqual(sorted(NEWER[example]!));
      expect(await fits(page)).toBe(true);
      expect(await page.locator("#review-stage").locator(editing).count()).toBe(0);
      const repeated = await page.evaluate(() => { const ids = [...document.querySelectorAll("[id]")].map(node => node.id); return ids.filter((value, index) => ids.indexOf(value) !== index); });
      expect(repeated).toEqual([]);
      if (size === "1280") {
        await view(page, older);
        expect(await drawn(page)).toEqual(OLDER[example] ?? []);
        await view(page, newer);
        expect(await drawn(page)).toEqual(sorted(NEWER[example]!));
      }
      await page.close();
    }
  }, 90_000);

  it.concurrent("says where a new row has no counterpart, in each direction", async () => {
    for (const [direction, older, line] of [["inbound", "SCRIPT", "No equivalent row in the current script."], ["outbound", "RESOLVE", "No equivalent row in current Resolve."]] as const) {
      const page = await open("C04", direction);
      expect(await page.locator(".review-missing").count()).toBe(0);
      await view(page, older);
      expect(await page.locator(".review-missing").innerText()).toBe(line);
      await page.close();
    }
  }, 60_000);

  it.concurrent("leaves a gap only between two distant places", async () => {
    for (const [example, gaps] of [["C06", 1], ["C07", 0]] as const) {
      const page = await open(example);
      expect(await page.locator(".review-gap").count()).toBe(gaps);
      await page.close();
    }
  }, 60_000);

  it.concurrent("marks each side's own change when both changed the row, and shows the combined result plain", async () => {
    const page = await open("C17a");
    expect(await drawn(page)).toEqual(["overlay-edge 151"]);
    await view(page, "SCRIPT");
    expect(await drawn(page)).toEqual(["words words that are"]);
    await page.getByRole("button", { name: "Combine both changes" }).click();
    await settled(page);
    expect(await drawn(page)).toEqual([]);
    expect(await page.locator(".review-source").innerText()).toBe("Script after reconciling");
    expect(await page.locator("[data-prose]").innerText()).toContain("words that are");
    await page.close();
    const outbound = await open("C17a", "outbound");
    expect(await drawn(outbound)).toEqual(["words words that are"]);
    expect(await outbound.getByRole("checkbox").isDisabled()).toBe(true);
    expect(await outbound.locator(".review-reason").innerText()).toBe("Resolve changed this row too. Review Resolve changes first.");
    expect(await outbound.getByRole("button", { name: "Update timeline" }).getAttribute("aria-disabled")).toBe("true");
    await outbound.close();
    const conflict = await open("C17b");
    expect(await conflict.getByRole("button", { name: "Combine both changes" }).count()).toBe(0);
    await view(conflict, "SCRIPT");
    expect(await drawn(conflict)).toEqual(["words “gradual, then abrupt,”"]);
    await conflict.close();
  }, 60_000);

  it.concurrent("opens and closes the hidden alternatives", async () => {
    const page = await open("I02"), toggle = page.locator(".review-dormant"), card = page.locator('[data-review-gone="dormant"]').first();
    expect(await card.isVisible()).toBe(false);
    await toggle.focus();
    await page.keyboard.press("Enter");
    expect([await toggle.getAttribute("aria-expanded"), await card.isVisible()]).toEqual(["true", true]);
    await toggle.click();
    expect(await card.isVisible()).toBe(false);
    await page.close();
  }, 60_000);

  // Polling needs the test's own `expect` when tests run side by side.
  it.concurrent("redraws a row from the newer script version on request", async ({ expect }) => {
    const page = await open("O03", "outbound");
    await page.getByRole("button", { name: "Update row" }).click();
    await expect.poll(() => drawn(page)).toEqual(["words plain words that are"]);
    expect(await page.locator(".review-warning, .review-rail-badge, .review-action").count()).toBe(0);
    await page.close();
  }, 60_000);

  it.concurrent.each(["1280", "1024"] as const)("keeps the choice made before a row is updated, at %s", async size => {
    for (const ticked of [false, true]) {
      const page = await open("O03", "outbound", "", size), box = page.getByRole("checkbox");
      expect(await box.isChecked()).toBe(true);
      await box.uncheck();
      if (ticked) await box.check();
      await settled(page);
      await page.getByRole("button", { name: "Update row" }).click();
      await page.getByRole("button", { name: "Update row" }).waitFor({ state: "detached" });
      await settled(page);
      expect(await drawn(page)).toEqual(["words plain words that are"]);
      expect(await box.isChecked()).toBe(ticked);
      expect(await page.locator(".review-status").innerText()).toContain(ticked ? "Selected" : "Skipped");
      expect(await page.locator("#review-totals strong").innerText()).toBe(ticked ? "1 selected" : "0 selected · 1 skipped · 0 blocked");
      expect(await page.getByRole("button", { name: "Update timeline", exact: true }).getAttribute("aria-disabled")).toBe(String(!ticked));
      await page.close();
    }
  }, 60_000);

  it.concurrent.each(["1280", "1024"] as const)("stops showing the combined script once the change is deferred, at %s", async size => {
    const page = await open("C17a", "inbound", "", size), source = page.locator(".review-source");
    await page.getByRole("button", { name: "Combine both changes" }).click();
    await settled(page);
    expect(await source.innerText()).toBe("Script after reconciling");
    await page.getByRole("button", { name: "Defer" }).click();
    await settled(page);
    expect(await source.innerText()).toContain("Current Resolve");
    expect(await page.getByRole("tab", { name: "RESOLVE" }).getAttribute("aria-selected")).toBe("true");
    expect(await drawn(page)).toEqual(["overlay-edge 151"]);
    // Deferring while looking at a side leaves that side on screen.
    await view(page, "SCRIPT");
    await page.getByRole("button", { name: "Defer" }).click();
    await settled(page);
    expect(await source.innerText()).toBe("Current script");
    await page.close();
  }, 60_000);

  it.concurrent("updates a row once however often the button is pressed", async ({ expect }) => {
    const page = await open("O03", "outbound");
    await page.getByRole("button", { name: "Update row" }).evaluate((button: HTMLElement) => { button.click(); button.click(); });
    await expect.poll(() => drawn(page)).toEqual(["words plain words that are"]);
    await page.waitForTimeout(500);
    await settled(page);
    // The footer must still speak for the row on screen.
    await page.getByRole("checkbox").uncheck();
    expect(await page.locator("#review-totals").innerText()).toContain("0 selected · 1 skipped");
    await page.close();
  }, 60_000);

  it.concurrent("shows every state r14 names, and never sends anything", async () => {
    const wanted = KEYS.filter(key => states(key).length > 1).flatMap(key => directionsOf(key).flatMap(direction => states(key).map(state => [key, direction, state] as const)));
    expect(wanted.length).toBeGreaterThan(30);
    let next = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let item = wanted[next++]; item; item = wanted[next++]) {
        const page = await browser.newPage(), sent: string[] = [];
        page.on("request", request => { if (request.method() !== "GET") sent.push(request.url()); });
        await page.goto(`${origin}/?${new URLSearchParams({ example: item[0], direction: item[1], state: item[2] }).toString()}`);
        await page.locator('#next-frame[data-state="ready"], body[data-failed]').first().waitFor();
        expect(await page.evaluate(() => document.body.dataset.failed ?? ""), item.join(" ")).toBe("");
        for (const button of await page.locator('.review-state-action, .review-action, .review-primary[aria-disabled="false"]').all()) if (await button.isVisible()) await button.click();
        expect(sent, item.join(" ")).toEqual([]);
        await page.close();
      }
    }));
  }, 120_000);

  it.each(["1280", "1024"] as const)("CR-I keeps counts, Defer and navigation correct at %s", async size => {
    const page = await open("CR-I", "inbound", "", size), totals = page.locator("#review-totals"), primary = page.getByRole("button", { name: "Reconcile script" });
    const changes = page.locator(".review-change:not([data-review-plain])");
    expect(await totals.innerText()).toBe("10 to decide\n1 blocked");
    for (const [index, choice] of ["Accept Resolve", "Keep current script", "Accept Resolve", "Combine both changes"].entries()) {
      await page.locator(".review-change").nth(index).getByRole("button", { name: choice }).click();
    }
    expect(await primary.getAttribute("aria-disabled")).toBe("true");
    await page.locator(".review-change").nth(5).getByRole("button", { name: "Defer" }).click();
    for (const [index, choice] of ["Accept Resolve", "Accept Resolve", "Accept Resolve", "Keep current script", "Defer"].entries()) {
      await changes.nth(6 + index).getByRole("button", { name: choice }).click();
    }
    expect([await totals.innerText(), await primary.getAttribute("aria-disabled")]).toEqual(["0 to decide\n2 deferred · 1 blocked", "false"]);
    await settled(page);
    await page.getByRole("button", { name: /^Change \d+ of 11/u }).click();
    await page.getByRole("menuitem").nth(2).click();
    expect(await page.locator(".review-now strong").innerText()).toBe("Footage replaced over the same narration range");
    await page.getByRole("button", { name: "Next ›" }).click();
    expect(await page.locator(".review-now strong").innerText()).toContain("Script rewrote words");
    await page.getByRole("button", { name: /^Change \d+ of 11/u }).click();
    await page.getByRole("menuitem").nth(5).click();
    await page.getByRole("button", { name: "Next ›" }).click();
    expect(await page.locator(".review-now strong").innerText()).toBe("Cross Dissolve added between two rows");
    await changes.nth(6).getByRole("tab", { name: "SCRIPT" }).click();
    expect(await changes.nth(6).getByRole("button", { name: "Accept Resolve" }).getAttribute("aria-pressed")).toBe("true");
    expect(await fits(page)).toBe(true);
    await page.close();
  }, 60_000);

  it.each(["1280", "1024"] as const)("CR-O selects safe transitions and leaves blocked ones out at %s", async size => {
    const page = await open("CR-O", "outbound", "", size);
    expect(await page.locator("#review-totals").innerText()).toBe("5 selected · 5 blocked\nCreates v4 · v3 is not changed");
    await page.getByRole("button", { name: "Clear all" }).click();
    expect(await page.locator("#review-totals").innerText()).toContain("0 selected · 5 skipped · 5 blocked");
    await page.getByRole("button", { name: "Select all safe" }).click();
    expect(await page.locator("#review-totals").innerText()).toContain("5 selected · 5 blocked");
    const transition = page.locator(".review-change").filter({ hasText: "Cross Dissolve added between two rows" }).first();
    await transition.getByRole("checkbox").uncheck();
    await transition.getByRole("tab", { name: "SCRIPT" }).click();
    expect(await transition.getByRole("checkbox").isChecked()).toBe(false);
    expect(await transition.locator(".review-after").innerText()).toContain("Difference stays outstanding.");
    expect(await page.locator(".review-change[data-review-plain] .review-transition").getAttribute("data-review-transition")).toBe("same");
    expect(await fits(page)).toBe(true);
    await page.close();
  }, 60_000);

  it.concurrent("shows each result of an attempt", async () => {
    let page = await open("O09", "outbound");
    const results = () => page.locator(".review-status span:last-child").allInnerTexts();
    expect(await results()).toEqual(["Verified in v4", "Attempted — not verified", "Not attempted", "Blocked · not submitted"]);
    await page.close();
    page = await open("O09", "outbound", "Complete");
    expect(await results()).toEqual(["Verified in v4", "Verified in v4", "Verified in v4", "Blocked · not submitted"]);
    expect(await page.getByRole("button", { name: "Timeline v4 verified" }).getAttribute("aria-disabled")).toBe("true");
    await page.close();
  }, 60_000);

  it("carries the previously skipped Graphic update into O02", async () => {
    const page = await open("O02", "outbound");
    try {
      const carried = page.locator(".review-change").filter({ has: page.locator(".review-rail-badge").getByText("Skipped last update") });
      expect(await carried.getByRole("checkbox").isChecked()).toBe(true);
      expect(await carried.locator(".review-badge").innerText()).toBe("Skipped last update");
      await carried.getByRole("tab", { name: "RESOLVE" }).click();
      await settled(page);
      expect(await carried.getByRole("checkbox").isChecked()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);
});

describe("comments that lost their place", () => {
  it.each(["1280", "1024"] as const)("shows saved context outside the rows in both reviews at %s", async size => {
    for (const direction of ["inbound", "outbound"]) {
      const change = (key: string) => review(key, direction).changes[0]!;
      const words = (key: string, row: number, first: number, length: number) => {
        const document = change(key).older as ScriptDocumentV2;
        const block = document.activeDraft.blocks.find(block => block.id === id(row));
        if (block?.type !== "narration") throw new Error("Expected narration in " + key);
        const tokens = block.tokens.slice(first, first + length);
        const quotedText = block.text.slice(tokens[0]!.startOffset, tokens.at(-1)!.endOffset);
        return { id: key + first, resolved: false, attachment: { status: "attached", quotedText,
          anchor: { kind: "text", blockId: block.id, startTokenId: tokens[0]!.id, endTokenId: tokens.at(-1)!.id },
          tokens: tokens.map(({ id, value }) => ({ id, value })) } };
      };
      const old = change("C02").older as ScriptDocumentV2;
      const row = old.activeDraft.blocks.find(block => block.id === id(8));
      if (row?.type !== "narration") throw new Error("Expected narration in C02");
      const cut = words("C02", 8, row.tokens.findIndex(token => token.value === "beneath"), 3);
      const joined = words("C12", 9, 0, 3);
      const wholeRow = (row: number, body: string) => ({ id: id(row), resolved: false,
        attachment: { status: "attached", anchor: { kind: "block", blockId: id(row) } }, messages: [{ body }] });
      const changes = [
        { ...change("C02"), comments: [cut, words("C02", 8, 0, 2)] },
        { ...change("C12"), comments: [joined] },
        { ...change("T5"), comments: [wholeRow(4, "Review the buoy shot.")] },
        { ...change("C06"), comments: [wholeRow(11, "Check this row.")] },
      ];
      const [width, height] = sizes[size], page = await browser.newPage({ viewport: { width, height } });
      await page.route("**/review.json?*", route => route.fulfill({ json: { direction, changes } }));
      try {
        await page.goto(origin + "/?example=C02");
        await page.locator('#next-frame[data-state="ready"], body[data-failed]').first().waitFor();
        expect(await page.evaluate(() => document.body.dataset.failed ?? "")).toBe("");
        const locations = page.locator("[data-cmt-loc]");
        const context = [cut, joined].map(thread => "“" + thread.attachment.quotedText + "”").concat("Review the buoy shot.", "Check this row.");
        expect(await locations.locator("[data-z58-location-title]").allInnerTexts()).toEqual(Array(4).fill("Not attached to the script"));
        expect(await locations.locator("[data-cmt-locrow]").allInnerTexts()).toEqual(context);
        expect(await locations.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-cmt-loc")))).toEqual(["edited", "deleted", "deleted", "detached"]);
        expect(await locations.first().evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(243, 244, 246)");
        expect(await page.locator("#review-totals strong").innerText()).toBe(direction === "inbound" ? "4 to decide" : "3 selected · 1 blocked");
        await page.getByRole("tab", { name: direction === "inbound" ? "SCRIPT" : "RESOLVE", exact: true }).first().click();
        await settled(page);
        expect(await locations.locator("[data-cmt-locrow]").allInnerTexts()).toEqual(context);
        expect(await page.locator("[data-z20-block] [data-cmt-loc], [data-cmt-loc] button").count()).toBe(0);
        expect(await fits(page)).toBe(true);
      } finally { await page.close(); }
    }
  }, 60_000);
});

// Changes that r14 has no example of, but that the marks above can meet together.
describe("changes in combination", () => {
  it.each([
    { size: "1280" as const, leading: false }, { size: "1024" as const, leading: false },
    { size: "1280" as const, leading: true }, { size: "1024" as const, leading: true },
  ])("mounts outbound review when a heading and its first row are removed together ($size, leading=$leading)", async ({ size, leading }) => {
    const prefix = leading ? [] : [9];
    const older = bank({ order: [...prefix, 3001, 10, 11], m1: null, m2: null });
    const newer = bank({ order: [...prefix, 11], m1: null, m2: null });
    expect(reviewChange(older, newer)).toMatchObject({ structure: { kind: "removed", rowIds: [id(10)] },
      marks: [{ kind: "section", id: id(3001), change: "removed", oldRowId: id(11), rowIds: [id(11)] }] });
    const page = await open("O08", "outbound", "Closed", size), writes: string[] = [];
    page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
    try {
      await page.evaluate(async change => {
        const host = document.getElementById("next-frame")!;
        const { mountReview } = window as unknown as { mountReview: (options: object) => Promise<{ settled(): Promise<void> }> };
        host.replaceChildren();
        (window as unknown as { review: object }).review = await mountReview({ document, host, direction: "outbound", change });
      }, { id: "heading-row-removal", name: "Heading and first row removed", older, newer });
      await settled(page);
      const order = () => page.evaluate(() => [...document.querySelector("#review-stage #z20-script")!.children].flatMap(node => {
        const saved = node.getAttribute("data-z20-block");
        if (saved) return [{ kind: "current", ids: [saved] }];
        const shadow = node.querySelector(".review-old-rows")?.shadowRoot;
        if (!shadow) return [];
        return [{ kind: node.matches(".review-old-heading") ? "heading" : "old-place",
          ids: [...shadow.querySelectorAll("[data-z20-block]")].map(row => row.getAttribute("data-z20-block")!) }];
      }));
      const current = (n: number) => ({ kind: "current", ids: [id(n)] });
      const marked = [...prefix.map(current), { kind: "heading", ids: [id(3001)] }, { kind: "old-place", ids: [id(10)] }, current(11)];
      const checkMarked = async () => {
        expect(await order()).toEqual(marked);
        expect(await fits(page)).toBe(true);
        expect(await page.evaluate(() => document.body.dataset.failed ?? "")).toBe("");
        expect(await drawn(page)).toEqual(["old removed 10", "old removed 3001"]);
        expect(await page.locator(".review-old-heading h2").textContent()).toContain("Following the Evidence");
        expect(await page.locator(".review-old-heading h2").textContent()).toContain("Removed");
        expect(await page.locator(".review-old-place .review-band-header span").first().textContent()).toBe("Removed · 1 row");
        expect(await page.locator(`.review-old-place [data-z20-block="${id(10)}"]`).innerText()).toContain("The first line shows the water level predicted from the tide table.");
        expect(await page.locator("#review-stage").locator(editing).count()).toBe(0);
        expect(await page.locator(".review-old-rows[inert]").count()).toBe(2);
      };
      const include = page.getByRole("checkbox", { name: "Include this update" });
      expect(await page.getByRole("tab", { name: "SCRIPT" }).getAttribute("aria-selected")).toBe("true");
      expect(await include.isChecked()).toBe(true);
      await checkMarked();
      await view(page, "RESOLVE");
      expect(await include.isChecked()).toBe(true);
      expect(await order()).toEqual([...prefix, 3001, 10, 11].map(current));
      expect(await drawn(page)).toEqual([]);
      await view(page, "SCRIPT");
      expect(await include.isChecked()).toBe(true);
      await checkMarked();
      expect(writes).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it.each([
    { size: "1280" as const, keepHeading: true }, { size: "1024" as const, keepHeading: true },
    { size: "1280" as const, keepHeading: false }, { size: "1024" as const, keepHeading: false },
  ])("mounts a removed row run spanning a heading ($size, keepHeading=$keepHeading)", async ({ size, keepHeading }) => {
    const older = bank({ order: [9, 10, 3001, 11, 12], m1: null, m2: null });
    const newer = bank({ order: keepHeading ? [9, 3001, 12] : [9, 12], m1: null, m2: null });
    expect(reviewChange(older, newer)).toMatchObject({ structure: { kind: "removed", rowIds: [id(10), id(11)] } });
    const page = await open("O08", "outbound", "Closed", size);
    try {
      await page.evaluate(async change => {
        const host = document.getElementById("next-frame")!;
        const { mountReview } = window as unknown as { mountReview: (options: object) => Promise<{ settled(): Promise<void> }> };
        host.replaceChildren();
        (window as unknown as { review: object }).review = await mountReview({ document, host, direction: "outbound", change });
      }, { id: "interrupted-row-removal", name: "Rows removed across heading", older, newer });
      await settled(page);
      const check = async () => {
        expect(await drawn(page)).toEqual(keepHeading ? ["old removed 10,11"] : ["old removed 10,11", "old removed 3001"]);
        expect(await page.locator(".review-old-place .review-band-header span").first().textContent()).toBe("Removed · 2 rows");
        expect(await page.evaluate(heading => document.querySelectorAll(`#review-stage #z20-script > [data-z20-block="${heading}"]`).length, id(3001))).toBe(Number(keepHeading));
        expect(await fits(page)).toBe(true);
      };
      await check();
      await view(page, "RESOLVE");
      expect(await drawn(page)).toEqual([]);
      await view(page, "SCRIPT");
      await check();
    } finally { await page.close(); }
  }, 60_000);

  const words = (n: 6 | 12) => (rows[n]() as unknown as { text: string }).text;
  const still = (extra: boolean) => (): Row => { const row = rows[12]() as unknown as { primaryVisualSequence: { slots: { payload: object }[] } };
    return narration(12, words(12), at => [base(121, row.primaryVisualSequence.slots[0]!.payload), ...(extra ? cutaway(123, 121, at("Near the"), at("A slow"), clip(123, "bracket.mov")) : [])]); };
  const joined = () => { const row = examples.C12!("Default").newer!.activeDraft.blocks.find(block => block.id === id(8)) as unknown as { primaryVisualSequence: { slots: { id: string }[] } };
    return { ...row, primaryVisualSequence: { ...row.primaryVisualSequence, slots: row.primaryVisualSequence.slots.filter(slot => slot.id !== id(91)) } } as unknown as Row; };
  const eighteen = (pictures: (at: (words: string) => object) => object[]) => () => narration(18, TEXT[18], pictures);
  const cases: Record<string, [ReturnType<typeof bank>, ReturnType<typeof bank>, string[]]> = {
    "rows removed, and another row changed": [bank(), bank({ order: ORDER.filter(n => ![11, 12, 13].includes(n)), change: { 18: eighteen(() => [base(181, camera("tight"))]) } }), ["frame 181", "old removed 11,12,13"]],
    "rows joined, and one of their clips dropped": [bank(), bank({ order: ORDER.filter(n => n !== 9), change: { 8: joined } }), ["clear-card 85", "edge 83", "new row 8", "old removed 91", "overlay-edge 85", "overlay-edge 85", "time 83"]],
    "a cutaway inside a still image": [bank(), bank({ change: { 12: still(true) } }), ["card 123", "chip 128", "edge 123", "edge 123", "time 123"]],
    "footage with On Camera after it": [bank(), bank({ change: { 18: eighteen(at => [base(181, camera("wide")), follow(182, at("This entry"), clip(182, "notebook.mov")), follow(183, at("Once we"), camera("wide"))]) } }), ["card 182", "chip 183", "edge 182", "edge 182", "time 182"]],
    "words changed on both sides of a cut": [bank(), bank({ change: { 6: () => narration(6, words(6), at => [base(61, camera("wide")), ...cutaway(62, 61, at("The mark"), at("When we"), clip(62, "Dark band below the high-water mark"))],
      () => [], [["behind me.", "behind us."], ["The band", "The mark"]]) } }), ["words mark", "words us."]],
  };
  it.concurrent.each(Object.keys(cases))("marks %s", async name => {
    const [older, newer, expected] = cases[name]!, page = await open("O08", "outbound", "Closed");
    await page.evaluate(async change => {
      const host = document.getElementById("next-frame")!;
      const { mountReview } = window as unknown as { mountReview: (options: object) => Promise<{ settled(): Promise<void> }> };
      host.replaceChildren();
      const mounting = mountReview({ document, host, direction: "inbound", change });
      // Pressed before the rows are drawn: the answer and the side shown must still agree afterwards.
      const early = setInterval(() => { const button = [...host.querySelectorAll("button")].find(item => item.textContent === "Keep current script"); if (button) { clearInterval(early); button.click(); } }, 0);
      (window as unknown as { review: object }).review = await mounting;
    }, { id: name, name, older, newer });
    await settled(page);
    expect(await page.getByRole("tab", { name: "SCRIPT" }).getAttribute("aria-selected")).toBe("true");
    expect((await drawn(page)).filter(mark => !mark.startsWith("neutral row"))).toEqual([]);
    await view(page, "RESOLVE");
    expect(await drawn(page)).toEqual(expected);
    await page.close();
  }, 60_000);
});

describe("what the review refuses, and how it words an answer", () => {
  const change = (key: string) => { const { older, newer, moved } = examples[key]!("Default"); return [older!, newer!, moved ? { moved } : {}] as const; };
  it("refuses a move that reads two ways unless told which rows moved", () => {
    const [older, newer, known] = change("C06");
    expect(() => reviewChange(older, newer)).toThrow("not built yet");
    expect(reviewChange(older, newer, known).structure).toEqual({ kind: "moved", rowIds: [id(11), id(12), id(13)] });
    expect(() => reviewChange(older, newer, { moved: [id(12)] })).toThrow("not built yet");
  });
  it("never counts notes, comments, parked rows or outlines as a change", () => {
    type Loose = Record<string, unknown> & { activeDraft: { supportingItems: unknown[]; blocks: Record<string, unknown>[] } };
    const older = bank(), next = structuredClone(older) as unknown as Loose, row = next.activeDraft.blocks.find(block => block.id === id(3))!;
    row.notes = ["Ask the keeper"];
    next.stash = [{ id: id(8801), rows: [structuredClone(rows[14]())] }];
    next.stashOutline = [{ id: id(8802) }];
    next.rowReferences = [{ id: id(8803), kind: "comment" }];
    next.activeDraft.supportingItems = [{ id: id(8804), kind: "comment" }];
    expect(reviewChange(older, next as unknown as ScriptDocumentV2)).toMatchObject({ marks: [], structure: null });
    // A note doesn't hide a real change in the same row either.
    row.state = "excluded";
    expect(() => reviewChange(older, next as unknown as ScriptDocumentV2)).toThrow("not built yet");
  });
  it("shows each side's own change when one moved a row and the other edited it", () => {
    const edited = bank({ change: { 5: () => five("which changes") } }), moved = bank({ order: ORDER.filter(n => n !== 5).flatMap(n => n === 7 ? [7, 5] : [n]) });
    const shown = (change: object, direction: string) => Object.fromEntries(Object.entries(reviewSides(change, direction).sides).map(([surface, side]) => [surface, [side.structure?.kind ?? null, side.marks.map(mark => mark.kind)]]));
    expect(shown({ base: bank(), script: edited, resolve: moved }, "inbound")).toEqual({ SCRIPT: [null, ["boundary"]], RESOLVE: ["moved", []] });
    expect(shown({ base: bank(), script: moved, resolve: edited }, "inbound")).toEqual({ SCRIPT: ["moved", []], RESOLVE: [null, ["boundary"]] });
    expect(shown({ base: bank(), script: moved, resolve: edited }, "outbound")).toEqual({ SCRIPT: ["moved", []], RESOLVE: [null, []] });
  });
  it("refuses a difference it has no mark for", () => {
    type Loose = { activeDraft: { blocks: Record<string, unknown>[] } };
    const older = bank(), at = (document: Loose, n: number) => document.activeDraft.blocks.find(row => row.id === id(n))!;
    const edited = (edit: (document: Loose) => void) => { const next = structuredClone(older) as unknown as Loose; edit(next); return next as unknown as typeof older; };
    for (const next of [edited(document => { at(document, 1).visualOnlyTiming = { kind: "visual_only", durationOverrideMs: 9000 }; }), edited(document => { at(document, 3).state = "excluded"; }),
      edited(document => { document.activeDraft.blocks.push({ ...at(document, 3001), id: id(3999) }); })]) expect(() => reviewChange(older, next)).toThrow("not built yet");
    expect(reviewChange(older, bank()).marks).toEqual([]);
  });
  it("marks or refuses every change of timing, request and sound", () => {
    type Point = { kind: string; anchor: { affinity: string } };
    type Loose = { activeDraft: { blocks: { id: string; overlayEvents?: { timing: { start: Point; end: object } }[] }[] }; rowAudioSpans: Record<string, unknown>[] };
    const older = bank(), edited = (edit: (document: Loose) => void) => { const next = structuredClone(older) as unknown as Loose; edit(next); return next as unknown as ScriptDocumentV2; };
    const event = (document: Loose) => document.activeDraft.blocks.find(row => row.id === id(8))!.overlayEvents![0]!;
    // Same word, but now after it instead of before it.
    expect(reviewChange(older, edited(document => { event(document).timing.start.anchor.affinity = "after"; })).marks).toMatchObject([{ kind: "boundary", overlayEdges: [{ side: "start" }] }]);
    // An end that follows another event has no bracket to mark.
    expect(() => reviewChange(older, edited(document => { event(document).timing.end = { kind: "event_edge", eventId: id(999), edge: "end" }; }))).toThrow("not built yet");
    expect(() => reviewChange(older, edited(document => { document.rowAudioSpans.push({ ...document.rowAudioSpans[0], id: id(2999), role: "effects" }); }))).toThrow("isn't music");
    // One request gets its footage and another is dropped: the dropped one still shows as removed.
    const request = (n: number, description: string) => ({ kind: "visual", payloadId: id(n * 10), pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" });
    const row = (first: object, second?: object) => bank({ change: { 17: () => narration(17, TEXT[17], at => [base(174, first), ...(second ? [follow(175, at("That footage"), second)] : []), follow(172, at("For now"), camera("wide"))]) } });
    expect(reviewChange(row(request(174, "One"), request(175, "Two")), row(clip(176, "found.mov"))).marks).toContainEqual({ kind: "removed-cards", rowId: id(17), fromRowId: id(17), slotIds: [id(175)] });
  });
  it("refuses a hidden change to words that stayed, and to headings", () => {
    type Token = { value: string; startOffset: number; endOffset: number; spoken?: boolean };
    type Block = { id: string; type: string; text: string; tokens: Token[]; version?: number };
    type Loose = { activeDraft: { blocks: Block[] } };
    const older = bank(), edited = (edit: (blocks: Block[]) => void, from = older) => { const next = structuredClone(from) as unknown as Loose; edit(next.activeDraft.blocks); return next as unknown as ScriptDocumentV2; };
    const row = (blocks: Block[]) => blocks.find(block => block.id === id(18))!;
    const write = (target: Block) => { let at = 0; target.text = target.tokens.map(token => { token.startOffset = at; token.endOffset = at + token.value.length; at = token.endOffset + 1; return token.value; }).join(" "); };
    // Two words trade places while a third is edited: the edit alone must not stand for both.
    expect(() => reviewChange(older, edited(blocks => { const { tokens } = row(blocks); [tokens[1], tokens[2]] = [tokens[2]!, tokens[1]!]; tokens[5]!.value = "changed"; write(row(blocks)); }))).toThrow("not built yet");
    // The same word, now a direction that isn't spoken.
    expect(() => reviewChange(older, edited(blocks => { row(blocks).tokens[2]!.spoken = false; }))).toThrow("not built yet");
    // Two headings with no row between them trade places.
    const heading = (blocks: Block[]) => blocks.findIndex(block => block.id === id(3002));
    const two = (offset: number) => edited(blocks => { const at = heading(blocks); blocks.splice(at + offset, 0, { ...blocks[at]!, id: id(3099) }); });
    expect(() => reviewChange(two(0), two(1))).toThrow("not built yet");
    expect(reviewChange(two(0), two(0)).marks).toEqual([]);
    // A heading saved again without a change is still the same heading.
    expect(reviewChange(older, edited(blocks => { blocks[heading(blocks)]!.version = 7; })).marks).toEqual([]);
  });
  it("reads a framing change as one, whoever chose the framing", () => {
    const eighteen = (framing: object) => bank({ change: { 18: () => narration(18, TEXT[18], () => [base(181, { ...camera("wide"), ...framing })]) } });
    const older = eighteen({ framing: "wide", framingBy: "vera" });
    expect(reviewChange(older, eighteen({ framing: "tight" })).marks).toEqual([{ kind: "frame", rowId: id(18), slotId: id(181) }]);
    // Keeping VERA's framing by hand changes nothing on screen.
    expect(reviewChange(older, eighteen({ framing: "wide" })).marks).toEqual([]);
  });
  it("names the timeline version that was really updated", () => {
    const result = (status: string) => reviewStatus("outbound", null, { result: status });
    const done = result("Verified in v5");
    expect(done).toMatchObject({ kind: "result", status: "Verified in v5" });
    expect(reviewTotals("outbound", [done], { version: 4 })).toEqual({ count: "v5 verified · 1 update", sub: "v5 is now current · baseline advanced to v5", primary: "Timeline v5 verified", ready: false });
    expect(reviewTotals("outbound", [done, result("Attempted — not verified"), result("Not attempted")], { version: 4 }))
      .toMatchObject({ count: "v5 incomplete · 1 not verified · 1 not attempted", sub: "v4 is still current · baseline not advanced" });
    expect(reviewStatus("outbound", null, { result: "Attempted — not verified", version: 4 })).toMatchObject({ after: ["VERA applied this update to v5 but could not verify the result. Retry resumes here."] });
    expect(() => result("Verified")).toThrow("Unknown update result");
  });
  it("counts only what can be decided", () => {
    const blocked = reviewStatus("inbound", null, { blocked: { reason: "Why", after: "" } }), undecided = reviewStatus("inbound", null, {});
    expect([blocked.kind, undecided.kind]).toEqual(["blocked", "open"]);
    expect(reviewTotals("inbound", [blocked]).ready).toBe(false);
    expect(reviewTotals("inbound", [blocked, reviewStatus("inbound", "Defer", {})]).ready).toBe(true);
    expect(reviewTotals("outbound", [reviewStatus("outbound", true, {})], { version: 4 }).sub).toBe("Creates v5 · v4 is not changed");
  });
});
