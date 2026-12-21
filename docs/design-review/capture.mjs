// Whole-window pairs for the design review: the approved state on the left, the running app on
// the right, same size, in the installed Google Chrome. It judges nothing. See RUNBOOK.md.
//
//   node docs/design-review/capture.mjs authoring --app http://localhost:4704 --designs http://localhost:4701 --out <dir>
//   add --root <Research checkout> for research, --only sources,library, --sizes 1280x800,1024x768
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const args = process.argv.slice(2), side = args[0];
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(option("--root", path.join(here, "../..")));
const appUrl = option("--app"), designsUrl = option("--designs"), out = path.resolve(option("--out", "out/design-review"));
const sizes = option("--sizes", "1280x800,1024x768").split(",");
const only = option("--only")?.split(",");
const read = async (file) => JSON.parse(await readFile(file, "utf8"));
const pairs = (await read(path.join(here, "pairs.json")))[side].filter((pair) => !only || only.includes(pair.id));
const states = (await read(path.join(root, "design/fidelity/states.json"))).states;
const designs = (await read(path.join(root, "design/fidelity/references.json"))).designs;
const perSize = (value, size) => (Array.isArray(value) || typeof value === "string" || !value ? value : value[size]);

async function step(page, { action, target = {}, value, key }) {
  if (action === "press") return page.keyboard.press(key);
  if (action === "open-project") {
    await page.getByRole("link", { name: /^Open .* in Research/ }).first().click();
    return page.getByRole("region", { name: "Research sources" }).waitFor();
  }
  const found = target.selector ? page.locator(target.selector) : page.getByRole(target.role, { name: target.name, exact: true });
  const locator = found.nth(target.nth ?? 0);
  if (action === "select") return locator.selectOption(value);
  if (action === "fill") return locator.fill(value);
  return locator[action]();
}

/* The Script page can block Chrome for many seconds after it opens. Wait for two quick frames
   in a row before touching anything, so a slow page is not reported as a missing control. */
async function settle(page, pause) {
  await page.waitForTimeout(pause);
  /* Some app controls reload the page. An empty page, or Authoring's own loading flag, is not a
     finished screen. */
  await page.waitForFunction(() => document.body?.innerText.trim().length > 40 &&
    !document.querySelector("#next-frame[data-state=loading]"), null, { timeout: 90_000 });
  await page.evaluate(async () => {
    for (let quick = 0, last = performance.now(); quick < 20;) {
      const now = await new Promise(requestAnimationFrame);
      quick = now - last < 200 ? quick + 1 : 0;
      last = now;
    }
  });
}

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" });
await mkdir(out, { recursive: true });
context.setDefaultTimeout(10_000); // a control that is not there should fail quickly
context.setDefaultNavigationTimeout(60_000);
const signIn = await context.newPage();
await signIn.goto(`${appUrl}/sign-in`);
await signIn.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
const appHome = signIn.url();

/* One pair is independent of the next, so capture a few at once. */
const jobs = pairs.flatMap((pair) => sizes.map((size) => ({ pair, size })));
const failures = [];
async function capture({ pair, size }) {
  const [width, height] = size.split("x").map(Number);
  const state = states.find((item) => item.id === pair.state), design = designs.find((item) => item.id === state.design);
  const setup = perSize(state.setup, size) ?? [];
  const left = await context.newPage(), right = await context.newPage();
  try {
    await left.setViewportSize(state.window ?? { width, height });
    await left.goto(`${designsUrl}/${design.id}/${encodeURI(design.entries[state.entry])}${state.query ?? ""}`);
    await settle(left, 2000);
    for (const item of [...(state.viewportSetup?.[size] ?? []), ...setup]) await step(left, item);
    await settle(left, 1000);
    const frame = perSize(state.frame, size);
    const a = await (frame ? left.locator(frame).first() : left).screenshot({ animations: "disabled" });
    await right.setViewportSize({ width, height });
    await right.goto(appHome);
    await right.waitForLoadState("networkidle");
    await settle(right, 1500);
    for (const item of pair.steps === "design" ? setup : pair.steps) await step(right, item);
    await settle(right, 1500);
    const b = await right.screenshot({ animations: "disabled" });
    const name = path.join(out, `${side}-${pair.id}-${size}`);
    await Promise.all([writeFile(`${name}-design.png`, a), writeFile(`${name}-app.png`, b)]);
    const sheet = await context.newPage();
    await sheet.setViewportSize({ width: width * 2 + 24, height: height + 32 });
    const image = (label, png) => `<figure><figcaption>${label}</figcaption><img src="data:image/png;base64,${png.toString("base64")}"></figure>`;
    await sheet.setContent(`<style>body{margin:0;display:flex;gap:24px;background:#777;font:600 16px system-ui;color:#fff}figure{margin:0;width:${width}px}figcaption{height:32px;line-height:32px}</style>${image(`Approved: ${state.id}`, a)}${image("App", b)}`);
    await sheet.screenshot({ path: `${name}.png` });
    await sheet.close();
    console.log(`${name}.png`);
  } catch (error) {
    failures.push(`${pair.id} ${size}: ${error.message.split("\n")[0]}`);
  } finally { await left.close(); await right.close(); }
}
await Promise.all(Array.from({ length: 3 }, async () => { while (jobs.length) await capture(jobs.shift()); }));
await browser.close();
for (const failure of failures) console.error(`NOT CAPTURED ${failure}`);
process.exitCode = failures.length ? 1 : 0;
