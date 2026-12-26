// The accepted transition cases T1 to T8 in both reviews (#138, #128), and two faults of r14 the coded review must not repeat.
import { chromium, type Browser, type Page } from "playwright";
import type { Server } from "node:http";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { examples } from "./review-pilot/examples.js";
import { bank, base, clip, five, id, narration, ORDER, TEXT, type Row } from "./review-pilot/harbor.js";
import { directionsOf, startReviewPilot } from "./review-pilot/server.js";
import { between, dissolved, pair, T_KEYS, transitionCases, transitionDirections, transitionReview, transitionStates } from "./review-pilot/transitions.js";

const module = async (name: string): Promise<unknown> => import(new URL(`../browser/next/${name}.js`, import.meta.url).href);
type Mark = { kind: string; change: string; boundary: string };
const { reviewChange, reviewSides } = await module("review-marks") as {
  reviewChange: (older: ScriptDocumentV2, newer: ScriptDocumentV2, known?: object) => { marks: Mark[] };
  reviewSides: (change: object, direction: string) => { sides: Record<string, { marks: Mark[] }>; focus: Mark[] } };

const { transitionWording } = await module("review-transitions") as {
  transitionWording: (direction: string, change: object, sides: object) => { lines: string[]; choices?: string[]; outcomes?: Record<string, string>; blocked?: { reason: string }; plan?: string } };
const wording = (direction: string, change: object) => transitionWording(direction, change, reviewSides(change, direction).sides);

