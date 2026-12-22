import assert from "node:assert/strict";

// An independent geometry oracle for real browser observations. The approved
// r36 menu sits beside its trigger with a 6px gap, within the script viewport;
// a constrained menu may start at the upper edge and scroll internally.
const tolerance = 2;
const near = (a, b) => Math.abs(a - b) <= tolerance;
export function assertContained(box, bounds, label) {
  assert.ok([box.left, box.top, box.right, box.bottom, bounds.left, bounds.top,
    bounds.right, bounds.bottom].every(Number.isFinite), `${label}: finite geometry required`);
  assert.ok(box.right > box.left && box.bottom > box.top, `${label}: nonempty overlay`);
  assert.ok(box.left >= bounds.left - tolerance && box.right <= bounds.right + tolerance &&
    box.top >= bounds.top - tolerance && box.bottom <= bounds.bottom + tolerance,
  `${label}: overlay escapes bounds: ${JSON.stringify({ box, bounds })}`);
}

export function assertMenuAnchor({ box, trigger, bounds, align, scrollable }, label) {
  assertContained(box, bounds, label);
  const width = box.right - box.left;
  // Permit the approved edge clamp, but not arbitrary detached positioning.
  const desired = align === "right" ? trigger.right - 280 : trigger.left;
  const expected = Math.max(10, Math.min(Math.round(desired), bounds.right - 300));
  assert.ok(near(box.left, expected), `${label}: horizontal anchor: ${JSON.stringify({ box, trigger, width, expected })}`);
  assert.ok(near(box.top, trigger.bottom + 6) || near(box.bottom, trigger.top - 6) ||
    (scrollable && near(box.top, bounds.top + 6)), `${label}: vertical anchor: ${JSON.stringify({ box, trigger, bounds, scrollable })}`);
}

export function assertStacking(samples, label) {
  assert.ok(samples.length > 0, `${label}: no visible hit-test samples`);
  assert.ok(samples.every(sample => sample.hit), `${label}: overlay is clipped or obscured: ${JSON.stringify(samples)}`);
}
