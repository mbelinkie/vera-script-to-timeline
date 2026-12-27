/* global document, window, URL, requestAnimationFrame */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright";

// Narrow browser fixture: real native focus/input/pointer dispatch, production
// typing controller and mount, with an acknowledged synthetic writer and a
// remount that replaces the same controls that the app's regions replace.
const html = `<!doctype html><style>
  button,input,[contenteditable]{display:block;margin:12px;padding:10px}
</style><main id="frame"></main><footer></footer>
<script type="module">
import * as typing from "/packages/project-service-host/browser/next/z50-typing.js";
const frame = document.querySelector("main");
let saved = { text: "before" }, draws = 0, clicks = 0;
const edits = typing.createEdits({document,status:{},remount:async () => {
  draws++; mount();
}});
edits.attach({
  read: () => ({document:saved,writable:true,save:"saved",undo:[]}),
  boundary() {}, settled:async () => {},
  edit:async (_id,_before,after) => { saved={text:after}; return {ok:true,row:saved}; },
});
let dispose;
function mount() {
  dispose?.();
  frame.innerHTML = '<div contenteditable="true" data-prose="r"></div><button data-r32hist-btn>Open History</button><section data-z62-history><input value="Draft checkpoint"><button id="compare">Compare</button></section><button id="outside">Outside</button>';
  if (location.search) frame.querySelector("[data-z62-history]").remove();
  frame.querySelector("[data-prose]").textContent=saved.text;
  for (const control of frame.querySelectorAll("[data-r32hist-btn], #compare")) control.onclick=()=>clicks++;
  dispose=typing.mountTyping(frame,edits,()=>document.querySelector("footer"));
}
mount();
typing.mountHistoryBlur?.(document,edits);
window.read=()=>({draws,clicks,text:saved.text});
</script>`;

test("first native pointer click after acknowledged typing reaches History and row2", async () => {
  const browser = await chromium.launch();
  try {
    for (const selector of ["#compare", "[data-r32hist-btn]", "input"]) {
      const page = await browser.newPage();
      try {
        await page.route("http://history.test/**", async route => {
          const path = new URL(route.request().url()).pathname;
          if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
          // Transitive browser imports can use the checked-in generated lift modules.
          // Keep the same package/directory confinement and permit only that suffix.
          assert.match(path, /^\/packages\/(?:project-service-host|contracts)\/browser\/(?:[a-z0-9-]+\/)*[a-z0-9-]+(?:\.generated)?\.js$/);
          const body = await readFile(new URL("../.." + path, import.meta.url), "utf8");
          return route.fulfill({ contentType: "application/javascript", body });
        });
        await page.goto("http://history.test/" + (selector === "[data-r32hist-btn]" ? "?closed" : ""));
        await page.waitForFunction(() => typeof window.read === "function");
        await page.locator("[data-prose]").press("End");
        await page.keyboard.insertText(" edited");
        await page.waitForFunction(() => window.read().text === "before edited");
        const target = await page.locator(selector).elementHandle();
        const box = await target.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        // Wait for the actual focusout and acknowledged writer microtasks,
        // not a locator click which might silently retry on a new element.
        await page.evaluate(() => new Promise(requestAnimationFrame));
        assert.equal(await target.evaluate(node => node.isConnected), true, selector + " detached before release");
        await page.mouse.up();
        if (selector === "[data-r32hist-btn]") {
          await page.waitForFunction(() => window.read().clicks === 1 && window.read().draws === 1);
        } else {
          const expectedClicks = selector === "input" ? 0 : 1;
          assert.deepEqual(await page.evaluate(() => window.read()), { draws: 0, clicks: expectedClicks, text: "before edited" });
          assert.equal(await page.locator(selector).evaluate(node => node === document.activeElement), true);
          await page.locator("#outside").click();
          await page.waitForFunction(() => window.read().draws === 1);
        }
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});
