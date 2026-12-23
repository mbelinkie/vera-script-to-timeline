// A control can pass Playwright's isVisible(), a size check, a focus check and a
// hit test while nobody can see it (opacity 0), or while part of it is cut off or covered.
import assert from "node:assert/strict";

export function controlFindings({ width, height, opacity, visible, samples }) {
  const findings = [];
  if (!(width > 0 && height > 0)) findings.push("no-layout");
  if (!visible || !(opacity > 0)) findings.push("not-painted");
  if (samples.length !== 5 || samples.some(hit => !hit)) findings.push("not-fully-reachable");
  return findings;
}

// Runs in the page. Opacity multiplies through every ancestor, so an invisible
// parent counts. The five points are the middle and near each corner.
export function observeControl(element) {
  const rect = element.getBoundingClientRect();
  let opacity = 1;
  let visible = true;
  const view = element.ownerDocument.defaultView;
  for (let node = element; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    opacity *= Number(style.opacity);
    if (style.display === "none" || style.visibility !== "visible") visible = false;
  }
  const points = [[.5, .5], [.15, .15], [.85, .15], [.15, .85], [.85, .85]];
  const samples = points.map(([x, y]) => {
    const hit = element.ownerDocument.elementFromPoint(rect.left + x * rect.width, rect.top + y * rect.height);
    return hit !== null && (hit === element || element.contains(hit));
  });
  return { width: rect.width, height: rect.height, opacity, visible, samples };
}

const findingsOf = async control => controlFindings(await control.evaluate(observeControl));

export async function assertShown(control, name) {
  await control.scrollIntoViewIfNeeded();
  assert.deepEqual(await findingsOf(control), [], name + " is painted and not cut off or covered");
}

// Negative control on the real page: hide it, cut it off, then put it back.
export async function proveShownNegativeControl(control, name) {
  await assertShown(control, name);
  const original = await control.getAttribute("style");
  for (const [property, value, finding] of [
    ["opacity", "0", "not-painted"],
    ["clip-path", "inset(0 70% 0 0)", "not-fully-reachable"],
  ]) {
    try {
      await control.evaluate((node, [key, text]) => node.style.setProperty(key, text, "important"), [property, value]);
      assert.deepEqual(await findingsOf(control), [finding], name + ": " + property + " fault caught");
    } finally {
      await control.evaluate((node, style) => {
        if (style === null) node.removeAttribute("style");
        else node.setAttribute("style", style);
      }, original);
    }
  }
  assert.equal(await control.getAttribute("style"), original);
  await assertShown(control, name + ", restored");
}
