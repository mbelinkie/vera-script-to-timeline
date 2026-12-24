// Local navigation only. Page units are logical, screen units are viewport-local
// CSS pixels; neither capture dimensions nor devicePixelRatio enter this model.
export const MIN_SCALE = .15;
export const MAX_SCALE = 4;
export const REACH = 80;

// Selection and visibility are local UI concerns, not evaluator status.
export function overlayAppearance(overlay, selected, hideInactive) {
  const trimStatus = overlay.trimStatus ?? (overlay.inactive === true ? "inactive" : overlay.inactive === false ? "active" : "unknown");
  return {
    state: selected ? "selected" : trimStatus === "active" || trimStatus === "clipped" ? "active" : "inactive",
    trimStatus,
    visible: !hideInactive || selected || trimStatus === "active" || trimStatus === "clipped",
  };
}
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const finite = (...values) => values.every(Number.isFinite);
const validPoint = p => !!p && finite(p.x, p.y);
const point = (x, y) => finite(x, y) ? { x, y } : null;

export function validPage(page) {
  return !!page && finite(page.width, page.height, page.width * MAX_SCALE, page.height * MAX_SCALE) &&
    page.width > 0 && page.height > 0 && page.width * MIN_SCALE > 0 && page.height * MIN_SCALE > 0;
}

// The PDF wrapper is measured in registered capture logical units, while
// the raster and saved boxes share the fixed presentation page coordinates.
export function textPageScale(logical, page) {
  if (!validPage(logical) || !validPage(page)) return null;
  const sx = page.width / logical.width, sy = page.height / logical.height;
  return finite(sx, sy) && sx > 0 && sy > 0 && Math.abs(sx / sy - 1) <= 1e-7 ? sx : null;
}

// No persisted provenance: suppress only stacked, horizontally overlapping
// boxes in the same group. A separate manual box retains its own badge.
export function stackedHighlightLabels(boxes) {
  const ordered = boxes.filter(validRect).slice().sort((a,b) => a.y - b.y || a.x - b.x);
  const hidden = new Set();
  for (let i = 1; i < ordered.length; i++) {
    const box = ordered[i];
    if (ordered.slice(0, i).some(above => {
      const gap = box.y - (above.y + above.height);
      return box.y > above.y && gap >= -Math.min(above.height, box.height) / 2 &&
        gap <= Math.max(above.height, box.height) &&
        Math.min(above.x + above.width, box.x + box.width) > Math.max(above.x, box.x);
    })) hidden.add(box.id);
  }
  return hidden;
}

export function validRect(r) {
  return validPoint(r) && finite(r.width, r.height, r.x + r.width, r.y + r.height) &&
    r.width > 0 && r.height > 0 && r.x + r.width > r.x && r.y + r.height > r.y;
}

export function rectOnPage(r, page) {
  return validPage(page) && validRect(r) && r.x >= 0 && r.y >= 0 &&
    r.x + r.width <= page.width && r.y + r.height <= page.height;
}

/** A camera frame may reach past the page but must show some of it. */
export function rectReachesPage(r, page) {
  return validPage(page) && validRect(r) && r.x < page.width && r.x + r.width > 0 &&
    r.y < page.height && r.y + r.height > 0;
}

export function safeBounds(width, height, top = 8) {
  if (!finite(width, height, top) || width <= 46 || top < 0 || height <= top + 58) return null;
  return { left: 32, top, right: width - 14, bottom: height - 58 };
}

const validBounds = b => !!b && finite(b.left, b.top, b.right, b.bottom, b.right - b.left, b.bottom - b.top) &&
  b.right > b.left && b.bottom > b.top;
export const validTransform = t => !!t && finite(t.scale, t.tx, t.ty) &&
  t.scale >= MIN_SCALE && t.scale <= MAX_SCALE;

export function project(t, p) {
  if (!validTransform(t) || !validPoint(p)) return null;
  return point(t.tx + p.x * t.scale, t.ty + p.y * t.scale);
}

export function unproject(t, p) {
  if (!validTransform(t) || !validPoint(p)) return null;
  return point((p.x - t.tx) / t.scale, (p.y - t.ty) / t.scale);
}

export function clientPoint(client, viewportRect) {
  if (!validPoint(client) || !viewportRect || !finite(viewportRect.left, viewportRect.top)) return null;
  return point(client.x - viewportRect.left, client.y - viewportRect.top);
}

export function center(b) {
  return validBounds(b) ? point(b.left + (b.right - b.left) / 2, b.top + (b.bottom - b.top) / 2) : null;
}

export function rectCenter(r) {
  return validRect(r) ? point(r.x + r.width / 2, r.y + r.height / 2) : null;
}

// At least min(80, displayed page extent, safe viewport extent) overlaps
// the safe area on EACH axis. Small pages remain entirely reachable.
export function clampView(t, page, b) {
  if (!validPage(page) || !validBounds(b) || !validTransform(t)) return null;
  const w = page.width * t.scale, h = page.height * t.scale;
  const rx = Math.min(REACH, w, b.right - b.left);
  const ry = Math.min(REACH, h, b.bottom - b.top);
  const loX = b.left - (w - rx), hiX = b.right - rx;
  const loY = b.top - (h - ry), hiY = b.bottom - ry;
  const tx = clamp(t.tx, loX, hiX), ty = clamp(t.ty, loY, hiY);
  if (!finite(tx, ty, tx + w, ty + h)) return null;
  return { scale: t.scale, tx, ty };
}

