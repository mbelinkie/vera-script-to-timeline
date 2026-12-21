// Private #1880 observation helpers. These do not change fidelity thresholds or locks.
export function controlFindings({ width, height, opacity, visible, samples }) {
  const findings = [];
  if (!(width > 0 && height > 0)) findings.push("no-layout");
  if (!visible || !(opacity > 0)) findings.push("not-painted");
  if (samples.length !== 5 || samples.some(hit => !hit)) findings.push("not-fully-reachable");
  return findings;
}

// Call in the browser on an explicitly selected, revealed control. An opacity-0
// ancestor is invisible even when Playwright's isVisible() and hit tests pass.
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

// This measures exact pixel changes in an already captured viewport (or a named
// visible crop), not a design-to-app comparator and never an acceptance threshold.
export function changedPixels(before, after, rect = { x: 0, y: 0, width: before.width, height: before.height }) {
  if (before.width !== after.width || before.height !== after.height) throw new Error("viewport changed");
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(before.width, Math.ceil(rect.x + rect.width));
  const bottom = Math.min(before.height, Math.ceil(rect.y + rect.height));
  if (!(right > left && bottom > top)) throw new Error("crop is outside viewport");
  let changed = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * before.width + x) * 4;
      if (before.data[i] !== after.data[i] || before.data[i + 1] !== after.data[i + 1] ||
          before.data[i + 2] !== after.data[i + 2] || before.data[i + 3] !== after.data[i + 3]) changed++;
    }
  }
  return changed;
}
