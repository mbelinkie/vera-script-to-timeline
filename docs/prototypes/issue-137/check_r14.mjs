// Checks the approved r14 review page in a real browser. About a minute.
//   node docs/prototypes/issue-137/check_r14.mjs [--react FOLDER] [--built-in]
// r14 loads React from unpkg.com. Offline, --react names a folder holding
// react.production.min.js and react-dom.production.min.js (18.3.1).
// --built-in also runs r14's own "Run checks", which takes many minutes.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const page14 = "Shared S03 Review Foundation - issue 137 r14.dc.html";
const args = process.argv.slice(2);
const react = args.includes("--react") ? args[args.indexOf("--react") + 1] : null;
const problems = [];
const fail = (where, what) => problems.push(`${where}: ${what}`);
// Two defects the approved page has. r14 stays as it is; the #128 and #138
// designs fix them in their own copies.
const known = { drag: 0, focus: 0 };

const digest = createHash("sha256").update(readFileSync(join(here, page14))).digest("hex");
if (digest !== "e9242e5d8668e45068550852cdef88a00ab665b6c19966fe924aa6e2f63171a0") {
  throw new Error("r14 is not the approved file: " + digest);
}

const server = createServer((request, response) => {
  const name = basename(decodeURIComponent(new URL(request.url, "http://x").pathname));
  try {
    const type = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "text/javascript" : "text/css";
    response.writeHead(200, { "content-type": type + "; charset=utf-8" }).end(readFileSync(join(here, name)));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/${encodeURIComponent(page14)}?surface=review`;
const browser = await chromium.launch();

async function open(query) {
  const page = await browser.newPage({ viewport: { width: 1700, height: 1300 } });
  page.on("pageerror", (error) => fail(query, "page error " + error.message));
  if (react) {
    await page.route("https://unpkg.com/**", (route) => route.fulfill({
      contentType: "text/javascript",
      headers: { "access-control-allow-origin": "*" },
      path: join(react, basename(new URL(route.request().url()).pathname)),
    }));
  }
  await page.goto(base + query);
  await page.waitForSelector("[data-frame] [data-scroller]");
  return page;
}

const settle = (page) => page.evaluate(() => new Promise((done) => setTimeout(done, 200)));

// Everything one screen must satisfy. Runs inside the page.
function inspect([width, height]) {
  const found = [];
  const frame = document.querySelector("[data-frame]");
  const box = frame.getBoundingClientRect();
  if (Math.round(box.width) !== width || Math.round(box.height) !== height) {
    found.push(`product is ${box.width} x ${box.height}`);
  }
  const scroller = frame.querySelector("[data-scroller]");
  if (scroller.scrollWidth > scroller.clientWidth) found.push("scrolls sideways");
  const editors = [...frame.querySelectorAll(
    '[contenteditable="true"], [role=textbox], textarea, select, input:not([type=checkbox]):not([type=radio]), [draggable="true"], [data-tr-trigger], [data-seam]',
  )].map((item) => item.outerHTML.slice(0, 80));
  const editWords = /^(\+ Add|Delete row|Remove|Undo|Trim|Cut on narration|Locate file|Rename)/;
  editors.push(...[...frame.querySelectorAll("button")].map((b) => b.textContent.trim()).filter((t) => editWords.test(t)));
  if (editors.length) found.push("editor controls: " + editors.join(" | "));
  const ids = [...frame.querySelectorAll("[id]")].map((item) => item.id);
  if (new Set(ids).size !== ids.length) found.push("repeated id");
  const occurrences = [...frame.querySelectorAll("[data-occ]")].filter((o) => o.checkVisibility({ visibilityProperty: true }));
  if (new Set(occurrences.map((o) => o.dataset.occ)).size !== occurrences.length) found.push("repeated row occurrence");
  for (const item of frame.querySelectorAll("[inert] button, [inert] [tabindex]")) {
    item.focus();
    if (document.activeElement === item) found.push("former row takes focus");
  }
  const footer = frame.querySelector("[data-product-footer]");
  if (footer) {
    for (const top of [0, scroller.scrollHeight / 2, scroller.scrollHeight]) {
      scroller.scrollTop = top;
      const f = footer.getBoundingClientRect();
      if (f.bottom > box.bottom + 1 || f.top < box.top) found.push("footer leaves the screen while scrolling");
      const middle = document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2);
      if (!footer.contains(middle)) found.push("footer is covered while scrolling");
    }
    scroller.scrollTop = 0;
  }
  return {
    found,
    drag: [...frame.querySelectorAll("[aria-label]")].filter((e) => /Drag, or use the arrow keys/.test(e.ariaLabel)).length,
    inert: frame.querySelectorAll("[inert]").length,
    repeated: occurrences.length - new Set(occurrences.map((o) => o.dataset.logical)).size,
    // Rows, words and cards must match between the two reviews.
    rows: occurrences.map((o) => o.innerText.replace(/\s+/g, " ").trim()).join("\n"),
  };
}

const rowsByReview = { i123: {}, s05: {} };
let screens = 0, inert = 0, repeated = 0;

async function sweep(adapter, compact) {
  const size = compact ? [1024, 768] : [1280, 800];
  const page = await open(`&adapter=${adapter}&scenario=C01`);
  await page.getByRole("button", { name: size.join(" × "), exact: true }).click();
  const ids = await page.$eval("select[aria-label=Scenario]", (list) => [...list.options].map((o) => o.value));
  for (const id of ids) {
    await page.selectOption("select[aria-label=Scenario]", id);
    await settle(page);
    const cases = await page.evaluate(() => [...document.querySelectorAll("button")]
      .map((b) => b.textContent.trim()).filter((t) => /^[CO]\d+[abc] · /.test(t)));
    for (const name of cases.length ? cases : [null]) {
      if (name) {
        await page.getByRole("button", { name, exact: true }).click();
        await settle(page);
      }
      const where = [adapter, size.join("x"), id, name].filter(Boolean).join(" ");
      const tabs = page.locator("[data-frame] [role=tab]");
      for (const side of ["SCRIPT", "RESOLVE"]) {
        if (await tabs.count()) {
          for (const tab of await page.locator(`[data-frame] [role=tab][data-surface=${side}]`).all()) await tab.click();
          await settle(page);
        } else if (side === "RESOLVE") {
          continue;
        }
        const seen = await page.evaluate(inspect, size);
        screens += 1;
        known.drag += seen.drag;
        inert += seen.inert;
        repeated += seen.repeated;
        for (const problem of seen.found) fail(`${where} ${side}`, problem);
        if (id.startsWith("C") && !id.startsWith("CR")) {
          // Inbound compares script (older) with Resolve (newer); outbound is the
          // reverse. C17 changes both sides, so its views match by name instead.
          const age = (adapter === "i123") === (side === "SCRIPT") ? "older" : "newer";
          const key = id === "C17" ? `C17${name?.[3] ?? "a"} ${side}` : `${name?.split(" ")[0] ?? id} ${age}`;
          rowsByReview[adapter][`${size[0]} ${key}`] = seen.rows;
        }
      }
    }
  }
  await page.close();
}

// Tabbing to a card or word mark must show what pointing at it shows, with a
// visible ring, and must change no answer or selection. Pointing at a music mark
// also lights the clip words around it, so there the keyboard may show less.
async function inspection(adapter, id) {
  const where = `${adapter} ${id}`;
  const page = await open(`&adapter=${adapter}&scenario=${id}`);
  await page.evaluate(() => {
    const live = "[data-frame] [data-occ]:not([inert]) ";
    window.marks = () => [...document.querySelectorAll(`${live}[data-slot], ${live}[data-cap]`)]
      .filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0);
    window.look = () => [...document.querySelectorAll(`${live}span, ${live}button, ${live}[data-slot]`)].map((e) => {
      const s = getComputedStyle(e);
      return [s.textDecorationLine, s.textDecorationStyle, s.backgroundColor, s.backgroundImage.slice(0, 80)].join();
    });
    window.answers = () => JSON.stringify([
      [...document.querySelectorAll("[data-frame] [data-status]")].map((s) => s.textContent),
      [...document.querySelectorAll("[data-frame] input")].map((i) => i.checked),
      [...document.querySelectorAll("[data-frame] [role=tab]")].map((t) => t.ariaSelected),
    ]);
  });
  const look = () => page.evaluate(() => window.look());
  const before = await page.evaluate(() => window.answers());
  const plain = await look();
  const count = await page.evaluate(() => window.marks().length);
  const pointed = [];
  for (let i = 0; i < count; i++) {
    // r14 may redraw a mark as it lights up, so aim at its place, not its node.
    const spot = await page.evaluate((n) => {
      window.marks()[n].scrollIntoView({ block: "center" });
      const b = window.marks()[n].getBoundingClientRect();
      return [b.left + b.width / 2, b.top + Math.min(b.height / 2, 12)];
    }, i);
    await page.mouse.move(...spot);
    await settle(page);
    pointed.push(await look());
    await page.mouse.move(5, 5);
    await settle(page);
    if (String(await look()) !== String(plain)) fail(where, `mark ${i + 1} stays lit after the pointer leaves`);
  }
  const reached = new Set();
  await page.evaluate(() => { const s = document.querySelector("[data-scroller]"); s.tabIndex = -1; s.focus(); });
  for (let press = 0; press < count * 3 && reached.size < count; press++) {
    await page.keyboard.press("Tab");
    await settle(page);
    const at = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement);
      return {
        lost: document.activeElement === document.body,
        index: window.marks().indexOf(document.activeElement),
        music: "bedCap" in document.activeElement.dataset,
        ring: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0,
      };
    });
    if (at.lost) known.focus += 1;
    if (at.index < 0) continue;
    reached.add(at.index);
    const shown = await look();
    const want = pointed[at.index];
    const same = shown.length === want.length && shown.every((v, i) => v === want[i] || (at.music && v === plain[i]));
    if (!same) fail(where, `mark ${at.index + 1} shows different things by pointer and keyboard`);
    if (at.music && String(shown) === String(plain)) fail(where, `music mark ${at.index + 1} shows nothing by keyboard`);
    if (!at.ring) fail(where, `mark ${at.index + 1} has no visible focus ring`);
  }
  if (pointed.every((seen) => String(seen) === String(plain))) fail(where, "pointing at marks shows nothing");
  if (reached.size !== count) {
    const names = await page.evaluate((seen) => window.marks().filter((_, i) => !seen.includes(i)).map((e) => e.ariaLabel), [...reached]);
    fail(where, `Tab doesn't keep focus on: ${names.join(" / ")}`);
  }
  await page.keyboard.press("Escape");
  await settle(page);
  if (String(await look()) !== String(plain)) fail(where, "Escape leaves a mark lit");
  if ((await page.evaluate(() => window.answers())) !== before) fail(where, "inspection changed an answer or selection");
  await page.close();
  return count;
}

async function builtIn() {
  const page = await open("&adapter=i123&scenario=C01");
  await page.getByRole("button", { name: "Run checks" }).click();
  await page.waitForFunction(() => window.__selftest, null, { timeout: 3_600_000, polling: 1000 });
  const result = await page.evaluate(() => window.__selftest);
  console.log(`built-in: ${result.combos} screens, ${result.registry} registered examples`);
  for (const [name, list] of Object.entries(result)) {
    if (!Array.isArray(list)) continue;
    for (const line of list) if (!line.startsWith("info ")) fail("built-in " + name, line);
  }
  await page.close();
}

try {
  const inspections = Promise.all([inspection("i123", "C10"), inspection("s05", "C12"), inspection("i123", "C09")]);
  await Promise.all([sweep("i123", false), sweep("i123", true), sweep("s05", false), sweep("s05", true), inspections]);
  let pairs = 0;
  for (const key of new Set([...Object.keys(rowsByReview.i123), ...Object.keys(rowsByReview.s05)])) {
    if (key.includes("C17b")) continue; // C17b is inbound only
    const rows = rowsByReview.i123[key];
    pairs += 1;
    if (rows !== rowsByReview.s05[key]) fail(key, "rows differ between the two reviews");
  }
  const inspected = await inspections;
  if (args.includes("--built-in")) await builtIn();
  console.log(`${screens} screens; ${pairs} matched pairs; ${inert} former rows; ${repeated} repeated rows; ${inspected.reduce((a, b) => a + b)} inspected marks and cards`);
} finally {
  await browser.close();
  server.close();
}
console.log(`KNOWN: ${known.drag} music-mark labels tell screen readers to drag, though nothing moves`);
console.log(`KNOWN: ${known.focus} Tab presses lost focus beside an approximate clip start`);
console.log(problems.length ? problems.join("\n") + `\nFAIL ${problems.length} problems` : "PASS");
process.exitCode = problems.length ? 1 : 0;
