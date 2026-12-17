import assert from "node:assert/strict";

// Playwright's waitForFunction does not await its predicate: an async predicate
// returns a Promise, which is truthy, so the "wait" ends after one look even
// when it answers false. evaluate() does await, so poll with that instead.
export async function waitForAsync(page, predicate, arg, { timeout = 15_000 } = {}) {
  const deadline = Date.now() + timeout;
  while (!(await page.evaluate(predicate, arg))) {
    assert.ok(Date.now() < deadline, "Timed out after " + timeout + " ms waiting for " + predicate);
    await page.waitForTimeout(50);
  }
}
