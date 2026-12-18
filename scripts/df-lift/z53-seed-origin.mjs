// Self-contained so Playwright can evaluate it against the real card in the page.
// Additional clipping rectangles are in viewport coordinates, from the caller.
export function findDragOrigin(node, clips = []) {
  if (!node.isConnected) return null;
  const document = node.ownerDocument;
  const root = document.documentElement;
  const r = node.getBoundingClientRect();
  let left = Math.max(r.left, 0), top = Math.max(r.top, 0);
  let right = Math.min(r.right, root.clientWidth), bottom = Math.min(r.bottom, root.clientHeight);
  for (const clip of clips) {
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null;
  // Keep the original preference order and interactive-control policy, but sample
  // the visible intersection rather than the entire (possibly clipped) card.
  for (const y of [.5, .25, .75, .1, .9]) for (const x of [.06, .15, .4, .8, .95]) {
    const px = left + (right - left) * x, py = top + (bottom - top) * y;
    const hit = document.elementFromPoint(px, py);
    const control = hit?.closest("button,a,input,select,textarea,[contenteditable=true],[role=button],[data-z52-drag]");
    if (hit && node.contains(hit) && (!control || control === node || node.hasAttribute("data-z41-card") &&
        control.matches("[data-ftitle],[data-fthumb]"))) return [px, py];
  }
  return null;
}