// The requested scale is absolute (100% = 1 CSS px/page unit). Clamping
// reachability may move the anchor when zooming at the edges.
export function anchorAt(pagePoint, screenPoint, requestedScale, page, b) {
  if (!validPoint(pagePoint) || !validPoint(screenPoint) || !finite(requestedScale) || requestedScale <= 0) return null;
  const scale = clamp(requestedScale, MIN_SCALE, MAX_SCALE);
  return clampView({
    scale, tx: screenPoint.x - pagePoint.x * scale, ty: screenPoint.y - pagePoint.y * scale,
  }, page, b);
}

export function zoomAt(t, screenPoint, requestedScale, page, b) {
  return anchorAt(unproject(t, screenPoint), screenPoint, requestedScale, page, b);
}

export function panBy(t, delta, page, b) {
  if (!validTransform(t) || !validPoint(delta)) return null;
  return clampView({ scale: t.scale, tx: t.tx + delta.x, ty: t.ty + delta.y }, page, b);
}

// In manual zoom mode retain the page point at the safe area's center;
// a caller in horizontal-fit mode should instead call fitHorizontal.
export function resizeView(t, before, after, page) {
  if (!validTransform(t)) return null;
  return anchorAt(unproject(t, center(before)), center(after), t.scale, page, after);
}

export function fitHorizontal(page, b) {
  if (!validPage(page) || !validBounds(b)) return null;
  const scale = clamp((b.right - b.left) / page.width, MIN_SCALE, MAX_SCALE);
  return clampView({ scale, tx: center(b).x - page.width * scale / 2, ty: b.top }, page, b);
}

export function rectUnion(rects) {
  if (!Array.isArray(rects)) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const r of rects) {
    if (!validRect(r)) continue;
    left = Math.min(left, r.x);
    top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.width);
    bottom = Math.max(bottom, r.y + r.height);
  }
  const result = { x: left, y: top, width: right - left, height: bottom - top };
  return validRect(result) ? result : null;
}

function inset(b, padding) {
  if (!validBounds(b) || !finite(padding) || padding < 0) return null;
  // Prefer the requested screen-space clearance, but leave room even in a
  // briefly very narrow inspector layout.
  const px = Math.min(padding, Math.max(0, (b.right - b.left - 1) / 2));
  const py = Math.min(padding, Math.max(0, (b.bottom - b.top - 1) / 2));
  const result = { left: b.left + px, right: b.right - px, top: b.top + py, bottom: b.bottom - py };
  return validBounds(result) ? result : null;
}

// Pass only camera-frame rectangles here. They may reach past the page; invalid ones and
// ones wholly off it are ignored. No frames means fit the whole source page. Padding is in CSS px,
// for the caller's unscaled handles and badges.
export function fitRects(rects, page, b, padding = 20) {
  if (!validPage(page) || !Array.isArray(rects)) return null;
  const inner = inset(b, padding);
  if (!inner) return null;
  const u = rectUnion(rects.filter(r => rectReachesPage(r, page))) ??
    { x: 0, y: 0, width: page.width, height: page.height };
  const scale = clamp(Math.min((inner.right - inner.left) / u.width,
    (inner.bottom - inner.top) / u.height), MIN_SCALE, MAX_SCALE);
  return anchorAt(rectCenter(u), center(inner), scale, page, b);
}

// Reveal with the smallest translation at the current zoom if possible.
// If the selection is too large, zoom out; if still oversized at minimum
// zoom, center it as far as reachability permits.
export function revealRect(t, r, page, b, padding = 20) {
  if (!validTransform(t) || !rectReachesPage(r, page)) return null;
  const inner = inset(b, padding);
  if (!inner) return null;
  const w = inner.right - inner.left, h = inner.bottom - inner.top;
  const scale = clamp(Math.min(t.scale, w / r.width, h / r.height), MIN_SCALE, MAX_SCALE);
  if (scale !== t.scale || r.width * scale > w || r.height * scale > h) {
    return anchorAt(rectCenter(r), center(inner), scale, page, b);
  }
  const tl = project(t, r), br = project(t, { x: r.x + r.width, y: r.y + r.height });
  if (!tl || !br) return null;
  const dx = tl.x < inner.left ? inner.left - tl.x : br.x > inner.right ? inner.right - br.x : 0;
  const dy = tl.y < inner.top ? inner.top - tl.y : br.y > inner.bottom ? inner.bottom - br.y : 0;
  return panBy(t, { x: dx, y: dy }, page, b);
}

// Wheel delta modes are CSS pixels, lines, or pages. Shift converts a
// vertical-only wheel to horizontal without double-counting native deltaX.
export function wheelPixels(dx, dy, mode, shift, viewportHeight) {
  if (!finite(dx, dy, viewportHeight) || viewportHeight <= 0 || ![0, 1, 2].includes(mode)) return null;
  const factor = mode === 1 ? 16 : mode === 2 ? viewportHeight : 1;
  return shift && dx === 0 ? point(dy * factor, 0) : point(dx * factor, dy * factor);
}

export function pinchMetrics(a, b) {
  if (!validPoint(a) || !validPoint(b)) return null;
  const midpoint = point(a.x / 2 + b.x / 2, a.y / 2 + b.y / 2);
  const distance = Math.hypot(b.x - a.x, b.y - a.y);
  return midpoint && finite(distance) && distance > 0 ? { midpoint, distance } : null;
}