let browser: Browser, server: Server, origin: string;
beforeAll(async () => {
  ({ origin, server } = await startReviewPilot());
  browser = await chromium.launch(process.platform === "darwin" ? { channel: "chrome" } : {});
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const sizes = { "1280": [1280, 800], "1024": [1024, 768] } as const;
async function open(example: string, direction: string, state = "", size: keyof typeof sizes = "1280"): Promise<Page> {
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
// Every divider label from top to bottom among the rows: "4" is row 4, "[4]" a row at its old place.
const order = (page: Page) => page.evaluate(() => {
  const row = (node: Element) => String(Number(node.getAttribute("data-z20-block")?.slice(-4)));
  return [...document.querySelector("#review-stage #z20-script")!.children].flatMap(node => {
    if (node.hasAttribute("data-review-folded")) return [];
    if (node.matches(".review-divider")) return [...node.querySelectorAll(".review-transition")].map(chip =>
      `${chip.getAttribute("data-review-transition")}: ${[...chip.childNodes].filter(part => !(part as Element).matches?.(".review-spoken")).map(part => part.textContent).join("")}`);
    if (node.matches(".review-old-place")) return [...node.querySelector(".review-old-rows")!.shadowRoot!.querySelectorAll("[data-z20-block]")].map(old => `[${row(old)}]`);
    return node.hasAttribute("data-z20-block") && Number(row(node)) < 3000 ? [row(node)] : []; // Headings are left out.
  });
});
const D12 = "⧉ Cross Dissolve · 12 f · centered";
const UNKNOWN = "Unknown transition · settings not readable";
const PICTURE = "Picture only · narration timing unchanged";
const rail = (page: Page) => page.locator(".review-line").allInnerTexts();
const names = (page: Page) => page.getByRole("group", { name: /^Choose outcome/u }).getByRole("button").allInnerTexts();

type Expected = { newer: string[]; older: string[]; lines: string[] };
const SHOWN: Record<string, Expected> = {
  T2: { newer: ["3", `new: ${D12}New`, "4"], older: ["3", "cut: Cut", "4"], lines: ["Cut → Cross Dissolve · 12 f · centered", PICTURE] },
  T3: { newer: ["3", `removed: ${D12}Removed`, "cut: Cut", "4"], older: ["3", `same: ${D12}`, "4"], lines: ["Cross Dissolve · 12 f · centered → Cut", PICTURE] },
  "T4 Duration and alignment": { newer: ["3", "changed: ⧉ Cross Dissolve · 24 f · starts at cut", "4"], older: ["3", `same: ${D12}`, "4"],
    lines: ["Cross Dissolve · 12 f · centered → Cross Dissolve · 24 f · starts at cut", PICTURE] },
  "T4 Effect": { newer: ["3", "changed: ⧉ Edge Wipe · 24 f · centered · Angle 180°", "4"], older: ["3", `same: ${D12}`, "4"],
    lines: ["Cross Dissolve · 12 f · centered → Edge Wipe · 24 f · centered · Angle 180°", PICTURE] },
  "T5 Neighbor deleted": { newer: ["3", `removed: ${D12}Removed`, "[4]", "cut: Cut", "5"], older: ["3", `same: ${D12}`, "4", "5"],
    lines: ["Cross Dissolve · 12 f · centered belonged to the old divider. The new divider starts as a cut.", PICTURE] },
  "T5 Neighbor moved": { newer: ["3", `removed: ${D12}Removed`, "[4]", "cut: Cut", "5", "6", "cut: Cut", "4", "cut: Cut", "7"], older: ["3", `same: ${D12}`, "4", "5", "6", "7"],
    lines: ["Cross Dissolve · 12 f · centered belonged to the old divider. The new divider starts as a cut.", PICTURE] },
  T6: { newer: ["3", "new: ⚠ Cross Dissolve · 24 f doesn’t fitNew", "4"], older: ["3", "cut: Cut", "4"], lines: ["Cut → Cross Dissolve · 24 f · centered", PICTURE] },
};
const cases = Object.keys(SHOWN).flatMap(name => { const key = name.slice(0, 2), state = name.slice(3); return transitionDirections(key).map(direction => [name, direction, key, state] as const); });

describe("transition cases T1 to T8 between the live script rows", () => {
  it("uses only valid scripts", () => {
    for (const key of T_KEYS) for (const direction of transitionDirections(key)) for (const state of [undefined, ...transitionStates(key)]) {
      const [change] = transitionReview(key, direction, state).changes as { older: ScriptDocumentV2; newer: ScriptDocumentV2 }[];
      for (const document of [change!.older, change!.newer]) expect(validateScriptDocumentV2(document).valid, `${key} ${direction} ${state}`).toBe(true);
    }
    // T7 is the line every other case carries, not a case of its own.
    expect(Object.keys(transitionCases)).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T8"]);
  });

  it.concurrent.each(cases)("%s, %s: draws the divider on both sides, at both sizes", async (name, direction, key, state) => {
    const expected = SHOWN[name]!, [newer, older] = direction === "inbound" ? ["RESOLVE", "SCRIPT"] as const : ["SCRIPT", "RESOLVE"] as const;
    for (const size of ["1280", "1024"] as const) {
      const page = await open(key, direction, state, size);
      expect(await order(page), size).toEqual(expected.newer);
      const lines = await rail(page);
      for (const line of expected.lines) expect(lines).toContain(line);
      expect(lines.at(-1)).toBe(PICTURE);
      await view(page, older);
      expect(await order(page), size).toEqual(expected.older);
      await view(page, newer);
      expect(await order(page), size).toEqual(expected.newer);
      expect(await page.locator(".review-scroller").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      // Clear of the words, brackets and cards above and below, wherever on the line they end.
      const near = await page.evaluate(() => [...document.querySelectorAll("#review-stage .review-divider:not([data-review-flow]) > .review-transition")].map(chip => {
        const box = chip.getBoundingClientRect(), ring = parseFloat(getComputedStyle(chip).outlineStyle === "none" ? "0" : getComputedStyle(chip).outlineWidth);
        const rows = [...document.querySelectorAll("#review-stage [data-rowband]")], range = document.createRange();
        const boxes = rows.flatMap(row => [...row.querySelectorAll("[data-prose], [data-slot]")].flatMap(node => { range.selectNodeContents(node); return node.hasAttribute("data-slot") ? [node.getBoundingClientRect()] : [...range.getClientRects()]; }));
        return boxes.filter(item => item.width && item.bottom > box.top - ring && item.top < box.bottom + ring).length;
      }));
      expect(near.every(count => count === 0), `${size} ${near.join()}`).toBe(true);
      expect(await page.locator(".review-divider :is(button, a, input, [tabindex])").count()).toBe(0); // Never a way to edit one.
      await page.close();
    }
  }, 90_000);

  it.concurrent("T1: shows an unchanged transition with no mark, and nothing to decide", async () => {
    for (const direction of ["inbound", "outbound"]) {
      const page = await open("T1", direction);
      expect(await order(page)).toEqual(["3", `same: ${D12}`, "4", "5"]);
      expect(await page.locator("[data-review-mark]").count()).toBe(0);
      expect(await page.locator(".review-state-text").allInnerTexts()).toContain(PICTURE);
      expect(await page.locator(".review-primary").isVisible()).toBe(false);
      await page.close();
    }
  }, 60_000);

  it.concurrent("T8: names what it can't read, and never offers to accept it", async () => {
    let page = await open("T8", "inbound");
    expect(await order(page)).toEqual(["3", `new: ${UNKNOWN}New`, "4"]);
    expect(await rail(page)).toEqual([`Cut → ${UNKNOWN}`, PICTURE]);
    expect(await names(page)).toEqual(["Keep current script", "Defer"]);
    await page.getByRole("button", { name: "Keep current script" }).click();
    expect(await page.locator(".review-status").innerText()).toContain("Script keeps its cut. The unknown transition stays in Resolve.");
    await page.close();
    page = await open("T8", "outbound");
    await view(page, "RESOLVE");
    expect(await order(page)).toEqual(["3", `same: ${UNKNOWN}`, "4"]);
    expect(await page.locator(".review-reason").innerText()).toBe(UNKNOWN);
    await page.close();
  }, 60_000);

  it.concurrent.each([
    ["T2", "", "Script records Cross Dissolve · 12 f · centered.", "Script keeps its cut. Resolve is queued to remove this transition."],
    ["T3", "", "Script records a cut.", "Script keeps Cross Dissolve · 12 f · centered. Resolve is queued to restore it."],
    ["T4", "", "Script records Cross Dissolve · 24 f · starts at cut.", "Script keeps Cross Dissolve · 12 f · centered. Resolve can’t be corrected yet: replacing a transition there is not proved."],
    ["T5", "", "Accept Resolve", "Script keeps its rows and this transition. Resolve can’t be corrected yet: changing a row next to a transition is not proved."],
  ])("%s inbound: says what Accept, Keep and Defer do", async (key, state, accept, keep) => {
    const page = await open(key, "inbound", state), status = page.locator(".review-status");
    for (const [choice, says] of [["Accept Resolve", accept], ["Keep current script", keep], ["Defer", "No change this review. This difference remains unresolved."]] as const) {
      await page.getByRole("button", { name: choice, exact: true }).click();
      expect(await status.innerText()).toContain(says);
    }
    await page.close();
  }, 60_000);

  it.concurrent("only offers to accept a transition Resolve describes in full", async () => {
    const page = await open("T4", "inbound", "Effect");
    expect(await names(page)).toEqual(["Keep current script", "Defer"]);
    expect(await rail(page)).toContain("VERA can’t read every setting of this transition.");
    await page.close();
  }, 60_000);

  it.concurrent.each([
    ["T2", "", null, "Planned for v4: add Cross Dissolve · 12 f · centered. Verification is still required."],
    ["T3", "", null, "Planned for v4: change this divider to a cut. Verification is still required."],
    ["T4", "", "Replacing a transition in Resolve is not proved yet.", ""], ["T4", "Effect", "Replacing a transition in Resolve is not proved yet.", ""],
    ["T5", "", "Changing a row next to a transition is not proved yet.", ""], ["T5", "Neighbor moved", "Changing a row next to a transition is not proved yet.", ""],
    ["T6", "", "24 frames don’t fit here. A 24-frame Cross Dissolve, centered, needs 12 frames of “Marker buoy · settled afternoon” before its first frame. Only 8 are available. Shorten it or choose Cut on the script page.", ""],
    ["T8", "", UNKNOWN, ""],
  ])("%s %s outbound: selects only what is proved, and blocks the rest", async (key, state, reason, plan) => {
    const page = await open(key, "outbound", state), box = page.getByRole("checkbox"), primary = page.getByRole("button", { name: "Update timeline" });
    expect([await box.isChecked(), await box.isDisabled(), await primary.getAttribute("aria-disabled")]).toEqual(reason ? [false, true, "true"] : [true, false, "false"]);
    expect(await page.getByRole("button", { name: "Select all safe" }).count()).toBe(reason ? 0 : 1);
    if (reason) {
      expect(await page.locator(".review-reason").innerText()).toBe(reason);
      expect(await page.locator("#review-after").innerText()).toContain("Resolve stays unchanged — blocked. Difference stays outstanding.");
    } else {
      expect(await page.locator("#review-after").innerText()).toBe(plan);
      await box.uncheck();
      expect(await page.locator("#review-after").innerText()).toBe("Resolve keeps current. Difference stays outstanding.");
    }
    await page.close();
  }, 60_000);
});

// Combinations no single example has.
describe("transitions beside other changes", () => {
  const mount = async (direction: string, change?: object, changes?: object[], size: keyof typeof sizes = "1280") => {
    const page = await open("O08", "outbound", "Closed", size);
    await page.evaluate(async ({ direction, changes }) => {
      const host = document.getElementById("next-frame")!;
      const { mountReview } = window as unknown as { mountReview: (options: object) => Promise<{ settled(): Promise<void> }> };
      host.replaceChildren();
      (window as unknown as { review: object }).review = await mountReview({ document, host, direction, changes });
    }, { direction, changes: changes ?? [change!] });
    await settled(page);
    return page;
  };
  it.concurrent("keeps a transition between two removed rows inside their old place", async () => {
    const page = await mount("inbound", { id: "run", name: "Both rows removed", older: dissolved([pair(3, 4)]), newer: dissolved([], ORDER.filter(n => n !== 3 && n !== 4)) });
    expect(await order(page)).toEqual(["2", "[3]", "[4]", "cut: Cut", "5"]);
    const inside = await page.evaluate(() => [...document.querySelector(".review-old-rows")!.shadowRoot!.querySelector("#z20-script")!.children].map(node =>
      node.matches(".review-divider") ? node.querySelector(".review-transition-label")!.textContent : Number(node.getAttribute("data-z20-block")?.slice(-4))));
    expect(inside).toEqual([3, D12, 4]);
    await page.close();
  }, 60_000);
  it.concurrent("shows the transition two joined rows used to have", async () => {
    const { newer } = examples.C12!("Default"), older = { ...bank(), rowTransitions: [pair(8, 9)] };
    const page = await mount("outbound", { id: "joined", name: "Rows joined", older, newer });
    expect(await order(page)).toEqual(["7", "8", `removed: ${D12}Removed`, "cut: Cut", "10"]);
    expect(await page.locator(".review-reason").innerText()).toBe("Changing a row next to a transition is not proved yet.");
    await view(page, "RESOLVE");
    expect(await order(page)).toEqual(["7", "8", `same: ${D12}`, "9", "10"]);
    await page.close();
  }, 60_000);
  it.concurrent.each(["1280", "1024"] as const)("joins other changes in one review, with its own count, at %s", async size => {
    const framed = examples.C01!("Default"), page = await mount("outbound", undefined, [{ id: "a", name: "Framing", ...framed },
      { id: "b", name: "Added", older: dissolved(), newer: dissolved([pair(3, 4)]) }, { id: "c", name: "Changed", older: dissolved([pair(3, 4)]), newer: dissolved([pair(3, 4, { frames: 24 })]) }], size);
    expect(await page.locator("#review-totals strong").innerText()).toBe("2 selected · 1 blocked");
    await page.getByRole("button", { name: "Clear all" }).click();
    await page.getByRole("button", { name: "Select all safe" }).click();
    expect(await page.locator("#review-totals strong").innerText()).toBe("2 selected · 1 blocked"); // The blocked one stays out.
    const chips = page.locator(".review-transition"); // Each change draws its rows in its own shadow root.
    expect(await chips.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-review-transition")))).toEqual(["new", "changed"]);
    expect(await chips.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height)))).toEqual([22, 22]);
    expect(await page.locator(".review-scroller").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.close();
  }, 60_000);
  it.concurrent("gives a new transition its own line above a moved row's header", async () => {
    const order46 = ORDER.filter(n => n !== 4).flatMap(n => n === 6 ? [6, 4] : [n]);
    const page = await mount("outbound", { id: "moved", name: "Row moved, transition added", older: dissolved(), newer: dissolved([pair(6, 4)], order46), moved: [id(4)] });
    expect(await order(page)).toEqual(["3", "[4]", "5", "6", `new: ${D12}New`, "4", "7"]);
    const gap = await page.evaluate(() => { const chip = document.querySelector("#review-stage .review-transition")!.getBoundingClientRect(), header = document.querySelector("#review-stage [data-review-new-place]")!.getBoundingClientRect();
      return header.top - chip.bottom; });
    expect(gap).toBeGreaterThanOrEqual(2);
    await page.close();
  }, 60_000);
  it.concurrent("labels an opening fade as S18 does, and doesn't offer to accept it", async () => {
    const page = await mount("inbound", { id: "opening", name: "Opening fade added", older: dissolved(), newer: dissolved([pair(null, 1, { frames: 24, alignment: "right" })]) });
    expect(await order(page)).toEqual(["new: ⧉ Fade in from black · 24 fNew", "1"]);
    expect(await names(page)).toEqual(["Keep current script", "Defer"]);
    await page.close();
  }, 60_000);
  it("says both sides' transitions when both changed, and never offers to combine two at one divider", () => {
    const common = dissolved([pair(3, 4)]), choices = ["Accept Resolve", "Keep current script", "Combine both changes", "Defer"];
    const change = { base: common, script: dissolved([pair(3, 4, { frames: 6 })]), resolve: dissolved([pair(3, 4, { frames: 24 })]), choices };
    const said = wording("inbound", change);
    expect(said.lines).toEqual(["Resolve: Cross Dissolve · 12 f · centered → Cross Dissolve · 24 f · centered", "Script: Cross Dissolve · 12 f · centered → Cross Dissolve · 6 f · centered", PICTURE]);
    expect(said.choices).toEqual(["Accept Resolve", "Keep current script", "Defer"]);
    expect(wording("inbound", { ...change, choices: undefined }).choices).toBeUndefined(); // The usual three.
    // A transition VERA can't read rules out both.
    expect(wording("inbound", { ...change, transitions: { unreadable: [between(3, 4)] } }).choices).toEqual(["Keep current script", "Defer"]);
  });
  it("blocks an outbound change to a row beside a transition, even when the transition stays", () => {
    const framed = (transitions: object[], cut?: string) => dissolved(transitions, ORDER, cut ? { 5: () => five(cut) } : {});
    const beside = "Changing a row next to a transition is not proved yet.";
    expect(wording("outbound", { older: framed([pair(4, 5)]), newer: framed([pair(4, 5)], "which changes") }).blocked!.reason).toBe(beside);
    expect(wording("outbound", { older: framed([pair(4, 5)]), newer: framed([], "which changes") }).blocked!.reason).toBe(beside);
    expect(wording("outbound", { older: framed([]), newer: framed([], "which changes"), transitions: { unreadable: [between(5, 6)] } }).blocked!.reason).toBe(UNKNOWN);
    // One further away changes nothing, and Resolve's side of the review only reports.
    expect(wording("outbound", { older: framed([pair(3, 4)]), newer: framed([pair(3, 4)], "which changes") }).blocked).toBeUndefined();
    expect(wording("inbound", { older: framed([pair(4, 5)]), newer: framed([pair(4, 5)], "which changes") }).blocked).toBeUndefined();
  });
  it("blocks an outbound transition where Resolve has one of its own", () => {
    const start = dissolved(), script = dissolved([pair(3, 4)]);
    expect(wording("outbound", { base: start, script, resolve: dissolved([pair(3, 4, { frames: 24 })]) }).blocked!.reason).toBe("Replacing a transition in Resolve is not proved yet.");
    expect(wording("outbound", { base: start, script, resolve: dissolved(), transitions: { unreadable: [between(3, 4)] } }).blocked!.reason).toBe(UNKNOWN);
    expect(wording("outbound", { base: start, script, resolve: dissolved() }).blocked).toBeUndefined();
  });
  // The editor joined r3 and r4 in Resolve, and the script never had that transition.
  const without4 = ORDER.filter(n => n !== 4), fresh = { 40: () => narration(40, "A new line.", () => [base(401, clip(401, "New clip"))]) };
  const after = (row: number, added: number, order = ORDER) => order.flatMap(n => n === row ? [n, added] : [n]);
  const editor = (script: ScriptDocumentV2, resolve = dissolved([pair(3, 4)])) => ({ id: "editor", name: "Beside the editor’s transition", base: dissolved(), script, resolve });
  const BESIDE = "Changing a row next to a transition is not proved yet.";
  it.concurrent.each([
    ["removed one of its rows", dissolved([], without4)],
    ["moved one of its rows", dissolved([], after(6, 4, without4))],
    ["put a new row between them", dissolved([], after(3, 40), fresh)],
  ])("blocks an update beside the editor's own transition when the script %s", async (_name, script) => {
    const page = await mount("outbound", editor(script)), box = page.getByRole("checkbox");
    expect([await box.isChecked(), await box.isDisabled()]).toEqual([false, true]);
    expect(await page.getByText("Include this update").count()).toBe(0);
    expect(await page.locator(".review-reason").innerText()).toBe(BESIDE);
    expect(await page.locator("#review-after").innerText()).toContain("Resolve stays unchanged — blocked. Difference stays outstanding.");
    await page.close();
  }, 60_000);
  it.concurrent("still offers a row change that leaves the editor's transition alone", async () => {
    const page = await mount("outbound", editor(dissolved([], after(4, 40), fresh))), box = page.getByRole("checkbox");
    expect([await box.isChecked(), await box.isDisabled()]).toEqual([true, false]);
    expect(await page.getByText("Include this update").count()).toBe(1);
    await page.close();
    for (const script of [
      dissolved([], after(2, 40), fresh), dissolved([], ORDER.filter(n => n !== 5)), dissolved([], ORDER.filter(n => n !== 12)),
      dissolved([], after(9, 6, ORDER.filter(n => n !== 6))), dissolved([], ORDER, { 5: () => five("which changes") }),
    ]) expect(wording("outbound", editor(script)).blocked).toBeUndefined();
  }, 60_000);
  it("follows the editor's transition to where Resolve plays its rows now", () => {
    // Resolve moved r9 up beside r3 and joined them. In the script they are still far apart.
    const resolve = dissolved([pair(3, 9)], after(3, 9, ORDER.filter(n => n !== 9)));
    expect(wording("outbound", editor(dissolved([], after(6, 40), fresh), resolve)).blocked).toBeUndefined();
    expect(wording("outbound", editor(dissolved([], after(3, 40), fresh), resolve)).blocked!.reason).toBe(BESIDE);
    expect(wording("outbound", editor(dissolved([pair(3, 4)]), resolve)).blocked!.reason).toBe(BESIDE); // Both start from r3.
    // Resolve moved r5 away and joined the rows it was between, so a row put after r5 lands between them.
    const joined = dissolved([pair(4, 6)], after(9, 5, ORDER.filter(n => n !== 5)));
    expect(wording("outbound", editor(dissolved([], after(5, 40), fresh), joined)).blocked!.reason).toBe(BESIDE);
    // One VERA can't read says so instead.
    expect(wording("outbound", { ...editor(dissolved([], after(3, 40), fresh), dissolved()), transitions: { unreadable: [between(3, 4)] } }).blocked!.reason).toBe(UNKNOWN);
    expect(wording("outbound", editor(dissolved([], after(3, 40), fresh), dissolved([pair(null, 1, { frames: 24, alignment: "right" })]))).blocked).toBeUndefined();
    expect(wording("outbound", editor(dissolved([], [3000, 40, ...ORDER.slice(1)], fresh), dissolved([pair(null, 1, { frames: 24, alignment: "right" })]))).blocked!.reason).toBe(BESIDE);
  });
  it("says what the script keeps, not what both sides started from", () => {
    const keep = (base: object[], script: object[], resolve: object[]) => wording("inbound", { base: dissolved(base), script: dissolved(script), resolve: dissolved(resolve) }).outcomes!["Keep current script"];
    expect(keep([pair(3, 4)], [pair(3, 4, { frames: 6 })], [pair(3, 4, { frames: 24 })])).toBe("Script keeps Cross Dissolve · 6 f · centered. Resolve can’t be corrected yet: replacing a transition there is not proved.");
    expect(keep([], [pair(3, 4)], [pair(3, 4, { frames: 24 })])).toContain("Script keeps Cross Dissolve · 12 f · centered.");
    expect(keep([pair(3, 4)], [], [pair(3, 4, { frames: 24 })])).toBe("Script keeps its cut. Resolve is queued to remove this transition.");
    expect(keep([pair(3, 4)], [pair(3, 4, { frames: 6 })], [])).toBe("Script keeps Cross Dissolve · 6 f · centered. Resolve is queued to restore it.");
  });
  it("never describes a moved row as only a transition", () => {
    const change = { older: dissolved(), newer: dissolved([pair(6, 4)], ORDER.filter(n => n !== 4).flatMap(n => n === 6 ? [6, 4] : [n])), moved: [id(4)] };
    expect(wording("outbound", change).plan).toBeUndefined();
    expect(wording("inbound", change).outcomes).toEqual({});
  });
  it("gives an odd length its own reason", () => {
    const said = wording("inbound", { older: dissolved(), newer: dissolved([pair(3, 4, { frames: 13 })]) });
    expect(said.lines).toEqual(["Cut → Cross Dissolve · 13 f · centered", "A script transition needs an even number of frames.", PICTURE]);
    expect(said.choices).toEqual(["Keep current script", "Defer"]);
  });
  it("keeps what the change already says for itself", () => {
    const older = dissolved(), newer = dissolved([pair(3, 4)]);
    expect(wording("inbound", { older, newer, accept: "Mine.", lines: ["First"] })).toMatchObject({ lines: ["First", "Cut → Cross Dissolve · 12 f · centered", PICTURE], outcomes: { "Accept Resolve": "Mine." } });
    expect(wording("outbound", { older, newer, plan: "Mine." }).plan).toBe("Mine.");
    expect(wording("outbound", { older: newer, newer: dissolved([pair(3, 4, { frames: 24 })]), blocked: { reason: "Offline" } }).blocked!.reason).toBe("Offline");
    expect(wording("outbound", { older, newer, transitions: { wontFit: { [between(3, 4)]: null } } }).blocked!.reason).toBe("The requested transition is too long for the adjacent clips or available handles. Shorten it or choose Cut.");
    const same = { older, newer: older, lines: ["First"] };
    expect(wording("inbound", same)).toBe(same);
  });
});

describe("which transition changes the review marks or refuses", () => {
  const found = (older: ScriptDocumentV2, newer: ScriptDocumentV2, known = {}) => reviewChange(older, newer, known).marks.map(mark => `${mark.kind} ${mark.change} ${mark.boundary}`);
  it("counts an unchanged transition as no change, whatever it is saved as", () => {
    const again = { ...pair(3, 4), id: id(7999), settings: { durationFrames: 12 } }; // Centered is what no alignment means.
    expect(found(dissolved([pair(3, 4)]), dissolved([again]))).toEqual([]);
    expect(found(dissolved([pair(3, 4, {}, "needs_review")]), dissolved())).toEqual([]);
    expect(found(dissolved([pair(3, 4, { effect: "cut" })]), dissolved())).toEqual([]);
  });
  it("marks every value that can change", () => {
    const from = dissolved([pair(3, 4, { effect: "Edge Wipe", frames: 24, angle: 90 })]);
    for (const next of [{ effect: "Edge Wipe", frames: 24, angle: 180 }, { effect: "Edge Wipe", frames: 26, angle: 90 }, { effect: "Edge Wipe", frames: 24, angle: 90, alignment: "left" }, { frames: 24 }]) {
      expect(found(from, dissolved([pair(3, 4, next)]))).toEqual([`transition changed ${between(3, 4)}`]);
    }
    expect(found(dissolved(), dissolved([pair(null, 1, { frames: 24, alignment: "right" })]))).toEqual([`transition new |${id(1)}`]);
  });
  it("never guesses at a setting it doesn't know", () => {
    const odd = { ...pair(3, 4), settings: { durationFrames: 12, curve: 3 } }, more = { ...pair(3, 4), settings: { durationFrames: 12, curve: 4 } };
    expect(found(dissolved([odd]), dissolved([odd]))).toEqual([]);
    expect(found(dissolved([odd]), dissolved([more]))).toEqual([`transition changed ${between(3, 4)}`]);
    const inbound = reviewSides({ older: dissolved(), newer: dissolved([odd]) }, "inbound").focus as (Mark & { after: { label: string } })[];
    expect(inbound[0]!.after.label).toBe(UNKNOWN);
  });
  it("refuses a transition it has no divider for", () => {
    const apart = dissolved([pair(3, 4)], ORDER.filter(n => n !== 4).flatMap(n => n === 6 ? [6, 4] : [n]));
    expect(() => reviewChange(dissolved(), apart, { moved: [id(4)] })).toThrow("not built yet");
    expect(() => reviewChange(dissolved([pair(3, 4)]), dissolved([pair(3, 4), { ...pair(3, 4), id: id(7998) }]))).toThrow("not built yet");
    expect(() => reviewSides({ older: dissolved(), newer: dissolved(), transitions: { unreadable: ["nowhere|else"] } }, "inbound")).toThrow("not built yet");
  });
  it("puts an opening fade before the first row that plays", () => {
    const parked = () => ({ ...narration(3, TEXT[3], () => [base(31, clip(31, "Harbor mouth"))]), state: "excluded" }) as Row;
    const script = (transitions: object[]) => dissolved(transitions, [3, ...ORDER.filter(n => n !== 3 && n !== 1 && n !== 3000)], { 3: parked });
    const fade = script([pair(null, 2, { frames: 24, alignment: "right" })]);
    expect(validateScriptDocumentV2(fade).valid).toBe(true);
    expect(found(script([]), fade)).toEqual([`transition new |${id(2)}`]);
  });
  it("keeps the transition when both its rows move together", () => {
    const together = ORDER.filter(n => n !== 3 && n !== 4).flatMap(n => n === 6 ? [6, 3, 4] : [n]);
    expect(found(dissolved([pair(3, 4)]), dissolved([pair(3, 4)], together), { moved: [id(3), id(4)] })).toEqual([]);
  });
});

// r14 lost keyboard focus for two Tab presses beside r7 in C12, and told screen readers its music marks could be dragged.
describe("faults of r14 the coded review must not repeat", () => {
  const examples = [["C12", "RESOLVE"], ["C12", "SCRIPT"], ["C04", "RESOLVE"], ["C15c", "RESOLVE"], ["C16", "RESOLVE"], ["T2", "RESOLVE"], ["T5", "RESOLVE"]] as const;
  const runs = examples.flatMap(([example, surface]) => (example.startsWith("T") ? transitionDirections(example) : directionsOf(example)).map(direction => [example, direction, surface] as const));
  it.concurrent.each(runs)("%s %s, %s: Tab never loses focus before the last button", async (example, direction, surface) => {
    for (const size of ["1280", "1024"] as const) {
      const page = await open(example, direction, "", size);
      await view(page, surface);
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.getSelection()?.removeAllRanges(); });
      await page.getByRole("tab", { selected: true }).focus();
      const steps: string[] = [];
      for (let press = 0; press < 80; press++) {
        await page.keyboard.press("Tab");
        const at = await page.evaluate(() => {
          const node = document.activeElement;
          if (!node || node === document.body || node === document.documentElement) return "nowhere";
          const style = getComputedStyle(node), box = node.getBoundingClientRect();
          const ring = parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== "none" || style.boxShadow !== "none" || node.matches(".review-include input");
          return `${node.matches(".review-primary") ? "last" : node.closest("[data-rowband]") ? "row" : "review"}${ring && box.width && box.height ? "" : " with no visible focus"}`;
        });
        steps.push(at);
        if (at === "last" || at === "nowhere") break;
      }
      expect(steps.at(-1), steps.join(", ")).toBe("last");
      expect(steps.filter(step => step.includes("no visible focus"))).toEqual([]);
      expect(steps).toContain("row");
      await page.close();
    }
  }, 90_000);

  it.concurrent("never says a music mark can be dragged or moved with the arrow keys", async () => {
    for (const example of ["C15a", "C15b", "C15c", "C16"]) for (const direction of ["inbound", "outbound"]) {
      const page = await open(example, direction);
      const labels = await page.locator("#review-stage :is([data-z23-face], [data-z23-face] *, [data-z23-cap])[aria-label]").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")!));
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) expect(label).toMatch(/^Audio bed .+, (from .+ to .+|starts on .+|ends on .+)\.$/su);
      expect(await page.locator("#review-stage [aria-label]").evaluateAll(nodes => nodes.filter(node => /\bdrag|arrow keys/iu.test(node.getAttribute("aria-label")!)).length)).toBe(0);
      await page.close();
    }
  }, 60_000);
});
