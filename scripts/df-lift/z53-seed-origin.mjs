// Self-contained so Playwright can evaluate it against the real card in the page.
// Capture both endpoints in one layout snapshot; never reuse an earlier clip or hit.
export function inspectDragGeometry(node, { clips = [], expected, pointer, word, selected = false } = {}) {
  const document = node.ownerDocument, view = document.defaultView, root = document.documentElement;
  const viewport = { left: 0, top: 0, right: root.clientWidth, bottom: root.clientHeight };
  const bounds = element => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, top, right, bottom };
  };
  const intersect = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
  const usable = r => Object.values(r).every(Number.isFinite) && r.right > r.left && r.bottom > r.top;
  const inside = (r, x, y) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  const describe = element => element ? {
    tag: element.tagName, id: element.id, role: element.getAttribute?.("role"),
    label: element.getAttribute?.("aria-label")?.slice(0, 100),
  } : null;
  function geometry(element, extraClips = []) {
    const rect = bounds(element), ancestors = [];
    let visible = intersect(rect, viewport);
    for (const clip of extraClips) visible = intersect(visible, clip);
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = view.getComputedStyle(parent);
      const clipX = style.overflowX !== "visible", clipY = style.overflowY !== "visible";
      // Root/body overflow is propagated to the viewport. Other clipping ancestors
      // use the client box, excluding borders and scrollbars, independently per axis.
      if (parent === root || parent === document.body || clipX || clipY || parent.scrollTop || parent.scrollLeft) {
        const box = bounds(parent);
        const left = box.left + parent.clientLeft, top = box.top + parent.clientTop;
        const client = { left, top, right: left + parent.clientWidth, bottom: top + parent.clientHeight };
        ancestors.push({ element: describe(parent), scroll: [parent.scrollLeft, parent.scrollTop],
          overflow: [style.overflowX, style.overflowY], client });
        if (parent !== root && parent !== document.body) visible = intersect(visible, {
          left: clipX ? client.left : viewport.left, right: clipX ? client.right : viewport.right,
          top: clipY ? client.top : viewport.top, bottom: clipY ? client.bottom : viewport.bottom,
        });
      }
    }
    return { rect, visible, ancestors };
  }
  const result = { point: null, pointerLegal: false, wordPoint: null, selectionMatches: false,
    viewport, source: null, destination: null, samples: [] };
  if (!node.isConnected) return result;
  if (expected) for (const [name, value] of Object.entries(expected)) {
    const actual = node.getAttribute(name);
    if (actual !== value) throw Error("Drag source identity changed: " + JSON.stringify({ name, value, actual }));
  }
  const source = result.source = geometry(node, clips);
  const interactive = "button,a,input,select,textarea,[contenteditable=true],[role=button],[data-z52-drag]";
  const cardSelector = "[data-next-card-slot][data-next-card-payload],[data-z41-card]";
  function legal(x, y, record = false) {
    if (!usable(source.visible) || !inside(source.visible, x, y)) return false;
    const hit = document.elementFromPoint(x, y);
    const control = hit?.closest(interactive);
    if (record && result.samples.length < 8) result.samples.push({ point: [x, y], hit: describe(hit), control: describe(control) });
    return Boolean(hit && node.contains(hit) && hit.closest(cardSelector) === node &&
      (!control || control === node || node.hasAttribute("data-z41-card") && control.matches("[data-ftitle],[data-fthumb]")));
  }
  // Preserve the original preference order but sample the visible intersection.
  if (usable(source.visible)) {
    search: for (const y of [.5, .25, .75, .1, .9]) for (const x of [.06, .15, .4, .8, .95]) {
      const px = source.visible.left + (source.visible.right - source.visible.left) * x;
      const py = source.visible.top + (source.visible.bottom - source.visible.top) * y;
      if (legal(px, py, true)) { result.point = [px, py]; break search; }
    }
  }
  if (pointer) {
    result.pointerLegal = legal(...pointer);
    result.pointerHit = describe(document.elementFromPoint(...pointer));
  }
  if (!word) return result;
  const prose = document.querySelector(word.selector);
  if (!prose?.isConnected) return result;
  const destination = result.destination = geometry(prose);
  if (!selected) return result;
  const selection = document.getSelection();
  if (prose.textContent !== word.text || !selection || selection.isCollapsed || selection.rangeCount !== 1) return result;
  const range = selection.getRangeAt(0);
  if (!prose.contains(range.commonAncestorContainer)) return result;
  const offset = (element, at) => {
    const prefix = document.createRange();
    prefix.selectNodeContents(prose);
    prefix.setEnd(element, at);
    return prefix.toString().length;
  };
  result.selectionOffsets = [offset(range.startContainer, range.startOffset), offset(range.endContainer, range.endOffset)];
  result.selectionMatches = result.selectionOffsets[0] === word.startOffset &&
    result.selectionOffsets[1] === word.endOffset &&
    range.toString() === word.text.slice(word.startOffset, word.endOffset);
  if (!result.selectionMatches) return result;
  destination.wordRects = [...range.getClientRects()].map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
  result.wordHits = [];
  for (const rect of destination.wordRects) {
    const visible = intersect(rect, destination.visible);
    if (!usable(visible)) continue;
    const x = (visible.left + visible.right) / 2, y = (visible.top + visible.bottom) / 2;
    const hit = document.elementFromPoint(x, y);
    result.wordHits.push({ point: [x, y], hit: describe(hit) });
    if (hit && prose.contains(hit)) { result.wordPoint = [x, y]; break; }
  }
  return result;
}

export function findDragOrigin(node, clips = []) {
  return inspectDragGeometry(node, { clips }).point;
}
