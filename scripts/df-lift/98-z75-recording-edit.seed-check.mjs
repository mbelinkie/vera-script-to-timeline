import assert from "node:assert/strict";

// The adornments belong to the script even with the Recording sidebar closed.
// A fresh load must never show a pending private edit or put decorations inside prose.
export default {
  id: "z75-recording-edit",
  async afterLoad({ next }) {
    await next.locator("#z20-script [data-prose]").first().waitFor();
    assert.equal(await next.locator(".recording-confirmation").count(), 0);
    assert.equal(await next.locator("[data-prose] :is(.recording-marks, .recording-marker, .recording-confirmation)").count(), 0);
    assert.ok(await next.evaluate(() => globalThis.document.adoptedStyleSheets.some(sheet =>
      Array.from(sheet.cssRules).some(rule => rule.selectorText === ".recording-confirmation"))),
    "recording confirmation styling is installed on the script, not only in the Recording sidebar");
  },
};
