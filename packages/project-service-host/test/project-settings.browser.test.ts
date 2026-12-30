import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { EV24_QUOTE_REVISION, selectNewQuoteTemplatePin, type SelectableQuoteTemplate } from "@vera/contracts/quote-template-profile";
import { placeResearchQuoteV2 } from "@vera/contracts/authoring-v2";
import type { PresenterAnalysisSubmissionV1, PresenterAnalysisV1, ScriptDocumentV2 } from "@vera/contracts/v2";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { CROSS_DISSOLVE_MENU_ID as cross } from "@vera/contracts/transition-menu-v2";

let h: Awaited<ReturnType<typeof accountFixture>>, browser: Browser;
let quoteChoices: SelectableQuoteTemplate[] = [];
beforeAll(async () => {
  h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { editor: "Sam Lee", outsider: "Sam Lee" }, false, undefined, undefined,
    { quoteTemplates: { listSelectableQuoteTemplates: () => ({ ok: true, value: quoteChoices }) } });
  await h.addResearcher();
  browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
}, 60_000);
afterAll(async () => { await browser?.close(); await h?.stop(); });

const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];
const settingsPath = () => "/authoring/projects/" + h.projectId + "/settings";
const stored = async () => (await (await h.request(settingsPath())).json() as { settings: Record<string, unknown> | null }).settings ?? {};
const title = async () => (await (await h.request("/authoring/projects/" + h.projectId)).json() as { project: { title: string } }).project.title;
async function signedInContext(who: string, viewport: typeof sizes[number], fixture = h) {
  const context = await browser.newContext({ viewport, timezoneId: "UTC" });
  await context.addCookies([{ name: "qa_account", value: fixture.cookies[who]!.slice(11), url: fixture.origin, httpOnly: true, sameSite: "Strict" }]);
  return context;
}
async function open(who: string, viewport: typeof sizes[number], setup?: (page: Page) => Promise<void>, fixture = h):
Promise<{ context: BrowserContext; page: Page; errors: string[]; writes: string[] }> {
  const context = await signedInContext(who, viewport, fixture);
  const page = await context.newPage(), errors: string[] = [], writes: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (["PATCH", "PUT"].includes(request.method())) writes.push(request.url()); });
  await setup?.(page);
  await page.goto(fixture.origin + "/next/?project=" + fixture.projectId);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return { context, page, errors, writes };
}
const section = async (page: Page, id: string) => { await page.locator(`[data-set-nav="${id}"]`).click(); };
const card = (page: Page, sub: string) => page.locator(`[data-set-body] [data-sub="${sub}"]`);
const saved = (page: Page, sub: string, key = sub) => card(page, sub).locator(`[data-ps-saved="${key}"]`).waitFor();
const focused = (page: Page, selector: string) => page.locator(selector).evaluate(el => el === el.ownerDocument.activeElement);
async function capture(page: Page, name: string) {
  const folder = process.env.VERA_DESIGN_EVIDENCE_DIR;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  const size = page.viewportSize()!;
  await page.screenshot({ path: join(folder, `settings-${size.width}x${size.height}-${name}.png`) });
}

async function mockResearchSession(page: Page, who: string, session: Record<string, unknown>) {
  await page.route("**/authoring/account", async route => {
    const response = await h.request("/authoring/account", who);
    const account = await response.json() as Record<string, unknown>;
    await route.fulfill({ status: response.status,
      json: { ...account, membershipManagedByCatalog: true, scriptPresence: false } });
  });
  const accessPath = `/authoring/projects/${h.projectId}/access`;
  await page.route("**" + accessPath, async route => {
    const response = await h.request(accessPath, who);
    const access = await response.json() as Record<string, unknown>;
    await route.fulfill({ status: response.status, json: { ...access, admissionGeneration: "1" } });
  });
  await page.route("**/api/session", route => route.fulfill({ json: {
    authenticated: true, registered: true, csrfToken: "research-test", ...session,
  } }));
}

