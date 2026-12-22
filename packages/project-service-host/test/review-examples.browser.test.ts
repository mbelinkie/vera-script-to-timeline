import { chromium, type Browser, type Page } from "playwright";
import type { Server } from "node:http";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { examples } from "./review-pilot/examples.js";
import { bank, id } from "./review-pilot/harbor.js";
import { directionsOf, KEYS, startReviewPilot } from "./review-pilot/server.js";
import { states } from "./review-pilot/r14.js";

type Status = { kind: string; status: string };
const module = async (name: string): Promise<unknown> => import(new URL(`../browser/next/${name}.js`, import.meta.url).href);
const { reviewChange } = await module("review-marks") as { reviewChange: (older: ScriptDocumentV2, newer: ScriptDocumentV2, known?: { moved?: string[] }) => { marks: object[]; structure: object | null } };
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

  it.concurrent("redraws a row from the newer script version on request", async () => {
    const page = await open("O03", "outbound");
    await page.getByRole("button", { name: "Update row" }).click();
    await expect.poll(() => drawn(page)).toEqual(["words plain words that are"]);
    expect(await page.locator(".review-warning, .review-rail-badge, .review-action").count()).toBe(0);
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

  it.concurrent("reviews several changes together: counts, blocked work, and moving between them", async () => {
    const page = await open("CR-I"), totals = page.locator("#review-totals"), primary = page.getByRole("button", { name: "Reconcile script" });
    expect(await totals.innerText()).toBe("5 to decide\n1 blocked");
    for (const [index, choice] of ["Accept Resolve", "Keep current script", "Accept Resolve", "Combine both changes"].entries()) {
      await page.locator(".review-change").nth(index).getByRole("button", { name: choice }).click();
    }
    expect(await primary.getAttribute("aria-disabled")).toBe("true");
    await page.locator(".review-change").nth(5).getByRole("button", { name: "Defer" }).click();
    expect([await totals.innerText(), await primary.getAttribute("aria-disabled")]).toEqual(["0 to decide\n1 deferred · 1 blocked", "false"]);
    await settled(page);
    await page.getByRole("button", { name: /^Change \d of 6/u }).click();
    await page.getByRole("menuitem").nth(2).click();
    expect(await page.locator(".review-now strong").innerText()).toBe("Footage replaced over the same narration range");
    await page.getByRole("button", { name: "Next ›" }).click();
    expect(await page.locator(".review-now strong").innerText()).toContain("Script rewrote words");
    expect(await fits(page)).toBe(true);
    await page.close();
  }, 60_000);

  it.concurrent("never selects blocked work, and shows each result of an attempt", async () => {
    let page = await open("CR-O", "outbound", "", "1024");
    expect(await page.locator("#review-totals").innerText()).toBe("3 selected · 1 blocked\nCreates v4 · v3 is not changed");
    await page.getByRole("button", { name: "Clear all" }).click();
    expect(await page.locator("#review-totals").innerText()).toContain("0 selected · 3 skipped · 1 blocked");
    await page.getByRole("button", { name: "Select all safe" }).click();
    expect(await page.locator("#review-totals").innerText()).toContain("3 selected · 1 blocked");
    expect(await fits(page)).toBe(true);
    await page.close();
    page = await open("O09", "outbound");
    const results = () => page.locator(".review-status span:last-child").allInnerTexts();
    expect(await results()).toEqual(["Verified in v4", "Attempted — not verified", "Not attempted", "Blocked · not submitted"]);
    await page.close();
    page = await open("O09", "outbound", "Complete");
    expect(await results()).toEqual(["Verified in v4", "Verified in v4", "Verified in v4", "Blocked · not submitted"]);
    expect(await page.getByRole("button", { name: "Timeline v4 verified" }).getAttribute("aria-disabled")).toBe("true");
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
  it("refuses a difference it has no mark for", () => {
    type Loose = { activeDraft: { blocks: Record<string, unknown>[] } };
    const older = bank(), at = (document: Loose, n: number) => document.activeDraft.blocks.find(row => row.id === id(n))!;
    const edited = (edit: (document: Loose) => void) => { const next = structuredClone(older) as unknown as Loose; edit(next); return next as unknown as typeof older; };
    for (const next of [edited(document => { at(document, 1).visualOnlyTiming = { kind: "visual_only", durationOverrideMs: 9000 }; }), edited(document => { at(document, 3).state = "excluded"; }),
      edited(document => { document.activeDraft.blocks.push({ ...at(document, 3001), id: id(3999) }); })]) expect(() => reviewChange(older, next)).toThrow("not built yet");
    expect(reviewChange(older, bank()).marks).toEqual([]);
  });
  it("counts only what can be decided", () => {
    const blocked = reviewStatus("inbound", null, { blocked: { reason: "Why", after: "" } }), undecided = reviewStatus("inbound", null, {});
    expect([blocked.kind, undecided.kind]).toEqual(["blocked", "open"]);
    expect(reviewTotals("inbound", [blocked]).ready).toBe(false);
    expect(reviewTotals("inbound", [blocked, reviewStatus("inbound", "Defer", {})]).ready).toBe(true);
    expect(reviewTotals("outbound", [reviewStatus("outbound", true, {})], { version: 4 }).sub).toBe("Creates v5 · v4 is not changed");
  });
});
