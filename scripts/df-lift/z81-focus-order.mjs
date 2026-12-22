import assert from "node:assert/strict";

// Match the accessible role/name, not the element's raw aria-label. The
// identity locator is independent of that match, so identical labels on
// another element cannot satisfy the assertion.
export async function assertNamedFocus(page, stop, context) {
  const { locator, role, name, disabled, outline = false } = stop;
  const at = context + ": " + role + " " + name;
  assert.ok(typeof name === "string" && name.trim(), at + " (empty expected name)");
  assert.equal(await locator.count(), 1, at + " (unique target)");
  assert.equal(await locator.and(page.getByRole(role, { name, exact: true })).count(), 1,
    at + " (computed accessible name and role)");
  assert.ok(await locator.isVisible(), at + " (visible target)");
  const focus = await locator.evaluate(element => {
    const view = element.ownerDocument.defaultView;
    const style = view.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      active: element.ownerDocument.activeElement === element,
      keyboard: element.matches(":focus-visible"),
      onScreen: rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
        rect.left < view.innerWidth && rect.top < view.innerHeight && Number(style.opacity) > 0,
      outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0,
    };
  });
  assert.equal(focus.active, true, at + " (active element)");
  assert.equal(focus.keyboard, true, at + " (keyboard focus)");
  assert.equal(focus.onScreen, true, at + " (on-screen focus)");
  if (outline) assert.equal(focus.outline, true, at + " (focus outline)");
  if (disabled !== undefined) assert.equal(await locator.isDisabled(), disabled, at + " (disabled)");
}

// Use focus() only for the known start. Every subsequent stop, including the
// start on the way back, must be reached by the native keyboard. Do not put
// editable narration anywhere except last: its plain Tab is a writing action.
export async function assertFocusRoute(page, stops, context) {
  assert.ok(stops.length >= 2, context + ": route needs at least two stops");
  assert.ok(stops.slice(0, -1).every(stop => stop.role !== "textbox"),
    context + ": never Tab out of a textbox in a navigation-only route");
  await stops[0].locator.focus();
  assert.equal(await stops[0].locator.evaluate(element =>
    element.ownerDocument.activeElement === element), true, context + ": starting focus");
  for (const stop of stops.slice(1)) {
    await page.keyboard.press("Tab");
    await assertNamedFocus(page, stop, context + " forward");
  }
  for (const stop of stops.slice(0, -1).reverse()) {
    await page.keyboard.press("Shift+Tab");
    await assertNamedFocus(page, stop, context + " reverse");
  }
  console.log("DF-81 keyboard route:", JSON.stringify({ context,
    forward: stops.map(({ role, name }) => ({ role, name })),
    reverse: [...stops].reverse().map(({ role, name }) => ({ role, name })) }));
}