it.each(sizes)("shows the signed-in account and only its available email at $width x $height (#2324)", async size => {
  for (const [who, displayName, accountFields, canManage] of [
    ["owner", "Alex Rivera", { email: "alex@example.test" }, true],
    ["editor", "Sam Lee", { email: null }, false],
    ["editor", "Sam Lee", {}, false],
  ] as const) {
    const { context, page } = await open(who, size, page => mockResearchSession(page, who, {
      user: { id: h.actors[who]!.principalId, displayName, ...accountFields },
      plannedDowntime: { canManage, notice: null },
    }));
    try {
      await page.locator("[data-acct-btn]").click();
      const menu = page.getByRole("menu", { name: displayName });
      expect(await menu.getByText(displayName, { exact: true }).isVisible()).toBe(true);
      const emailLine = menu.locator('[data-df-node="0.0.1"]');
      if (accountFields.email) expect(await emailLine.innerText()).toBe(accountFields.email);
      else expect(await emailLine.count()).toBe(0);
      expect(await menu.getByText("Planned downtime notice…").count()).toBe(0);
      expect(await menu.getByRole("menuitem", { name: /Sign out/ }).isVisible()).toBe(true);
      const bounds = (await menu.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(size.width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(size.height);
      await capture(page, `account-${who}`);
    } finally { await context.close(); }
  }
}, 60_000);

it.each(sizes)("opens Research’s downtime editor only for an Administrator at $width x $height (#2324)", async size => {
  const editorPath = "/?plannedDowntime=edit";
  for (const [who, plannedDowntime, canOpen] of [
    ["owner", { canManage: true, notice: null, editorPath }, true],
    ["owner", { canManage: true, notice: null }, false],
    ["owner", { canManage: true, notice: null, editorPath, unavailable: true }, false],
    ["editor", { canManage: false, notice: null, editorPath }, false],
  ] as const) {
    const { context, page } = await open(who, size, page => mockResearchSession(page, who, {
      user: { id: h.actors[who]!.principalId, displayName: "Synthetic member" }, plannedDowntime,
    }));
    try {
      await context.route(h.origin + editorPath, route => route.fulfill({ body: "Research downtime editor entry" }));
      await page.locator("[data-acct-btn]").click();
      const item = page.getByRole("menuitem", { name: /Planned downtime notice/ });
      if (!canOpen) expect(await item.count()).toBe(0);
      else {
        expect(await item.isVisible()).toBe(true);
        const signOut = page.getByRole("menuitem", { name: /Sign out/ });
        const outline = (el: Element) => {
          const { outlineColor, outlineStyle, outlineWidth } = el.ownerDocument.defaultView!.getComputedStyle(el);
          return { outlineColor, outlineStyle, outlineWidth };
        };
        await page.keyboard.press("ArrowDown");
        expect(await signOut.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
        const ring = await signOut.evaluate(outline);
        expect(ring).toEqual({ outlineColor: "rgb(196, 155, 80)", outlineStyle: "solid", outlineWidth: "2px" });
        expect((await item.evaluate(outline)).outlineStyle).toBe("none");
        const opened = context.waitForEvent("page");
        await page.keyboard.press("Home");
        expect(await item.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
        expect(await item.evaluate(outline)).toEqual(ring);
        expect((await signOut.evaluate(outline)).outlineStyle).toBe("none");
        await page.keyboard.press("Enter");
        const editor = await opened;
        await editor.waitForURL(h.origin + editorPath);
        expect(await editor.locator("body").innerText()).toBe("Research downtime editor entry");
        expect(new URL(page.url()).pathname).toBe("/next/");
      }
    } finally { await context.close(); }
  }
}, 60_000);

it.each(sizes.flatMap(size => [true, false].map(named => ({ size, named }))))(
  "shows Research rename attribution at $size.width x $size.height (named: $named, #2325)", async ({ size, named }) => {
  const path = `/authoring/projects/${h.projectId}`;
  let renamed = false;
  const { context, page } = await open("owner", size, async page => {
    await mockResearchSession(page, "owner", { user: { id: h.actors.owner!.principalId, displayName: "Alex Rivera" } });
    await page.route("**" + path, async route => {
      const response = await h.request(path);
      const { project } = await response.json() as { project: Record<string, unknown> };
      await route.fulfill({ json: { project: { ...project, title: renamed ? "Their new name" : "Original name",
        projectVersion: renamed ? 5 : 4 } } });
    });
    await page.route(`**/api/projects/${h.projectId}`, async route => {
      expect(route.request().method()).toBe("PATCH");
      expect(route.request().postDataJSON()).toMatchObject({ expectedVersion: 4, name: "My new name" });
      renamed = true;
      await route.fulfill({ status: 409, json: { error: { code: "stale_change", message: "The project version is stale.",
        current: { name: "Their new name", version: 5, changedBy: named ? "Sam Lee" : null, changedAt: "2026-12-27T15:04:00.000Z" } } } });
    });
  });
  try {
    await page.locator("[data-gear]").click();
    const name = card(page, "name");
    const input = name.locator("input");
    await expect.poll(() => input.inputValue()).toBe("Original name");
    await input.fill("My new name");
    await name.locator("[data-ps-name-save]").click();
    const conflict = name.locator("[data-ps-conflict]");
    await conflict.waitFor();
    const attribution = named ? "saved by Sam Lee at 3:04 pm" : "saved at 3:04 pm";
    expect(await conflict.innerText()).toContain(`Now in effect: “Their new name”, ${attribution}.`);
    await capture(page, named ? "shared-name-conflict" : "shared-name-conflict-unknown");
  } finally { await context.close(); }
}, 60_000);

it.each(sizes)("shows who saved the current setting until they leave, at $width x $height (#2325)", async size => {
  const currentRevision = async () => (await (await h.request(settingsPath())).json() as { settingsRevision: number }).settingsRevision;
  const patch = (who: string, baseSettingsRevision: number, setting: string, value: unknown) =>
    h.request(settingsPath(), who, { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseSettingsRevision, setting, value, clientMutationId: randomUUID() }) });
  const stillKey = "visualOnlyStillDurationMs";
  const editor = h.actors.editor!.principalId, owner = h.actors.owner!;
  const { context, page } = await open("owner", size);
  try {
    await h.db.exec("ALTER TABLE stt_settings_revisions ALTER COLUMN created_at SET DEFAULT TIMESTAMPTZ '2026-12-27T15:04:00Z'");
    await h.auth.changeMembership(h.projectId, owner, editor, "producer");
    expect((await patch("owner", await currentRevision(), stillKey, 5000)).status).toBe(200);
    await page.locator("[data-gear]").click();
    await section(page, "video");
    const still = card(page, "still"), input = still.locator("input");
    const conflict = still.locator("[data-ps-conflict]");
    await expect.poll(() => input.inputValue()).toBe("5");
    const base = await currentRevision();
    expect((await patch("editor", base, stillKey, 6000)).status).toBe(200);
    // A newer save to a different field must not get credit for the 6 s.
    await h.db.exec("ALTER TABLE stt_settings_revisions ALTER COLUMN created_at SET DEFAULT TIMESTAMPTZ '2026-12-27T15:05:00Z'");
    expect((await patch("owner", base, "hideEncodedBars", true)).status).toBe(200);
    const denied = await patch("outsider", base, stillKey, 8000);
    expect(denied.status).toBe(403);
    expect(Object.keys(await denied.json() as object)).toEqual(["error"]);
    const refused = await patch("owner", base, stillKey, 8000);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ currentValue: 6000, currentChangedBy: "Sam Lee",
      currentChangedAt: "2026-12-27T15:04:00.000Z" });

    let delivered = false;
    const duringReadback = async (route: Route) => {
      if (route.request().method() !== "PATCH") { await route.fallback(); return; }
      const response = await h.request(settingsPath(), "owner", { method: "PATCH",
        headers: { "Content-Type": "application/json" }, body: route.request().postData() });
      expect(response.status).toBe(409);
      // Advance the whole settings revision after the refusal, without changing the still setting.
      expect((await patch("owner", await currentRevision(), "hideEncodedBars", false)).status).toBe(200);
      delivered = true;
      if (size.width === 1280) await route.fulfill({ status: response.status, json: await response.json() as unknown });
      else await route.abort("failed");
    };
    const writePath = "**" + settingsPath();
    await page.route(writePath, duringReadback);
    await input.fill("8"); await input.press("Enter");
    await conflict.waitFor();
    expect(delivered).toBe(true);
    await page.unroute(writePath, duringReadback);
    expect(await conflict.innerText()).toContain("Sam Lee changed this while you had settings open");
    expect(await conflict.innerText()).toContain("Now in effect: 6 s, saved by Sam Lee at 3:04 pm.");
    const attributedRead = settingsPath() + `?setting=${stillKey}&baseSettingsRevision=${base}`;
    const deniedRead = await h.request(attributedRead, "outsider");
    expect(deniedRead.status).toBe(403);
    expect(Object.keys(await deniedRead.json() as object)).toEqual(["error"]);
    await conflict.scrollIntoViewIfNeeded();
    const bounds = (await conflict.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(size.width);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(size.height);
    await capture(page, "still-conflict");
    await conflict.getByRole("button", { name: "Keep 6 s" }).click();

    expect((await patch("editor", await currentRevision(), stillKey, 7000)).status).toBe(200);
    await h.auth.changeMembership(h.projectId, owner, editor, null);
    await input.fill("8"); await input.press("Enter");
    await conflict.waitFor();
    expect(await conflict.innerText()).toContain("This changed while you had settings open");
    expect(await conflict.innerText()).toContain("Now in effect: 7 s, saved at 3:05 pm.");
    expect(await conflict.innerText()).not.toContain("Sam Lee");
    await conflict.getByRole("button", { name: "Apply 8 s again" }).click();
    await saved(page, "still");
    expect((await stored())[stillKey]).toBe(8000);
  } finally {
    await h.db.exec("ALTER TABLE stt_settings_revisions ALTER COLUMN created_at SET DEFAULT now()");
    await h.auth.changeMembership(h.projectId, owner, editor, "editor");
    await h.documents.patchSetting(h.projectId, owner, { baseSettingsRevision: await currentRevision(),
      setting: "hideEncodedBars", value: null, clientMutationId: randomUUID() });
    await context.close();
  }
}, 60_000);

it.each(sizes)("a Producer saves every setting that has data, at $width x $height", async size => {
  const { context, page, errors } = await open("owner", size);
  try {
    await page.locator("[data-gear]").click();
    const name = card(page, "name").locator("input"), next = "Renamed at " + size.width;
    await expect.poll(() => name.isEnabled()).toBe(true);
    await name.fill("   ");
    await card(page, "name").locator("[data-ps-name-save]").click();
    expect(await card(page, "name").getByRole("alert").innerText()).toBe("Enter a name for the project.");
    await name.fill(next);
    await capture(page, "name-editing");
    await name.press("Enter");
    await saved(page, "name");
    expect(await title()).toBe(next);
    expect(await page.locator("[data-toptitle]").innerText()).toBe(next);
    expect(await page.locator(".ps-dialog-title").innerText()).toBe("Project settings · " + next);

    await section(page, "script");
    const wpm = card(page, "pace").locator("[data-r34pace-wpm]"), pace = size.width === 1280 ? 172 : 181;
    await expect.poll(() => wpm.isEnabled()).toBe(true);
    await wpm.fill("261"); await wpm.press("Enter");
    expect(await card(page, "pace").getByRole("alert").innerText()).toBe("Enter a whole number from 60 to 260 words per minute.");
    expect(await wpm.getAttribute("aria-describedby")).toBe("ps-invalid-pace");
    expect(await card(page, "pace").getByRole("alert").evaluate(el => el.getBoundingClientRect().bottom <= el.closest("[data-set-body]")!.getBoundingClientRect().bottom + 1)).toBe(true);
    await capture(page, "pace-invalid");
    await wpm.fill(String(pace));
    expect(await card(page, "pace").getByRole("alert").count()).toBe(0);
    await wpm.press("Enter"); await saved(page, "pace");
    expect((await stored()).narrationPace).toEqual({ source: "manual", manualWordsPerMinute: pace });
    expect(await card(page, "pace").locator("[data-r34pace-inuse]").innerText()).toBe(`Pace in use: ${pace} wpm · manual`);
    expect(await page.locator("[data-r34rt-sub]").innerText()).toContain(pace + " wpm manual");
    await card(page, "pace").evaluate(el => el.scrollIntoView({ block: "end" }));
    await capture(page, "pace-saved");

    const jumpCuts = card(page, "jumpcuts").getByRole("checkbox", { name: "Allow jump cuts", exact: true });
    await page.locator('[data-set-sub="jumpcuts"]').click();
    await expect.poll(() => jumpCuts.isEnabled()).toBe(true);
    expect(await jumpCuts.isChecked()).toBe(false);
    expect(await stored()).not.toHaveProperty("allowJumpCuts");
    // Straight after Presenter image.
    expect(await card(page, "presenter").evaluate(el => el.nextElementSibling?.getAttribute("data-sub"))).toBe("jumpcuts");
    await capture(page, "jump-cuts-off");
    await jumpCuts.check(); await saved(page, "jumpcuts");
    expect((await stored()).allowJumpCuts).toBe(true);
    await capture(page, "jump-cuts-on");
    // The choice is still there after the page is loaded again.
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.locator("[data-gear]").click();
    await section(page, "script");
    await expect.poll(() => jumpCuts.isChecked()).toBe(true);
    await card(page, "jumpcuts").getByRole("button", { name: "Reset Allow jump cuts to default" }).click(); await saved(page, "jumpcuts");
    expect(await jumpCuts.isChecked()).toBe(false);
    expect(await stored()).not.toHaveProperty("allowJumpCuts");

    await section(page, "video");
    const still = card(page, "still").locator("input"), seconds = size.width === 1280 ? 5.5 : 6;
    await expect.poll(() => still.isEnabled()).toBe(true);
    await still.fill("31"); await still.press("Enter");
    expect(await card(page, "still").getByRole("alert").innerText()).toBe("Enter a length from 1 to 30 seconds.");
    await still.fill(String(seconds)); await still.press("Tab"); await saved(page, "still");
    await card(page, "motion").getByRole("radio", { name: "None" }).check(); await saved(page, "motion");
    await card(page, "bars").getByRole("checkbox").check(); await saved(page, "bars");
    expect(await stored()).toMatchObject({ visualOnlyStillDurationMs: seconds * 1000, imageMotionDefault: { mode: "none" }, hideEncodedBars: true });
    await capture(page, "images-saved");
    await card(page, "motion").getByRole("radio", { name: "Automatic zoom (default)" }).check(); await saved(page, "motion");
    for (const [sub, label] of [["still", "Still length"], ["bars", "Hide black bars"]] as const) {
      await card(page, sub).getByRole("button", { name: `Reset ${label} to default` }).click(); await saved(page, sub);
    }
    const after = await stored();
    for (const key of ["visualOnlyStillDurationMs", "imageMotionDefault", "hideEncodedBars"]) expect(after).not.toHaveProperty(key);
    expect(after).toHaveProperty("narrationPace");
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it.each(sizes)("an invalid Dim or Feather says which whole numbers are allowed, at $width x $height (#1785)", async size => {
  const { context, page, writes, errors } = await open("owner", size);
  try {
    await page.locator("[data-gear]").click();
    await section(page, "video");
    const box = card(page, "highlight"), save = box.getByRole("button", { name: "Save", exact: true });
    for (const [label, wrong, message, right] of [
      ["Dim (%)", ["", "-1", "5.5", "101"], "Dim must be a whole number from 0 to 100.", size.width === 1280 ? "60" : "61"],
      ["Feather (page units)", ["-1", "5.5", "41"], "Feather must be a whole number from 0 to 40.", size.width === 1280 ? "7" : "8"],
    ] as const) {
      const input = box.getByLabel(label);
      await expect.poll(() => input.isEnabled()).toBe(true);
      for (const value of wrong) {
        await input.fill(value);
        const id = await input.getAttribute("aria-describedby");
        const alert = page.locator("#" + id);
        expect(await alert.innerText()).toBe(message);
        expect(await alert.getAttribute("role")).toBe("alert");
        expect(await input.getAttribute("aria-invalid")).toBe("true");
        expect(await save.isDisabled()).toBe(true);
        // Beside the field: on the same line, to its right.
        const field = (await input.boundingBox())!, words = (await alert.boundingBox())!;
        expect(words.x).toBeGreaterThan(field.x + field.width);
        expect(Math.abs(words.y + words.height / 2 - field.y - field.height / 2)).toBeLessThan(4);
      }
      await input.press("Enter");
      await box.scrollIntoViewIfNeeded(); await capture(page, "invalid-" + label.split(" ")[0]!.toLowerCase());
      expect(writes).toEqual([]);
      await input.fill(right);
      expect(await input.getAttribute("aria-invalid")).toBeNull();
      expect(await box.getByRole("alert").allInnerTexts()).toEqual(["", ""]);
      expect(await save.isEnabled()).toBe(true);
    }
    await save.click();
    await expect.poll(() => box.getByRole("status").innerText()).toBe("Saved.");
    expect((await stored()).highlightAppearance).toEqual(size.width === 1280 ? { dimPercent: 60, featherPageUnits: 7 } : { dimPercent: 61, featherPageUnits: 8 });
    // Typing through a decimal keeps the author's own characters.
    const dim = box.getByLabel("Dim (%)");
    await dim.fill(""); await dim.pressSequentially("1.05");
    expect(await dim.inputValue()).toBe("1.05");
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it.each(sizes)("controls without data say so on hover or focus only, and do nothing, at $width x $height", async size => {
  const { context, page, writes, errors } = await open("owner", size);
  try {
    await page.locator("[data-gear]").click();
    const tip = page.getByRole("tooltip", { name: "Not available yet" });
    for (const id of ["members", "general", "paid", "script", "video", "delivery"]) {
      await section(page, id);
      if (id === "members") {
        await expect.poll(() => page.locator(".ps-person").count()).toBe(4);
        const editor = page.locator(".ps-group-head").filter({ has: page.locator(".ps-group-title").filter({ hasText: /^Editors · /u }) }).locator(".ps-group-can");
        expect(await editor.innerText()).toBe("Research and write the script. Can’t change shared settings or manage members.");
        await editor.scrollIntoViewIfNeeded();
        expect(await editor.evaluate(el => {
          const range = document.createRange(); range.selectNodeContents(el);
          const text = range.getBoundingClientRect(), box = el.getBoundingClientRect();
          const panel = el.closest("[data-set-body]")!.getBoundingClientRect();
          return text.left >= box.left - 1 && text.right <= box.right + 1 &&
            text.top >= panel.top - 1 && text.bottom <= panel.bottom + 1 &&
            text.left >= panel.left - 1 && text.right <= panel.right + 1;
        })).toBe(true);
      }
      await page.mouse.move(1, 1);
      expect(await page.locator("[data-set-body]").innerText()).not.toContain("Not available yet");
      expect(await tip.count()).toBe(0);
      const before = await page.locator("[data-set-body]").innerHTML();
      const controls = await page.locator("[data-ps-na]").all();
      expect(controls.length).toBeGreaterThan(0);
      for (const control of controls) {
        await control.hover();
        expect(await tip.count()).toBe(1);
        expect(await control.getAttribute("aria-describedby")).toBe("ps-na-tip");
        const at = (await tip.boundingBox())!;
        expect(at.x >= 0 && at.y >= 0 && at.x + at.width <= size.width && at.y + at.height <= size.height).toBe(true);
        await page.mouse.move(1, 1);
        await control.focus(); expect(await tip.count()).toBe(1);
        await control.click({ force: true }); await control.press("ArrowDown"); await control.press("Space"); await control.press("x");
      }
      await page.locator(".ps-dialog").focus(); await page.mouse.move(1, 1);
      expect(await page.locator("[data-set-body]").innerHTML()).toBe(before);
      // Nothing runs past the panel's edges.
      expect(await page.locator("[data-set-body]").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.locator("[data-set-body]").evaluate(el => { el.scrollTop = 0; });
      await capture(page, "producer-" + id);
    }
    expect(await page.locator(".ps-dialog").innerText()).not.toMatch(/local starts/iu);
    expect(writes).toEqual([]); expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 90_000);

// #1879 made the page answer every window from 1024 to 1280 wide, switching layout below 1152.
it.each([{ width: 1024, height: 768, nav: 168 }, { width: 1100, height: 800, nav: 168 }, { width: 1151, height: 800, nav: 168 },
  { width: 1152, height: 800, nav: 200 }, { width: 1280, height: 800, nav: 200 }])("fits the page frame at $width wide", async ({ nav, ...size }) => {
  const { context, page, errors } = await open("owner", size);
  try {
    // The header behind the panel and the panel's sidebar change layout at the same width.
    expect(await page.locator(`#next-z10-header [data-df-variant="${nav === 168 ? "1024x768" : "1280x800"}"]`).count()).toBeGreaterThan(0);
    await page.locator("[data-gear]").click();
    const dialog = (await page.locator(".ps-dialog").boundingBox())!, frame = (await page.locator("#next-frame").boundingBox())!;
    expect(dialog.width).toBe(920);
    expect(dialog.x).toBeGreaterThanOrEqual(frame.x); expect(dialog.x + dialog.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(dialog.y).toBeGreaterThanOrEqual(0); expect(dialog.y + dialog.height).toBeLessThanOrEqual(size.height);
    expect((await page.locator(".ps-nav").boundingBox())!.width).toBe(nav);
    for (const id of ["members", "general", "paid", "script", "video", "delivery"]) {
      await section(page, id);
      if (id === "members") await expect.poll(() => page.locator(".ps-person").count()).toBe(4);
      // Neither column scrolls sideways, and no control runs past the panel.
      const past = await page.locator(".ps-dialog").evaluate(el => {
        const edge = el.getBoundingClientRect(), out: string[] = [];
        for (const column of el.querySelectorAll(".ps-nav, [data-set-body]")) if (column.scrollWidth > column.clientWidth) out.push(column.className);
        for (const control of el.querySelectorAll<HTMLElement>("button, input, select, textarea")) {
          const box = control.getBoundingClientRect();
          if (box.width && (box.left < edge.left || box.right > edge.right)) out.push(control.outerHTML);
        }
        return out;
      });
      expect(past).toEqual([]);
      await capture(page, "frame-" + id);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it.each(["editor", "researcher", "viewer"])("shows %s whether jump cuts are allowed, read-only, and the server refuses a change", async role => {
  const change = async (who: string, value: boolean | null) => {
    const { settingsRevision } = await (await h.request(settingsPath())).json() as { settingsRevision: number };
    return h.request(settingsPath(), who, { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseSettingsRevision: settingsRevision, clientMutationId: crypto.randomUUID(), setting: "allowJumpCuts", value }) });
  };
  expect((await change("owner", true)).status).toBe(200);
  try {
    for (const size of sizes) {
      const { context, page, writes, errors } = await open(role, size);
      try {
        await page.locator("[data-gear]").click();
        await page.locator('[data-set-sub="jumpcuts"]').click();
        const box = card(page, "jumpcuts").getByRole("checkbox", { name: "Allow jump cuts", exact: true });
        await expect.poll(() => box.isChecked()).toBe(true);
        expect(await box.isDisabled()).toBe(true);
        expect(await card(page, "jumpcuts").getByRole("button").count()).toBe(0);
        await box.click({ force: true });
        expect(await box.isChecked()).toBe(true);
        await capture(page, role + "-jump-cuts");
        expect(writes).toEqual([]); expect(errors).toEqual([]);
      } finally { await context.close(); }
    }
    for (const value of [false, null]) expect((await change(role, value)).status).toBe(403);
    expect((await stored()).allowJumpCuts).toBe(true);
  } finally { expect((await change("owner", null)).status).toBe(200); }
}, 60_000);

it.each(["editor", "researcher", "viewer"])("shows %s the real values read-only and the server refuses a rename", async role => {
  for (const size of sizes) {
    const { context, page, writes, errors } = await open(role, size);
    try {
      await page.locator("[data-gear]").click();
      expect(await page.locator(".ps-role").innerText()).toBe("You: " + role[0]!.toUpperCase() + role.slice(1));
      expect(await page.locator(".ps-dialog").innerText()).toContain("Only a Producer can change project settings.");
      await expect.poll(() => card(page, "name").locator("input").inputValue()).toBe(await title());
      for (const id of ["members", "general", "paid", "script", "video", "delivery"]) {
        await section(page, id);
        await page.waitForLoadState("networkidle");
        const live = await page.locator("[data-set-body]").evaluate(el => [...el.querySelectorAll<HTMLInputElement>("input, select, textarea, button")]
          .filter(control => !control.disabled && !control.hasAttribute("data-ps-na") && control.offsetParent !== null).map(control => control.outerHTML));
        // The personal switch is the only exception to project settings being read-only.
        const personal = card(page, "spellcheck").getByRole("switch", { name: "Spell check" });
        if (id === "script") {
          expect(await personal.isEnabled()).toBe(true);
          expect(live).toEqual([await personal.evaluate(el => el.outerHTML)]);
        } else expect(live).toEqual([]);
        await capture(page, role + "-" + id);
      }
      expect(writes).toEqual([]); expect(errors).toEqual([]);
    } finally { await context.close(); }
  }
  const before = await title();
  const { project } = await (await h.request("/authoring/projects/" + h.projectId, role)).json() as { project: { projectVersion: number } };
  const refused = await h.request("/authoring/projects/" + h.projectId, role, { method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedProjectVersion: project.projectVersion, clientMutationId: crypto.randomUUID(), title: "Taken over" }) });
  expect(refused.status).toBe(403);
  expect(await title()).toBe(before);
}, 90_000);

it("keeps keyboard focus inside, survives a resize, and gives focus back to what opened it", async () => {
  const { context, page, errors } = await open("owner", sizes[0]!);
  try {
    await page.locator("[data-gear]").focus();
    await page.keyboard.press("Enter");
    expect(await focused(page, ".ps-dialog")).toBe(true);
    await page.keyboard.press("Shift+Tab");
    expect(await page.locator("[data-set-body]").evaluate(el => el.contains(el.ownerDocument.activeElement))).toBe(true);
    await page.keyboard.press("Tab");
    expect(await focused(page, "[data-set-close]")).toBe(true);
    await page.locator('[data-set-sub="pace"]').click();
    expect(await focused(page, '[data-sub="pace"]')).toBe(true);
    const top = await page.locator("[data-set-body]").evaluate(el => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    const wpm = card(page, "pace").locator("[data-r34pace-wpm]");
    await expect.poll(() => wpm.isEnabled()).toBe(true);
    await wpm.fill("15");
    const untouched = await stored();
    await page.setViewportSize(sizes[1]!);
    await page.locator('#next-z10-header [data-df-variant="1024x768"]').first().waitFor();
    expect(await wpm.inputValue()).toBe("15");
    expect(await wpm.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
    // Moving the panel is not leaving the field: nothing was saved, and a later exit still counts.
    expect(await stored()).toEqual(untouched);
    await wpm.press("Tab");
    expect(await card(page, "pace").getByRole("alert").innerText()).toContain("60 to 260");
    await wpm.fill("16");
    // Escape leaves without saving a half-typed value.
    const before = await stored();
    await page.keyboard.press("Escape");
    expect(await page.locator(".ps-dialog").count()).toBe(0);
    expect(await focused(page, "[data-gear]")).toBe(true);
    expect(await stored()).toEqual(before);
    await page.locator("button[data-r34rt]").click();
    await card(page, "pace").waitFor();
    await page.locator("[data-set-close]").click();
    expect(await focused(page, "button[data-r34rt]")).toBe(true);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("keeps the correction, the real choice and the keyboard through failed saves and lost focus", async () => {
  const { context, page, errors } = await open("owner", sizes[0]!);
  const down = (url: URL) => url.pathname.startsWith("/authoring/projects/" + h.projectId);
  const fail = () => page.route(down, route => route.request().method() === "PATCH" ? route.fulfill({ status: 503, json: {} }) : route.continue());
  try {
    await page.locator("[data-gear]").click();
    const name = card(page, "name").locator("input");
    await expect.poll(() => name.isEnabled()).toBe(true);
    await fail();
    await name.fill("Bee"); await name.press("Enter");
    await card(page, "name").locator("[data-ps-failed]").waitFor();
    await name.fill("Bee fixed");
    await page.unroute(down);
    await card(page, "name").locator("[data-ps-retry]").click(); await saved(page, "name");
    expect(await title()).toBe("Bee");
    expect(await name.inputValue()).toBe("Bee fixed");
    await card(page, "name").locator("[data-ps-name-save]").click();
    await expect.poll(title).toBe("Bee fixed");

    await section(page, "video");
    const motion = card(page, "motion"), automatic = motion.getByRole("radio", { name: "Automatic zoom (default)" });
    await expect.poll(() => automatic.isEnabled()).toBe(true);
    await fail();
    await motion.getByRole("radio", { name: "None" }).click();
    await motion.locator("[data-ps-failed]").waitFor();
    await automatic.click();
    expect(await automatic.isChecked()).toBe(true);
    await page.unroute(down);

    const dim = card(page, "highlight").getByLabel("Dim (%)");
    await dim.fill("44"); await dim.press("Enter");
    await expect.poll(() => card(page, "highlight").getByRole("status").innerText()).toBe("Saved.");
    expect(await dim.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
    await dim.evaluate(el => el.blur());
    await page.keyboard.press("Escape");
    expect(await page.locator(".ps-dialog").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("keeps a Viewer's Tab inside the panel and follows a live role change", async () => {
  const { context, page, errors } = await open("viewer", sizes[0]!);
  const actor = h.actors.viewer!.principalId;
  const change = (role: string) => h.request(`/authoring/projects/${h.projectId}/members/${actor}`, "owner", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) });
  const chip = page.locator("[data-topline1] [data-chip]");
  try {
    await page.locator("[data-gear]").click();
    await page.locator('[data-set-sub="images"]').click();
    for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      expect(await page.locator(".ps-dialog").evaluate(el => el.contains(el.ownerDocument.activeElement))).toBe(true);
    }
    expect((await change("editor")).ok).toBe(true);
    await expect.poll(() => page.locator(".ps-role").innerText(), { timeout: 10_000 }).toBe("You: Editor");
    await page.keyboard.press("Escape");
    expect((await change("producer")).ok).toBe(true);
    await expect.poll(() => chip.getAttribute("aria-label"), { timeout: 10_000 }).toBe("Your role: Producer");
    await page.locator("button[data-r34rt]").click();
    const wpm = card(page, "pace").locator("[data-r34pace-wpm]");
    await expect.poll(() => wpm.isEnabled()).toBe(true);
    await wpm.fill("133"); await wpm.press("Enter"); await saved(page, "pace");
    expect(await page.locator("[data-r34rt-sub]").innerText()).toContain("133 wpm manual");
    expect(errors).toEqual([]);
  } finally { await change("viewer"); await context.close(); }
}, 60_000);

it("follows a second role change that lands while the page is reconnecting after the first", async () => {
  const { context, page, errors } = await open("viewer", sizes[0]!);
  const actor = h.actors.viewer!.principalId;
  const change = (role: string) => h.request(`/authoring/projects/${h.projectId}/members/${actor}`, "owner", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) });
  const tickets: number[] = [];
  page.on("response", response => { if (response.url().endsWith("/collaboration-ticket")) tickets.push(response.status()); });
  let editor: Promise<{ membershipVersion: number }> | undefined, changedAgain = false;
  try {
    // The page has already read "Editor"; it is a Producer by the time its new ticket is asked for.
    await page.route("**/collaboration-ticket", async route => {
      const asked = route.request().postDataJSON() as { membershipVersion: number };
      if (!changedAgain && editor && asked.membershipVersion === (await editor).membershipVersion) {
        changedAgain = true;
        await change("producer");
      }
      await route.continue();
    });
    editor = change("editor").then(response => response.json() as Promise<{ membershipVersion: number }>);
    await expect.poll(() => page.locator("[data-topline1] [data-chip]").getAttribute("aria-label"), { timeout: 10_000 }).toBe("Your role: Producer");
    expect(changedAgain).toBe(true);
    await expect.poll(() => tickets.slice(-2)).toEqual([409, 200]);
    await expect.poll(() => page.locator("#next-status").innerText()).toBe("");
    expect(errors).toEqual([]);
  } finally { await change("viewer"); await context.close(); }
}, 60_000);

it("opens the pace setting from the footer while the script is still redrawing for a new role", async () => {
  const { context, page, errors } = await open("viewer", sizes[0]!);
  const actor = h.actors.viewer!.principalId;
  const change = (role: string) => h.request(`/authoring/projects/${h.projectId}/members/${actor}`, "owner", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) });
  let release!: () => void, held = 0;
  const released = new Promise<void>(resolve => { release = resolve; });
  try {
    // The header's own styles load first; the script's redraw then waits for these.
    await page.route(/\/next\/(?!z10-)[^/]+\.css$/u, async route => { held += 1; await released; await route.continue(); });
    expect((await change("producer")).ok).toBe(true);
    await expect.poll(() => held, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.locator("button[data-r34rt]").click();
    await card(page, "pace").waitFor({ timeout: 5_000 });
    release();
    await expect.poll(() => card(page, "pace").locator("[data-r34pace-wpm]").isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  } finally { release(); await page.unrouteAll({ behavior: "ignoreErrors" }); await change("viewer"); await context.close(); }
}, 60_000);

it("keeps the panel open and what was typed when the Producer role is taken away and given back", async () => {
  const actor = h.actors.editor!.principalId;
  const change = async (role: string) => { expect((await h.request(`/authoring/projects/${h.projectId}/members/${actor}`, "owner", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) })).ok).toBe(true); };
  await change("producer");
  const { context, page, writes, errors } = await open("editor", sizes[0]!);
  const role = (text: string) => expect.poll(() => page.locator(".ps-role").innerText(), { timeout: 10_000 }).toBe("You: " + text);
  const about = page.locator(".ps-dialog-heading .ps-about");
  try {
    await page.locator("[data-gear]").click();
    const name = card(page, "name").locator("input"), was = await title();
    await expect.poll(() => name.isEnabled()).toBe(true);
    await name.fill("Half a new na");
    await change("editor"); await role("Editor");
    // Still open, now read-only, showing what is in effect and not the unsaved text.
    await expect.poll(() => name.inputValue()).toBe(was);
    expect(await name.isDisabled()).toBe(true);
    expect(await card(page, "name").getByRole("button").count()).toBe(0);
    expect(await about.innerText()).toContain("Only a Producer can change project settings.");
    expect(await page.locator(".ps-dialog").evaluate(el => el.contains(el.ownerDocument.activeElement))).toBe(true);
    await change("producer"); await role("Producer");
    await expect.poll(() => name.inputValue()).toBe("Half a new na");
    expect(await card(page, "name").locator("[data-ps-name-save]").isVisible()).toBe(true);
    expect(await about.innerText()).toContain("Only Producers change them");
    await card(page, "name").locator("[data-ps-name-cancel]").click();

    await section(page, "script");
    const wpm = card(page, "pace").locator("[data-r34pace-wpm]");
    await expect.poll(() => wpm.isEnabled()).toBe(true);
    const pace = await wpm.inputValue();
    await wpm.fill("14");
    await change("viewer"); await role("Viewer");
    await expect.poll(() => wpm.inputValue()).toBe(pace);
    expect(await wpm.isDisabled()).toBe(true);
    // The reader is still at the same card, not back at the top of the section.
    expect(await wpm.evaluate(el => { const at = el.getBoundingClientRect(), box = el.closest("[data-set-body]")!.getBoundingClientRect();
      return at.top >= box.top && at.bottom <= box.bottom; })).toBe(true);
    await change("producer"); await role("Producer");
    await expect.poll(() => wpm.inputValue()).toBe("14");

    await section(page, "video");
    const dim = card(page, "highlight").getByLabel("Dim (%)");
    await expect.poll(() => dim.isEnabled()).toBe(true);
    const dimmed = await dim.inputValue();
    await dim.fill("33");
    await change("editor"); await role("Editor");
    await expect.poll(() => dim.inputValue()).toBe(dimmed);
    expect(await dim.isDisabled()).toBe(true);
    await change("producer"); await role("Producer");
    await expect.poll(() => dim.inputValue()).toBe("33");
    expect(writes).toEqual([]);
    // The renewed access really saves.
    await dim.press("Enter");
    await expect.poll(() => card(page, "highlight").getByRole("status").innerText()).toBe("Saved.");
    expect((await stored()).highlightAppearance).toMatchObject({ dimPercent: 33 });
    expect(errors).toEqual([]);
  } finally { await change("editor"); await context.close(); }
}, 90_000);

const memberPath = (who: string) => `/authoring/projects/${h.projectId}/members/${h.actors[who]!.principalId}`;
const accessPath = () => `/authoring/projects/${h.projectId}/access`;

it("keeps the denied project message on an account sign-in host", async () => {
  const context = await signedInContext("outsider", sizes[0]!);
  try {
    const page = await context.newPage();
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    await page.locator('#next-frame[data-state="error"]').waitFor();
    expect(await page.locator("#next-status").innerText()).toBe(
      `Could not load the project. Open it in an authorized browser.\nMember code: ${h.actors.outsider!.principalId}`,
    );
  } finally { await context.close(); }
}, 30_000);

it("manages local members by code and rechecks refusals without presence", async () => {
  const { context, page, errors } = await open("owner", sizes[0]!, async page => {
    await page.route("**/authoring/account", async route => {
      const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      const account = await response.json() as Record<string, unknown>;
      await route.fulfill({ response, json: { ...account, scriptPresence: false } });
    });
  });
  const body = page.locator("[data-set-body]");
  const input = body.getByLabel("Member code", { exact: true });
  const add = body.getByRole("button", { name: "Add member", exact: true });
  const code = (who: string) => h.actors[who]!.principalId;
  const row = (who: string) => who === "owner"
    ? body.locator(".ps-person").filter({ has: page.getByLabel(`Role for ${code(who)}`, { exact: true }) })
    : body.getByRole("listitem", { name: `Sam Lee · ${code(who)}`, exact: true });
  const group = (role: string) => body.getByRole("list", { name: new RegExp("^" + role + " · ") });
  const remove = row("outsider").getByRole("button", { name: "Remove", exact: true });
  const ownerActor = h.actors.owner!, editorActor = h.actors.editor!;
  let promoted = false;
  try {
    const memberCode = code("outsider");

    await page.locator("[data-gear]").click();
    await section(page, "members");
    expect(await body.getByLabel("Email address to invite").count()).toBe(0);
    await input.fill(memberCode);
    await add.click();
    await row("outsider").and(group("Viewers").locator("li")).waitFor();
    expect(await body.getByText("Member added.", { exact: true }).isVisible()).toBe(true);
    expect(await input.inputValue()).toBe("");

    await row("outsider").getByRole("combobox").selectOption("editor");
    await row("outsider").getByRole("button", { name: "Change role", exact: true }).click();
    await row("outsider").and(group("Editors").locator("li")).waitFor();
    expect(await row("outsider").getByRole("combobox").inputValue()).toBe("editor");
    for (const who of ["editor", "outsider"]) {
      const duplicate = row(who).and(group("Editors").locator("li"));
      expect(await duplicate.locator("code").innerText()).toBe(code(who));
      expect(await duplicate.locator("code").isVisible()).toBe(true);
    }
    const confirmation = page.waitForEvent("dialog");
    const cancelling = remove.click();
    const prompt = await confirmation;
    await prompt.dismiss();
    await cancelling;
    expect(prompt.message()).toBe("Remove this member’s access immediately?");
    expect(await row("outsider").count()).toBe(1);
    page.once("dialog", prompt => { void prompt.accept(); });
    await remove.click();
    await row("outsider").waitFor({ state: "detached" });
    expect(await row("editor").count()).toBe(1);
    expect((await h.request(accessPath(), "outsider")).status).toBe(403);

    const owner = row("owner");
    await owner.getByRole("combobox").selectOption("viewer");
    const lastProducer = page.waitForResponse(response => response.url().endsWith(memberPath("owner")) &&
      response.request().method() === "PATCH");
    await owner.getByRole("button", { name: "Change role", exact: true }).click();
    expect((await lastProducer).status()).toBe(403);
    await body.getByText("Access could not be changed. Keep at least one Producer; use a known member code.", { exact: true }).waitFor();
    expect(await owner.and(group("Producers").locator("li")).count()).toBe(1);

    // Lose authority only after the browser sends a member write with its old role.
    await page.route("**" + memberPath("outsider"), async route => {
      await h.auth.changeMembership(h.projectId, ownerActor, editorActor.principalId, "producer");
      promoted = true;
      await h.auth.changeMembership(h.projectId, editorActor, ownerActor.principalId, "editor");
      await route.continue();
    }, { times: 1 });
    const refused = page.waitForResponse(response => response.url().endsWith(memberPath("outsider")) &&
      response.request().method() === "PATCH");
    await input.fill(memberCode);
    await add.click();
    expect((await refused).status()).toBe(403);
    await body.getByText("Only Producers manage members.", { exact: true }).waitFor();
    expect(await body.getByLabel("Member code", { exact: true }).count()).toBe(0);
    expect(await body.getByRole("button", { name: /^(Add member|Change role|Remove)$/u }).count()).toBe(0);
    expect((await h.request(accessPath(), "outsider")).status).toBe(403);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    if (promoted) {
      await h.auth.changeMembership(h.projectId, editorActor, ownerActor.principalId, "producer");
      await h.auth.changeMembership(h.projectId, ownerActor, editorActor.principalId, "editor");
    }
  }
}, 60_000);

it.each([true, false])("checks a committed member grant with a lost response (roster available: %s)", async available => {
  const { context, page } = await open("owner", sizes[0]!);
  const id = h.actors.outsider!.principalId;
  const member = page.getByRole("listitem", { name: `Sam Lee · ${id}`, exact: true });
  let grantStatus: number | undefined;
  try {
    await page.locator("[data-gear]").click();
    await section(page, "members");
    await page.getByRole("list", { name: "Producers · 1", exact: true }).waitFor();
    // Keep this route until the page closes. When a { times: 1 } route is the last one, Playwright turns
    // interception off as it expires. A read the page starts at that moment can be answered without
    // Playwright ever reporting it, and the roster read below starts exactly then.
    await page.route("**" + memberPath("outsider"), async route => {
      const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      grantStatus = response.status();
      if (!available) await page.route(`**/authoring/projects/${h.projectId}/members`,
        read => read.fulfill({ status: 503 }), { times: 1 });
      await route.abort("failed");
    });
    await page.getByLabel("Member code", { exact: true }).fill(id);
    // The upstream 200 is recorded before the browser loses the reply. It is
    // not a signal that the browser has even started its reconciliation read.
    const [failedGrant, roster] = await Promise.all([
      page.waitForEvent("requestfailed", { predicate: request => request.method() === "PATCH" &&
        request.url() === h.origin + memberPath("outsider"), timeout: 15_000 }),
      page.waitForResponse(response => grantStatus !== undefined && response.request().method() === "GET" &&
        response.url() === h.origin + `/authoring/projects/${h.projectId}/members`, { timeout: 15_000 }),
      page.getByRole("button", { name: "Add member", exact: true }).click(),
      expect.poll(() => grantStatus).toBe(200),
    ]);
    expect(failedGrant.failure()?.errorText).toBe("net::ERR_FAILED");
    expect(roster.status()).toBe(available ? 200 : 503);
    if (available) {
      expect(await roster.json()).toMatchObject({ projectId: h.projectId,
        members: expect.arrayContaining([expect.objectContaining({ actorId: id, role: "viewer" })]) as unknown });
    }
    // The controller rejects a 503 from its headers; it never consumes that
    // response's body. Do not wait for a body-completion event on that path.
    await page.getByText(available ? "Member added." : "Couldn’t confirm the access change. Reopen Members to check.",
      { exact: true }).waitFor({ timeout: 5000 });
    expect((await h.request(accessPath(), "outsider")).status).toBe(200);
    if (!available) {
      await page.getByText("Could not read the members.", { exact: true }).waitFor({ timeout: 5000 });
      expect(await member.count()).toBe(0);
      await section(page, "general");
      await section(page, "members");
    }
    await member.waitFor({ timeout: 5000 });
  } finally {
    await context.close();
    await h.auth.changeMembership(h.projectId, h.actors.owner!, id, null);
  }
}, 30_000);

it("refreshes the reopened Members section when its pending grant completes", async () => {
  const { context, page } = await open("owner", sizes[0]!);
  const id = h.actors.outsider!.principalId;
  const member = page.getByRole("listitem", { name: `Sam Lee · ${id}`, exact: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.route("**" + memberPath("outsider"), async route => {
      await held;
      await route.continue();
    }, { times: 1 });
    await page.locator("[data-gear]").click();
    await section(page, "members");
    await page.getByLabel("Member code", { exact: true }).fill(id);
    const started = page.waitForRequest(request => request.url().endsWith(memberPath("outsider")));
    await page.getByRole("button", { name: "Add member", exact: true }).click();
    await started;
    await section(page, "general");
    await section(page, "members");
    await page.getByRole("list", { name: "Producers · 1", exact: true }).waitFor();
    expect(await member.count()).toBe(0);
    const grant = page.waitForResponse(response => response.url().endsWith(memberPath("outsider")));
    release();
    expect((await grant).status()).toBe(200);
    await member.waitFor({ timeout: 5000 });
  } finally {
    release();
    await context.close();
    await h.auth.changeMembership(h.projectId, h.actors.owner!, id, null);
  }
}, 30_000);

it.each(sizes)("explains a failed add after leaving Members at $width x $height", async size => {
  const { context, page } = await open("owner", size);
  const id = h.actors.outsider!.principalId;
  const input = page.getByLabel("Member code", { exact: true });
  const add = page.getByRole("button", { name: "Add member", exact: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.route("**" + memberPath("outsider"), async route => {
      await held;
      await route.fulfill({ status: 400, json: { error: "invalid_member" } });
    }, { times: 1 });
    await page.locator("[data-gear]").click();
    await section(page, "members");
    await input.fill(id);
    const started = page.waitForRequest(request => request.url().endsWith(memberPath("outsider")));
    await add.click();
    await started;
    await section(page, "general");
    await section(page, "members");
    await input.fill(h.actors.researcher!.principalId);
    expect(await add.isDisabled()).toBe(true);
    await section(page, "general");
    const failed = page.waitForResponse(response => response.url().endsWith(memberPath("outsider")));
    release();
    expect((await failed).status()).toBe(400);
    await section(page, "members");
    const body = page.locator("[data-set-body]");
    await body.getByText("Couldn’t add this member. Ask them for their signed-in member code.", { exact: true }).waitFor();
    expect(await add.isEnabled()).toBe(true);
    await body.getByRole("list", { name: "Producers · 1", exact: true }).waitFor();
    expect(await body.getByRole("listitem", { name: new RegExp(id, "u") }).count()).toBe(0);
  } finally { release(); await context.close(); }
}, 30_000);

it.each(sizes)("shows the current member code when the account changes during project load at $width x $height", async size => {
  const context = await signedInContext("viewer", size);
  try {
    const page = await context.newPage();
    await page.route("**/authoring/account", async route => {
      const previous = await h.request("/authoring/account", "viewer");
      await context.addCookies([{ name: "qa_account", value: h.cookies.outsider!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      await route.fulfill({ status: previous.status, body: await previous.text(), contentType: "application/json" });
    }, { times: 1 });
    let staleError: unknown;
    await page.route(`**/authoring/projects/${h.projectId}/document`, async route => {
      const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      staleError = await response.json();
      await route.fulfill({ response });
    }, { times: 1 });
    await page.goto(h.origin + "/?project=" + h.projectId);
    await page.locator('#next-frame[data-state="error"]').waitFor();
    expect(staleError).toEqual({ error: "csrf_required" });
    const status = await page.locator("#next-status").innerText();
    expect(status).toContain(`Member code: ${h.actors.outsider!.principalId}`);
    expect(status).not.toContain(h.actors.viewer!.principalId);
  } finally { await context.close(); }
}, 30_000);

it.each(sizes)("shows a denied account's own member code, with sign-in required, at $width x $height", async size => {
  const context = await signedInContext("outsider", size);
  try {
    const page = await context.newPage();
    const url = h.origin + "/?project=" + h.projectId;
    const failed = page.locator('#next-frame[data-state="error"]');
    await page.goto(url);
    await failed.waitFor();
    expect(await page.getByText(`Member code: ${h.actors.outsider!.principalId}`, { exact: true }).isVisible()).toBe(true);
    expect(await page.title()).toBe("VERA Authoring");
    expect(await page.locator("[data-prose], [data-toptitle]").count()).toBe(0);

    await page.route("**/authoring/account", async route => {
      const response = await h.request("/authoring/account", "outsider");
      const account = await response.json() as Record<string, unknown>;
      await route.fulfill({ status: response.status, json: { ...account, membershipManagedByCatalog: true } });
    }, { times: 1 });
    await page.reload();
    await failed.waitFor();
    expect(await page.getByText(/^Member code: /u).count()).toBe(0);

    await context.clearCookies();
    await page.reload();
    await failed.waitFor();
    expect(await page.getByRole("button", { name: "Sign in", exact: true }).isVisible()).toBe(true);
    expect(await page.getByText(/^Member code: /u).count()).toBe(0);
  } finally { await context.close(); }
}, 30_000);

it("keeps local member controls off when the signed-in host reports catalog membership", async () => {
  const { context, page, errors } = await open("owner", sizes[0]!, async page => {
    // Exercise the browser's catalog capability with the disposable account host.
    await page.route("**/authoring/account", async route => {
      const response = await h.request("/authoring/account");
      const account = await response.json() as Record<string, unknown>;
      await route.fulfill({ status: response.status, json: { ...account, membershipManagedByCatalog: true, scriptPresence: false } });
    });
    const accessPath = `/authoring/projects/${h.projectId}/access`;
    await page.route("**" + accessPath, async route => {
      const response = await h.request(accessPath);
      const access = await response.json() as Record<string, unknown>;
      await route.fulfill({ status: response.status, json: { ...access, admissionGeneration: "1" } });
    });
  });
  try {
    await page.locator("[data-gear]").click();
    await section(page, "members");
    const body = page.locator("[data-set-body]");
    // A catalog receipt without the Research routes must fail closed, not
    // offer a local roster or a local mutation as a fallback.
    await body.getByText("Could not read the members.", { exact: true }).waitFor();
    expect(await body.getByLabel("Email address to invite").isDisabled()).toBe(true);
    expect(await body.locator(".ps-person").count()).toBe(0);
    expect(await body.getByLabel("Member code", { exact: true }).count()).toBe(0);
    expect(await body.getByRole("button", { name: /^(Add member|Change role|Remove)$/u }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

async function enrollLocalBrowser(page: Page, local: typeof h) {
  await page.goto(local.origin + "/next/");
  await page.evaluate(async code => {
    const enrolled = await fetch("/authoring/session", { method: "POST", headers: { "X-VERA-Authoring": "1", "x-vera-launch": code }, body: "{}" });
    localStorage.setItem("vera.authoring.sessionProof", (await enrolled.json() as { sessionProof: string }).sessionProof);
  }, local.host.authoringLaunchCode!);
}

it("shows the enrolled browser's member code when a local project refuses access", async () => {
  const local = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const context = await browser.newContext({ viewport: sizes[0]! });
  try {
    const page = await context.newPage();
    const url = local.origin + "/?project=" + local.projectId;
    await local.auth.changeMembership(local.projectId, local.actors.owner!, local.actors.editor!.principalId, null);
    await page.goto(url);
    await page.locator('#next-frame[data-state="error"]').waitFor();
    expect(await page.getByText(/^Member code: /u).count()).toBe(0);

    await enrollLocalBrowser(page, local);
    await page.goto(url);
    await page.locator('#next-frame[data-state="error"]').waitFor();
    expect(await page.locator("#next-status").innerText()).toContain("ask a Producer for access");
    expect(await page.getByText(`Member code: ${local.actors.editor!.principalId}`, { exact: true }).isVisible()).toBe(true);
  } finally { await context.close(); await local.stop(); }
}, 60_000);

it("lists the members to a local Producer", async () => {
  const local = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, { owner: "Olive", editor: "Edda", viewer: "Vic" }, true);
  // The local browser is the Editor's identity; make that person a Producer.
  await local.auth.changeMembership(local.projectId, local.actors.owner!, local.actors.editor!.principalId, "producer");
  const context = await browser.newContext({ viewport: sizes[0]! }), page = await context.newPage();
  try {
    await enrollLocalBrowser(page, local);
    await page.goto(local.origin + "/next/?project=" + local.projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.locator("[data-gear]").click();
    await section(page, "members");
    await expect.poll(() => page.locator("[data-set-body] .ps-about").first().innerText()).toBe("3 members · 2 can write the script");
    expect((await page.locator(".ps-person-name").allInnerTexts()).length).toBe(3);
    expect(await page.getByLabel("Member code", { exact: true }).count()).toBe(0);
  } finally { await context.close(); await local.stop(); }
}, 60_000);

it.each(sizes)("S18 project transition defaults save independently of the script at $width x $height", async size => {
  const before: unknown = await (await h.request("/authoring/projects/" + h.projectId + "/document")).json();
  const write = async (who: string, value: unknown) => {
    const { settingsRevision } = await (await h.request(settingsPath())).json() as { settingsRevision: number };
    return h.request(settingsPath(), who, { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseSettingsRevision: settingsRevision, clientMutationId: crypto.randomUUID(), setting: "transitions", value }) });
  };
  const defaults = { presenterToBroll: null, brollToPresenter: null, brollToBroll: null };
  const entries = [{ id: cross, startingDurationFrames: 12 }];
  expect((await write("owner", { entries, defaults })).status).toBe(200);
  const { context, page, errors } = await open("owner", size);
  try {
    const gear = async () => {
      await page.locator("[data-gear]").click();
      await section(page, "video");
    };
    await gear();
    const duration = card(page, "trlist").getByRole("spinbutton", { name: "Cross Dissolve starting duration in frames" });
    await expect.poll(() => duration.isEnabled()).toBe(true);
    await duration.fill("16");
    await duration.press("Tab");
    await expect.poll(async () => (await stored()).transitions).toEqual({ entries: [{ id: cross, startingDurationFrames: 16 }], defaults });
    const select = card(page, "trans").getByRole("combobox", { name: "Default transition, B-roll → B-roll" });
    await expect.poll(() => select.isEnabled()).toBe(true);
    await select.selectOption(cross);
    const next = { entries: [{ id: cross, startingDurationFrames: 16 }], defaults: { ...defaults, brollToBroll: cross } };
    await expect.poll(async () => (await stored()).transitions).toEqual(next);
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await gear();
    await expect.poll(() => select.inputValue()).toBe(cross);
    expect(await duration.inputValue()).toBe("16");
    expect(await card(page, "trlist").getByRole("button", { name: "Remove Cross Dissolve", exact: true }).isDisabled()).toBe(true);
    const refusal = await write("owner", { entries: [], defaults });
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({ operationCode: "TRANSITION_IS_DEFAULT" });
    expect((await write("editor", { entries, defaults })).status).toBe(403);
    const editor = await open("editor", size);
    try {
      await editor.page.locator("[data-gear]").click();
      await section(editor.page, "video");
      const readOnly = card(editor.page, "trans").getByRole("combobox", { name: "Default transition, B-roll → B-roll" });
      await expect.poll(() => readOnly.inputValue()).toBe(cross);
      expect(await readOnly.isDisabled()).toBe(true);
      expect(editor.writes).toEqual([]);
      expect(editor.errors).toEqual([]);
    } finally { await editor.context.close(); }
    expect(await (await h.request("/authoring/projects/" + h.projectId + "/document")).json()).toEqual(before);
    expect(errors).toEqual([]);
    await capture(page, "s18-defaults-reloaded");
  } finally {
    await context.close();
    expect((await write("owner", { entries, defaults })).status).toBe(200);
    expect((await write("owner", null)).status).toBe(200);
  }
}, 60_000);

it("measures a published take before saving it and preserves the manual pace", async () => {
  const { context, page, writes } = await open("owner", sizes[0]!);
  const pace = card(page, "pace"), footage = pace.getByRole("radio", { name: "Calculate from footage" });
  const openPace = async () => {
    await page.locator("[data-gear]").click();
    await section(page, "script");
  };
  try {
    await openPace();
    const wpm = pace.getByRole("spinbutton", { name: "Manual narration pace, words per minute" });
    await expect.poll(() => wpm.isEnabled()).toBe(true);
    await wpm.fill("155"); await wpm.press("Enter"); await saved(page, "pace");
    await footage.check({ timeout: 3_000 });
    await pace.getByText("No timed speech samples are available for this project.").waitFor();
    expect(await page.locator("[data-r34rt-sub]").innerText()).toContain("155 wpm manual");
    const { document, revision, digest } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = document.activeDraft.blocks.find(block => block.type === "narration");
    if (row?.type !== "narration") throw new Error("Expected narration");
    const words = row.tokens.filter(({ spoken }) => spoken !== false).map(({ id, value }) => ({ id, text: value }));
    const sha256 = "sha256:" + "a".repeat(64), span = { startFrame: 0, endFrame: words.length * 8 };
    const submission = { schemaVersion: "presenter-analysis-submission/v1", projectId: h.projectId,
      script: { documentId: document.id, revision, digest },
      recordings: [{ file: { name: "Narration.mov", sha256, byteSize: 1000 }, separateSound: null,
        hasPicture: true, pictureSize: { width: 1920, height: 1080 }, frameRate: "24/1", durationMs: 60_000,
        shotOn: "2026-12-26", shotAt: null, sync: { state: "not_needed", offsetMs: null } }],
      sentences: [{ rowId: row.id, words }],
      takes: [{ rowId: row.id, recordingSha256: sha256, order: 1, span,
        said: { firstHeard: 0, words: words.map(({ text }) => text) }, readings: [{
        sentenceIndex: 0, cut: span, noCutReason: null, reachesStart: true, reachesEnd: true, quietGaps: [], differences: [],
        said: { firstHeard: 0, words: words.map(({ text }) => text) },
        words: words.map(({ id }, i) => ({ scriptWordId: id, camera: "on", heard: { first: i, last: i },
          timing: "measured", startMs: i * 8 * 1000 / 24, endMs: (i * 8 + 7) * 1000 / 24 })),
      }] }],
    };
    const published = await fetch(h.origin + "/v1/projects/" + h.projectId + "/presenter-recordings/analyses", {
      method: "POST", headers: { authorization: h.bearers.owner!, "content-type": "application/json" },
      body: JSON.stringify(submission),
    });
    expect(published.status, await published.clone().text()).toBe(201);
    const { analysis } = await published.json() as { analysis: { takes: { takeId: string }[] } };
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await openPace();
    await footage.check();
    await pace.getByLabel("Timed speech sample").selectOption(analysis.takes[0]!.takeId);
    const facts = pace.locator("[data-r34sample]");
    expect(await facts.innerText()).toContain(words.slice(0, 3).map(({ text }) => text).join(" "));
    expect(await facts.innerText()).toContain("1 spoken word");
    const before = writes.length;
    await pace.getByRole("button", { name: "Measure pace from this sample" }).click();
    await pace.getByText("Measured: 180 wpm").waitFor();
    expect(await pace.locator("[data-r34pace-result]").innerText()).toContain("1 word ÷");
    expect(writes).toHaveLength(before);
    expect(await page.locator("[data-r34rt-sub]").innerText()).toContain("155 wpm manual");
    const jumpCuts = card(page, "jumpcuts").getByRole("checkbox", { name: "Allow jump cuts", exact: true });
    await page.locator('[data-set-sub="jumpcuts"]').click();
    await jumpCuts.setChecked(!(await jumpCuts.isChecked()));
    await saved(page, "jumpcuts");
    await pace.getByRole("button", { name: "Use 180 wpm" }).click();
    await saved(page, "pace");
    expect((await stored()).narrationPace).toMatchObject({ source: "measured", manualWordsPerMinute: 155,
      measured: { sampleMediaReferenceId: analysis.takes[0]!.takeId, wordsPerMinute: 180 } });
    expect(await page.locator("[data-r34rt-sub]").innerText()).toContain("180 wpm measured");

    const viewer = await open("viewer", sizes[0]!);
    try {
      await viewer.page.locator("[data-gear]").click();
      await section(viewer.page, "script");
      const viewerPace = card(viewer.page, "pace");
      await viewerPace.getByText("Measured: 180 wpm").waitFor();
      expect(await viewerPace.getByRole("radio", { name: "Calculate from footage" }).isDisabled()).toBe(true);
      expect(await viewerPace.getByRole("button", { name: /Use .* wpm/u }).count()).toBe(0);
      expect(viewer.writes).toEqual([]);
    } finally { await viewer.context.close(); }

    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await openPace();
    await pace.getByText("In use", { exact: true }).waitFor();
    expect(await wpm.inputValue()).toBe("155");
    await page.locator('[data-set-sub="jumpcuts"]').click();
    await jumpCuts.setChecked(!(await jumpCuts.isChecked()));
    await saved(page, "jumpcuts");
    await pace.getByRole("radio", { name: "Manual pace" }).check();
    await saved(page, "pace");
    expect(await page.locator("[data-r34rt-sub]").innerText()).toContain("155 wpm manual");
  } finally { await context.close(); }
}, 60_000);

describe("recorded speech samples in Project settings", () => {
  let fixture: typeof h, analysis: PresenterAnalysisV1;
  beforeAll(async () => {
    const { script, submissions: [submission] } = JSON.parse(await readFile(new URL(
      "../../../tests/data/presenter_recordings/example.v1.json", import.meta.url), "utf8")) as {
      script: ScriptDocumentV2; submissions: [PresenterAnalysisSubmissionV1];
    };
    fixture = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, false, undefined, undefined, undefined, script);
    const { revision, digest } = await fixture.documents.getDocument(fixture.projectId, fixture.actors.owner!);
    const response = await fetch(fixture.origin + "/v1/projects/" + fixture.projectId + "/presenter-recordings/analyses", {
      method: "POST", headers: { authorization: fixture.bearers.owner!, "content-type": "application/json" },
      body: JSON.stringify({ ...submission, script: { documentId: script.id, revision, digest } }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    ({ analysis } = await response.json() as { analysis: PresenterAnalysisV1 });
    await fixture.auth.changeMembership(fixture.projectId, fixture.actors.owner!, fixture.actors.editor!.principalId, "producer");
  }, 60_000);
  afterAll(async () => { await fixture?.stop(); });

  async function patch(setting: "narrationPace", value: unknown, who = "owner") {
    const actor = fixture.actors[who]!;
    const { settingsRevision } = await fixture.documents.getSettings(fixture.projectId, actor);
    return await fixture.documents.patchSetting(fixture.projectId, actor, {
      baseSettingsRevision: settingsRevision, clientMutationId: randomUUID(), setting, value,
    });
  }
  async function openPace() {
    return await open("owner", sizes[0]!, undefined, fixture);
  }
  async function showPace(page: Page) {
    await page.locator("[data-gear]").click();
    await section(page, "script");
    return card(page, "pace");
  }

  it("saves the manual fallback independently of the measured pace", async () => {
    await patch("narrationPace", { source: "manual", manualWordsPerMinute: 155 });
    const { context, page } = await openPace();
    try {
      const pace = await showPace(page), footage = pace.getByRole("radio", { name: "Calculate from footage" });
      await footage.check();
      await pace.getByLabel("Timed speech sample").selectOption(analysis.takes[0]!.takeId);
      await pace.getByRole("button", { name: "Measure pace from this sample" }).click();
      await pace.getByRole("button", { name: "Use 125 wpm" }).click();
      await saved(page, "pace");
      const wpm = pace.getByRole("spinbutton");
      await wpm.fill("164"); await wpm.press("Enter"); await saved(page, "pace");
      const { effective } = await fixture.documents.getSettings(fixture.projectId, fixture.actors.owner!);
      expect(effective.narrationPace).toMatchObject({ source: "measured", manualWordsPerMinute: 164,
        measured: { sampleMediaReferenceId: analysis.takes[0]!.takeId, wordsPerMinute: 125 } });
      expect(await footage.isChecked()).toBe(true);
      expect(await page.locator("[data-r34rt-sub]").innerText()).toContain("125 wpm measured");
      await pace.getByRole("radio", { name: "Manual pace" }).check();
      await saved(page, "pace");
      expect(await page.locator("[data-r34rt-sub]").innerText()).toContain("164 wpm manual");
    } finally { await context.close(); }
  }, 60_000);

  it("restores the confirmed measured source when keeping it after a stale manual switch", async () => {
    const measured = { sampleMediaReferenceId: analysis.takes[0]!.takeId, spokenWords: 13, durationMs: 6256, wordsPerMinute: 125 };
    await patch("narrationPace", { source: "measured", manualWordsPerMinute: 164, measured });
    const { context, page } = await openPace();
    try {
      const pace = await showPace(page), manual = pace.getByRole("radio", { name: "Manual pace" });
      await pace.getByText("In use", { exact: true }).waitFor();
      await patch("narrationPace", { source: "measured", manualWordsPerMinute: 165, measured }, "editor");
      // A refused switch can immediately redraw the checked state, so send a user click.
      await manual.click();
      const keep = pace.getByRole("button", { name: "Keep 125 wpm" });
      await keep.waitFor();
      await pace.getByLabel("Timed speech sample").selectOption(analysis.takes[1]!.takeId);
      await keep.click();
      expect(await manual.isChecked()).toBe(false);
      expect(await pace.getByRole("radio", { name: "Calculate from footage" }).isChecked()).toBe(true);
      expect(await pace.getByLabel("Timed speech sample").inputValue()).toBe(analysis.takes[0]!.takeId);
      expect(await pace.getByText("In use", { exact: true }).isVisible()).toBe(true);
    } finally { await context.close(); }
  }, 60_000);

  it("shows recording start positions for colliding take labels and keeps their take IDs", async () => {
    await patch("narrationPace", { source: "manual", manualWordsPerMinute: 155 });
    const { context, page } = await openPace();
    try {
      const pace = await showPace(page);
      await pace.getByRole("radio", { name: "Calculate from footage" }).check();
      const picker = pace.getByLabel("Timed speech sample");
      const labels = picker.locator("option").filter({ hasText: /^A001_C003\.mov · Take 1\b/u });
      await expect.poll(() => labels.allTextContents()).toEqual([
        "A001_C003.mov · Take 1 · 0.834 s", "A001_C003.mov · Take 1 · 14.598 s",
      ]);
      await picker.selectOption({ label: "A001_C003.mov · Take 1 · 14.598 s" });
      expect(await picker.inputValue()).toBe(analysis.takes[2]!.takeId);
      await pace.getByRole("button", { name: "Measure pace from this sample" }).click();
      await pace.getByRole("button", { name: "Use 96 wpm" }).click();
      await saved(page, "pace");
      const { effective } = await fixture.documents.getSettings(fixture.projectId, fixture.actors.owner!);
      expect(effective.narrationPace).toMatchObject({ measured: { sampleMediaReferenceId: analysis.takes[2]!.takeId } });
    } finally { await context.close(); }
  }, 60_000);
});

it("saves only approved Quote box defaults, preserving existing quotes", async () => {
  const choice: SelectableQuoteTemplate = { projectId: h.projectId, projectRevisionId: "revision_" + "d".repeat(24),
    settingSha256: "sha256:" + "a".repeat(64), displayName: "Separate quote", revisionLabel: "r2", attribution: "separate" };
  const otherChoice = { ...choice, projectRevisionId: "revision_" + "e".repeat(24), revisionLabel: "r3" };
  quoteChoices = [choice, otherChoice];
  const { context, page } = await open("owner", sizes[0]!);
  const select = card(page, "tpl").getByRole("combobox", { name: "Quote box" });
  const openTemplates = async (current: Page) => {
    await current.locator("[data-gear]").click();
    await section(current, "video");
  };
  const reload = async () => {
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await openTemplates(page);
  };
  try {
    const current = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const placed = placeResearchQuoteV2(current.document, {
      researchQuoteId: randomUUID(), researchProjectId: randomUUID(), researchSourceId: randomUUID(),
      researchQuoteVersion: 1, spokenText: "A saved quotation", displayText: "A saved quotation",
      speakerName: "Ada", speakerTitle: "Historian", citationText: "Source", italicSpan: null,
      ...selectNewQuoteTemplatePin(h.projectId, undefined, []),
    }, null, { expectedDocumentRevision: current.document.rowEditRevision ?? 0,
      destination: { kind: "gap", sectionId: null, afterRowId: null, beforeRowId: current.document.activeDraft.blocks[0]?.id ?? null } });
    if (!placed.ok) throw new Error(JSON.stringify(placed.diagnostics));
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: current.revision,
      clientMutationId: randomUUID(), document: placed.document });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const quote = before.document.activeDraft.blocks.find(block => block.type === "narration" && block.overlayEvents.some(event => event.quoteBox));
    expect(quote).toMatchObject({ overlayEvents: [{ quoteBox: { templateRevision: EV24_QUOTE_REVISION } }] });
    await reload();
    await expect.poll(() => select.isEnabled(), { timeout: 3_000 }).toBe(true);
    const bars = card(page, "bars").getByRole("checkbox");
    await bars.setChecked(!(await bars.isChecked()));
    await saved(page, "bars");
    await select.selectOption({ label: "Separate quote · r2 (separate attribution)" });
    await saved(page, "tpl", "tplQ");
    expect(await stored()).toHaveProperty("quoteTemplateProjectRevisionId", choice.projectRevisionId);
    await reload();
    await expect.poll(() => select.inputValue()).toBe(choice.projectRevisionId);

    const viewer = await open("viewer", sizes[0]!);
    try {
      await openTemplates(viewer.page);
      const reader = card(viewer.page, "tpl").getByRole("combobox", { name: "Quote box" });
      await expect.poll(() => reader.inputValue()).toBe(choice.projectRevisionId);
      expect(await reader.isDisabled()).toBe(true);
      expect(viewer.writes).toEqual([]);
    } finally { await viewer.context.close(); }

    const view = await h.documents.getSettings(h.projectId, h.actors.owner!);
    const change = await h.request(settingsPath(), "owner", { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseSettingsRevision: view.settingsRevision, clientMutationId: randomUUID(),
        setting: "quoteTemplateProjectRevisionId", value: otherChoice.projectRevisionId }) });
    expect(change.status, await change.text()).toBe(200);
    const [options] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/quote-template-options")),
      select.selectOption({ label: "EV24 Quote Box (default)" }),
    ]);
    expect(options.ok()).toBe(true);
    await card(page, "tpl").getByText("This changed while you had settings open").waitFor();
    expect(await select.inputValue()).toBe(otherChoice.projectRevisionId);
    expect(await stored()).toHaveProperty("quoteTemplateProjectRevisionId", otherChoice.projectRevisionId);

    quoteChoices = [];
    await reload();
    await card(page, "tpl").getByText("The saved template is unavailable. New quotes cannot use it.").waitFor();
    expect(await select.inputValue()).toBe(otherChoice.projectRevisionId);
    expect(await select.locator("option:checked").evaluate(option => (option as HTMLOptionElement).disabled)).toBe(true);
    await select.selectOption({ label: "EV24 Quote Box (default)" });
    await saved(page, "tpl", "tplQ");
    expect(await stored()).not.toHaveProperty("quoteTemplateProjectRevisionId");
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);

    await page.route("**/quote-template-options", route => route.fulfill({ status: 503 }));
    await reload();
    await card(page, "tpl").getByText("Could not load project quote templates.").waitFor();
    expect(await select.isDisabled()).toBe(true);
  } finally { quoteChoices = []; await context.close(); }
}, 90_000);
