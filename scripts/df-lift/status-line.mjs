/* global document */
import assert from "node:assert/strict";

/** Where the writer is: the caret (or the focused field) and every scroll position around it. */
export const writingPlace = page => page.evaluate(() => {
  const field = document.activeElement;
  const selection = document.getSelection();
  const caret = field.isContentEditable && selection.rangeCount ? selection.getRangeAt(0).getClientRects()[0] : null;
  const { left, top, bottom } = caret ?? field.getBoundingClientRect();
  const scroll = [];
  for (let node = field; node; node = node.parentElement) scroll.push(node.scrollTop);
  return { typing: field.isContentEditable || field.matches("textarea, input"), left, top, bottom,
    page: document.getElementById("next-page-scroller").scrollTop, scroll };
});

/** #1768: a status message shows, is announced, and neither its arrival nor its end moves the writer. */
export async function assertStatusKeepsPlace(page, label) {
  const status = page.locator("#next-status");
  assert.equal(await status.textContent(), "", label);
  const place = await writingPlace(page);
  assert.equal(place.typing, true, label + ": someone is typing");
  const settle = () => page.evaluate(() => new Promise(done =>
    globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done))));
  try {
    for (const text of ["Your unsaved changes are still here.", "A much longer message. ".repeat(30)]) {
      await status.evaluate((node, value) => { node.textContent = value; }, text);
      await settle();
      assert.equal(await page.getByRole("status").filter({ hasText: text.trim() }).count(), 1, label + ": announced");
      const onTop = await status.evaluate(node => {
        const { left, top, height } = node.getBoundingClientRect();
        // Clicks go through a short message; make it catch this one look to prove nothing is drawn over it.
        node.style.pointerEvents = "auto";
        const hit = document.elementFromPoint(left + 30, top + height / 2);
        node.style.pointerEvents = "";
        return height > 0 && hit === node;
      });
      assert.equal(onTop, true, label + ": message is visible");
      assert.deepEqual(await writingPlace(page), place, label + ": message appears");
      const message = await status.boundingBox();
      assert.ok(place.bottom <= message.y || place.top >= message.y + message.height ||
        place.left >= message.x + message.width, label + ": the message is not over the line being typed");
    }
  } finally {
    await status.evaluate(node => { node.textContent = ""; });
  }
  await settle();
  assert.equal((await status.boundingBox()).height, 0, label + ": nothing left behind");
  assert.deepEqual(await writingPlace(page), place, label + ": message clears");
}
