import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

let h: Awaited<ReturnType<typeof accountFixture>>, browser: Browser;
beforeAll(async () => {
  h = await accountFixture();
  await h.addResearcher();
  browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
}, 60_000);
afterAll(async () => { await browser?.close(); await h?.stop(); });

const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];
const settingsPath = () => "/authoring/projects/" + h.projectId + "/settings";
const stored = async () => (await (await h.request(settingsPath())).json() as { settings: Record<string, unknown> | null }).settings ?? {};
const title = async () => (await (await h.request("/authoring/projects/" + h.projectId)).json() as { project: { title: string } }).project.title;
async function open(who: string, viewport: typeof sizes[number]): Promise<{ context: BrowserContext; page: Page; errors: string[]; writes: string[] }> {
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage(), errors: string[] = [], writes: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (["PATCH", "PUT"].includes(request.method())) writes.push(request.url()); });
  await page.goto(h.origin + "/next/?project=" + h.projectId);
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
      if (id === "members") await expect.poll(() => page.locator(".ps-person").count()).toBe(4);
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
        expect(live).toEqual([]);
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
